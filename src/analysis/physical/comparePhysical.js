// Physical comparison layer (docs/physical-design-intelligence.md §3).
//
// Built ON the comparison engine - compareMetrics() does the per-metric work
// (direction table, NOT_AVAILABLE semantics, raw deltas). This layer:
//   • filters to the physical.* namespace,
//   • annotates stage relevance,
//   • makes the absolute-vs-relative distinction explicit:
//       deltaPp      - absolute delta in percentage points (percentage metrics)
//       delta        - absolute delta in the metric's own unit (e.g. µm)
//       relativePct  - delta relative to the baseline, as a percentage
//   • provides single-metric analyses (congestion / wirelength / DRC).
//
// Discipline: a missing DRC report is NOT_AVAILABLE, never 0.

import { compareMetrics, compareMetric, METRIC_CLASS } from "../comparison/compareMetrics.js";
import {
  PHYSICAL_METRIC_KEYS,
  PERCENTAGE_METRICS,
  relevantForStage,
  physicalUnit,
  physicalMetricValue,
} from "./physicalMetrics.js";

const round = (x, digits = 4) => (typeof x === "number" && !Number.isNaN(x) ? Math.round(x * 10 ** digits) / 10 ** digits : undefined);

/**
 * Compare the physical metrics of two runs.
 * @param {object} baselineRun
 * @param {object} candidateRun
 * @param {object} [opts] { stage? } - annotates each change with `relevant`.
 * @returns {Array} physical metricChanges (compareMetrics output + annotations)
 */
export function comparePhysicalMetrics(baselineRun, candidateRun, { stage } = {}) {
  const all = compareMetrics(baselineRun && baselineRun.metrics, candidateRun && candidateRun.metrics);
  return all
    .filter((m) => PHYSICAL_METRIC_KEYS.includes(m.metric))
    .map((m) => ({
      ...m,
      unit: physicalUnit(m.metric),
      deltaPp: PERCENTAGE_METRICS.has(m.metric) && m.delta !== undefined ? round(m.delta) : undefined,
      relativePct: m.relativeDelta !== undefined ? round(m.relativeDelta * 100) : undefined,
      stage: stage || undefined,
      relevant: stage ? relevantForStage(m.metric, stage) : true,
    }));
}

/**
 * Single physical metric analysis between two runs. `available` is false when
 * either side lacks the metric - never treated as 0. `deltaPp` exists only
 * for percentage metrics; `relativePct` exists only when baseline ≠ 0.
 */
export function physicalMetricAnalysis(baselineRun, candidateRun, key) {
  const baselineValue = physicalMetricValue(baselineRun, key);
  const candidateValue = physicalMetricValue(candidateRun, key);
  const change = compareMetric(key, baselineValue, candidateValue);
  return {
    key,
    label: change.label,
    unit: physicalUnit(key),
    baselineValue: change.baselineValue,
    candidateValue: change.candidateValue,
    delta: change.delta,
    deltaPp: PERCENTAGE_METRICS.has(key) && change.delta !== undefined ? round(change.delta) : undefined,
    relativePct: change.relativeDelta !== undefined ? round(change.relativeDelta * 100) : undefined,
    classification: change.classification,
    available: change.classification !== METRIC_CLASS.NOT_AVAILABLE,
  };
}

/**
 * Congestion analysis. Returns the absolute delta in percentage points
 * (deltaPp) and the relative change (relativePct) as separate fields - a
 * "6.6 percentage-point rise" is not silently called "6.6%". When either run
 * lacks congestion, `available` is false and classification is NOT_AVAILABLE.
 */
export function congestionAnalysis(baselineRun, candidateRun) {
  const a = physicalMetricAnalysis(baselineRun, candidateRun, "physical.congestionPct");
  if (!a) return { key: "physical.congestionPct", available: false, classification: METRIC_CLASS.NOT_AVAILABLE };
  return { ...a, verdict: a.classification === METRIC_CLASS.REGRESSED ? "CONGESTION_REGRESSION" : a.classification === METRIC_CLASS.IMPROVED ? "CONGESTION_IMPROVEMENT" : "CONGESTION_STABLE" };
}

/**
 * Wirelength analysis. Absolute delta (µm) and relative change are separate;
 * no causal claim about routing/timing is made here.
 */
export function wireLengthAnalysis(baselineRun, candidateRun) {
  const a = physicalMetricAnalysis(baselineRun, candidateRun, "physical.wireLength");
  if (!a) return { key: "physical.wireLength", available: false, classification: METRIC_CLASS.NOT_AVAILABLE };
  return { ...a, verdict: a.classification === METRIC_CLASS.REGRESSED ? "WIRELENGTH_REGRESSION" : a.classification === METRIC_CLASS.IMPROVED ? "WIRELENGTH_IMPROVEMENT" : "WIRELENGTH_STABLE" };
}

/**
 * DRC analysis. Count-based classification: 0→0 is UNCHANGED, 0→12 is
 * REGRESSED, 12→0 is IMPROVED. A missing DRC metric on either side is
 * NOT_AVAILABLE - never reported as 0.
 */
export function drcAnalysis(baselineRun, candidateRun) {
  const a = physicalMetricAnalysis(baselineRun, candidateRun, "physical.drcViolations");
  if (!a) return { key: "physical.drcViolations", available: false, classification: METRIC_CLASS.NOT_AVAILABLE };
  return { ...a, verdict: a.classification === METRIC_CLASS.REGRESSED ? "DRC_REGRESSION" : a.classification === METRIC_CLASS.IMPROVED ? "DRC_IMPROVEMENT" : "DRC_STABLE" };
}

/**
 * Which physical metric regressed most? Ranked by relativePct (fallback:
 * absolute delta magnitude when baseline is 0/undefined), ties broken by key.
 * Returns null when nothing regressed.
 */
export function mostRegressedPhysicalMetric(changes) {
  const regressed = (changes || []).filter((c) => c.classification === METRIC_CLASS.REGRESSED);
  if (!regressed.length) return null;
  const magnitude = (c) =>
    c.relativePct !== undefined ? Math.abs(c.relativePct) : c.delta !== undefined ? Math.abs(c.delta) : -Infinity;
  return [...regressed].sort((a, b) => {
    const d = magnitude(b) - magnitude(a);
    if (d !== 0) return d;
    return String(a.metric).localeCompare(String(b.metric));
  })[0];
}