// Issue helpers for the correlation engine. Operates on a RunComparison's
// issueChanges (NEW/FIXED/PERSISTENT by stableKey) and on normalized runs for
// severity totals. Observations only - never a verdict about causation.

import { ISSUE_CLASS } from "../comparison/compareIssues.js";

export function newIssuesBySeverity(comp, severity) {
  const fresh = (comp && comp.issueChanges && comp.issueChanges.new) || [];
  return fresh.filter((i) => i.severity === severity);
}

export function fixedIssuesBySeverity(comp, severity) {
  const fixed = (comp && comp.issueChanges && comp.issueChanges.fixed) || [];
  return fixed.filter((i) => i.severity === severity);
}

/** Occurrence-weighted severity totals for a normalized run. */
export function severityTotals(run) {
  const totals = { error: 0, warning: 0, info: 0, note: 0 };
  for (const i of (run && run.issues) || []) {
    const sev = i && i.severity;
    if (totals[sev] !== undefined) {
      totals[sev] += typeof i.occurrences === "number" ? i.occurrences : 1;
    } else {
      totals.other = (totals.other || 0) + (typeof i.occurrences === "number" ? i.occurrences : 1);
    }
  }
  return totals;
}

/** Deterministic cap: sort by stableKey/code/message, keep the first n. */
export function capIssues(issues, n) {
  const key = (i) => String(i.stableKey || i.code || i.message || "");
  return [...issues].sort((a, b) => key(a).localeCompare(key(b))).slice(0, n);
}

export { ISSUE_CLASS };