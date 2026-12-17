// Regression history - lightweight per-transition representation.
// Given an ordered list of runs, derive the baseline->candidate transitions
// that occurred. No database, no persistence; the representation is just the
// array of (baseline, candidate, comparison) triples so a future IndexedDB or
// server layer can store it unchanged.

import { compareRuns } from "./compareRuns.js";
import { normalizeRun } from "./normalizeRun.js";

/**
 * @param {Array} runs  chronologically ordered runs (newest last)
 * @param {object} [opts]  forwarded to compareRuns
 * @returns {Array} transitions:
 *   [{ baseline: run, candidate: run, comparison, from: name, to: name }]
 */
export function buildHistory(runs, opts = {}) {
  const list = (runs || []).map((r) => normalizeRun(r));
  const transitions = [];
  for (let i = 1; i < list.length; i++) {
    const baseline = list[i - 1];
    const candidate = list[i];
    const comparison = compareRuns(baseline, candidate, opts);
    transitions.push({
      baseline,
      candidate,
      comparison,
      from: baseline ? baseline.id || baseline.filename || String(i - 1) : String(i - 1),
      to: candidate ? candidate.id || candidate.filename || String(i) : String(i),
    });
  }
  return transitions;
}

export function lastTransition(runs, opts = {}) {
  const t = buildHistory(runs, opts);
  return t.length ? t[t.length - 1] : null;
}