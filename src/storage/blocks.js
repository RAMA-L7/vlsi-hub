// Blocks store (docs/run-model.md §3). A block belongs to exactly one design.

import { withStore, storeGet, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

export async function createBlock({ designId, name, isTop = false }) {
  if (!designId) throw new StorageError(ERROR_CODES.VALIDATION, "designId is required", { operation: "createBlock" });
  if (!name || !String(name).trim()) throw new StorageError(ERROR_CODES.VALIDATION, "Block name is required", { operation: "createBlock" });
  const record = {
    id: newId("block"),
    designId,
    name: String(name).trim(),
    isTop: !!isTop,
    createdAt: new Date().toISOString(),
  };
  await withStore("blocks", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getBlock(id) {
  const record = await withStore("blocks", "readonly", (s) => storeGet(s, id));
  if (!record) throw new StorageError(ERROR_CODES.NOT_FOUND, `Block not found: ${id}`, { operation: "getBlock" });
  return record;
}

export async function listBlocksByDesign(designId) {
  return withStore("blocks", "readonly", (s) => storeGetAllIndex(s, "designId", designId));
}

export async function getOrCreateTopBlock(designId, name = "TOP") {
  const blocks = await listBlocksByDesign(designId);
  const top = blocks.find((b) => b.isTop) || blocks.find((b) => b.name === name);
  if (top) return top;
  return createBlock({ designId, name, isTop: true });
}

export async function updateBlock(id, patch = {}) {
  const existing = await getBlock(id);
  const record = { ...existing, ...patch, id: existing.id, designId: existing.designId };
  await withStore("blocks", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function deleteBlock(id) {
  return withStore("blocks", "readwrite", (s) => storeDelete(s, id));
}