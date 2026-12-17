// Multi-run experiment / design-space analysis (docs/experiments.md).
// Pure ESM - no React, no IndexedDB, no AI. The single public surface for
// "which configuration wins?" over a tagged group of runs.
//
//   analyzeExperiments({ runs, baselineRun?, metrics? }) → ExperimentReport
//
// Pipeline:
//   1. Partition runs by experiment tag (tags.js) → groups + ungrouped.
//   2. Rank each group per metric (best-first, direction-aware).
//   3. Spread/variance per metric (min/max/mean/stdev/range).
//   4. Classify every run vs the stage baseline and pick the group winner,
//      reusing the comparison engine (compareRuns) - never re-implemented.
//
// Determinism contract: same inputs (and same injected clock) → byte-identical
// JSON. Run order inside a group is chronological; ties break by runId.

import {
  groupRuns,
  experimentGroupOf,
  groupNameOfTag,
  GROUP_PREFIXES,
  orderRuns,
} from "./tags.js";
import {
  metricValue,
  rankRuns,
  spreadForRuns,
  bestRunFor,
  primaryMetricOf,
  spreadStats,
  isDefinedNumber,
} from "./metrics.js";
import { compareRuns, buildSummary, RUN_CLASS } from "../comparison/index.js";

export const DEFAULT_METRICS = ["qor.wns", "qor.tns", "qor.nvp", "qor.area", "qor.cells"];

export { groupRuns, experimentGroupOf, groupNameOfTag, GROUP_PREFIXES, orderRuns };
export { metricValue, rankRuns, spreadForRuns, bestRunFor, primaryMetricOf, spreadStats, isDefinedNumber };

function orderRunIds(runs) {
  return orderRuns(runs).map((r) => String((r && r.id) ?? ""));
}

function runById(runs, runId) {
  return runs.find((r) => r && String(r.id ?? "") === runId) || null;
}

function rankingReport(runs, metrics) {
  const out = {};
  for (const key of metrics) {
    const ranked = rankRuns(runs, key);
    if (ranked.length) out[key] = ranked;
  }
  return out;
}

function spreadReport(runs, metrics) {
  const out = [];
  for (const key of metrics) {
    const stats = spreadForRuns(runs, key);
    if (stats) out.push(stats);
  }
  return out;
}

/**
 * Per-run classification vs the baseline (reuses compareRuns). Null when no
 * baseline is supplied. Sorted chronologically.
 */
function perRunClassification(runs, baselineRun) {
  if (!baselineRun) return null;
  const out = [];
  for (const run of orderRuns(runs)) {
    let classification = RUN_CLASS.INSUFFICIENT_DATA;
    if (run) {
      try {
        classification = compareRuns(baselineRun, run).classification;
      } catch {
        // Comparison is best-effort evidence for an experiment group; a
        // malformed run must not sink the whole report.
        classification = RUN_CLASS.INSUFFICIENT_DATA;
      }
    }
    out.push({ runId: String((run && run.id) ?? ""), classification });
  }
  return out;
}

/**
 * Winner-vs-baseline verdict for a group: the group's best run is compared
 * against the stage baseline with the full comparison engine. Null when there
 * is no baseline or no rankable best run.
 */
function vsBaselineReport(runs, baselineRun, best) {
  if (!baselineRun || !best) return null;
  const bestRun = runById(runs, best.runId);
  if (!bestRun) return null;
  try {
    const comp = compareRuns(baselineRun, bestRun);
    return {
      runId: best.runId,
      metric: best.metric,
      value: best.value,
      classification: comp.classification,
      summary: buildSummary(comp),
    };
  } catch {
    return null;
  }
}

function groupReport(name, runs, metrics, baselineRun) {
  const best = bestRunFor(runs, metrics);
  return {
    name,
    runs: orderRunIds(runs),
    count: runs.length,
    best,
    ranking: rankingReport(runs, metrics),
    spread: spreadReport(runs, metrics),
    perRun: perRunClassification(runs, baselineRun),
    vsBaseline: vsBaselineReport(runs, baselineRun, best),
  };
}

/**
 * Analyze a set of runs as experiment groups.
 *
 * @param {object} input
 *   runs:        array of normalized Runs (run-model §4). Tags drive grouping.
 *   baselineRun: the stage baseline Run (optional) - winner verdict + per-run
 *                classification vs it.
 *   metrics:     ordered metric keys to rank/spread (default DEFAULT_METRICS).
 *                The primary metric = first key present in any run.
 *   groupName:   optional explicit group name. When provided, ALL runs form a
 *                single group with this name (persistent experiments override
 *                tag grouping); when omitted, tag grouping applies.
 *   now?:        injected clock for deterministic timestamps.
 * @returns {object} ExperimentReport (machine-readable)
 */
export function analyzeExperiments({ runs = [], baselineRun = null, metrics = DEFAULT_METRICS, groupName = null, now } = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const keys = Array.isArray(metrics) && metrics.length ? metrics : DEFAULT_METRICS;
  const named = groupName != null && String(groupName).trim();
  const { groups, ungrouped } = named
    ? { groups: [{ name: String(groupName).trim(), runs: orderRuns(list) }], ungrouped: [] }
    : groupRuns(list);
  const primary = primaryMetricOf(list, keys);

  return {
    engine: "experiments-engine",
    version: 1,
    timestamp: new Date(now || Date.now()).toISOString(),
    runCount: list.length,
    groupCount: groups.length,
    ungroupedCount: ungrouped.length,
    metrics: keys,
    primaryMetric: primary,
    groups: groups.map((g) => groupReport(g.name, g.runs, keys, baselineRun)),
    ungrouped: orderRunIds(ungrouped),
    summary: {
      primaryMetric: primary,
      rankedGroupCount: groups.filter((g) => bestRunFor(g.runs, keys)).length,
      verdictGroupCount: groups.filter((g) => !!vsBaselineReport(g.runs, baselineRun, bestRunFor(g.runs, keys))).length,
      ungroupedCount: ungrouped.length,
    },
  };
}

// ── Human-readable rendering (used by the CLI, mirrors formatGateText) ──────

const fmt = (v, digits = 3) => (typeof v === "number" && !Number.isNaN(v) ? Number(v).toFixed(digits) : "-");

export function formatExperimentsText(report, opts = {}) {
  const lines = [];
  const metricLabel = report.primaryMetric || "-";
  lines.push(`Experiments: ${report.runCount} runs in ${report.groupCount} group(s)`);
  lines.push(`Primary metric: ${metricLabel}`);
  if (report.ungroupedCount) lines.push(`Ungrouped: ${report.ungroupedCount} run(s) - tag them (experiment:NAME) to group`);
  lines.push("");

  for (const g of report.groups) {
    lines.push(`Group: ${g.name} (${g.count} run${g.count !== 1 ? "s" : ""})`);
    if (g.best) {
      lines.push(`  Winner: ${g.best.runId} · ${g.best.metric} = ${fmt(g.best.value)}`);
    } else {
      lines.push("  Winner: none (no rankable metric)");
    }
    if (g.vsBaseline) {
      lines.push(`  vs baseline: ${g.vsBaseline.classification} (${g.vsBaseline.runId})`);
    }
    for (const s of g.spread) {
      lines.push(`  ${s.metric}: min ${fmt(s.min)} · max ${fmt(s.max)} · mean ${fmt(s.mean)} · stdev ${fmt(s.stdev)} · range ${fmt(s.range)} (n=${s.count})`);
    }
    if (opts.detail && g.perRun && g.perRun.length) {
      for (const p of g.perRun) lines.push(`    ${p.runId}: ${p.classification}`);
    }
    lines.push("");
  }

  if (opts.json) return report;
  return lines.join("\n").trimEnd();
}
