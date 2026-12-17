// Projects store (docs/run-model.md §3).

import { withStore, storeGet, storeGetAll, storePut, storeDelete, storeCount } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

function now() {
  return new Date().toISOString();
}

/**
 * Create a project. Returns the stored record.
 * @param {object} input { name, description?, technologyNode? }
 */
export async function createProject(input = {}) {
  if (!input.name || !String(input.name).trim()) {
    throw new StorageError(ERROR_CODES.VALIDATION, "Project name is required", { operation: "createProject" });
  }
  const record = {
    id: newId("proj"),
    name: String(input.name).trim(),
    description: input.description != null ? String(input.description) : undefined,
    technologyNode: input.technologyNode != null ? String(input.technologyNode) : undefined,
    createdAt: now(),
    updatedAt: now(),
  };
  await withStore("projects", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function getProject(id) {
  const record = await withStore("projects", "readonly", (s) => storeGet(s, id));
  if (!record) {
    throw new StorageError(ERROR_CODES.NOT_FOUND, `Project not found: ${id}`, { operation: "getProject" });
  }
  return record;
}

export async function listProjects() {
  return withStore("projects", "readonly", (s) => storeGetAll(s));
}

export async function updateProject(id, patch = {}) {
  const existing = await getProject(id);
  const record = { ...existing, ...patch, id: existing.id, updatedAt: now() };
  await withStore("projects", "readwrite", (s) => storePut(s, record));
  return record;
}

export async function deleteProject(id) {
  return withStore("projects", "readwrite", (s) => storeDelete(s, id));
}

export async function countProjects() {
  return withStore("projects", "readonly", (s) => storeCount(s));
}