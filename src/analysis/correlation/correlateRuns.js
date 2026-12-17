// correlateRuns - the public entry point of the Evidence-Based Correlation &
// Investigation Engine (docs/correlation.md). Consumes two normalized Runs (or
// raw adapter shapes) plus the comparison engine's RunComparison, and answers:
//   WHAT CHANGED?        → the RunComparison
//   WHAT APPEARS RELATED? → correlations across timing/qor/physical/logs/issues
//   WHAT EVIDENCE SUPPORTS THAT? → per-correlation evidence with source artifacts
//   WHERE SHOULD THE ENGINEER INVESTIGATE? → ranked investigation hints
//
// Pure, deterministic, browser-compatible. No React, no IndexedDB, no AI.

import { compareRuns, normalizeRun } from "../comparison/index.js";
import { runRules } from "./correlationRules.js";
import { buildInvestigation } from "./investigation.js";

function artifactList(run) {
  return Array.isArray(run && run.artifacts) ? run.artifacts : [];
}

/**
 * @param {object} baseline  baseline Run or adapter output
 * @param {object} candidate candidate Run or adapter output
 * @param {object} [opts]    { comparison?: RunComparison } - reused if provided
 * @returns {{
 *   baseline, candidate, comparison, classification,
 *   correlations: Array, investigation: Array
 * }}
 */
export function correlateRuns(baseline, candidate, opts = {}) {
  const bNorm = normalizeRun(baseline);
  const cNorm = normalizeRun(candidate);
  const comparison = opts.comparison || compareRuns(baseline, candidate, opts);

  const ctx = {
    baseline: bNorm,
    candidate: cNorm,
    comp: comparison,
    runClass: comparison.classification,
    baselineArtifacts: artifactList(baseline),
    candidateArtifacts: artifactList(candidate),
  };

  const results = runRules(ctx);
  const correlations = results.map((c, i) => ({ ...c, id: `corr-${String(i + 1).padStart(2, "0")}` }));
  const { correlations: withHints, investigation } = buildInvestigation(correlations);

  return {
    baseline: comparison.baseline,
    candidate: comparison.candidate,
    comparison,
    classification: comparison.classification,
    correlations: withHints,
    investigation,
  };
}