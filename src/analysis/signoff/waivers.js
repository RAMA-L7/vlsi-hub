// Pure waiver evaluation and scope-matching helpers.
// No IndexedDB, no React, no AI.

export const WAIVER_KINDS = ["issue", "check", "path", "metric"];
export const WAIVER_STATUSES = ["active", "revoked", "expired"];

export function parseTimestampMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Return true iff a waiver is active at `now`.
 * Revoked, expired, or past-expiresAt waivers return false.
 */
export function isWaiverActive(waiver, now = Date.now()) {
  if (!waiver || typeof waiver !== "object") return false;
  if (waiver.status !== undefined) {
    if (waiver.status !== "active") return false;
  } else if (!waiver.kind || !waiver.target) {
    return false;
  }
  if (waiver.expiresAt != null && waiver.expiresAt !== "") {
    const expMs = parseTimestampMs(waiver.expiresAt);
    const nowMs = parseTimestampMs(now);
    if (expMs === null) return false;
    if (nowMs !== null && expMs <= nowMs) return false;
  }
  return true;
}

/**
 * Check whether a waiver's project/block/stage scope applies to a run.
 * Unset scope dimensions act as wildcards.
 */
export function waiverMatchesScope(waiver, run) {
  if (!waiver || typeof waiver !== "object") return false;
  if (waiver.projectId) {
    if (!run || run.projectId !== waiver.projectId) return false;
  }
  if (waiver.blockId) {
    if (!run || run.blockId !== waiver.blockId) return false;
  }
  if (waiver.stage) {
    if (!run || run.stage !== waiver.stage) return false;
  }
  return true;
}

/**
 * Filter a list of waivers to those active at `now` and matching `run` scope.
 */
export function matchWaiversForRun({ waivers = [], run, now = Date.now() } = {}) {
  const list = Array.isArray(waivers) ? waivers : [];
  return list.filter((w) => isWaiverActive(w, now) && waiverMatchesScope(w, run));
}

/**
 * Find the first active waiver matching any (kind, target) pair.
 */
export function findMatchingWaiver({ waivers = [], run = null, kinds = [], targets = [], now = Date.now() } = {}) {
  const active = run ? matchWaiversForRun({ waivers, run, now }) : (Array.isArray(waivers) ? waivers.filter((w) => isWaiverActive(w, now)) : []);
  const kindSet = new Set(kinds);
  const targetList = (Array.isArray(targets) ? targets : [targets])
    .filter((t) => t != null && String(t).trim() !== "")
    .map((t) => String(t).trim());
  if (!targetList.length) return null;

  for (const w of active) {
    if (kindSet.size && !kindSet.has(w.kind)) continue;
    const wt = String(w.target || "").trim();
    if (!wt) continue;
    if (targetList.includes(wt)) return w;
    if (w.kind === "path") {
      const wtUpper = wt.toUpperCase();
      if (targetList.some((t) => t.toUpperCase() === wtUpper)) return w;
    }
  }
  return null;
}

/**
 * Build a deterministic scopeKey for IndexedDB indexing and deduplication.
 */
export function waiverScopeKey({ projectId, blockId, stage, kind, target } = {}) {
  return [
    projectId || "*",
    blockId || "*",
    stage || "*",
    kind || "*",
    String(target || "").trim(),
  ].join(":");
}
