// Core IndexedDB connection + transaction helpers. Every store module in
// src/storage/* builds on this. No IndexedDB calls live in React components.

import { DB_NAME, DB_VERSION } from "./schema.js";
import { migrate } from "./migrations.js";
import {
  StorageError,
  ERROR_CODES,
  asStorageError,
  requestToPromise,
  transactionToPromise,
} from "./errors.js";

// Injectable for tests (fake-indexeddb) and for future multi-DB scenarios.
// In the browser, `globalThis.indexedDB` is the platform IndexedDB.
function defaultFactory() {
  const idb = globalThis.indexedDB;
  if (!idb) {
    throw new StorageError(ERROR_CODES.UNSUPPORTED, "IndexedDB is not available in this browser", {
      operation: "openDB",
      recoverable: false,
    });
  }
  return idb;
}

let _factory = null;
let _dbPromise = null;

/** Set the IndexedDB factory (used by tests via fake-indexeddb). */
export function setFactory(factory) {
  _factory = factory;
  _dbPromise = null;
}

function factory() {
  return _factory || defaultFactory();
}

export function openDB(name = DB_NAME, version = DB_VERSION) {
  return new Promise((resolve, reject) => {
    const req = factory().open(name, version);
    req.onupgradeneeded = (ev) => {
      try {
        migrate(ev.target.result, ev.oldVersion, ev.newVersion, ev.target.transaction);
      } catch (e) {
        // onupgradeneeded errors abort the open; surface as a structured error.
      }
    };
    req.onsuccess = (ev) => {
      const db = ev.target.result;
      db.onversionchange = () => {
        try { db.close(); } catch { /* ignore */ }
        _dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(asStorageError(req.error, "openDB", ERROR_CODES.DB_OPEN_FAILED));
    req.onblocked = () => reject(
      new StorageError(ERROR_CODES.DB_OPEN_FAILED, "Database upgrade blocked by another connection", {
        operation: "openDB",
        recoverable: true,
      })
    );
  });
}

/** Lazily-open shared connection. */
export async function getDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = openDB();
  _dbPromise.catch(() => { _dbPromise = null; });
  return _dbPromise;
}

/** Close the shared connection (tests: simulate a browser close/reopen). */
export async function closeDB() {
  if (_dbPromise) {
    const db = await _dbPromise.catch(() => null);
    if (db) {
      try { db.close(); } catch (e) { /* ignore */ }
    }
    _dbPromise = null;
  }
}

/** Clear every object store without deleting the database (avoids multi-tab delete blocks). */
export async function clearAllStores() {
  const db = await getDB();
  const names = Array.from(db.objectStoreNames || []);
  if (!names.length) return;
  const tx = db.transaction(names, "readwrite");
  for (const storeName of names) {
    tx.objectStore(storeName).clear();
  }
  await transactionToPromise(tx, "clearAllStores");
}

/** Delete the whole database (tests). */
export async function deleteDB(name = DB_NAME) {
  await closeDB();
  await new Promise((resolve, reject) => {
    const req = factory().deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(asStorageError(req.error, "deleteDB"));
    req.onblocked = () => reject(
      new StorageError(ERROR_CODES.TRANSACTION_FAILED, "Database delete blocked", { operation: "deleteDB" })
    );
  });
}

/**
 * Run `fn(store)` inside a transaction and resolve with its result after the
 * transaction completes. `fn` must be synchronous - all request work is
 * awaited via requestToPromise inside store helpers.
 */
export async function withStore(storeName, mode, fn) {
  const db = await getDB();
  const tx = db.transaction(storeName, mode);
  const store = tx.objectStore(storeName);
  let result;
  try {
    result = await fn(store, tx);
  } catch (e) {
    tx.abort();
    throw asStorageError(e, storeName);
  }
  await transactionToPromise(tx, storeName);
  return result;
}

/** Multiple stores in one transaction. */
export async function withStores(storeNames, mode, fn) {
  const db = await getDB();
  const tx = db.transaction(storeNames, mode);
  const stores = Object.fromEntries(storeNames.map((n) => [n, tx.objectStore(n)]));
  let result;
  try {
    result = await fn(stores, tx);
  } catch (e) {
    tx.abort();
    throw asStorageError(e, storeNames.join(","));
  }
  await transactionToPromise(tx, storeNames.join(","));
  return result;
}

// ── Low-level store helpers (each returns a promise) ──────────────────────────

export function storeGet(store, key) {
  return requestToPromise(store.get(key));
}

export function storeGetAll(store, range) {
  return requestToPromise(store.getAll(range));
}

export function storeGetAllIndex(store, indexName, range) {
  return requestToPromise(store.index(indexName).getAll(range));
}

export function storePut(store, value) {
  return requestToPromise(store.put(value));
}

export function storeAdd(store, value) {
  return requestToPromise(store.add(value));
}

export function storeDelete(store, key) {
  return requestToPromise(store.delete(key));
}

export function storeClear(store) {
  return requestToPromise(store.clear());
}

export function storeCount(store, range) {
  return requestToPromise(store.count(range));
}

export function storeGetKey(store, key) {
  return requestToPromise(store.getKey(key));
}

export function storeCountIndex(store, indexName, range) {
  return requestToPromise(store.index(indexName).count(range));
}