// Stable identifier generation for stored entities. Uses crypto.randomUUID
// when available (browser + Node 19+), with a deterministic-ish fallback that
// never collides within a session. IDs are NOT array indexes, timestamps alone,
// or transient UI ids - they are persisted stable identifiers.

let _fallbackCounter = 0;

function randomSuffix() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID().replace(/-/g, "");
  }
  _fallbackCounter += 1;
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 10);
  return `${t}${r}${_fallbackCounter.toString(36)}`;
}

/**
 * @param {string} prefix  e.g. "proj" | "design" | "block" | "run" | "art"
 * @returns {string} e.g. "proj_9f2c1a..."
 */
export function newId(prefix) {
  return `${prefix}_${randomSuffix()}`;
}

/** Readable run id derived from a monotonic sequence (e.g. RUN_042). */
export function formatRunId(seq) {
  return `RUN_${String(seq).padStart(3, "0")}`;
}

/**
 * Globally unique storage id for a run. The sequence restarts per project, so
 * the project id is part of the key: two projects can both own a RUN_001
 * without ever addressing the same stored run (docs/persistence.md §7).
 */
export function formatRunStorageId(projectId, seq) {
  return `${projectId}::${formatRunId(seq)}`;
}

/**
 * Split a stored run id into its project scope and human-readable display id.
 * Legacy ids (no "::") are treated as display ids with no project scope.
 */
export function parseRunStorageId(id) {
  const raw = String(id ?? "");
  const idx = raw.indexOf("::");
  if (idx < 0) return { projectId: null, displayId: raw };
  return { projectId: raw.slice(0, idx), displayId: raw.slice(idx + 2) };
}