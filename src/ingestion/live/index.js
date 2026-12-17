// Live Run Ingestion - public surface (docs/live-ingestion.md).
// Pure engine + source implementations + thin reuses of the unchanged
// comparison/correlation engines. No React, no browser API at module scope.

export * from "./artifactTracker.js";
export * from "./incrementalParser.js";
export * from "./liveRun.js";
export * from "./session.js";
export * from "./decompress.js";
export { createFixtureSource } from "./fixtureSource.js";
export {
  createBrowserSource,
  isDirectoryPickerSupported,
  getDirectoryPickerSupport,
  pickWatchedDirectory,
  FS_ACCESS_FALLBACK_MESSAGE,
} from "./browserSource.js";

import { compareRuns } from "../../analysis/comparison/index.js";
import { correlateRuns } from "../../analysis/correlation/index.js";

/**
 * Live comparison - reuse of the unchanged comparison engine against the
 * session's current Run. Never persisted; recomputed on each UI refresh.
 */
export function liveCompare(baselineRun, currentRun) {
  return compareRuns(baselineRun, currentRun);
}

/**
 * Live correlation - reuse of the unchanged correlation engine. Fires only on
 * evidence present in both runs, so a missing timing report can never produce a
 * false correlation; correlation honestly appears when the report arrives.
 */
export function liveCorrelate(baselineRun, currentRun) {
  return correlateRuns(baselineRun, currentRun);
}
