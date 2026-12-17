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

// ── v5: run identity migration ───────────────────────────────────────────────
// Old run ids were per-project sequences (RUN_001 in every project), so
// artifacts/issues/paths/clockDomains indexed by runId alone could mix data
// from different projects. v5 prefixes every stored run id with its project
// id and keeps the old value as displayId. References are remapped in the
// same upgrade transaction. Already-overwritten records cannot be recovered;
// this migration guarantees no FURTHER mixing.

function cursorEach(store, fn) {
  const req = store.openCursor();
  req.onsuccess = () => {
    const cur = req.result;
    if (!cur) return;
    fn(cur);
    cur.continue();
  };
}

function remapFields(store, map, fields) {
  cursorEach(store, (cur) => {
    const rec = cur.value;
    if (!rec || typeof rec !== "object") return;
    let changed = false;
    const next = { ...rec };
    for (const f of fields) {
      if (next[f] != null && map.has(String(next[f]))) {
        next[f] = map.get(String(next[f]));
        changed = true;
      }
    }
    if (changed) cur.update(next);
  });
}

function rekeyRunIdStore(store, map) {
  cursorEach(store, (cur) => {
    const rec = cur.value;
    if (!rec || typeof rec !== "object") return;
    const old = String(rec.runId ?? cur.primaryKey);
    if (!map.has(old)) return;
    cur.delete();
    store.put({ ...rec, runId: map.get(old) });
  });
}

function remapBaselines(store, map) {
  cursorEach(store, (cur) => {
    const rec = cur.value;
    if (!rec || typeof rec !== "object") return;
    let changed = false;
    const next = { ...rec };
    if (next.runId != null && map.has(String(next.runId))) {
      next.runId = map.get(String(next.runId));
      changed = true;
    }
    if (Array.isArray(next.history)) {
      next.history = next.history.map((h) => {
        if (!h || typeof h !== "object") return h;
        const entry = { ...h };
        if (entry.runId != null && map.has(String(entry.runId))) {
          entry.runId = map.get(String(entry.runId));
          changed = true;
        }
        if (entry.previousRunId != null && map.has(String(entry.previousRunId))) {
          entry.previousRunId = map.get(String(entry.previousRunId));
          changed = true;
        }
        return entry;
      });
    }
    if (changed) cur.update(next);
  });
}

function remapExperiments(store, map) {
  cursorEach(store, (cur) => {
    const rec = cur.value;
    if (!rec || typeof rec !== "object") return;
    let changed = false;
    const next = { ...rec };
    if (Array.isArray(next.runIds)) {
      const mapped = next.runIds.map((id) => (id != null && map.has(String(id)) ? map.get(String(id)) : id));
      if (mapped.some((id, i) => id !== next.runIds[i])) {
        next.runIds = mapped;
        changed = true;
      }
    }
    if (next.baselineRunId != null && map.has(String(next.baselineRunId))) {
      next.baselineRunId = map.get(String(next.baselineRunId));
      changed = true;
    }
    if (changed) cur.update(next);
  });
}

function migrateRunIdentity(db, tx) {
  if (!tx || !db.objectStoreNames.contains("runs")) return;
  const runsStore = tx.objectStore("runs");
  const req = runsStore.getAll();
  req.onsuccess = () => {
    const runs = req.result || [];
    const map = new Map();
    for (const run of runs) {
      if (!run || run.id == null) continue;
      const oldId = String(run.id);
      if (oldId.includes("::")) continue;
      const projectId = run.projectId ? String(run.projectId) : "project";
      map.set(oldId, `${projectId}::${oldId}`);
    }
    if (!map.size) return;

    for (const run of runs) {
      const oldId = String(run.id);
      if (!map.has(oldId)) continue;
      const next = { ...run, id: map.get(oldId), displayId: run.displayId || oldId };
      if (next.baselineRunId != null && map.has(String(next.baselineRunId))) {
        next.baselineRunId = map.get(String(next.baselineRunId));
      }
      if (next.parentRunId != null && map.has(String(next.parentRunId))) {
        next.parentRunId = map.get(String(next.parentRunId));
      }
      runsStore.delete(oldId);
      runsStore.put(next);
    }

    for (const name of ["artifacts", "issues", "paths", "clockDomains"]) {
      if (db.objectStoreNames.contains(name)) remapFields(tx.objectStore(name), map, ["runId"]);
    }
    if (db.objectStoreNames.contains("constraintResults")) {
      rekeyRunIdStore(tx.objectStore("constraintResults"), map);
    }
    if (db.objectStoreNames.contains("baselines")) remapBaselines(tx.objectStore("baselines"), map);
    if (db.objectStoreNames.contains("waivers")) remapFields(tx.objectStore("waivers"), map, ["runId"]);
    if (db.objectStoreNames.contains("experiments")) remapExperiments(tx.objectStore("experiments"), map);
    if (db.objectStoreNames.contains("workflowEvents")) remapFields(tx.objectStore("workflowEvents"), map, ["runId"]);
  };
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
  // v4 -> v5: project-scoped run ids; remap every run-scoped reference.
  if (oldVersion < 5 && newVersion >= 5) {
    applySchema(db, tx);
    migrateRunIdentity(db, tx);
  }
}
