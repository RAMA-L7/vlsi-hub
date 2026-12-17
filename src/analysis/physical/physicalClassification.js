// Physical classification (docs/physical-design-intelligence.md §4).
//
// Classification is per-metric and comes from the comparison engine's
// compareMetric (direction-aware, no magic thresholds). A domain-level verdict
// is derived deterministically from the per-metric classes:
//
//   PHYSICAL_REGRESSION   ≥1 regressed metric, none improved
//   PHYSICAL_IMPROVEMENT  ≥1 improved metric, none regressed
//   PHYSICAL_MIXED        regressed AND improved metrics coexist
//   PHYSICAL_UNCHANGED    comparable metrics present, none changed
//   NO_PHYSICAL_EVIDENCE  no comparable physical metrics

import { compareMetric, METRIC_CLASS } from "../comparison/compareMetrics.js";
import { physicalMetricValue } from "./physicalMetrics.js";

export { METRIC_CLASS };

/** Classify one physical metric between two runs (direction-aware). */
export function classifyPhysicalMetric(key, baselineRun, candidateRun) {
  return compareMetric(key, physicalMetricValue(baselineRun, key), physicalMetricValue(candidateRun, key));
}

export const PHYSICAL_VERDICT = {
  REGRESSION: "PHYSICAL_REGRESSION",
  IMPROVEMENT: "PHYSICAL_IMPROVEMENT",
  MIXED: "PHYSICAL_MIXED",
  UNCHANGED: "PHYSICAL_UNCHANGED",
  NO_EVIDENCE: "NO_PHYSICAL_EVIDENCE",
};

/**
 * Domain verdict over a list of physical metricChanges (comparePhysicalMetrics
 * output). Deterministic and evidence-only - never a score.
 * @returns {{ status, regressed: Array, improved: Array, unchanged: Array, unavailable: Array }}
 */
export function physicalVerdict(changes) {
  const regressed = [];
  const improved = [];
  const unchanged = [];
  const unavailable = [];
  for (const c of changes || []) {
    if (c.classification === METRIC_CLASS.REGRESSED) regressed.push(c);
    else if (c.classification === METRIC_CLASS.IMPROVED) improved.push(c);
    else if (c.classification === METRIC_CLASS.UNCHANGED) unchanged.push(c);
    else unavailable.push(c);
  }
  let status;
  if (regressed.length && improved.length) status = PHYSICAL_VERDICT.MIXED;
  else if (regressed.length) status = PHYSICAL_VERDICT.REGRESSION;
  else if (improved.length) status = PHYSICAL_VERDICT.IMPROVEMENT;
  else if (unchanged.length) status = PHYSICAL_VERDICT.UNCHANGED;
  else status = PHYSICAL_VERDICT.NO_EVIDENCE;
  return { status, regressed, improved, unchanged, unavailable };
}