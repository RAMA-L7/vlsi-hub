// Scenario streams (src/demo/streams.js) - turn any Demo Lab scenario into a
// deterministic realtime fixture stream for the Live Run page:
//   buildScenarioStream(scenario, { baseTime, stepMinutes, chunkCount })
//
// The log is split into append-only chunks (each step carries the FULL log so
// far, exactly like a real tool appending to its own log file), the timing
// report appears on the final steps, and every build gets a unique run id so
// repeated launches never collide in the DB.

let streamSeq = 0;

/**
 * @param {object} scenario  a Demo Lab scenario (src/demo/scenarios.js)
 * @param {object} [opts]
 *   baseTime:  ISO string or Date - stream timeline anchor (default: now)
 *   stepMinutes: gap between steps (default: 2)
 *   chunkCount:  number of log chunks (default: 4)
 * @returns {{ id, label, steps: [{ at, files }] }} fixture-stream shape
 *   consumed by createFixtureSource (src/ingestion/live/fixtureSource.js)
 */
export function buildScenarioStream(scenario, opts = {}) {
  const base = opts.baseTime ? new Date(opts.baseTime) : new Date();
  const stepMinutes = opts.stepMinutes || 2;
  const chunkCount = Math.max(2, opts.chunkCount || 4);

  const logLines = String(scenario.log || "").split("\n");
  const chunkSize = Math.ceil(logLines.length / chunkCount);
  const chunks = [];
  for (let i = 0; i < logLines.length; i += chunkSize) {
    chunks.push(logLines.slice(i, i + chunkSize));
  }
  // Logs shorter than chunkCount yield fewer steps - never empty.
  if (chunks.length === 0) chunks.push([]);

  const steps = [];
  for (let i = 0; i < chunks.length; i++) {
    const at = new Date(base.getTime() + i * stepMinutes * 60000).toISOString();
    const files = {
      [scenario.filename]: chunks.slice(0, i + 1).flat().join("\n"),
    };
    if (scenario.timingReport && i >= chunks.length - 2) {
      files["timing.rpt"] = scenario.timingReport;
    }
    steps.push({ at, files });
  }

  streamSeq += 1;
  return { id: `demo-${scenario.id}-${streamSeq}`, label: scenario.title, steps };
}

/** The exact content the last stream step exposes (full evidence set). */
export function scenarioFinalFiles(scenario) {
  const files = { [scenario.filename]: String(scenario.log || "") };
  if (scenario.timingReport) files["timing.rpt"] = scenario.timingReport;
  return files;
}