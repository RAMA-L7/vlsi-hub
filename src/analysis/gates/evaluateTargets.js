// Target gate evaluation (docs/regression-gates.md §13). Pure ESM.

import { metricValue, resolveMetricSource, applyWaiversToGateResults, GATE_TYPE, GATE_STATUS } from "./gateResults.js";
import { normalizeTargets, applyOperator } from "./gateRules.js";

/**
 * Evaluate QoR targets against a run's metrics.
 *
 * @param {object} input { run, targets, waivers?, now? }
 * @returns {{ results: Array, errors: Array }}
 */
export function evaluateTargets({ run, targets, waivers = [], now }) {
  const { entries, errors } = normalizeTargets(targets);
  const metrics = (run && run.metrics) || {};
  const rawResults = entries.map((t) => {
    const actual = metricValue(metrics, t.metric);
    const source = resolveMetricSource(run, t.metric);
    if (actual === undefined) {
      return {
        id: `target:${t.metric}`,
        type: GATE_TYPE.TARGET,
        metric: t.metric,
        operator: t.operator,
        expected: t.value,
        actual: undefined,
        status: GATE_STATUS.NOT_EVALUATED,
        blocking: t.blocking,
        severity: t.blocking ? "blocking" : "warning",
        reason: `metric "${t.metric}" not observed in this run`,
        explanation: `Cannot evaluate ${t.metric} against target ${t.operator} ${t.value} - metric not observed.`,
        source,
      };
    }
    const ok = applyOperator(actual, t.operator, t.value);
    return {
      id: `target:${t.metric}`,
      type: GATE_TYPE.TARGET,
      metric: t.metric,
      operator: t.operator,
      expected: t.value,
      actual,
      status: ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL,
      blocking: t.blocking,
      severity: t.blocking ? "blocking" : "warning",
      explanation: `${t.metric} = ${actual}, target ${t.operator} ${t.value} → ${ok ? "met" : "violated"}`,
      source,
    };
  });
  const results = applyWaiversToGateResults(rawResults, { waivers, run, now });
  return { results, errors };
}