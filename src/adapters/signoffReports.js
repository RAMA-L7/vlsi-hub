// Signoff & physical verification report adapter.
// Handles:
//   - Calibre / Pegasus DRC & LVS reports
//   - Voltus / RedHawk IR-Drop & EM reports
//   - PrimeTime PX power reports (when dispatched via signoff_rpt or qor_rpt)
//
// Contract rules:
//   - never throws on malformed/empty input
//   - never fabricates missing metrics or scenario names (missing = undefined)
//   - every issue carries deterministic stableKey and source line evidence

import {
  CODE_RE,
  inferCategory,
  issueStableKey,
  normalizeScenario,
  parseScenarioName,
  splitScenarioSections,
  toNumber,
} from "./contract.js";
import { parseLogContent } from "./log.js";
import { extractMetrics } from "./metrics.js";

const SIGNOFF_TOOL_SIGNATURES = [
  { tool: "pegasus", sig: [/\bCadence\s+Pegasus\b/i, /\bPegasus\s+(?:DRC|LVS|Verification)/i, /\bPegasus\b/i] },
  { tool: "calibre", sig: [/\bCALIBRE(?:::|\s+DRC|\s+LVS|\b)/i, /\bnm(?:DRC|LVS)\b/i, /TOTAL\s+DRC\s+Results\s+Generated/i] },
  { tool: "voltus", sig: [/\bCadence\s+Voltus\b/i, /\bVoltus\b/i] },
  { tool: "redhawk", sig: [/\bAnsys\s+RedHawk(?:-SC)?\b/i, /\bRedHawk(?:-SC)?\b/i] },
  { tool: "openlane", sig: [/^\s*Magic\s+DRC\s+Summary\s*:/im, /^\s*LVS\s+Summary\s*:/im, /^\s*Antenna\s+Summary\s*:/im] },
  { tool: "magic", sig: [/^\s*\[INFO\]:\s*COUNT:\s*\d+/im, /Should be divided by 3 or 4/i] },
  { tool: "netgen", sig: [/LVS\s+reports\s+no\s+net,\s*device,\s*pin,\s*or\s*property\s*mismatches/i, /^\s*Total\s+errors\s*=\s*\d+/im] },
  { tool: "innovus", sig: [/#\s*Command:\s*(?:verify_drc|verifyProcessAntenna|verifyConnectivity)\b/i, /^\s*No\s+DRC\s+violations\s+were\s+found\b/im, /^\s*No\s+Violations\s+Found\b/im] },
  { tool: "openroad", sig: [/^\s*Partial\/Required:\s*[\d.]+/im, /^\s*Instance\s+name\s*,\s*X\s+location\s*,\s*Y\s+location\s*,\s*Voltage\b/im] },
];

const STRONG_SIGNOFF_PATTERNS = [
  /TOTAL\s+DRC\s+Results\s+Generated/i,
  /^\s*RULECHECK\s+\S+.*Total\s+Result/im,
  /^\s*LVS\s+Comparison\s+Result\s*[=:]/im,
  /^\s*LVS\s+Status\s*[=:]/im,
  /^\s*Max(?:imum)?\s+(?:Static\s+|Dynamic\s+)?IR\s*Drop\s*[=:]/im,
  /^\s*Worst\s+(?:Static\s+|Dynamic\s+)?IR\s*Drop\s*[=:]/im,
  /^\s*(?:Total\s+|Signal\s+|Power\s+)?EM\s+Violations?\s*[=:]/im,
  /^\s*(?:Max(?:imum)?\s+)?Effective\s+Resistance\s*[=:]/im,
  /Total\s+Magic\s+DRC\s+violations\s+is\s+\d+/i,
  /^\s*Magic\s+DRC\s+Summary\s*:/im,
  /^\s*\[INFO\]:\s*COUNT:\s*\d+/im,
  /LVS\s+reports\s+no\s+net,\s*device,\s*pin,\s*or\s*property\s*mismatches/i,
  /^\s*Total\s+errors\s*=\s*\d+/im,
  /^\s*Partial\/Required:\s*[\d.]+/im,
  /^\s*Instance\s+name\s*,\s*X\s+location\s*,\s*Y\s+location\s*,\s*Voltage\b/im,
  /#\s*Command:\s*(?:verify_drc|verifyProcessAntenna|verifyConnectivity)\b/i,
  /^\s*No\s+DRC\s+violations\s+were\s+found\b/im,
  /^\s*No\s+Violations\s+Found\b/im,
];

export function detectSignoffReport(content) {
  const text = String(content || "");
  if (!text.trim()) return { matched: false, confidence: 0, tool: null };

  let tool = null;
  let toolHits = 0;
  for (const entry of SIGNOFF_TOOL_SIGNATURES) {
    const hits = entry.sig.filter((r) => r.test(text)).length;
    if (hits > toolHits) {
      tool = entry.tool;
      toolHits = hits;
    }
  }

  const patternHits = STRONG_SIGNOFF_PATTERNS.filter((r) => r.test(text)).length;
  if (patternHits > 0 || (tool && toolHits > 0)) {
    const confidence = patternHits > 0 ? 0.95 : 0.9;
    return { matched: true, confidence, tool };
  }
  return { matched: false, confidence: 0, tool: null };
}

const RULECHECK_RE = /^\s*RULECHECK\s+(\S+)\s+.*?\bTotal\s+Result(?:\s+Count)?\s*[=:]?\s*(\d+)/i;

function parseRulechecks(text, artifactName) {
  const lines = String(text || "").split(/\r?\n/);
  const rulechecks = [];
  const issues = [];
  let total = 0;
  let antennaTotal = 0;
  let hasAntennaRule = false;

  for (let i = 0; i < lines.length; i++) {
    const m = RULECHECK_RE.exec(lines[i]);
    if (!m) continue;
    const rule = m[1];
    const count = toNumber(m[2]);
    if (count === undefined) continue;
    rulechecks.push({ rule, count, lineNumber: i + 1 });
    total += count;
    if (/ANT|ANTENNA/i.test(rule)) {
      hasAntennaRule = true;
      antennaTotal += count;
    }
    if (count > 0) {
      const code = CODE_RE.test(rule) ? rule : undefined;
      const message = `DRC rulecheck ${rule}: ${count} violation(s)`;
      issues.push({
        severity: "error",
        code,
        toolCode: rule,
        message,
        lineNumber: i + 1,
        category: inferCategory(code, message) || "physical",
        occurrences: 1,
        stableKey: issueStableKey({ code, message }),
        source: { line: i + 1, artifact: artifactName },
      });
    }
  }

  return { rulechecks, issues, total, antennaTotal, hasAntennaRule };
}

export function parseSignoffContent(content, opts = {}) {
  const text = String(content || "");
  const artifactName = (opts && opts.artifactName) || null;
  const det = detectSignoffReport(text);
  const tool = (opts && opts.toolHint) || det.tool || "generic";

  const { metrics, raw } = extractMetrics(text);
  const rc = parseRulechecks(text, artifactName);

  if (rc.rulechecks.length > 0) {
    metrics.signoff = metrics.signoff || {};
    metrics.physical = metrics.physical || {};
    if (metrics.signoff.drcViolations === undefined) {
      metrics.signoff.drcViolations = rc.total;
      raw["signoff.drcViolations"] = String(rc.total);
    }
    if (metrics.physical.drcViolations === undefined) {
      metrics.physical.drcViolations = metrics.signoff.drcViolations;
      raw["physical.drcViolations"] = String(metrics.physical.drcViolations);
    }
    if (rc.hasAntennaRule && metrics.physical.antennaViolations === undefined) {
      metrics.physical.antennaViolations = rc.antennaTotal;
      raw["physical.antennaViolations"] = String(rc.antennaTotal);
    }
  }

  const log = parseLogContent(text, { ...opts, toolHint: tool });
  const issues = [...rc.issues];
  const seenLines = new Set(rc.issues.map((i) => i.lineNumber));

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const am = /^\s*Partial\/Required:\s*([\d.]+).*?\bNet:\s*(\S+?)(?:,|\s|$).*?\bPin:\s*(\S+?)(?:,|\s|$)(?:.*?\bLayer:\s*(\S+))?/i.exec(lines[i]);
    if (!am) continue;
    const msg = `Antenna violation on net ${am[2]} pin ${am[3]}${am[4] ? ` (${am[4]})` : ""}: Partial/Required=${am[1]}`;
    issues.push({
      severity: "warning",
      code: undefined,
      toolCode: "ANTENNA",
      message: msg,
      lineNumber: i + 1,
      category: "physical",
      occurrences: 1,
      stableKey: issueStableKey({ message: msg }),
      source: { line: i + 1, artifact: artifactName },
    });
    seenLines.add(i + 1);
  }

  if (rc.rulechecks.length === 0 && metrics.signoff && metrics.signoff.drcViolations > 0) {
    const drcLine = lines.findIndex((l) => /COUNT:|Magic\s+DRC\s+violations/i.test(l)) + 1;
    const msg = `DRC check reported ${metrics.signoff.drcViolations} violation(s)`;
    issues.push({
      severity: "error",
      code: undefined,
      toolCode: "DRC-VIOLATION",
      message: msg,
      lineNumber: drcLine || 1,
      category: "physical",
      occurrences: 1,
      stableKey: issueStableKey({ message: msg }),
      source: { line: drcLine || 1, artifact: artifactName },
    });
    if (drcLine) seenLines.add(drcLine);
  }

  if (metrics.signoff && metrics.signoff.lvsClean === false) {
    const lvsLine = lines.findIndex((l) => /LVS|Comparison\s+Result|INCORRECT|Total\s+errors\s*=/i.test(l)) + 1;
    const msg = "LVS comparison failed (INCORRECT)";
    issues.push({
      severity: "error",
      code: undefined,
      toolCode: "LVS-MISMATCH",
      message: msg,
      lineNumber: lvsLine || 1,
      category: "physical",
      occurrences: 1,
      stableKey: issueStableKey({ message: msg }),
      source: { line: lvsLine || 1, artifact: artifactName },
    });
    if (lvsLine) seenLines.add(lvsLine);
  }

  for (const li of log.issues) {
    if (li.severity === "info" || seenLines.has(li.lineNumber)) continue;
    issues.push(li);
  }

  // Recompute occurrence counts per stableKey across combined issues.
  const counts = {};
  for (const issue of issues) counts[issue.stableKey] = (counts[issue.stableKey] || 0) + 1;
  for (const issue of issues) issue.occurrences = counts[issue.stableKey];

  // Scenario preservation (never fabricated).
  const sections = splitScenarioSections(text);
  const scenarios = sections.map((s) => s.scenario);
  let scenario = null;
  if (scenarios.length === 1) scenario = scenarios[0];
  else if (scenarios.length === 0) {
    for (const line of text.split(/\r?\n/)) {
      const name = parseScenarioName(line);
      if (name) { scenario = normalizeScenario(name); break; }
    }
  }

  return {
    tool,
    toolVersion: null,
    scenario,
    ...(scenarios.length ? { scenarios } : {}),
    metrics,
    raw,
    rulechecks: rc.rulechecks,
    issues,
    warnings: det.matched ? [] : log.warnings,
  };
}
