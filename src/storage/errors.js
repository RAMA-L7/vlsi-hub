// Structured storage errors. IndexedDB exceptions are NEVER surfaced raw to
// the UI - every store function wraps failures in StorageError so the app can
// decide whether a failure is recoverable and what message to show.

export const ERROR_CODES = {
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  TRANSACTION_FAILED: "TRANSACTION_FAILED",
  NOT_FOUND: "NOT_FOUND",
  CORRUPTED: "CORRUPTED",
  UNSUPPORTED: "UNSUPPORTED",
  DB_OPEN_FAILED: "DB_OPEN_FAILED",
  VALIDATION: "VALIDATION",
  UNKNOWN: "UNKNOWN",
};

export class StorageError extends Error {
  /**
   * @param {string} code       one of ERROR_CODES
   * @param {string} message    human-readable, safe for UI
   * @param {object} [meta]
   * @param {string} [meta.operation]  which store/function failed
   * @param {boolean} [meta.recoverable]  whether a retry can succeed
   * @param {unknown} [meta.cause]   underlying IndexedDB error
   */
  constructor(code, message, { operation, recoverable = true, cause } = {}) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.operation = operation || "unknown";
    this.recoverable = recoverable;
    if (cause !== undefined) this.cause = cause;
  }
}

export function isStorageError(e) {
  return e instanceof StorageError;
}

/** Wrap any thrown IndexedDB error into a StorageError. */
export function asStorageError(e, operation, fallbackCode = ERROR_CODES.UNKNOWN) {
  if (e instanceof StorageError) return e;

  const name = (e && e.name) || "";
  let code = fallbackCode;
  let recoverable = true;
  if (/quota|quotaexceeded/i.test(name)) code = ERROR_CODES.QUOTA_EXCEEDED;
  else if (/abort/i.test(name) || /transaction/i.test(name)) {
    code = ERROR_CODES.TRANSACTION_FAILED;
    recoverable = true;
  } else if (/version|upgrade/i.test(name)) code = ERROR_CODES.DB_OPEN_FAILED;
  else if (/notfound|not a key/i.test(name)) code = ERROR_CODES.NOT_FOUND;

  return new StorageError(code, e && e.message ? String(e.message) : "Storage operation failed", {
    operation,
    recoverable,
    cause: e,
  });
}

/** Normalize an IndexedDB request/transaction into a promise. */
export function requestToPromise(request, operation) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(asStorageError(request.error, operation));
  });
}

export function transactionToPromise(tx, operation) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(asStorageError(tx.error, operation));
    tx.onabort = () => reject(new StorageError(ERROR_CODES.TRANSACTION_FAILED, "Transaction aborted", { operation, recoverable: true }));
  });
}