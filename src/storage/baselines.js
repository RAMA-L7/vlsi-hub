// Baselines store (docs/run-model.md §11, docs/workflow-automation.md §8).
// A baseline pins the reference run for a block+stage. id = `${blockId}:${stage}`.
// The record keeps a full promotion history (never deletes a previous baseline):
// RUN_041 → RUN_042 → RUN_044 is preserved as an ordered history list.

import { withStore, storeGet, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { StorageError, ERROR_CODES } from "./errors.js";

function now() {
  return new Date().toISOString();
}

export function baselineId(blockId, stage) {
  return `${blockId}:${stage}`;
}

/**
 * Set or update the baseline run for a block+stage. Promotion metadata (who /
 * why / gate status) is appended to `history`; the previous baseline runId is
 * preserved in the new entry, never overwritten silently.
 *
 * @param {object} input
 *   { blockId, stage, runId, note?, reason?, actor?, gateStatus?,
 *     promotionType? ("promotion" | "override") }
 */
export async function setBaseline({ blockId, stage, runId, note, reason, actor, gateStatus, promotionType }) {
  if (!blockId || !stage || !runId) {
    throw new StorageError(ERROR_CODES.VALIDATION, "blockId, stage and runId are required", { operation: "setBaseline" });
  }
  const existing = await getBaseline(blockId, stage);
  const history = Array.isArray(existing && existing.history) ? existing.history : [];
  const record = {
    id: baselineId(blockId, stage),
    blockId,
    stage,
    runId,
    note: note != null ? String(note) : undefined,
    updatedAt: now(),
    history: [
      ...history,
      {
        runId,
        promotedAt: now(),
        previousRunId: existing ? existing.runId : null,
        promotionType: promotionType === "override" ? "override" : "promotion",
        gateStatus: gateStatus || undefined,
        actor: actor || undefined,
        reason: reason != null && String(reason).trim() ? String(reason).trim() : undefined,
      },
    ],
  };
  await withStore("baselines", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getBaseline(blockId, stage) {
  const record = await withStore("baselines", "readonly", (s) => storeGet(s, baselineId(blockId, stage)));
  return record || null;
}

export async function listBaselinesByBlock(blockId) {
  return withStore("baselines", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
}

export async function clearBaseline(blockId, stage) {
  return withStore("baselines", "readwrite", (s) => storeDelete(s, baselineId(blockId, stage)));
}

/** The baseline run id for a block+stage (or null). */
export async function baselineRunId(blockId, stage) {
  const b = await getBaseline(blockId, stage);
  return b ? b.runId : null;
}