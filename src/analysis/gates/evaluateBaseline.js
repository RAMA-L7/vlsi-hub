// Baseline regression gate evaluation (docs/regression-gates.md §14). Pure ESM.
//
// A regression is judged only with an explicit direction (metricDirections.js)
// and an explicit allowedRegression in the metric's absolute units - never a
// magic percentage. Missing data on either side → NOT_EVALUATED.

import { compareRuns } from "../comparison/index.js";
import { metricDirection } from "../comparison/metricDirections.js";
import { metricValue, resolveMetricSource, applyWaiversToGateResults, GATE_TYPE, GATE_STATUS, formatDelta } from "./gateResults.js";
import { normalizeBaselineRules } from "./gateRules.js";

/**
 * @param {object} input { run, baselineRun, baselineRules, waivers?, now? }
 * @returns {{ results: Array, errors: Array, comp: object|null }}
 */
export function evaluateBaseline({ run, baselineRun, baselineRules, waivers = [], now }) {
  const { entries, errors } = normalizeBaselineRules(baselineRules);

  if (!entries.length) return { results: [], errors, comp: null };

  if (!baselineRun) {
    const results = entries.map((rule) => ({
      id: `baseline:${rule.metric}`,
      type: GATE_TYPE.BASELINE,
      metric: rule.metric,
      baselineValue: undefined,
      actual: metricValue((run && run.metrics) || {}, rule.metric),
      status: GATE_STATUS.NOT_EVALUATED,
      blocking: rule.blocking,
      severity: rule.blocking ? "blocking" : "warning",
      reason: "no baseline run selected for this stage",
      explanation: `Cannot evaluate ${rule.metric} vs baseline - no baseline run for this stage.`,
      source: resolveMetricSource(run, rule.metric),
    }));
    return { results, errors, comp: null };
  }

  const comp = compareRuns(baselineRun, run);
  const rawResults = entries.map((rule) => {
    const { better } = metricDirection(rule.metric);
    const baseValue = metricValue(baselineRun.metrics, rule.metric);
    const current = metricValue((run && run.metrics) || {}, rule.metric);
    const source = resolveMetricSource(run, rule.metric);

    if (baseValue === undefined || current === undefined) {
      return {
        id: `baseline:${rule.metric}`,
        type: GATE_TYPE.BASELINE,
        metric: rule.metric,
        baselineValue: baseValue,
        actual: current,
        status: GATE_STATUS.NOT_EVALUATED,
        blocking: rule.blocking,
        severity: rule.blocking ? "blocking" : "warning",
        reason: baseValue === undefined ? "baseline metric missing" : "candidate metric missing",
        explanation: `Cannot evaluate ${rule.metric} vs baseline - metric ${baseValue === undefined ? "missing in baseline" : "missing in candidate run"}.`,
        source,
      };
    }

    const delta = Math.round((current - baseValue) * 1000) / 1000;
    const regressed = better === "higher" ? delta < 0 : delta > 0;
    const magnitude = Math.abs(delta);
    const ok = !regressed || magnitude <= rule.allowedRegression;
    const classification = regressed ? (ok ? "ALLOWED_REGRESSION" : "REGRESSED") : delta === 0 ? "UNCHANGED" : "IMPROVED";

    return {
      id: `baseline:${rule.metric}`,
      type: GATE_TYPE.BASELINE,
      metric: rule.metric,
      baselineValue: baseValue,
      actual: current,
      delta,
      allowedRegression: rule.allowedRegression,
      classification,
      status: ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL,
      blocking: rule.blocking,
      severity: rule.blocking ? "blocking" : "warning",
      explanation:
        ok && !regressed
          ? `${rule.metric} ${delta > 0 ? "improved" : "unchanged"} vs baseline (${formatDelta(delta)}, base ${baseValue})`
          : ok
            ? `${rule.metric} regressed ${formatDelta(delta)} vs baseline but within allowed regression ${rule.allowedRegression} (base ${baseValue})`
            : `${rule.metric} regressed ${formatDelta(delta)} vs baseline, exceeding allowed regression ${rule.allowedRegression} (base ${baseValue})`,
      source,
    };
  });
  const results = applyWaiversToGateResults(rawResults, { waivers, run, now });
  return { results, errors, comp };
}