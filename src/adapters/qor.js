// QoR report adapter (docs/adapters.md §4, docs/run-model.md §6).
//
// Parses Synopsys/Cadence `report_qor`, `report_power`, and QoR summary
// artifacts into normalized metrics, issues, and per-scenario (MCMM) breakdowns.
// Never fabricates scenario names or missing metrics.

import { detectLog, parseLogContent } from "./log.js";
import { extractMetrics } from "./metrics.js";
import {
  normalizeScenario,
  scenarioKey,
  splitScenarioSections,
  toNumber,
} from "./contract.js";

function roundVal(n, decimals = 6) {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function toScenarioEntry(scenario, scMetrics) {
  const wns = scMetrics.qor?.wns;
  const tns = scMetrics.qor?.tns;
  const nvp = scMetrics.qor?.nvp;
  const holdWns = scMetrics.timing?.holdWns;
  const holdTns = scMetrics.timing?.holdTns;
  const holdNvp = scMetrics.timing?.holdNvp;
  const dynamicPower = scMetrics.qor?.dynamicPower;
  const leakagePower = scMetrics.qor?.leakagePower;

  const entry = { scenario, metrics: scMetrics };
  if (wns !== undefined) entry.wns = wns;
  if (tns !== undefined) entry.tns = tns;
  if (nvp !== undefined) entry.nvp = nvp;
  if (holdWns !== undefined) entry.holdWns = holdWns;
  if (holdTns !== undefined) entry.holdTns = holdTns;
  if (holdNvp !== undefined) entry.holdNvp = holdNvp;
  if (dynamicPower !== undefined) entry.dynamicPower = dynamicPower;
  if (leakagePower !== undefined) entry.leakagePower = leakagePower;
  return entry;
}

/**
 * Extract per-scenario rows from a tabular MCMM QoR summary table where the
 * first column is `Scenario` (and not `Scenario / Path Group`).
 */
function extractTabularScenarioMetrics(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  const headerRe = /^\s*Scenario\s+(?!\/).*\bWNS\b.*\bTNS\b/i;

  for (let i = 0; i < lines.length; i++) {
    if (!headerRe.test(lines[i])) continue;
    const hdr = lines[i];
    const unitM = /\b(?:WNS|TNS)\s*\(\s*(ps|ns|us)\s*\)/i.exec(hdr);
    const defaultUnit = unitM ? unitM[1] : null;
    const cols = [];
    for (const cm of hdr.matchAll(/(Hold\s+WNS|Hold\s+TNS|Hold\s+NVP|Hold\s+Violating\s+Paths|Setup\s+WNS|Setup\s+TNS|Setup\s+Violating\s+Paths|Violating\s+Paths|WNS|TNS|NVP)/gi)) {
      const tok = cm[1].toLowerCase().replace(/\s+/g, " ");
      if (tok === "hold wns") cols.push("holdWns");
      else if (tok === "hold tns") cols.push("holdTns");
      else if (tok === "hold nvp" || tok === "hold violating paths") cols.push("holdNvp");
      else if (tok === "setup wns" || tok === "wns") cols.push("wns");
      else if (tok === "setup tns" || tok === "tns") cols.push("tns");
      else if (tok === "setup violating paths" || tok === "violating paths" || tok === "nvp") cols.push("nvp");
    }
    if (!cols.length) continue;

    for (let j = i + 1; j < lines.length; j++) {
      const rowLine = lines[j];
      if (/^\s*[-=]{3,}\s*$/.test(rowLine)) continue;
      if (/^\s*$/.test(rowLine)) {
        if (out.length > 0) break;
        continue;
      }
      const valMatches = [...rowLine.matchAll(/([-+]?\d+(?:\.\d+)?)\s*(ps|ns|us)?(?=\s|$)/gi)];
      if (valMatches.length < cols.length) {
        if (out.length > 0) break;
        continue;
      }
      const tail = valMatches.slice(-cols.length);
      const label = rowLine.slice(0, tail[0].index).trim();
      if (!label || /^(?:all|total|summary)$/i.test(label)) continue;
      const scenario = normalizeScenario(label);
      if (!scenario) continue;

      const scMetrics = {};
      for (let c = 0; c < cols.length; c++) {
        const key = cols[c];
        const rawN = toNumber(tail[c][1]);
        if (rawN === undefined) continue;
        const unit = (tail[c][2] || defaultUnit || "").toLowerCase();
        const val = (key === "nvp" || key === "holdNvp")
          ? rawN
          : unit === "ps" ? roundVal(rawN / 1000) : unit === "us" ? roundVal(rawN * 1000) : rawN;
        if (key === "wns" || key === "tns" || key === "nvp") {
          scMetrics.qor = scMetrics.qor || {};
          scMetrics.qor[key] = val;
        } else {
          scMetrics.timing = scMetrics.timing || {};
          scMetrics.timing[key] = val;
        }
      }
      out.push(toScenarioEntry(scenario, scMetrics));
    }
    if (out.length) break;
  }
  return out;
}

export function parseQorContent(content, opts = {}) {
  const text = String(content || "");
  const { metrics, raw } = extractMetrics(text);

  const log = parseLogContent(text, { ...opts, toolHint: opts && opts.toolHint });
  const issues = log.issues.filter((i) => i.severity !== "info");
  const tool = (opts && opts.toolHint) || detectLog(text).tool || "generic";

  // Per-scenario (MCMM) extraction from Scenario sections and/or Scenario table.
  const sections = splitScenarioSections(text);
  const scenarioMetricsMap = new Map();
  const scenarios = [];
  const seenKeys = new Set();

  const mergeEntry = (entry) => {
    const key = scenarioKey(entry.scenario);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      scenarios.push(entry.scenario);
      scenarioMetricsMap.set(entry.scenario.name, entry);
      return;
    }
    const existing = [...scenarioMetricsMap.values()].find((e) => scenarioKey(e.scenario) === key);
    if (!existing) return;
    existing.metrics = {
      ...existing.metrics,
      qor: { ...(existing.metrics.qor || {}), ...(entry.metrics.qor || {}) },
      timing: { ...(existing.metrics.timing || {}), ...(entry.metrics.timing || {}) },
      physical: { ...(existing.metrics.physical || {}), ...(entry.metrics.physical || {}) },
    };
    for (const k of ["wns", "tns", "nvp", "holdWns", "holdTns", "holdNvp", "dynamicPower", "leakagePower"]) {
      if (existing[k] === undefined && entry[k] !== undefined) existing[k] = entry[k];
    }
  };

  for (const sec of sections) {
    const { metrics: scMetrics } = extractMetrics(sec.text);
    mergeEntry(toScenarioEntry(sec.scenario, scMetrics));
  }
  for (const rowEntry of extractTabularScenarioMetrics(text)) {
    mergeEntry(rowEntry);
  }

  let scenarioMetrics;
  if (scenarios.length > 0) {
    scenarioMetrics = {};
    for (const [name, entry] of scenarioMetricsMap.entries()) {
      scenarioMetrics[name] = entry;
    }
  }

  // When multiple scenarios are present, ensure top-level timing/power metrics
  // reflect worst-case across all scenarios (not just the first section).
  if (scenarios.length > 1 && scenarioMetrics) {
    const entries = Object.values(scenarioMetrics);
    const minOf = (f) => {
      const v = entries.map((e) => e[f]).filter((x) => x !== undefined);
      return v.length ? Math.min(...v) : undefined;
    };
    const maxOf = (f) => {
      const v = entries.map((e) => e[f]).filter((x) => x !== undefined);
      return v.length ? Math.max(...v) : undefined;
    };
    const sumOf = (f) => {
      const v = entries.map((e) => e[f]).filter((x) => x !== undefined);
      return v.length ? roundVal(v.reduce((a, b) => a + b, 0), 4) : undefined;
    };
    const wns = minOf("wns");
    const tns = sumOf("tns");
    const nvp = sumOf("nvp");
    const dyn = maxOf("dynamicPower");
    const leak = maxOf("leakagePower");
    if (wns !== undefined || tns !== undefined || nvp !== undefined || dyn !== undefined || leak !== undefined) {
      metrics.qor = metrics.qor || {};
      if (wns !== undefined) metrics.qor.wns = wns;
      if (tns !== undefined) metrics.qor.tns = tns;
      if (nvp !== undefined) metrics.qor.nvp = nvp;
      if (dyn !== undefined) metrics.qor.dynamicPower = dyn;
      if (leak !== undefined) metrics.qor.leakagePower = leak;
    }
    const hwns = minOf("holdWns");
    const htns = sumOf("holdTns");
    const hnvp = sumOf("holdNvp");
    if (hwns !== undefined || htns !== undefined || hnvp !== undefined) {
      metrics.timing = metrics.timing || {};
      if (hwns !== undefined) metrics.timing.holdWns = hwns;
      if (htns !== undefined) metrics.timing.holdTns = htns;
      if (hnvp !== undefined) metrics.timing.holdNvp = hnvp;
    }
  }

  const scenario = scenarios.length === 1 ? scenarios[0] : null;

  return {
    tool,
    toolVersion: null,
    scenario,
    ...(scenarios.length ? { scenarios } : {}),
    ...(scenarioMetrics ? { scenarioMetrics } : {}),
    metrics,
    raw,
    issues,
    warnings: log.warnings,
  };
}
