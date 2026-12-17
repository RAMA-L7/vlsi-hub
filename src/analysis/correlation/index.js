// Evidence-Based Cross-Domain Correlation & Investigation Engine
// (docs/correlation.md). Pure ESM - no React, no EDA vendor code, no AI.
// The single public surface for "what appears related, and where should the
// engineer investigate?" given two EDA runs.

export { correlateRuns } from "./correlateRuns.js";
export { runRules, STRENGTH, SEVERITY, RULE_META, RULE_ORDER, REGRESSED_PATH_FLOOR } from "./correlationRules.js";
export { buildInvestigation } from "./investigation.js";
export {
  regressedPersistentPaths,
  clusterRegressedPaths,
  delayAnalysis,
} from "./correlateTiming.js";
export { regressedPhysicalMetrics, improvedPhysicalMetrics } from "./correlatePhysical.js";
export { newIssuesBySeverity, severityTotals } from "./correlateIssues.js";