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
    // Legacy waivers persisted before `kind` existed have no kind; they still
    // match by target (metric/code/check) instead of being silently ignored.
    if (kindSet.size && w.kind && !kindSet.has(w.kind)) continue;
    // Older waiver files only carry `metric` (or code/check/gateId) and no
    // normalized `target`; treat each as a target alias.
    const aliases = [w.target, w.metric, w.code, w.check, w.stableKey, w.gateId]
      .filter((t) => t != null && String(t).trim() !== "")
      .map((t) => String(t).trim());
    if (!aliases.length) continue;
    if (aliases.some((t) => targetList.includes(t))) return w;
    if (w.kind === "path") {
      const upper = new Set(aliases.map((t) => t.toUpperCase()));
      if (targetList.some((t) => upper.has(t.toUpperCase()))) return w;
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
