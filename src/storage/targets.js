// Gate configuration store (docs/run-model.md §12, docs/regression-gates.md §13).
// Persists QoR targets AND baseline rules for a block+stage in one record
// (flat metric→target maps, no new DB architecture). setTargets / getTargets
// remain backward compatible with the pre-gate API.

import { withStore, storeGet, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { StorageError, ERROR_CODES } from "./errors.js";

function now() {
  return new Date().toISOString();
}

function targetId(blockId, stage) {
  return `${blockId}:${stage}`;
}

function assertBlockStage(blockId, stage) {
  if (!blockId || !stage) {
    throw new StorageError(ERROR_CODES.VALIDATION, "blockId and stage are required", { operation: "gate config" });
  }
}

/**
 * Set or update the full gate configuration (targets + baseline rules) for a
 * block+stage. `policy` (optional) is the conservative workflow policy for the
 * same stage (docs/workflow-automation.md §6) - stored alongside the gates so
 * one record drives both the gate verdict and baseline eligibility.
 * @param {object} input { blockId, stage, targets, baselineRules?, policy? }
 */
export async function setGateConfig({ blockId, stage, targets, baselineRules, policy }) {
  assertBlockStage(blockId, stage);
  if (targets == null || typeof targets !== "object") {
    throw new StorageError(ERROR_CODES.VALIDATION, "targets must be an object", { operation: "setGateConfig" });
  }
  if (baselineRules != null && !Array.isArray(baselineRules)) {
    throw new StorageError(ERROR_CODES.VALIDATION, "baselineRules must be an array", { operation: "setGateConfig" });
  }
  if (policy != null && typeof policy !== "object") {
    throw new StorageError(ERROR_CODES.VALIDATION, "policy must be an object", { operation: "setGateConfig" });
  }
  const record = {
    id: targetId(blockId, stage),
    blockId,
    stage,
    targets,
    baselineRules: Array.isArray(baselineRules) ? baselineRules : [],
    policy: policy != null && typeof policy === "object" ? policy : undefined,
    updatedAt: now(),
  };
  await withStore("qorTargets", "readwrite", (s) => storePut(s, record));
  return record;
}

/**
 * Set targets only, preserving existing baseline rules (legacy entry point).
 * @param {object} input { blockId, stage, targets }
 */
export async function setTargets({ blockId, stage, targets }) {
  const existing = await getGateConfig(blockId, stage);
  return setGateConfig({
    blockId,
    stage,
    targets,
    baselineRules: existing ? existing.baselineRules || [] : [],
  });
}

/**
 * Set baseline rules only, preserving existing targets.
 * @param {object} input { blockId, stage, baselineRules }
 */
export async function setBaselineRules({ blockId, stage, baselineRules }) {
  const existing = await getGateConfig(blockId, stage);
  return setGateConfig({
    blockId,
    stage,
    targets: existing ? existing.targets || {} : {},
    baselineRules,
  });
}

export async function getGateConfig(blockId, stage) {
  const record = await withStore("qorTargets", "readonly", (s) => storeGet(s, targetId(blockId, stage)));
  return record || null;
}

export async function getTargets(blockId, stage) {
  return getGateConfig(blockId, stage);
}

export async function listTargetsByBlock(blockId) {
  return withStore("qorTargets", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
}

export async function clearTargets(blockId, stage) {
  return withStore("qorTargets", "readwrite", (s) => storeDelete(s, targetId(blockId, stage)));
}