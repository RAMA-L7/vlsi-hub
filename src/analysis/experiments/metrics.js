// Metric extraction, ranking and spread statistics for experiment groups
// (docs/experiments.md §4–§5). Pure and deterministic.
//
// Rules:
//   • Never fabricate a value - a missing/non-finite metric is absent, not 0.
//   • Ranking uses the direction table from the comparison engine
//     (metricDirections.js) as the single source of truth: higher-better
//     metrics rank descending, lower-better metrics rank ascending.
//   • Ties break by runId so output is stable across calls.

import { metricDirection } from "../comparison/metricDirections.js";

export function isDefinedNumber(v) {
  return typeof v === "number" && !Number.isNaN(v);
}

/**
 * Read a namespaced metric value from a run ("qor.wns" → run.metrics.qor.wns).
 * Returns undefined for missing/non-finite values - never 0.
 */
export function metricValue(run, key) {
  if (!run || typeof key !== "string") return undefined;
  const parts = key.split(".");
  let node = run.metrics;
  for (const part of parts) {
    if (!node || typeof node !== "object") return undefined;
    node = node[part];
  }
  return isDefinedNumber(node) ? node : undefined;
}

/**
 * Rank runs by one metric, best first. Runs without a defined value are
 * excluded. Returns [{ runId, value }], ties broken by runId.
 */
export function rankRuns(runs, key) {
  const entries = [];
  for (const run of runs) {
    const value = metricValue(run, key);
    if (value === undefined) continue;
    entries.push({ runId: String((run && run.id) ?? ""), value });
  }
  // Known directions use the direction table; unknown-direction metrics rank
  // numerically descending (larger value first) - documented, deterministic.
  const higherBetter = metricDirection(key).better !== "lower";
  entries.sort((a, b) => {
    if (a.value !== b.value) return higherBetter ? b.value - a.value : a.value - b.value;
    return String(a.runId).localeCompare(String(b.runId));
  });
  return entries;
}

/**
 * Spread/variance statistics for an array of values. Returns null when there
 * are no defined values.
 *
 * @returns {{ count, min, max, mean, stdev, range } | null}
 *   stdev is the sample standard deviation (n-1); 0 for a single value.
 */
export function spreadStats(values) {
  const vs = (values || []).filter(isDefinedNumber);
  if (!vs.length) return null;
  const count = vs.length;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const v of vs) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  const mean = sum / count;
  let variance = 0;
  for (const v of vs) variance += (v - mean) ** 2;
  const stdev = count > 1 ? Math.sqrt(variance / (count - 1)) : 0;
  return { count, min, max, mean, stdev, range: max - min };
}

/** Spread statistics of one metric across runs, or null when no values. */
export function spreadForRuns(runs, key) {
  const stats = spreadStats(runs.map((r) => metricValue(r, key)));
  return stats ? { metric: key, ...stats } : null;
}

/**
 * Best run across an ordered list of metric keys: the first key that any run
 * carries wins (primary-metric semantics). Returns
 * { runId, metric, value } or null when no run has any requested metric.
 */
export function bestRunFor(runs, keys) {
  for (const key of keys) {
    const ranked = rankRuns(runs, key);
    if (!ranked.length) continue;
    return { runId: ranked[0].runId, metric: key, value: ranked[0].value };
  }
  return null;
}

/**
 * The primary metric for a run set: the first requested key that at least one
 * run defines. Used to pick the headline metric without magic.
 */
export function primaryMetricOf(runs, keys) {
  for (const key of keys) {
    if (runs.some((r) => metricValue(r, key) !== undefined)) return key;
  }
  return null;
}
