// Artifact tracker (docs/live-ingestion.md §4) - pure ESM.
//
// Tracks per-file observation state for a live run. Change detection is
// ZERO-I/O: size + lastModified are compared against the previous snapshot,
// and only files that actually changed are read, hashed, parsed, persisted.
// Append-vs-rewrite classification is NOT done here (it requires reading the
// bytes) - the parser classifies it and the tracker records the result.

import { CHANGE_KIND } from "./incrementalParser.js";

export const CHANGE = {
  NEW: "new",
  UPDATED: "updated",
  DELETED: "deleted",
  UNCHANGED: "unchanged",
};

/** @param {() => number} [nowMs]  injectable clock for deterministic tests */
export function createArtifactTracker(nowMs = Date.now) {
  const state = new Map();

  function touch(entry) {
    entry.lastChangedAt = nowMs();
  }

  return {
    has: (key) => state.has(key),

    get(key) {
      return state.get(key);
    },

    entries() {
      return [...state.values()];
    },

    get size() {
      return state.size;
    },

    /**
     * Diff a source snapshot against observed state.
     * @param {Array<{key:string, name:string, size:number, lastModified:number}>} snapshot
     * @returns {Array<{key, name, kind, prev, next}>}
     */
    diff(snapshot) {
      const result = [];
      const seen = new Set();
      for (const ent of snapshot) {
        seen.add(ent.key);
        const prev = state.get(ent.key);
        if (!prev) {
          result.push({ key: ent.key, name: ent.name, kind: CHANGE.NEW, prev: null, next: ent });
        } else if (prev.size === ent.size && prev.lastModified === ent.lastModified) {
          result.push({ key: ent.key, name: ent.name, kind: CHANGE.UNCHANGED, prev, next: ent });
        } else {
          result.push({ key: ent.key, name: ent.name, kind: CHANGE.UPDATED, prev, next: ent });
        }
      }
      for (const [key, prev] of state) {
        if (!seen.has(key)) {
          result.push({ key, name: prev.name, kind: CHANGE.DELETED, prev, next: null });
        }
      }
      return result;
    },

    /** Record a newly discovered artifact (type locked here). */
    add({ key, name, type, size, lastModified }) {
      const entry = {
        key,
        name,
        type: type || "unknown",
        size,
        lastModified,
        sha256: null,
        lastParsedOffset: 0,
        lastParsedByteOffset: 0,
        isGzip: false,
        tailBytes: null,
        incState: null,
        change: CHANGE_KIND.NEW,
        firstSeenAt: nowMs(),
        lastChangedAt: nowMs(),
      };
      state.set(key, entry);
      return entry;
    },

    /** Update observed metadata after a successful read/parse. */
    update({
      key,
      size,
      lastModified,
      sha256,
      lastParsedOffset,
      lastParsedByteOffset,
      isGzip,
      tailBytes,
      incState,
      change,
      text,
    }) {
      const entry = state.get(key);
      if (!entry) return null;
      if (size !== undefined) entry.size = size;
      if (lastModified !== undefined) entry.lastModified = lastModified;
      if (sha256 !== undefined) entry.sha256 = sha256;
      if (lastParsedOffset !== undefined) entry.lastParsedOffset = lastParsedOffset;
      if (lastParsedByteOffset !== undefined) entry.lastParsedByteOffset = lastParsedByteOffset;
      if (isGzip !== undefined) entry.isGzip = isGzip;
      if (tailBytes !== undefined) entry.tailBytes = tailBytes;
      if (incState !== undefined) entry.incState = incState;
      if (change !== undefined) entry.change = change;
      if (text !== undefined) entry.text = text;
      touch(entry);
      return entry;
    },

    remove(key) {
      state.delete(key);
    },
  };
}
