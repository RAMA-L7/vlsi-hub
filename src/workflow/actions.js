// Workflow constants - run-level gate status and audit actions
// (docs/workflow-automation.md §3, §5). Pure ESM, no storage/UI deps.

/**
 * Run-level engineering gate status. Deliberately distinct from the run's
 * execution status (Run.status). The two are ALWAYS independent:
 *
 *   execution FAILED  + gate NOT_EVALUATED  → EDA crashed before gates completed
 *   execution COMPLETED + gate FAIL         → EDA finished, QoR target missed
 *   execution COMPLETED + gate PASS         → EDA finished, all gates met
 */
export const RUN_GATE_STATUS = {
  PASS: "PASS",
  PASS_WITH_WARNINGS: "PASS_WITH_WARNINGS",
  FAIL: "FAIL",
  INCOMPLETE: "INCOMPLETE",
  NOT_EVALUATED: "NOT_EVALUATED",
};

export const RUN_GATE_STATUSES = Object.values(RUN_GATE_STATUS);

/** Every audit action VLSI Hub can record. Append-only (see audit.js). */
export const WORKFLOW_ACTION = {
  RUN_GATE_EVALUATED: "RUN_GATE_EVALUATED",
  BASELINE_PROMOTION_REQUESTED: "BASELINE_PROMOTION_REQUESTED",
  BASELINE_PROMOTED: "BASELINE_PROMOTED",
  BASELINE_PROMOTION_BLOCKED: "BASELINE_PROMOTION_BLOCKED",
  BASELINE_OVERRIDE: "BASELINE_OVERRIDE",
  RUN_MARKED_COMPLETE: "RUN_MARKED_COMPLETE",
  RUN_MARKED_FAILED: "RUN_MARKED_FAILED",
  RUN_MARKED_ABORTED: "RUN_MARKED_ABORTED",
};

/**
 * Map a gate-engine verdict (evaluateGate → report.status) to the run-level
 * gate status. The engine already issues PASS / PASS_WITH_WARNINGS / FAIL /
 * INCOMPLETE / NOT_EVALUATED; anything unknown collapses to NOT_EVALUATED
 * rather than guessing.
 */
export function gateStatusOf(verdict) {
  return RUN_GATE_STATUSES.includes(verdict) ? verdict : RUN_GATE_STATUS.NOT_EVALUATED;
}