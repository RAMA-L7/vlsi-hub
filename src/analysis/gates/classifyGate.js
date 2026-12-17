// Gate classification (docs/regression-gates.md §15). Pure ESM.

import { GATE_STATUS } from "./gateResults.js";

export const GATE_VERDICT = {
  PASS: "PASS",
  PASS_WITH_WARNINGS: "PASS_WITH_WARNINGS",
  FAIL: "FAIL",
  INCOMPLETE: "INCOMPLETE",
  NOT_EVALUATED: "NOT_EVALUATED",
};

/**
 * Overall verdict, decided strictly by precedence:
 *   1. no gates configured          → NOT_EVALUATED
 *   2. any blocking FAIL            → FAIL
 *   3. any NOT_EVALUATED            → INCOMPLETE (run still live) / NOT_EVALUATED (run complete)
 *   4. any non-blocking FAIL        → PASS_WITH_WARNINGS
 *   5. otherwise                    → PASS
 */
export function classifyGate({ results, runCompleteness }) {
  const blockingFailures = results.filter((r) => r.blocking && r.status === GATE_STATUS.FAIL);
  const warnings = results.filter((r) => !r.blocking && r.status === GATE_STATUS.FAIL);
  const waivedItems = results.filter((r) => r.status === GATE_STATUS.WAIVED || r.waived === true);
  const notEvaluated = results.filter((r) => r.status === GATE_STATUS.NOT_EVALUATED);

  if (!results.length) {
    return {
      verdict: GATE_VERDICT.NOT_EVALUATED,
      blockingFailures: [],
      warnings,
      waivedItems: [],
      notEvaluated,
      hasConfig: false,
      reason: "no targets or baseline rules configured",
    };
  }

  if (blockingFailures.length) {
    return {
      verdict: GATE_VERDICT.FAIL,
      blockingFailures,
      warnings,
      waivedItems,
      notEvaluated,
      hasConfig: true,
      reason: `${blockingFailures.length} blocking gate(s) failed`,
    };
  }

  if (notEvaluated.length) {
    const verdict = runCompleteness.complete ? GATE_VERDICT.NOT_EVALUATED : GATE_VERDICT.INCOMPLETE;
    return {
      verdict,
      blockingFailures,
      warnings,
      waivedItems,
      notEvaluated,
      hasConfig: true,
      reason: `${notEvaluated.length} gate(s) not evaluable${runCompleteness.complete ? "" : " - run still in progress"}`,
    };
  }

  if (warnings.length) {
    return {
      verdict: GATE_VERDICT.PASS_WITH_WARNINGS,
      blockingFailures,
      warnings,
      waivedItems,
      notEvaluated,
      hasConfig: true,
      reason: `${warnings.length} non-blocking gate(s) failed; all blocking gates met${waivedItems.length ? ` (${waivedItems.length} waived)` : ""}`,
    };
  }

  return {
    verdict: GATE_VERDICT.PASS,
    blockingFailures: [],
    warnings,
    waivedItems,
    notEvaluated,
    hasConfig: true,
    reason: waivedItems.length ? `all gates met (${waivedItems.length} waived)` : "all gates met",
  };
}