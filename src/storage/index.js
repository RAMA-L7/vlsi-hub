// src/storage public API - single import surface for the UI layer.
// React components must ONLY use this module; no raw IndexedDB calls.

export * from "./errors.js";
export { setFactory, openDB, closeDB, deleteDB, clearAllStores, getDB, withStore, withStores } from "./db.js";
export { newId, formatRunId, formatRunStorageId, parseRunStorageId } from "./ids.js";
export { sha256Bytes, sha256Text, hashArtifactContent } from "./hash.js";

export {
  createProject, getProject, listProjects, updateProject, deleteProject, countProjects,
} from "./projects.js";
export {
  createDesign, getDesign, listDesignsByProject, updateDesign, deleteDesign,
} from "./designs.js";
export {
  createBlock, getBlock, listBlocksByDesign, getOrCreateTopBlock, updateBlock, deleteBlock,
} from "./blocks.js";
export {
  getFlowForBlock, ensureFlowStage, getFlow, listFlowsByBlock, updateFlow,
  setStageBaseline, clearStageBaseline,
} from "./flows.js";
export {
  persistRun, persistRuns, getRunRecord, loadRun, deleteRun,
  listRunsByProject, listRunsByDesign, listRunsByBlock, listRunsByBlockStage,
  orderRuns, nextRunSequence, runDisplayId, runDisplayName, baselineCandidates, updateRunStatus, updateRunGateStatus, updateRunTags, RUN_STATUSES,
} from "./runs.js";
export {
  persistArtifact, getArtifact, updateArtifactContent, listArtifactsByRun, loadArtifactBytes, deleteArtifact,
  pruneOrphanedBlobs, getStorageStats, enforceArtifactRetention,
} from "./artifacts.js";
export {
  setBaseline, getBaseline, listBaselinesByBlock, clearBaseline, baselineRunId,
} from "./baselines.js";
export {
  setTargets, getTargets, listTargetsByBlock, clearTargets,
  setGateConfig, getGateConfig, setBaselineRules,
} from "./targets.js";
export {
  createExperiment, getExperiment, updateExperiment,
  addExperimentRuns, removeExperimentRun,
  setExperimentBaseline, setExperimentObjective, setExperimentStatus,
  listExperimentsByProject, listExperimentsByDesign, listExperimentsByBlock,
  listExperimentsByStage, deleteExperiment, loadExperimentRuns,
  EXPERIMENT_STATUSES, sanitizeObjective, sanitizeRunIds,
} from "./experiments.js";
export {
  createWaiver, getWaiver, listWaivers, revokeWaiver,
  isWaiverActive, matchWaiversForRun, WAIVER_KINDS, WAIVER_STATUSES,
} from "./waivers.js";
export { ingestRun } from "./ingest.js";
export {
  seedDemoFixtures, ensureDemoSeeded, getOrCreateDemoDesign, findDesignByName,
  DEMO_PROJECT_NAME, DEMO_DESIGN_NAME,
} from "./seed.js";
export { DB_NAME, DB_VERSION, SCHEMA, STORES } from "./schema.js";
export { migrate } from "./migrations.js";