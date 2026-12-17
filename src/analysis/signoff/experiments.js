// Signoff readiness across experiment runs (docs/signoff-readiness.md §24).
// Pure ESM. Readiness is reported CATEGORICALLY per run - never ranked as a
// numeric score and never converted into a single "percent ready".

import { evaluateReadiness } from "./readiness.js";

/**
 * @param {object} experiment  persistent experiment (runIds, id, name)
 * @param {object[]} runs      normalized Runs (only members are used)
 * @param {object} config      signoff config
 * @returns {object} { experimentId, experimentName, runs: [{runId, readiness}] }
 */
export function readinessByExperiment(experiment = {}, runs = [], config) {
  const members = Array.isArray(experiment.runIds)
    ? new Set(experiment.runIds.map(String))
    : new Set();
  const rows = [];
  for (const run of runs) {
    if (!run || !members.has(String(run.id))) continue;
    const report = evaluateReadiness({ run, config });
    rows.push({
      runId: String(run.id),
      readiness: report.classification,
      blockers: report.blockers.length,
    });
  }
  return {
    experimentId: experiment.id || null,
    experimentName: experiment.name || null,
    runs: rows,
  };
}
