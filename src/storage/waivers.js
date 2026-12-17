// Waivers store (schema v4). Persists explicit engineering waivers for gates,
// signoff checks, EDA issues, and timing paths with full owner/reason/expiry
// attribution. Pure matching helpers live in analysis/signoff/waivers.js.

import { withStore, storeGet, storeGetAll, storeGetAllIndex, storePut } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";
import {
  WAIVER_KINDS,
  WAIVER_STATUSES,
  isWaiverActive,
  matchWaiversForRun,
  parseTimestampMs,
  waiverScopeKey,
} from "../analysis/signoff/waivers.js";

export { WAIVER_KINDS, WAIVER_STATUSES, isWaiverActive, matchWaiversForRun };

function nowIso() {
  return new Date().toISOString();
}

function cleanStr(v) {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s || undefined;
}

function normalizeActor(actor, fallback = "local-user") {
  if (!actor) return fallback;
  if (typeof actor === "object") {
    const out = {};
    if (cleanStr(actor.id)) out.id = cleanStr(actor.id);
    if (cleanStr(actor.name)) out.name = cleanStr(actor.name);
    if (cleanStr(actor.role)) out.role = cleanStr(actor.role);
    return Object.keys(out).length ? out : fallback;
  }
  return cleanStr(actor) || fallback;
}

/**
 * Create and persist an active waiver.
 *
 * @param {object} input
 *   { projectId?, blockId?, stage?, kind, target, reason, owner?, expiresAt?, createdBy? }
 * @returns {Promise<object>}
 */
export async function createWaiver({
  projectId,
  blockId,
  stage,
  kind,
  target,
  reason,
  owner,
  expiresAt,
  createdBy,
} = {}) {
  if (!WAIVER_KINDS.includes(kind)) {
    throw new StorageError(
      ERROR_CODES.VALIDATION,
      `waiver kind must be one of ${WAIVER_KINDS.join(", ")}`,
      { operation: "createWaiver" }
    );
  }
  const cleanTarget = cleanStr(target);
  if (!cleanTarget) {
    throw new StorageError(ERROR_CODES.VALIDATION, "waiver target is required", { operation: "createWaiver" });
  }
  const cleanReason = cleanStr(reason);
  if (!cleanReason) {
    throw new StorageError(ERROR_CODES.VALIDATION, "waiver reason is required", { operation: "createWaiver" });
  }

  let normalizedExpiresAt;
  if (expiresAt != null && expiresAt !== "") {
    const ms = parseTimestampMs(expiresAt);
    if (ms === null) {
      throw new StorageError(ERROR_CODES.VALIDATION, "waiver expiresAt must be a valid date or timestamp", { operation: "createWaiver" });
    }
    normalizedExpiresAt = new Date(ms).toISOString();
  }

  const cleanOwner = cleanStr(owner) || (typeof createdBy === "string" ? cleanStr(createdBy) : (createdBy && cleanStr(createdBy.name || createdBy.id))) || "local-user";
  const ts = nowIso();
  const record = {
    id: newId("waiv"),
    projectId: cleanStr(projectId),
    blockId: cleanStr(blockId),
    stage: cleanStr(stage),
    kind,
    target: cleanTarget,
    scopeKey: waiverScopeKey({ projectId: cleanStr(projectId), blockId: cleanStr(blockId), stage: cleanStr(stage), kind, target: cleanTarget }),
    reason: cleanReason,
    owner: cleanOwner,
    status: "active",
    expiresAt: normalizedExpiresAt,
    createdBy: normalizeActor(createdBy, cleanOwner),
    createdAt: ts,
    updatedAt: ts,
  };

  await withStore("waivers", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getWaiver(id) {
  if (!id) {
    throw new StorageError(ERROR_CODES.VALIDATION, "waiver id is required", { operation: "getWaiver" });
  }
  const rec = await withStore("waivers", "readonly", (s) => storeGet(s, id));
  return rec || null;
}

/**
 * List waivers matching optional filters.
 * By default returns only active (non-revoked, non-expired) waivers.
 */
export async function listWaivers({
  projectId,
  blockId,
  stage,
  kind,
  status,
  includeInactive = false,
  now = Date.now(),
} = {}) {
  const rows = await withStore("waivers", "readonly", (s) => {
    if (blockId) return storeGetAllIndex(s, "blockId", blockId);
    if (projectId) return storeGetAllIndex(s, "projectId", projectId);
    if (stage) return storeGetAllIndex(s, "stage", stage);
    if (status) return storeGetAllIndex(s, "status", status);
    return storeGetAll(s);
  });

  const filtered = rows.filter((w) => {
    if (projectId && w.projectId !== projectId) return false;
    if (blockId && w.blockId !== blockId) return false;
    if (stage && w.stage !== stage) return false;
    if (kind && w.kind !== kind) return false;
    if (status) {
      if (status === "expired") {
        const expMs = parseTimestampMs(w.expiresAt);
        const nowMs = parseTimestampMs(now) ?? Date.now();
        const isExpired = w.status === "expired" || (w.status === "active" && expMs !== null && expMs <= nowMs);
        if (!isExpired) return false;
      } else if (w.status !== status) {
        return false;
      }
    }
    if (!includeInactive && !isWaiverActive(w, now)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const cmp = String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    return cmp !== 0 ? cmp : String(a.id).localeCompare(String(b.id));
  });
  return filtered;
}

/**
 * Revoke an existing waiver.
 */
export async function revokeWaiver(id, { revokedBy, reason } = {}) {
  if (!id) {
    throw new StorageError(ERROR_CODES.VALIDATION, "waiver id is required", { operation: "revokeWaiver" });
  }
  const existing = await withStore("waivers", "readonly", (s) => storeGet(s, id));
  if (!existing) {
    throw new StorageError(ERROR_CODES.NOT_FOUND, `waiver not found: ${id}`, { operation: "revokeWaiver" });
  }
  const ts = nowIso();
  const updated = {
    ...existing,
    status: "revoked",
    revokedAt: ts,
    revokedBy: normalizeActor(revokedBy, "local-user"),
    revokeReason: cleanStr(reason),
    updatedAt: ts,
  };
  await withStore("waivers", "readwrite", (s) => storePut(s, updated));
  return updated;
}
