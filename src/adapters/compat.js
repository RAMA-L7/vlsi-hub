// Backward-compatibility layer between the adapter core and the legacy UI
// shapes used by src/App.jsx. These are the ONLY places that translate
// adapter output into the old `stats`/`entries`/`paths`/`clock_domains`
// objects the UI renders today. New UI code should consume the adapter model
// directly (docs/adapters.md §8).
//
// The signatures intentionally mirror the old in-App functions:
//   parseLogText(text, filename)     → { run_id, filename, tool, stats,
//                                        summary, entries }
//   parseTimingRpt(text, filename)   → { run_id, filename, tool, wns, tns,
//                                        nvp, paths, clock_domains }
// So App.jsx only swaps its imports, never its call sites.

import { parseLogContent } from "./log.js";
import { parseTimingContent } from "./timing.js";
import { FIX_HINTS } from "./fixhints.js";

// Tool-key map used by the UI pages (dc = design_compiler etc.).
export const TOOL_KEY = {
  dc: "design_compiler",
  design_compiler: "design_compiler",
  genus: "genus",
  primetime: "primetime",
  pt: "primetime",
  icc2: "icc2",
  innovus: "innovus",
  tempus: "tempus",
  yosys: "yosys",
  openroad: "openroad",
  opensta: "opensta",
};

function toUiIssue(issue, tool, i) {
  return {
    id: String(i),
    line_number: issue.lineNumber,
    severity: issue.severity,
    code: issue.code || null,
    message: issue.message,
    tool,
    category: issue.category || null,
    fix_hint: issue.fixHint || null,
  };
}

/** Legacy: parseLogText(text, filename) - the shape Overview/Log Analyzer/
 * Run Comparison/Fixes Advisor all consume. */
export function parseLogText(text, filename = "sample.log") {
  const res = parseLogContent(text);
  const tool = TOOL_KEY[res.tool] || res.tool || "unknown";

  const m = res.metrics;
  const stats = {};
  if (res.raw["qor.cells"] !== undefined) stats.cells = res.raw["qor.cells"];
  if (res.raw["qor.area"] !== undefined) stats.area = res.raw["qor.area"];
  if (res.raw["qor.nets"] !== undefined) stats.nets = res.raw["qor.nets"];
  if (m.qor && m.qor.wns !== undefined) stats.wns = m.qor.wns;
  if (m.qor && m.qor.tns !== undefined) stats.tns = m.qor.tns;
  if (m.qor && m.qor.nvp !== undefined) stats.nvp = m.qor.nvp;
  if (res.raw.elapsed !== undefined) stats.elapsed = res.raw.elapsed;
  if (res.raw.date !== undefined) stats.date = res.raw.date;

  const entries = res.issues.map((issue, i) => toUiIssue(issue, tool, i));
  const errors = entries.filter((e) => e.severity === "error").length;
  const warnings = entries.filter((e) => e.severity === "warning").length;
  const infos = entries.filter((e) => e.severity === "info").length;

  return {
    run_id: "run-1",
    filename,
    tool,
    stats,
    summary: { tool, errors, warnings, infos, total: entries.length },
    entries,
  };
}

/** Legacy: parseTimingRpt(text, filename) - the shape Timing Viewer /
 * Overview clock-domain table consume. */
export function parseTimingRpt(text, filename) {
  const res = parseTimingContent(text);
  const tool = res.tool || "primetime";

  const paths = res.paths.map((p, i) => ({
    path_id: i,
    startpoint: p.startpoint,
    endpoint: p.endpoint,
    clock: p.clock || null,
    path_group: p.pathGroup || null,
    slack: p.slack,
    path_type: p.pathType || "setup",
    violated: !!p.violated,
  }));

  const clock_domains = res.clockDomains.map((cd) => ({
    name: cd.name,
    period: null,
    wns: cd.wns,
    tns: cd.tns,
    nvp: cd.nvp,
  }));

  const t = res.metrics.timing || {};
  const wns = t.wns !== undefined ? t.wns : undefined;
  const tns = t.tns !== undefined ? t.tns : undefined;
  const nvp = t.nvp !== undefined ? t.nvp : undefined;

  return { run_id: "t-upload", filename, tool, wns, tns, nvp, paths, clock_domains };
}

export { FIX_HINTS };