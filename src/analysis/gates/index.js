// Engineering Gates engine - public surface (docs/regression-gates.md).
// Pure, deterministic, browser-compatible. No React, no IndexedDB, no AI.
//
//   evaluateGate({ run, baselineRun, config, now? }) → GateReport
//
// GateReport is machine-readable JSON; formatGateText(report) renders the
// human-readable form; scripts/gate-cli.mjs exposes both + CI exit codes.

export { GATE_STATUS, GATE_TYPE, metricValue, resolveMetricSource, formatNumber, formatDelta } from "./gateResults.js";
export { GATE_VERDICT, classifyGate } from "./classifyGate.js";
export { OPERATORS, GateConfigError, applyOperator, defaultOperator, normalizeTargets, normalizeBaselineRules } from "./gateRules.js";
export { evaluateCompleteness, TERMINAL_STATUSES } from "./evaluateCompleteness.js";
export { evaluateTargets } from "./evaluateTargets.js";
export { evaluateBaseline } from "./evaluateBaseline.js";
export { formatGateText } from "./reportText.js";
export { applyWaiversToGateReport } from "./waiverReport.js";
export {
  nextTargetRowId, toTargetRows, addTargetRow, updateTargetRow, removeTargetRow, rowsToTargets,
  toRuleRows, addRuleRow, updateRuleRow, removeRuleRow, rowsToBaselineRules,
} from "./targetRows.js";

import { evaluateTargets } from "./evaluateTargets.js";
import { evaluateBaseline } from "./evaluateBaseline.js";
import { evaluateCompleteness } from "./evaluateCompleteness.js";
import { classifyGate } from "./classifyGate.js";
import { correlateRuns } from "../correlation/index.js";

function resultSummary(results) {
  const summary = { total: results.length, passed: 0, failed: 0, waived: 0, warnings: 0, notEvaluated: 0, blockingFailures: 0 };
  for (const r of results) {
    if (r.status === "PASS") summary.passed += 1;
    else if (r.status === "WAIVED") summary.waived += 1;
    else if (r.status === "FAIL") {
      summary.failed += 1;
      if (r.blocking) summary.blockingFailures += 1;
      else summary.warnings += 1;
    } else {
      summary.notEvaluated += 1;
    }
  }
  return summary;
}

/**
 * Evidence from the correlation engine tied to the failed gate metrics.
 * Deterministic: correlation order is preserved; only correlations whose
 * evidence names a failed metric (or whose domain matches the failed metric's
 * namespace) are included.
 */
function relatedCorrelations(run, baselineRun, failedKeys) {
  if (!baselineRun || !failedKeys.size) return [];
  const failedNamespaces = new Set();
  for (const k of failedKeys) failedNamespaces.add(String(k).split(".")[0]);
  let out = [];
  try {
    const { correlations } = correlateRuns(baselineRun, run);
    out = correlations.filter((c) => {
      const evidenceHits = (c.evidence || []).some((e) => typeof e.metric === "string" && failedKeys.has(e.metric));
      const domainHits = (c.domains || []).some((d) => failedNamespaces.has(String(d)));
      return evidenceHits || domainHits;
    });
  } catch {
    // Correlation is best-effort evidence; never fail the gate because of it.
    out = [];
  }
  return out.map((c) => ({
    type: c.type || "correlation",
    strength: c.strength,
    label: c.label,
    explanation: c.explanation,
    evidence: Array.isArray(c.evidence) ? c.evidence.slice(0, 4) : [],
  }));
}

/**
 * Evaluate the engineering gates for a run.
 *
 * @param {object} input
 *   run:        normalized Run (metrics, metricSources, artifacts, status, stage)
 *   baselineRun: baseline Run for the same stage (optional)
 *   config:     { targets?: { metric: number|{operator,value,blocking} },
 *                baselineRules?: [{ metric, allowedRegression, blocking }] }
 *   waivers?:   optional list of Waiver records
 *   now?:       injected clock for deterministic timestamps
 * @returns {object} GateReport (machine-readable)
 */
export function evaluateGate({ run, baselineRun, config = {}, waivers = [], now }) {
  const startedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  const runWith = run || { metrics: {}, status: null, stage: null };

  const { results: targetResults, errors: targetErrors } = evaluateTargets({
    run: runWith,
    targets: config.targets || {},
    waivers,
    now,
  });
  const { results: baselineResults, errors: baselineErrors, comp } = evaluateBaseline({
    run: runWith,
    baselineRun: baselineRun || null,
    baselineRules: config.baselineRules || [],
    waivers,
    now,
  });

  const results = [...targetResults, ...baselineResults];
  const completeness = evaluateCompleteness(runWith);
  const classification = classifyGate({ results, runCompleteness: completeness });
  const summary = resultSummary(results);

  const failedKeys = new Set();
  for (const r of classification.blockingFailures) failedKeys.add(r.metric);
  for (const r of classification.warnings) failedKeys.add(r.metric);

  const errors = [...targetErrors, ...baselineErrors].map((e) => ({
    code: e.code,
    metric: e.metric,
    operator: e.operator,
    value: e.value,
    message: e.message,
  }));

  return {
    engine: "gate-engine",
    version: 1,
    runId: runWith.id || null,
    baselineRunId: baselineRun ? baselineRun.id || null : null,
    stage: runWith.stage || null,
    timestamp: new Date(now || Date.now()).toISOString(),
    status: classification.verdict,
    completeness: completeness.status,
    hasConfig: classification.hasConfig,
    reason: classification.reason,
    summary,
    blockingFailures: classification.blockingFailures,
    warnings: classification.warnings,
    waivedItems: classification.waivedItems,
    notEvaluated: classification.notEvaluated,
    targetResults,
    baselineResults,
    errors,
    correlations: relatedCorrelations(runWith, baselineRun || null, failedKeys),
    durationMs: Math.round((typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) - startedAt),
  };
}