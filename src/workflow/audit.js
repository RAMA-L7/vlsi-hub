// Append-only workflow audit log (docs/workflow-automation.md §5, §9).
// Persists into the dedicated `workflowEvents` IndexedDB store (schema v2).
//
// Append-only by construction: this module exposes NO update/delete primitives,
// and every record keeps its timestamp + immutable action. The store uses an
// auto-increment id so insertion order is the audit order.

import { withStore, storePut, storeGetAll, storeGetAllIndex } from "../storage/db.js";
import { StorageError, ERROR_CODES } from "../storage/errors.js";

function now() {
  return new Date().toISOString();
}

export function normalizeActor(actor, fallback = "local-user") {
  if (actor == null) return fallback;
  if (typeof actor === "string") {
    const s = actor.trim();
    return s || fallback;
  }
  if (typeof actor === "object" && !Array.isArray(actor)) {
    const out = {};
    if (actor.id != null && String(actor.id).trim()) out.id = String(actor.id).trim();
    if (actor.name != null && String(actor.name).trim()) out.name = String(actor.name).trim();
    if (actor.role != null && String(actor.role).trim()) out.role = String(actor.role).trim();
    return Object.keys(out).length ? out : fallback;
  }
  return fallback;
}

/**
 * Append one audit event. Never mutates an existing event.
 *
 * @param {object} input
 *   blockId, stage, runId     refs for scoping (any may be omitted)
 *   action                    WORKFLOW_ACTION value
 *   previousState             serializable object/value that changed FROM
 *   newState                  serializable object/value that changed TO
 *   reason                    non-empty string for overrides / decisions
 *   actor                     safest available local identifier ("workspace",
 *                             "live-session", "auto-policy", ...)
 *   gateSummary               compact gate evidence { status, summary, failures }
 *   baselineRunId             relevant baseline run id
 *   at                        injected ISO timestamp (tests)
 * @returns {Promise<object>} the stored event (id assigned by the store)
 */
export async function appendAuditEvent({
  blockId,
  stage,
  runId,
  action,
  previousState,
  newState,
  reason,
  actor,
  gateSummary,
  baselineRunId,
  at,
}) {
  if (!action) {
    throw new StorageError(ERROR_CODES.VALIDATION, "audit event requires an action", { operation: "appendAuditEvent" });
  }
  const event = {
    blockId: blockId || undefined,
    stage: stage || undefined,
    runId: runId || undefined,
    action,
    timestamp: at || now(),
    previousState: previousState == null ? undefined : previousState,
    newState: newState == null ? undefined : newState,
    reason: reason && String(reason).trim() ? String(reason).trim() : undefined,
    actor: normalizeActor(actor),
    gateSummary: gateSummary || undefined,
    baselineRunId: baselineRunId || undefined,
  };
  await withStore("workflowEvents", "readwrite", (s) => storePut(s, event));
  return event;
}

/**
 * List audit events, oldest first, newest last. Filters are optional and are
 * applied in IndexedDB where indexed (runId / blockId), otherwise in memory.
 * @param {object} opts { runId?, blockId?, action?, limit? } - limit is newest N.
 */
export async function listAuditEvents({ runId, blockId, action, limit = 200 } = {}) {
  const events = await withStore("workflowEvents", "readonly", (s) => {
    if (runId) return storeGetAllIndex(s, "runId", runId);
    if (blockId) return storeGetAllIndex(s, "blockId", blockId);
    return storeGetAll(s);
  });
  const filtered = action ? events.filter((e) => e.action === action) : events;
  filtered.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return filtered.slice(-Math.max(1, Number(limit) || 200));
}

/** Count of recorded events (tests / diagnostics). */
export async function countAuditEvents(opts) {
  return (await listAuditEvents({ ...opts, limit: Number.MAX_SAFE_INTEGER })).length;
}