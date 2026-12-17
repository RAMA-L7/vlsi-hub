// Browser source (docs/live-ingestion.md §1, §2) - the ONLY module that touches
// browser APIs. Implements the source abstraction over a File System Access API
// directory handle: supports optional recursive subdirectory walking up to a
// configurable depth, real bytes via getFile(), optional .gz decompression,
// normalized error codes so the session can surface permission/source loss, and
// graceful feature detection for browsers without showDirectoryPicker. Never
// imported by the pure engine - the UI imports it directly.

import { decompressText } from "./decompress.js";

const PERMISSION_CODES = new Set(["NotAllowedError", "SecurityError"]);

export const FS_ACCESS_FALLBACK_MESSAGE =
  "Live directory watching requires the File System Access API (showDirectoryPicker), which is supported in Chromium-based browsers (Chrome, Edge). In Firefox or Safari, upload run files manually or use the Demo stream.";

/** Feature detection for the File System Access API directory picker. */
export function isDirectoryPickerSupported(win = globalThis) {
  return !!(win && typeof win.showDirectoryPicker === "function");
}

/**
 * Structured feature-detection result with an actionable Firefox/Safari
 * fallback hint when showDirectoryPicker is unavailable.
 */
export function getDirectoryPickerSupport(win = globalThis) {
  if (isDirectoryPickerSupported(win)) {
    return { supported: true, reason: null, fallbackHint: null };
  }
  return {
    supported: false,
    reason: "File System Access API (showDirectoryPicker) is unavailable in this browser.",
    fallbackHint: FS_ACCESS_FALLBACK_MESSAGE,
  };
}

function normalizeError(err, what) {
  if (!err) return { code: "SOURCE_LOST", message: `${what}: unknown error` };
  const name = err.name || err.code || "";
  if (PERMISSION_CODES.has(name) || /permission|denied/i.test(String(err.message || ""))) {
    const e = new Error(`File access permission lost: ${what}`);
    e.code = "PERMISSION_LOST";
    return e;
  }
  if (name === "NotFoundError" || /not found|no longer exist/i.test(String(err.message || ""))) {
    const e = new Error(`Watched directory no longer available: ${what}`);
    e.code = "SOURCE_LOST";
    return e;
  }
  return err;
}

async function resolveFileHandle(rootHandle, key) {
  const parts = String(key || "").split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid artifact key: ${key}`);
  }
  let current = rootHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    current = await current.getDirectoryHandle(parts[i]);
  }
  return current.getFileHandle(parts[parts.length - 1]);
}

/**
 * Create a watched-directory source over a File System Access API handle.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {object} [opts]
 *   { recursive = true, maxDepth = 3, ignoreDirs = [] }
 */
export function createBrowserSource(dirHandle, opts = {}) {
  if (!dirHandle) {
    throw new Error("A FileSystemDirectoryHandle is required to create a browser source");
  }
  const recursive = opts.recursive !== false;
  const maxDepth = Number.isFinite(opts.maxDepth) ? Math.max(0, opts.maxDepth) : 3;
  const ignoreDirs = new Set(opts.ignoreDirs || []);

  async function walk(handle, prefix, depth, entries) {
    for await (const [name, child] of handle.entries()) {
      const key = prefix ? `${prefix}/${name}` : name;
      if (child.kind === "file") {
        const file = await child.getFile();
        entries.push({ key, name, size: file.size, lastModified: file.lastModified });
      } else if (child.kind === "directory" && recursive && depth < maxDepth) {
        if (ignoreDirs.has(name)) continue;
        await walk(child, key, depth + 1, entries);
      }
    }
  }

  return {
    type: "directory",
    async list() {
      try {
        const entries = [];
        await walk(dirHandle, "", 0, entries);
        return entries.sort((a, b) => a.key.localeCompare(b.key));
      } catch (err) {
        throw normalizeError(err, "listing watched directory");
      }
    },
    async read(key, { start = 0, end, decompress = false } = {}) {
      try {
        const handle = await resolveFileHandle(dirHandle, key);
        const file = await handle.getFile();
        if (decompress) {
          const buf = await file.arrayBuffer();
          return decompressText(new Uint8Array(buf), key);
        }
        const s = Math.max(0, start);
        const e = end === undefined ? file.size : Math.min(end, file.size);
        if (s >= e) return new Uint8Array(0);
        const buf = await file.slice(s, e).arrayBuffer();
        return new Uint8Array(buf);
      } catch (err) {
        throw normalizeError(err, `reading ${key}`);
      }
    },
    async readText(key) {
      return this.read(key, { decompress: true });
    },
    get dirHandle() {
      return dirHandle;
    },
  };
}

/**
 * Open the browser directory picker with graceful feature detection.
 * Throws a descriptive error (code: "FS_ACCESS_UNSUPPORTED", fallbackHint)
 * on Firefox/Safari or any environment without showDirectoryPicker.
 */
export async function pickWatchedDirectory(opts = {}) {
  const { mode = "read", win = globalThis, ...sourceOpts } = opts;
  const support = getDirectoryPickerSupport(win);
  if (!support.supported) {
    const err = new Error(`${support.reason} ${support.fallbackHint}`);
    err.code = "FS_ACCESS_UNSUPPORTED";
    err.fallbackHint = support.fallbackHint;
    throw err;
  }
  const handle = await win.showDirectoryPicker({ mode });
  return createBrowserSource(handle, sourceOpts);
}
