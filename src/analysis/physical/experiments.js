// Experiment tradeoffs (docs/physical-design-intelligence.md §8).
//
// A deterministic tradeoff view over experiment runs using EXPLICIT objective
// keys (from the persistent experiment's objective) - never a hidden score.
// For each run: per-objective classification vs the baseline and a plain
// "TRADEOFF" summary line the engineer reads, not a verdict.

import { compareMetric, METRIC_CLASS } from "../comparison/compareMetrics.js";
import { metricValue } from "../experiments/metrics.js";

/**
 * Objective → ordered metric keys for ranking (primary first, then secondary).
 * Constraints are separate (must-hold conditions) and never ranked.
 * @returns {{ rankKeys: Array, constraintKeys: Array }}
 */
export function objectiveKeys(objective) {
  const rankKeys = [];
  const constraintKeys = [];
  if (objective && objective.primary) rankKeys.push(String(objective.primary));
  for (const k of Array.isArray(objective && objective.secondary) ? objective.secondary : []) rankKeys.push(String(k));
  for (const k of Array.isArray(objective && objective.constraints) ? objective.constraints : []) constraintKeys.push(String(k));
  return { rankKeys, constraintKeys };
}

/**
 * Build the tradeoff table for one experiment.
 * @param {object} input { runs, baselineRun, objective }
 *   runs:      full normalized Runs (membership order irrelevant - sorted here)
 *   baselineRun: the experiment baseline (null → per-metric values only,
 *                classifications are NOT_AVAILABLE)
 * @returns {{ objectiveKeys: {rankKeys, constraintKeys}, runs: Array }}
 *   per run: { runId, metrics: [{ key, label, value, baselineValue, classification }],
 *              summary: "WNS better · congestion worse" (no verdict) }
 *   Runs are ordered chronologically (startedAt ?? createdAt, tiebreak id).
 */
export function experimentTradeoffs({ runs, baselineRun, objective }) {
  const { rankKeys, constraintKeys } = objectiveKeys(objective);
  const allKeys = [...rankKeys, ...constraintKeys];
  const sorted = [...(runs || [])].sort((a, b) => {
    const aTime = (a && (a.startedAt || a.createdAt)) || "";
    const bTime = (b && (b.startedAt || b.createdAt)) || "";
    if (aTime !== bTime) return aTime < bTime ? -1 : 1;
    return String((a && a.id) ?? "").localeCompare(String((b && b.id) ?? ""));
  });

  const rows = [];
  for (const run of sorted) {
    const metrics = [];
    const summary = [];
    for (const key of allKeys) {
      const value = metricValue(run, key);
      const baselineValue = metricValue(baselineRun, key);
      const comp = compareMetric(key, baselineValue, value);
      metrics.push({
        key,
        label: comp.label,
        value,
        baselineValue,
        classification: comp.classification,
      });
      if (comp.classification === METRIC_CLASS.IMPROVED) summary.push(`${comp.label} better`);
      else if (comp.classification === METRIC_CLASS.REGRESSED) summary.push(`${comp.label} worse`);
      else if (comp.classification === METRIC_CLASS.UNCHANGED) summary.push(`${comp.label} unchanged`);
    }
    rows.push({
      runId: String((run && run.id) ?? ""),
      metrics,
      summary,
      tradeoff: summary.length > 0,
    });
  }

  return { objectiveKeys: { rankKeys, constraintKeys }, runs: rows };
}