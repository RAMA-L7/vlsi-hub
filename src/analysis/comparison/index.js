// Cross-run comparison & regression intelligence (docs/cross-run-comparison.md).
// Pure ESM - no React, no EDA vendor code, no AI. The single public surface for
// "what changed between two EDA runs?".

export { compareRuns } from "./compareRuns.js";
export {
  compareMetrics,
  partitionMetricChanges,
  flattenMetrics,
  METRIC_CLASS,
} from "./compareMetrics.js";
export { compareIssues, ISSUE_CLASS } from "./compareIssues.js";
export { compareTimingPaths, PATH_CLASS, PATH_SLACK_CLASS } from "./compareTimingPaths.js";
export { classifyRegression, RUN_CLASS, classifySignals } from "./classifyRegression.js";
export { buildSummary, formatSummary } from "./summarize.js";
export { normalizeRun, runName } from "./normalizeRun.js";
export { buildHistory, lastTransition } from "./history.js";
export {
  METRIC_DIRECTIONS,
  metricDirection,
  isHigherBetter,
  isLowerBetter,
} from "./metricDirections.js";