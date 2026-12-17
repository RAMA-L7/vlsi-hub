// Artifacts store (docs/run-model.md §5, §7). Each artifact references a blob
// keyed by sha256 of its ACTUAL bytes - identical content dedupes to one blob.
// Artifact identity is per-run; content identity is per-sha256.

import { withStores, storeGet, storeGetAll, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";
import { hashArtifactContent } from "./hash.js";

function now() {
  return new Date().toISOString();
}

/**
 * Persist an artifact + its blob (deduped by content hash).
 *
 * @param {object} input
 *   { runId, name, type, content (bytes | string | Blob), parsedAt?, meta? }
 * @returns {Promise<object>} { artifact, blobReused: boolean }
 */
export async function persistArtifact({ runId, name, type, content, parsedAt, meta }) {
  if (!runId) throw new StorageError(ERROR_CODES.VALIDATION, "runId is required", { operation: "persistArtifact" });
  if (name == null || name === "") throw new StorageError(ERROR_CODES.VALIDATION, "artifact name is required", { operation: "persistArtifact" });

  const { sha256, sizeBytes } = await hashArtifactContent(content);

  const artifact = {
    id: newId("art"),
    runId,
    name: String(name),
    type: type || "unknown",
    sha256,
    sizeBytes,
    parsedAt: parsedAt || now(),
    meta,
  };

  let blobReused = false;
  await withStores(["artifacts", "blobs"], "readwrite", async (stores) => {
    const existing = await storeGet(stores.blobs, sha256);
    if (existing) {
      blobReused = true;
    } else {
      storePut(stores.blobs, { sha256, bytes: content });
    }
    storePut(stores.artifacts, artifact);
  });

  return { artifact, blobReused };
}

export async function getArtifact(id) {
  const record = await withStores(["artifacts"], "readonly", async (s) => storeGet(s.artifacts, id));
  if (!record) throw new StorageError(ERROR_CODES.NOT_FOUND, `Artifact not found: ${id}`, { operation: "getArtifact" });
  return record;
}

/**
 * Update an existing artifact's content in place. Keeps the SAME artifact id
 * so cross-run traceability (artifactId on issues/paths) stays stable while a
 * live run grows; only the blob reference and metadata change.
 */
export async function updateArtifactContent(id, content, meta) {
  const artifact = await getArtifact(id);
  const { sha256, sizeBytes } = await hashArtifactContent(content);
  const next = {
    ...artifact,
    sha256,
    sizeBytes,
    parsedAt: now(),
    meta: meta === undefined ? artifact.meta : meta,
  };
  let blobReused = false;
  await withStores(["artifacts", "blobs"], "readwrite", async (stores) => {
    const existing = await storeGet(stores.blobs, sha256);
    if (!existing) storePut(stores.blobs, { sha256, bytes: content });
    else blobReused = true;
    storePut(stores.artifacts, next);
  });
  return { artifact: next, blobReused };
}

export async function listArtifactsByRun(runId) {
  return withStores(["artifacts"], "readonly", async (s) => storeGetAllIndex(s.artifacts, "runId", runId));
}

/** Retrieve the artifact's raw blob content (bytes as stored). */
export async function loadArtifactBytes(id) {
  const artifact = await getArtifact(id);
  const blob = await withStores(["blobs"], "readonly", async (s) => storeGet(s.blobs, artifact.sha256));
  if (!blob) throw new StorageError(ERROR_CODES.NOT_FOUND, `Blob not found: ${artifact.sha256}`, { operation: "loadArtifactBytes" });
  return { artifact, bytes: blob.bytes };
}

export async function deleteArtifact(id) {
  const artifact = await getArtifact(id);
  await withStores(["artifacts"], "readwrite", async (s) => storeDelete(s.artifacts, id));
  // Blob GC is handled by pruneOrphanedBlobs() / enforceArtifactRetention() - same content may be shared.
  return artifact;
}

function blobByteLength(bytes) {
  if (!bytes) return 0;
  if (bytes instanceof ArrayBuffer) return bytes.byteLength;
  if (ArrayBuffer.isView(bytes)) return bytes.byteLength;
  if (typeof bytes === "string") return new TextEncoder().encode(bytes).byteLength;
  if (typeof Blob !== "undefined" && bytes instanceof Blob) return bytes.size;
  return 0;
}

/**
 * Delete blobs in the `blobs` store that are no longer referenced by any record
 * in `artifacts`. Safe to run anytime inside a single IndexedDB transaction.
 */
export async function pruneOrphanedBlobs() {
  return withStores(["artifacts", "blobs"], "readwrite", async (stores) => {
    const artifacts = await storeGetAll(stores.artifacts);
    const blobs = await storeGetAll(stores.blobs);
    const referenced = new Set();
    for (const art of artifacts) {
      if (art && art.sha256) referenced.add(art.sha256);
    }

    let deletedBlobs = 0;
    let reclaimedBytes = 0;
    for (const blob of blobs) {
      if (!referenced.has(blob.sha256)) {
        reclaimedBytes += blobByteLength(blob.bytes);
        await storeDelete(stores.blobs, blob.sha256);
        deletedBlobs += 1;
      }
    }

    return {
      deletedBlobs,
      reclaimedBytes,
      remainingBlobs: blobs.length - deletedBlobs,
    };
  });
}

/**
 * Compute IndexedDB artifact and blob storage usage statistics.
 * Returns { artifactCount, blobCount, sizeBytes, artifactSizeBytes, orphanedBlobCount }.
 */
export async function getStorageStats() {
  return withStores(["artifacts", "blobs"], "readonly", async (stores) => {
    const artifacts = await storeGetAll(stores.artifacts);
    const blobs = await storeGetAll(stores.blobs);
    const referenced = new Set();
    let artifactSizeBytes = 0;
    for (const art of artifacts) {
      if (art && art.sha256) referenced.add(art.sha256);
      if (art && Number.isFinite(art.sizeBytes)) artifactSizeBytes += art.sizeBytes;
    }

    let sizeBytes = 0;
    let orphanedBlobCount = 0;
    for (const blob of blobs) {
      sizeBytes += blobByteLength(blob.bytes);
      if (!referenced.has(blob.sha256)) orphanedBlobCount += 1;
    }

    return {
      artifactCount: artifacts.length,
      blobCount: blobs.length,
      sizeBytes,
      artifactSizeBytes,
      orphanedBlobCount,
    };
  });
}

/**
 * Enforce artifact storage retention inside a single IndexedDB transaction.
 * Always prunes orphaned blobs first, then optionally evicts oldest artifacts
 * (and their newly unreferenced blobs) until total stored blob bytes <= maxBytes
 * or all artifacts older than maxAgeMs are removed.
 */
export async function enforceArtifactRetention({ maxBytes, maxAgeMs, nowMs = Date.now } = {}) {
  if (
    maxBytes !== undefined &&
    maxBytes !== null &&
    (typeof maxBytes !== "number" || !Number.isFinite(maxBytes) || maxBytes < 0)
  ) {
    throw new StorageError(ERROR_CODES.VALIDATION, "maxBytes must be a non-negative finite number", {
      operation: "enforceArtifactRetention",
    });
  }

  return withStores(["artifacts", "blobs"], "readwrite", async (stores) => {
    const artifacts = await storeGetAll(stores.artifacts);
    const blobs = await storeGetAll(stores.blobs);

    const refCounts = new Map();
    for (const art of artifacts) {
      if (art && art.sha256) {
        refCounts.set(art.sha256, (refCounts.get(art.sha256) || 0) + 1);
      }
    }

    const blobSizes = new Map();
    let prunedOrphaned = 0;
    let deletedBlobs = 0;
    let reclaimedBytes = 0;
    let totalBytes = 0;

    for (const blob of blobs) {
      const sz = blobByteLength(blob.bytes);
      if (!refCounts.has(blob.sha256)) {
        await storeDelete(stores.blobs, blob.sha256);
        prunedOrphaned += 1;
        deletedBlobs += 1;
        reclaimedBytes += sz;
      } else {
        blobSizes.set(blob.sha256, sz);
        totalBytes += sz;
      }
    }

    let deletedArtifacts = 0;
    const deletedIds = new Set();

    const removeArtifactAndUnreferencedBlob = async (art) => {
      await storeDelete(stores.artifacts, art.id);
      deletedIds.add(art.id);
      deletedArtifacts += 1;
      if (!art.sha256) return;
      const count = (refCounts.get(art.sha256) || 0) - 1;
      if (count <= 0) {
        refCounts.delete(art.sha256);
        if (blobSizes.has(art.sha256)) {
          const sz = blobSizes.get(art.sha256);
          await storeDelete(stores.blobs, art.sha256);
          blobSizes.delete(art.sha256);
          totalBytes -= sz;
          reclaimedBytes += sz;
          deletedBlobs += 1;
        }
      } else {
        refCounts.set(art.sha256, count);
      }
    };

    const sortedOldest = [...artifacts].sort((a, b) => {
      const pa = String(a.parsedAt || "");
      const pb = String(b.parsedAt || "");
      if (pa !== pb) return pa < pb ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });

    if (maxAgeMs != null && Number.isFinite(maxAgeMs)) {
      const cutoffIso = new Date(nowMs() - maxAgeMs).toISOString();
      for (const art of sortedOldest) {
        if (String(art.parsedAt || "") < cutoffIso) {
          await removeArtifactAndUnreferencedBlob(art);
        }
      }
    }

    if (maxBytes != null && totalBytes > maxBytes) {
      for (const art of sortedOldest) {
        if (totalBytes <= maxBytes) break;
        if (deletedIds.has(art.id)) continue;
        await removeArtifactAndUnreferencedBlob(art);
      }
    }

    return {
      deletedArtifacts,
      deletedBlobs,
      prunedOrphaned,
      reclaimedBytes,
      remainingBytes: totalBytes,
    };
  });
}