// compareRuns - the public entry point of the comparison engine.
// Answers "What changed between these two EDA runs?" with deterministic
// evidence. Accepts either normalized Runs (from normalizeRun) or raw adapter
// outputs (which are normalized internally). Pure, no React/DB dependencies.

import { compareMetrics, partitionMetricChanges } from "./compareMetrics.js";
import { compareIssues } from "./compareIssues.js";
import { compareTimingPaths } from "./compareTimingPaths.js";
import { classifyRegression } from "./classifyRegression.js";
import { buildSummary } from "./summarize.js";
import { normalizeRun, runName } from "./normalizeRun.js";

/**
 * @param {object} baseline  baseline Run or adapter output
 * @param {object} candidate candidate Run or adapter output
 * @param {object} [opts]
 * @returns {object} RunComparison
 */
export function compareRuns(baseline, candidate, opts = {}) {
  const b = normalizeRun(baseline);
  const c = normalizeRun(candidate);

  const metricChanges = compareMetrics(b && b.metrics, c && c.metrics);
  const issueChanges = compareIssues(b && b.issues, c && c.issues);
  const timingPathChanges = compareTimingPaths(b && b.paths, c && c.paths);

  const comp = {
    baseline: b ? { id: b.id, filename: b.filename, tool: b.tool } : null,
    candidate: c ? { id: c.id, filename: c.filename, tool: c.tool } : null,
    metricChanges,
    issueChanges,
    timingPathChanges,
  };

  comp.regressions = collectByClass(comp, "REGRESSED");
  comp.improvements = collectByClass(comp, "IMPROVED");
  comp.unchanged = {
    metrics: partitionMetricChanges(metricChanges).UNCHANGED,
    paths: timingPathChanges.persistent.filter((p) => p.slackClass === "UNCHANGED"),
  };

  comp.summary = buildSummary(comp);
  comp.classification = comp.summary.classification;
  comp.summary.names = {
    baseline: runName(b),
    candidate: runName(c),
  };
  return comp;
}

function collectByClass(comp, cls) {
  const out = { metrics: [], paths: [], issues: [] };
  for (const m of comp.metricChanges) {
    if (m.classification === cls) out.metrics.push(m);
  }
  for (const p of comp.timingPathChanges.persistent) {
    if (p.slackClass === cls) out.paths.push(p);
  }
  if (cls === "REGRESSED") {
    out.issues = comp.issueChanges.new.filter((i) => i.severity === "error" || i.severity === "warning");
  }
  if (cls === "IMPROVED") {
    out.issues = comp.issueChanges.fixed;
  }
  return out;
}

// RE-EXPORTS ----------------------------------------------------------------
// Keep every pure helper reachable from the public API surface.

export {
  compareMetrics,
  compareIssues,
  compareTimingPaths,
  classifyRegression,
  buildSummary,
  normalizeRun,
  runName,
};
export { METRIC_CLASS, EPSILON as METRIC_EPSILON } from "./compareMetrics.js";
export { ISSUE_CLASS } from "./compareIssues.js";
export { PATH_CLASS, PATH_SLACK_CLASS, EPSILON as PATH_EPSILON } from "./compareTimingPaths.js";
export { RUN_CLASS } from "./classifyRegression.js";
export {
  METRIC_DIRECTIONS,
  metricDirection,
  isHigherBetter,
  isLowerBetter,
} from "./metricDirections.js";