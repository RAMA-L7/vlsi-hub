// Physical-Design Intelligence (docs/physical-design-intelligence.md).
// Pure ESM - no React, no IndexedDB, no AI. The single public surface for
// "what changed physically, and how is it related to timing/QoR?"
//
// Pipeline: physical metrics → comparison (with stage relevance) →
// classification → correlation → investigation hints → experiment tradeoffs.
// Everything is deterministic evidence; there are no opaque scores.

export {
  PHYSICAL_METRIC_KEYS,
  PHYSICAL_METRICS,
  PHYSICAL_UNITS,
  PERCENTAGE_METRICS,
  STAGE_PHYSICAL_METRICS,
  relevantForStage,
  physicalMetricValue,
  physicalMetricsOf,
  isPercentageMetric,
  physicalUnit,
} from "./physicalMetrics.js";
export {
  comparePhysicalMetrics,
  physicalMetricAnalysis,
  congestionAnalysis,
  wireLengthAnalysis,
  drcAnalysis,
  mostRegressedPhysicalMetric,
} from "./comparePhysical.js";
export {
  classifyPhysicalMetric,
  physicalVerdict,
  PHYSICAL_VERDICT,
  METRIC_CLASS,
} from "./physicalClassification.js";
export {
  physicalSourceArtifact,
  physicalProvenance,
  isPhysicalMetricKey,
} from "./provenance.js";
export {
  correlatePhysicalTiming,
  correlatePhysicalIssues,
  PHYSTIMING_CORRELATION,
  PHYSISSUES_CORRELATION,
} from "./correlate.js";
export { physicalInvestigation } from "./investigation.js";
export { experimentTradeoffs, objectiveKeys } from "./experiments.js";