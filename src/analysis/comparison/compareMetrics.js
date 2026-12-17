// Per-metric comparison across two runs. Consumes the namespaced metrics
// model (docs/run-model.md §6): { qor: {…}, physical: {…}, timing: {…} }.
//
// Rules:
//   • Never fabricate a value - a metric missing/NaN on either side yields
//     NOT_AVAILABLE (never 0).
//   • Direction comes solely from metricDirections.js (single source of truth).
//   • Raw delta and significant-change are separate fields; classification uses
//     the direction + a small absolute epsilon only, not magic percentages.
//   • Deterministic ordering (sorted by metric key).

import { metricDirection } from "./metricDirections.js";

export const EPSILON = 1e-9;

export const METRIC_CLASS = {
  IMPROVED: "IMPROVED",
  REGRESSED: "REGRESSED",
  UNCHANGED: "UNCHANGED",
  NOT_AVAILABLE: "NOT_AVAILABLE",
};

// Flatten { qor:{wns} , physical:{…} } → [{ key:"qor.wns", value }]. Missing /
// non-finite values are dropped from flattening (reported via NOT_AVAILABLE on
// the union of keys instead).
export function flattenMetrics(metrics) {
  const out = [];
  if (!metrics || typeof metrics !== "object") return out;
  for (const ns of Object.keys(metrics).sort()) {
    const group = metrics[ns];
    if (!group || typeof group !== "object") continue;
    for (const name of Object.keys(group).sort()) {
      const value = group[name];
      if (typeof value !== "number" || Number.isNaN(value)) continue;
      out.push({ key: `${ns}.${name}`, value });
    }
  }
  return out;
}

function isDefinedNumber(v) {
  return typeof v === "number" && !Number.isNaN(v);
}

export function compareMetric(key, baselineValue, candidateValue) {
  const { better, label } = metricDirection(key);
  const basePresent = isDefinedNumber(baselineValue);
  const candPresent = isDefinedNumber(candidateValue);

  if (!basePresent || !candPresent) {
    return {
      metric: key,
      label,
      baselineValue: basePresent ? baselineValue : undefined,
      candidateValue: candPresent ? candidateValue : undefined,
      delta: undefined,
      relativeDelta: undefined,
      direction: better,
      classification: METRIC_CLASS.NOT_AVAILABLE,
      reason: basePresent ? "candidate metric missing" : candPresent ? "baseline metric missing" : "metric missing on both sides",
    };
  }

  const delta = candidateValue - baselineValue;
  const relativeDelta = baselineValue !== 0 ? delta / Math.abs(baselineValue) : undefined;

  let classification;
  if (Math.abs(delta) <= EPSILON) {
    classification = METRIC_CLASS.UNCHANGED;
  } else if (better === "higher") {
    classification = delta > 0 ? METRIC_CLASS.IMPROVED : METRIC_CLASS.REGRESSED;
  } else if (better === "lower") {
    classification = delta < 0 ? METRIC_CLASS.IMPROVED : METRIC_CLASS.REGRESSED;
  } else {
    // Direction not defined for this metric - report raw delta only, never a
    // directional judgment.
    classification = METRIC_CLASS.UNCHANGED;
  }

  return {
    metric: key,
    label,
    baselineValue,
    candidateValue,
    delta,
    relativeDelta,
    direction: better,
    classification,
  };
}

/**
 * Compare two runs' metrics.
 * @param {object} baselineMetrics  namespaced metrics of the baseline run
 * @param {object} candidateMetrics namespaced metrics of the candidate run
 * @returns {Array} metricChanges, sorted deterministically by metric key
 */
export function compareMetrics(baselineMetrics, candidateMetrics) {
  const base = flattenMetrics(baselineMetrics);
  const cand = flattenMetrics(candidateMetrics);
  const keys = new Set();
  for (const m of base) keys.add(m.key);
  for (const m of cand) keys.add(m.key);

  const baseMap = new Map(base.map((m) => [m.key, m.value]));
  const candMap = new Map(cand.map((m) => [m.key, m.value]));

  const result = [];
  for (const key of [...keys].sort()) {
    result.push(compareMetric(key, baseMap.get(key), candMap.get(key)));
  }
  return result;
}

export function partitionMetricChanges(changes) {
  const by = { IMPROVED: [], REGRESSED: [], UNCHANGED: [], NOT_AVAILABLE: [] };
  for (const c of changes) {
    if (by[c.classification]) by[c.classification].push(c);
  }
  return by;
}