// Investigation ranking - turns emitted correlations into a deterministic,
// explainable, prioritized investigation list. Every hint carries the evidence
// that supports it and (where the run has artifacts) the source artifact.

import { strengthRank } from "./correlationRules.js";

/**
 * @param {Array} correlations  correlations from runRules, in deterministic order
 * @returns {{
 *   correlations: Array,  // same correlations, now with investigationHints[] attached
 *   investigation: Array  // ranked hints: { id, priority, title, reason, evidence,
 *                         //   sourceArtifact, correlationId, correlationType, strength }
 * }}
 */
export function buildInvestigation(correlations) {
  const flat = [];
  for (const corr of correlations) {
    const hints = Array.isArray(corr.hints) ? corr.hints : [];
    for (let i = 0; i < hints.length; i++) {
      flat.push({ ...hints[i], correlationId: corr.id, correlationType: corr.type, strength: corr.strength, _idx: i });
    }
  }

  flat.sort((a, b) => {
    const sw = strengthRank(a.strength) - strengthRank(b.strength);
    if (sw !== 0) return sw;
    const t = String(a.correlationType).localeCompare(String(b.correlationType));
    if (t !== 0) return t;
    return a._idx - b._idx;
  });

  const investigation = flat.map((h, i) => {
    const { _idx, ...rest } = h;
    return { id: `inv-${String(i + 1).padStart(2, "0")}`, priority: i + 1, ...rest };
  });

  const withHints = correlations.map((corr) => {
    const { hints, ...rest } = corr;
    return { ...rest, investigationHints: investigation.filter((h) => h.correlationId === corr.id) };
  });

  return { correlations: withHints, investigation };
}