// Versioned database migrations (docs/persistence.md §9).
// Each version bumps schema.js DB_VERSION and adds a case here. Existing
// version code is never mutated - new versions extend, never rewrite.

import { SCHEMA } from "./schema.js";

/**
 * Build every object store + index defined by the current schema.
 * Runs inside an IDBVersionChangeRequest onupgradeneeded.
 * @param {IDBDatabase} db
 */
export function applySchema(db, tx = null) {
  for (const [name, def] of Object.entries(SCHEMA)) {
    let store = null;
    if (!db.objectStoreNames.contains(name)) {
      store = db.createObjectStore(name, { keyPath: def.keyPath, autoIncrement: def.autoIncrement || false });
    } else if (tx) {
      store = tx.objectStore(name);
    }
    if (!store) continue;
    for (const idx of def.indexes) {
      if (!store.indexNames.contains(idx.name)) {
        store.createIndex(idx.name, idx.keyPath, idx.options || {});
      }
    }
  }
}

/**
 * Migrate a database from oldVersion to DB_VERSION.
 * @param {IDBDatabase} db
 * @param {number} oldVersion
 * @param {number} newVersion
 * @param {IDBTransaction|null} [tx]
 */
export function migrate(db, oldVersion, newVersion, tx = null) {
  // v0 -> v1: initial schema.
  if (oldVersion < 1 && newVersion >= 1) {
    applySchema(db, tx);
  }
  // v1 -> v2: append-only workflowEvents store (safe workflow automation).
  if (oldVersion < 2 && newVersion >= 2) {
    applySchema(db, tx);
  }
  // v2 -> v3: persistent experiments store (phase 10, experiment persistence).
  if (oldVersion < 3 && newVersion >= 3) {
    applySchema(db, tx);
  }
  // v3 -> v4: waivers store.
  if (oldVersion < 4 && newVersion >= 4) {
    applySchema(db, tx);
  }
}