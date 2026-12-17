// Worker parse client - pure ESM.
//
// Dispatches multi-file / large-file EDA parsing to a module Web Worker in the
// browser and transparently falls back to direct async chunked parsing in Node
// or non-Worker environments.

import { parseFilesChunked, parseContentChunked, parseLogStreaming } from "./parseWorker.js";

let nextJobId = 1;

/** True when browser module Web Workers are available. */
export function canUseWorker() {
  return typeof globalThis.Worker === "function" && typeof window !== "undefined";
}

/**
 * Parse EDA files off the main thread when Web Workers are available, or via
 * direct async chunked fallback in Node / non-Worker environments.
 *
 * @param {object} input
 *   { files: [{ name, content, type?, toolHint? }], toolHint?, chunkLines?,
 *     onProgress?, forceFallback? }
 * @returns {Promise<{ results: Array, tool: string|null, usedWorker: boolean }>}
 */
export async function parseInWorker({
  files = [],
  toolHint = null,
  chunkLines = 2000,
  onProgress,
  forceFallback = false,
} = {}) {
  if (!Array.isArray(files)) {
    throw new Error("files must be an array");
  }

  if (forceFallback || !canUseWorker()) {
    const out = await parseFilesChunked({ files, toolHint, chunkLines, onProgress });
    return { ...out, usedWorker: false };
  }

  let worker;
  try {
    worker = new globalThis.Worker(new URL("./parseWorker.js", import.meta.url), { type: "module" });
  } catch (_err) {
    const out = await parseFilesChunked({ files, toolHint, chunkLines, onProgress });
    return { ...out, usedWorker: false };
  }

  const jobId = nextJobId++;

  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedProgress = false;

    const cleanup = () => {
      try {
        worker.terminate();
      } catch (_e) {
        // ignore termination error
      }
    };

    worker.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.id !== jobId) return;
      if (msg.type === "progress") {
        receivedProgress = true;
        if (onProgress) onProgress(msg.progress);
        return;
      }
      if (msg.type === "done") {
        settled = true;
        cleanup();
        resolve({ ...msg.result, usedWorker: true });
        return;
      }
      if (msg.type === "error") {
        settled = true;
        cleanup();
        reject(new Error(msg.error || "Worker parse failed"));
      }
    };

    worker.onerror = async (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      // If the worker failed to load/boot before running, fall back cleanly.
      if (!receivedProgress) {
        try {
          const out = await parseFilesChunked({ files, toolHint, chunkLines, onProgress });
          resolve({ ...out, usedWorker: false });
          return;
        } catch (fallbackErr) {
          reject(fallbackErr);
          return;
        }
      }
      reject(new Error((err && err.message) || "Worker execution error"));
    };

    try {
      worker.postMessage({ id: jobId, files, toolHint, chunkLines });
    } catch (postErr) {
      settled = true;
      cleanup();
      parseFilesChunked({ files, toolHint, chunkLines, onProgress })
        .then((out) => resolve({ ...out, usedWorker: false }))
        .catch(reject);
    }
  });
}

export { parseFilesChunked, parseContentChunked, parseLogStreaming };
