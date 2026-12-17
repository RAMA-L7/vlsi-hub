// Baseline promotion policy (docs/workflow-automation.md §6, §7).
// Pure ESM - the single source of truth for "can this run be the baseline?"
//
// Eligibility is computed from the run's EXECUTION status + run-level gate
// status. Eligible is NOT the same as promoted: promotion is always an explicit
// action (see promoteBaseline) unless autoPromotePassedRuns is explicitly on.

export const DEFAULT_POLICY = {
  // The ONLY allowed automatic promotion: a PASS run may be promoted without a
  // click when the operator explicitly enables it. Default: off - promotion is
  // always a deliberate, confirmed action.
  autoPromotePassedRuns: false,
  // PASS_WITH_WARNINGS counts as eligible only when explicitly allowed.
  allowPassWithWarnings: false,
  // INCOMPLETE / NOT_EVALUATED gate status never promotes (conservative).
  blockIncomplete: true,
  // A FAILed gate blocks promotion (conservative).
  blockFailedGates: true,
  // Overriding a blocked promotion always requires a non-empty reason.
  requireOverrideReason: true,
};

export function normalizePolicy(policy) {
  // Stored configs may carry `policy: null` (older persisted records); treat
  // null/undefined/non-objects as "no policy supplied" - never crash on them.
  const src = policy && typeof policy === "object" ? policy : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_POLICY)) {
    const value = src[key];
    out[key] = typeof value === "boolean" ? value : DEFAULT_POLICY[key];
  }
  return out;
}

/**
 * Decide whether a run is eligible to become the baseline.
 *
 * @param {object} input
 *   executionStatus: Run.status ("discovered"|"running"|"completed"|"failed"|"aborted")
 *   gateStatus:      run-level gate status (RUN_GATE_STATUS value)
 *   policy:          partial policy (normalized against DEFAULT_POLICY)
 * @returns {{
 *   eligible: boolean,        // may be promoted via the safe action
 *   blocked: boolean,         // not eligible under the current policy
 *   promotionAllowed: boolean,// the safe "Set as baseline" action is available
 *   overrideRequired: boolean,// promotion would need an explicit override+reason
 *   reasons: string[],        // human-readable explanation (non-empty)
 * }}
 */
export function baselineEligibility({ executionStatus, gateStatus, policy }) {
  const p = normalizePolicy(policy);
  const reasons = [];
  const exec = String(executionStatus || "");
  let eligible = false;
  let blocked = false;

  if (exec === "running" || exec === "discovered") {
    reasons.push("Run is still active - a live run can never be promoted to baseline.");
    blocked = true;
  } else if (exec === "failed" || exec === "aborted") {
    reasons.push(`Execution is ${exec.toUpperCase()} - gates never reached a final evaluation.`);
    blocked = true;
  } else if (exec !== "completed") {
    reasons.push("Run is not complete.");
    blocked = true;
  } else {
    switch (gateStatus) {
      case "PASS":
        eligible = true;
        reasons.push("All gates passed - eligible for baseline.");
        break;
      case "PASS_WITH_WARNINGS":
        if (p.allowPassWithWarnings) {
          eligible = true;
          reasons.push("Gates passed with warnings (allowPassWithWarnings is enabled).");
        } else {
          reasons.push("Gates passed with warnings - policy blocks promotion of warned runs.");
          blocked = true;
        }
        break;
      case "FAIL":
        if (!p.blockFailedGates) {
          eligible = true;
          reasons.push("Blocking gate(s) failed, but blockFailedGates is disabled - promotion permitted.");
        } else {
          reasons.push("Blocking gate(s) failed - baseline promotion is blocked.");
          blocked = true;
        }
        break;
      case "INCOMPLETE":
      case "NOT_EVALUATED":
        if (!p.blockIncomplete) {
          eligible = true;
          reasons.push("Gate evaluation is incomplete, but blockIncomplete is disabled - promotion permitted.");
        } else {
          reasons.push(`Gate status ${gateStatus} - cannot promote an unevaluated run.`);
          blocked = true;
        }
        break;
      default:
        reasons.push("No gate status recorded.");
        blocked = true;
        break;
    }
  }

  // An override only exists for a completed run with a gate decision. A live
  // run cannot be promoted at all, even "anyway".
  const overrideRequired = !eligible && exec === "completed";

  return {
    eligible,
    blocked,
    promotionAllowed: eligible,
    overrideRequired,
    reasons,
  };
}