// IndexedDB schema for VLSI Hub (docs/run-model.md §10, docs/persistence.md).
// DB_VERSION is the schema version; each version's object stores + indexes are
// created in migrations.js. Do not edit existing stores here after a version
// ships - bump DB_VERSION and add a migration instead.

export const DB_NAME = "vlsi-hub";
// v2: adds the append-only `workflowEvents` store (safe workflow automation).
// v3: adds the `experiments` store (persistent experiment entities, phase 10).
// v4: adds the `waivers` store (policy waivers for gates, signoff checks, issues, paths).
// v5: project-scoped globally unique run ids (displayId keeps the RUN_NNN label).
export const DB_VERSION = 5;

// Store name → { keyPath, autoIncrement, indexes: [{ name, keyPath, options }] }
export const SCHEMA = {
  projects: {
    keyPath: "id",
    indexes: [],
  },
  designs: {
    keyPath: "id",
    indexes: [{ name: "projectId", keyPath: "projectId" }],
  },
  blocks: {
    keyPath: "id",
    indexes: [{ name: "designId", keyPath: "designId" }],
  },
  flows: {
    keyPath: "id",
    indexes: [{ name: "blockId", keyPath: "blockId" }],
  },
  runs: {
    keyPath: "id",
    indexes: [
      { name: "projectId", keyPath: "projectId" },
      { name: "designId", keyPath: "designId" },
      { name: "blockId", keyPath: "blockId" },
      { name: "stage", keyPath: "stage" },
      { name: "baselineRunId", keyPath: "baselineRunId" },
    ],
  },
  artifacts: {
    keyPath: "id",
    indexes: [
      { name: "runId", keyPath: "runId" },
      { name: "sha256", keyPath: "sha256" },
    ],
  },
  blobs: {
    keyPath: "sha256",
    indexes: [],
  },
  issues: {
    keyPath: "id",
    indexes: [
      { name: "runId", keyPath: "runId" },
      { name: "stableKey", keyPath: "stableKey" },
    ],
  },
  paths: {
    keyPath: "id",
    indexes: [
      { name: "runId", keyPath: "runId" },
      { name: "stableKey", keyPath: "stableKey" },
    ],
  },
  clockDomains: {
    keyPath: "id",
    indexes: [{ name: "runId", keyPath: "runId" }],
  },
  constraintResults: {
    keyPath: "runId",
    indexes: [],
  },
  baselines: {
    keyPath: "id", // `${blockId}:${stage}`
    indexes: [
      { name: "blockId", keyPath: "blockId" },
      { name: "runId", keyPath: "runId" },
    ],
  },
  qorTargets: {
    keyPath: "id", // `${blockId}:${stage}`
    indexes: [{ name: "blockId", keyPath: "blockId" }],
  },
  // Append-only workflow audit log (docs/workflow-automation.md §5, §9).
  // autoIncrement id ⇒ insertion order IS the audit order; no update/delete.
  workflowEvents: {
    keyPath: "id",
    autoIncrement: true,
    indexes: [
      { name: "runId", keyPath: "runId" },
      { name: "blockId", keyPath: "blockId" },
      { name: "action", keyPath: "action" },
    ],
  },
  // Persistent experiments (docs/experiments.md §6). The record references
  // Runs by id only - runs stay the source of truth.
  experiments: {
    keyPath: "id",
    indexes: [
      { name: "projectId", keyPath: "projectId" },
      { name: "designId", keyPath: "designId" },
      { name: "blockId", keyPath: "blockId" },
      { name: "stage", keyPath: "stage" },
      { name: "status", keyPath: "status" },
    ],
  },
  // Policy waivers for gates, signoff checks, issues, and timing paths (v4).
  waivers: {
    keyPath: "id",
    indexes: [
      { name: "projectId", keyPath: "projectId" },
      { name: "blockId", keyPath: "blockId" },
      { name: "stage", keyPath: "stage" },
      { name: "scopeKey", keyPath: "scopeKey" },
      { name: "status", keyPath: "status" },
    ],
  },
  meta: {
    keyPath: "key",
    indexes: [],
  },
};

export const STORES = Object.keys(SCHEMA);