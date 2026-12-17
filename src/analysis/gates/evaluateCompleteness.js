// Run completeness for gating (docs/regression-gates.md §9). Pure ESM.

export const TERMINAL_STATUSES = ["completed", "failed", "aborted"];

/**
 * A run is COMPLETE once it reaches a terminal status. A live run still
 * accumulating data is INCOMPLETE - a final PASS/FAIL must not be issued for
 * data that has not arrived yet.
 */
export function evaluateCompleteness(run) {
  const status = run && run.status;
  const complete = Boolean(status) && TERMINAL_STATUSES.includes(status);
  return { complete, status: complete ? "COMPLETE" : "INCOMPLETE" };
}