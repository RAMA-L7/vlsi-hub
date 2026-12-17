// Experiments store (docs/experiments.md §6, docs/persistence.md §10).
//
// A persistent Experiment is a first-class entity that references Runs by id
// ONLY - runs remain the source of truth and no Run record is ever copied
// into an experiment. Analysis (analyzeExperiments) stays in the pure engine;
// storage owns persistence, membership, baseline and objective bookkeeping.
//
//   createExperiment({ projectId, name, ... })            → Experiment
//   loadExperimentRuns(id)   → { experiment, runs, missingRunIds }
//       runs are FULL runs (via loadRun); missing members are reported, never
//       fabricated. Out-of-order import is preserved as membership order.
//   status: DRAFT → ACTIVE → COMPLETED → ARCHIVED (simple, explicit).

import { withStore, storeGet, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { loadRun } from "./runs.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

export const EXPERIMENT_STATUSES = ["DRAFT", "ACTIVE", "COMPLETED", "ARCHIVED"];

// Fields an updateExperiment patch may touch (whitelist - no silent fields).
const MUTABLE = new Set([
  "name", "description", "stage", "status", "objective",
  "baselineRunId", "runIds", "configuration", "metadata",
]);

function now() {
  return new Date().toISOString();
}

function assertId(id) {
  if (!id) {
    throw new StorageError(ERROR_CODES.VALIDATION, "experiment id is required", { operation: "experiment" });
  }
}

/**
 * Objective shape: { primary?: string, secondary?: string[], constraints?: string[] }.
 * Keys are canonical metric keys ("qor.wns", "physical.congestionPct", ...).
 * Never a weighted score - objectives stay explicit so the engineer decides.
 */
export function sanitizeObjective(objective) {
  if (objective == null) return undefined;
  if (typeof objective !== "object" || Array.isArray(objective)) {
    throw new StorageError(ERROR_CODES.VALIDATION, "objective must be an object { primary?, secondary?, constraints? }", { operation: "experiment" });
  }
  const str = (v, field) => {
    if (v == null) return null;
    if (typeof v !== "string") {
      throw new StorageError(ERROR_CODES.VALIDATION, `objective.${field} must be a string metric key`, { operation: "experiment" });
    }
    const s = v.trim();
    return s || null;
  };
  const arr = (v, field) => {
    if (v == null) return undefined;
    if (!Array.isArray(v)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `objective.${field} must be an array of metric keys`, { operation: "experiment" });
    }
    const seen = new Set();
    const out = [];
    for (const item of v) {
      const s = str(item, field);
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    }
    return out;
  };
  const out = {};
  const primary = str(objective.primary, "primary");
  if (primary) out.primary = primary;
  const secondary = arr(objective.secondary, "secondary");
  if (secondary !== undefined) out.secondary = secondary;
  const constraints = arr(objective.constraints, "constraints");
  if (constraints !== undefined) out.constraints = constraints;
  return Object.keys(out).length ? out : undefined;
}

/** Membership list: deduplicated, insertion order preserved, no blanks. */
export function sanitizeRunIds(runIds) {
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(runIds) ? runIds : []) {
    const s = String(id).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * Create a DRAFT experiment. Only projectId + name are required; everything
 * else (hierarchy refs, stage, objective, membership, baseline) can be filled
 * in later via the update/membership entry points.
 */
export async function createExperiment({ projectId, name, designId, blockId, stage, description, objective, runIds, configuration, metadata }) {
  if (!projectId) {
    throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "createExperiment" });
  }
  const cleanName = String(name == null ? "" : name).trim();
  if (!cleanName) {
    throw new StorageError(ERROR_CODES.VALIDATION, "experiment name is required", { operation: "createExperiment" });
  }
  const record = {
    id: newId("exp"),
    projectId,
    name: cleanName,
    designId,
    blockId,
    stage,
    description: description != null ? String(description).trim() || undefined : undefined,
    status: "DRAFT",
    objective: sanitizeObjective(objective),
    baselineRunId: null,
    runIds: sanitizeRunIds(runIds),
    configuration: configuration != null ? configuration : undefined,
    metadata: metadata != null ? metadata : undefined,
    createdAt: now(),
    updatedAt: now(),
  };
  await withStore("experiments", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getExperiment(id) {
  assertId(id);
  const record = await withStore("experiments", "readonly", (s) => storeGet(s, id));
  if (!record) {
    throw new StorageError(ERROR_CODES.NOT_FOUND, `Experiment not found: ${id}`, { operation: "getExperiment" });
  }
  return record;
}

/**
 * Whitelisted patch update. Invariants enforced here so every caller inherits
 * them:
 *   • status ∈ EXPERIMENT_STATUSES
 *   • objective passes sanitizeObjective
 *   • runIds are deduplicated in insertion order
 *   • baselineRunId must reference a member run (auto-cleared otherwise)
 */
export async function updateExperiment(id, patch) {
  const record = await getExperiment(id);
  const next = { ...record };
  for (const [key, value] of Object.entries(patch || {})) {
    if (!MUTABLE.has(key)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `Unknown experiment field: ${key}`, { operation: "updateExperiment" });
    }
    if (key === "status") {
      if (!EXPERIMENT_STATUSES.includes(value)) {
        throw new StorageError(ERROR_CODES.VALIDATION, `Unknown experiment status: ${value}`, { operation: "updateExperiment" });
      }
      next.status = value;
    } else if (key === "objective") {
      next.objective = sanitizeObjective(value);
    } else if (key === "runIds") {
      next.runIds = sanitizeRunIds(value);
    } else if (key === "name") {
      const clean = String(value == null ? "" : value).trim();
      if (!clean) {
        throw new StorageError(ERROR_CODES.VALIDATION, "experiment name is required", { operation: "updateExperiment" });
      }
      next.name = clean;
    } else if (key === "baselineRunId") {
      next.baselineRunId = value ? String(value) : null;
    } else {
      next[key] = value;
    }
  }
  // Baseline invariant: the baseline must be a member run.
  if (next.baselineRunId != null && !next.runIds.includes(next.baselineRunId)) {
    next.baselineRunId = null;
  }
  next.updatedAt = now();
  await withStore("experiments", "readwrite", (s) => storePut(s, next));
  return next;
}

// ── Membership + baseline + objective entry points ───────────────────────────

/** Add runs to an experiment (duplicates ignored, insertion order kept). */
export async function addExperimentRuns(id, runIds) {
  const record = await getExperiment(id);
  return updateExperiment(id, { runIds: [...record.runIds, ...sanitizeRunIds(runIds)] });
}

/** Remove a run from an experiment; clears the baseline if it was the baseline. */
export async function removeExperimentRun(id, runId) {
  const record = await getExperiment(id);
  return updateExperiment(id, { runIds: record.runIds.filter((r) => r !== String(runId)) });
}

/** Pin the baseline run (must be a member). Pass null to clear. */
export async function setExperimentBaseline(id, runId) {
  return updateExperiment(id, { baselineRunId: runId || null });
}

/** Store the explicit objective ({ primary?, secondary?, constraints? }). */
export async function setExperimentObjective(id, objective) {
  return updateExperiment(id, { objective });
}

export async function setExperimentStatus(id, status) {
  return updateExperiment(id, { status });
}

// ── Listing + deletion ───────────────────────────────────────────────────────

export async function listExperimentsByProject(projectId) {
  return withStore("experiments", "readonly", (s) => storeGetAllIndex(s, "projectId", projectId));
}

export async function listExperimentsByDesign(designId) {
  return withStore("experiments", "readonly", (s) => storeGetAllIndex(s, "designId", designId));
}

export async function listExperimentsByBlock(blockId) {
  return withStore("experiments", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
}

export async function listExperimentsByStage(stage) {
  return withStore("experiments", "readonly", (s) => storeGetAllIndex(s, "stage", stage));
}

export async function deleteExperiment(id) {
  assertId(id);
  await withStore("experiments", "readwrite", (s) => storeDelete(s, id));
}

/**
 * Load an experiment with its FULL member runs (the analysis pipeline:
 * IndexedDB → Experiment → run refs → loadRun → analyzeExperiments).
 * Missing members are reported in missingRunIds and skipped - never
 * fabricated. Runs keep their stored order (insertion order).
 */
export async function loadExperimentRuns(id) {
  const experiment = await getExperiment(id);
  const runs = [];
  const missingRunIds = [];
  for (const runId of experiment.runIds || []) {
    const run = await loadRun(runId).catch(() => null);
    if (run) runs.push(run);
    else missingRunIds.push(runId);
  }
  return { experiment, runs, missingRunIds };
}