// Deterministic run-level regression classification. Everything is derived
// from comparison evidence (metric deltas + timing path slack deltas). There is
// NO arbitrary health score or mystery percentage - classification is an enum.

export const RUN_CLASS = {
  IMPROVED: "IMPROVED",
  REGRESSED: "REGRESSED",
  MIXED: "MIXED",
  UNCHANGED: "UNCHANGED",
  INSUFFICIENT_DATA: "INSUFFICIENT_DATA",
};

// A signal is a directionally-classified change (metric or persistent path).
//   1  → that side got better
//  -1  → that side got worse
//   0  → unchanged (not a signal)
export function classifySignals(signals) {
  const improved = signals.filter((s) => s > 0).length;
  const regressed = signals.filter((s) => s < 0).length;
  const unchanged = signals.filter((s) => s === 0).length;
  const total = improved + regressed + unchanged;

  if (total === 0) return RUN_CLASS.INSUFFICIENT_DATA;
  if (improved === 0 && regressed === 0) return RUN_CLASS.UNCHANGED;
  if (improved > 0 && regressed > 0) return RUN_CLASS.MIXED;
  return improved > 0 ? RUN_CLASS.IMPROVED : RUN_CLASS.REGRESSED;
}

/**
 * Classify a whole run comparison.
 * @param {object} comp  result of compareRuns (metricChanges + timingPathChanges)
 * @returns {string} one of RUN_CLASS
 */
export function classifyRegression(comp) {
  if (!comp) return RUN_CLASS.INSUFFICIENT_DATA;

  const signals = [];
  for (const m of comp.metricChanges || []) {
    if (m.classification === "IMPROVED") signals.push(1);
    else if (m.classification === "REGRESSED") signals.push(-1);
    else if (m.classification === "UNCHANGED") signals.push(0);
  }
  for (const p of (comp.timingPathChanges && comp.timingPathChanges.persistent) || []) {
    if (p.slackClass === "IMPROVED") signals.push(1);
    else if (p.slackClass === "REGRESSED") signals.push(-1);
    else if (p.slackClass === "UNCHANGED") signals.push(0);
  }

  const cls = classifySignals(signals);

  // Signals were all "no data" (e.g. two empty runs) - fall back to issue-level
  // evidence so an identical/empty pair is not called a regression.
  if (cls === RUN_CLASS.INSUFFICIENT_DATA) {
    const issues = comp.issueChanges || { counts: { new: 0, fixed: 0 } };
    if ((issues.counts.new || 0) + (issues.counts.fixed || 0) === 0) {
      return RUN_CLASS.INSUFFICIENT_DATA;
    }
    return RUN_CLASS.MIXED;
  }
  return cls;
}