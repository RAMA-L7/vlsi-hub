// Designs store (docs/run-model.md §3). A design belongs to exactly one project.

import { withStore, storeGet, storeGetAll, storeGetAllIndex, storePut, storeDelete, storeCountIndex } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

function now() {
  return new Date().toISOString();
}

export async function createDesign({ projectId, name, technologyNode, library }) {
  if (!projectId) throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "createDesign" });
  if (!name || !String(name).trim()) throw new StorageError(ERROR_CODES.VALIDATION, "Design name is required", { operation: "createDesign" });
  const record = {
    id: newId("design"),
    projectId,
    name: String(name).trim(),
    technologyNode: technologyNode != null ? String(technologyNode) : undefined,
    library: library != null ? String(library) : undefined,
    createdAt: now(),
    updatedAt: now(),
  };
  await withStore("designs", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getDesign(id) {
  const record = await withStore("designs", "readonly", (s) => storeGet(s, id));
  if (!record) throw new StorageError(ERROR_CODES.NOT_FOUND, `Design not found: ${id}`, { operation: "getDesign" });
  return record;
}

export async function listDesignsByProject(projectId) {
  return withStore("designs", "readonly", (s) => storeGetAllIndex(s, "projectId", projectId));
}

export async function updateDesign(id, patch = {}) {
  const existing = await getDesign(id);
  const record = { ...existing, ...patch, id: existing.id, projectId: existing.projectId, updatedAt: now() };
  await withStore("designs", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function deleteDesign(id) {
  return withStore("designs", "readwrite", (s) => storeDelete(s, id));
}

export async function countDesignsByProject(projectId) {
  return withStore("designs", "readonly", (s) => storeCountIndex(s, "projectId", projectId));
}