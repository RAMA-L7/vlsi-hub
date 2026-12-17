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