// Pluggable Team Backend Store (FileStore default).
// Uses Node built-ins only (node:fs, node:path, node:crypto).
//
// FileStore keeps an in-memory index per collection and persists each
// collection atomically (temp-file write + rename, serialized per collection).
// Content blobs are stored in <dataDir>/blobs/<sha256> and deduplicated by
// SHA-256 of the actual bytes.
//
// Any future database backend (e.g. PostgresStore) can implement the same
// async repository methods and drop into createServer({ store }).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { detectAdapter, parseArtifact, inferType } from "../src/adapters/index.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";
import { mergeRun, emptyRun } from "../src/ingestion/live/liveRun.js";
import { orderRuns, RUN_STATUSES } from "../src/storage/runs.js";
import { StorageError, ERROR_CODES } from "../src/storage/errors.js";
import { newId, formatRunId, formatRunStorageId, parseRunStorageId } from "../src/storage/ids.js";
import {
  EXPERIMENT_STATUSES,
  sanitizeObjective,
  sanitizeRunIds,
} from "../src/storage/experiments.js";

const COLLECTIONS = [
  "projects",
  "designs",
  "blocks",
  "runs",
  "artifacts",
  "baselines",
  "targets",
  "waivers",
  "workflowEvents",
  "experiments",
  "webhookConfigs",
  "meta",
];

function now() {
  return new Date().toISOString();
}

function clampStatus(status) {
  return RUN_STATUSES.includes(status) ? status : "completed";
}

function guessStage(tool) {
  const t = String(tool || "").toLowerCase();
  if (/dc|design_compiler|synthesis|yosys|genus/i.test(t)) return "synthesis";
  if (/pt|primetime|opensta|tempus|sta|signoff/i.test(t)) return "sta";
  if (/cts|ccopt/i.test(t)) return "cts";
  if (/icc|innovus|openroad|apr|placement|route/i.test(t)) return "placement";
  if (/spyglass|verification|sim/i.test(t)) return "rtl";
  return "synthesis";
}

function toBuffer(content, encoding) {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  if (content instanceof ArrayBuffer) {
    return Buffer.from(content);
  }
  if (typeof content === "string") {
    if (encoding === "base64") return Buffer.from(content, "base64");
    return Buffer.from(content, "utf8");
  }
  throw new StorageError(ERROR_CODES.VALIDATION, "Unsupported artifact content type", {
    operation: "toBuffer",
  });
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function validateSha256(hex) {
  if (!/^[a-f0-9]{64}$/i.test(String(hex || ""))) {
    throw new StorageError(ERROR_CODES.VALIDATION, `Invalid sha256 digest: ${hex}`, {
      operation: "blob",
    });
  }
  return String(hex).toLowerCase();
}

async function atomicWriteFile(filePath, data) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fsp.writeFile(tmp, data);
  try {
    await fsp.rename(tmp, filePath);
  } catch (err) {
    // Clean up temp file if rename fails, then rethrow
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
}

export class FileStore {
  /**
   * @param {object} [options]
   * @param {string|null} [options.dataDir] Directory for JSON collections and blobs.
   *   Pass null or ":memory:" to run purely in memory (useful for ephemeral tests).
   */
  constructor({ dataDir = "./vlsi-hub-data" } = {}) {
    this.dataDir = dataDir === null || dataDir === ":memory:" ? null : path.resolve(dataDir);
    this.dbDir = this.dataDir ? path.join(this.dataDir, "db") : null;
    this.blobsDir = this.dataDir ? path.join(this.dataDir, "blobs") : null;

    this._ready = false;
    this._initPromise = null;
    this._writeQueues = new Map();
    this._memoryBlobs = new Map();

    this._maps = {
      projects: new Map(),
      designs: new Map(),
      blocks: new Map(),
      runs: new Map(),
      artifacts: new Map(),
      baselines: new Map(),
      targets: new Map(),
      waivers: new Map(),
      experiments: new Map(),
      webhookConfigs: new Map(),
      meta: new Map(),
    };
    this._workflowEvents = [];
    this._nextAuditId = 1;
  }

  async init() {
    if (this._ready) return;
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._loadFromDisk();
    try {
      await this._initPromise;
      this._ready = true;
    } finally {
      this._initPromise = null;
    }
  }

  async _ensureReady() {
    if (!this._ready) await this.init();
  }

  async _loadFromDisk() {
    if (!this.dataDir) return;
    await fsp.mkdir(this.dbDir, { recursive: true });
    await fsp.mkdir(this.blobsDir, { recursive: true });

    for (const name of COLLECTIONS) {
      const file = path.join(this.dbDir, `${name}.json`);
      if (!fs.existsSync(file)) continue;
      const raw = await fsp.readFile(file, "utf8");
      if (!raw.trim()) continue;
      const parsed = JSON.parse(raw);
      if (name === "workflowEvents") {
        this._workflowEvents = Array.isArray(parsed) ? parsed : [];
        let maxId = 0;
        for (const ev of this._workflowEvents) {
          if (typeof ev.id === "number" && ev.id > maxId) maxId = ev.id;
        }
        this._nextAuditId = maxId + 1;
      } else if (name === "meta") {
        const entries = Array.isArray(parsed) ? parsed : Object.entries(parsed || {});
        this._maps.meta = new Map(entries);
      } else {
        const list = Array.isArray(parsed) ? parsed : [];
        const map = new Map();
        for (const item of list) {
          if (item && item.id != null) map.set(String(item.id), item);
        }
        this._maps[name] = map;
      }
    }
    await this._migrateRunIdentity();
  }

  /**
   * v5 run identity migration for server data: legacy run ids were per-project
   * sequences (RUN_001 in every project) while artifacts/waivers/baselines were
   * keyed by runId alone. Prefix run ids with their project id and remap every
   * reference. displayId keeps the readable RUN_NNN label.
   */
  async _migrateRunIdentity() {
    const map = new Map();
    for (const run of this._maps.runs.values()) {
      if (!run || run.id == null) continue;
      const oldId = String(run.id);
      if (oldId.includes("::")) continue;
      map.set(oldId, `${run.projectId ? String(run.projectId) : "project"}::${oldId}`);
    }
    if (!map.size) return;

    const remap = (id) => (id != null && map.has(String(id)) ? map.get(String(id)) : id);

    for (const run of [...this._maps.runs.values()]) {
      const oldId = String(run.id);
      if (!map.has(oldId)) continue;
      this._maps.runs.delete(oldId);
      this._maps.runs.set(map.get(oldId), {
        ...run,
        id: map.get(oldId),
        displayId: run.displayId || oldId,
        baselineRunId: remap(run.baselineRunId),
        parentRunId: remap(run.parentRunId),
      });
    }
    for (const art of this._maps.artifacts.values()) art.runId = remap(art.runId);
    for (const bl of this._maps.baselines.values()) {
      bl.runId = remap(bl.runId);
      if (Array.isArray(bl.history)) {
        bl.history = bl.history.map((h) => ({
          ...h,
          runId: remap(h.runId),
          previousRunId: remap(h.previousRunId),
        }));
      }
    }
    for (const w of this._maps.waivers.values()) w.runId = remap(w.runId);
    for (const exp of this._maps.experiments.values()) {
      if (Array.isArray(exp.runIds)) exp.runIds = exp.runIds.map(remap);
      exp.baselineRunId = remap(exp.baselineRunId);
    }
    for (const ev of this._workflowEvents) ev.runId = remap(ev.runId);

    for (const collection of ["runs", "artifacts", "baselines", "waivers", "experiments"]) {
      await this._persist(collection);
    }
    if (this._workflowEvents.length) await this._persist("workflowEvents");
  }

  _persist(collection) {
    if (!this.dataDir) return Promise.resolve();
    const prev = this._writeQueues.get(collection) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const file = path.join(this.dbDir, `${collection}.json`);
        let payload;
        if (collection === "workflowEvents") {
          payload = JSON.stringify(this._workflowEvents, null, 2);
        } else if (collection === "meta") {
          payload = JSON.stringify([...this._maps.meta.entries()], null, 2);
        } else {
          payload = JSON.stringify([...this._maps[collection].values()], null, 2);
        }
        await atomicWriteFile(file, payload);
      });
    this._writeQueues.set(collection, next);
    return next;
  }

  async flush() {
    await Promise.all([...this._writeQueues.values()].map((p) => p.catch(() => {})));
  }

  async close() {
    await this.flush();
  }

  async getStats() {
    await this._ensureReady();
    return {
      projects: this._maps.projects.size,
      designs: this._maps.designs.size,
      blocks: this._maps.blocks.size,
      runs: this._maps.runs.size,
      artifacts: this._maps.artifacts.size,
      baselines: this._maps.baselines.size,
      targets: this._maps.targets.size,
      waivers: this._maps.waivers.size,
      workflowEvents: this._workflowEvents.length,
      experiments: this._maps.experiments.size,
      webhooks: this._maps.webhookConfigs.size,
    };
  }

  // ---- Meta ----

  async getMeta(key) {
    await this._ensureReady();
    return this._maps.meta.get(String(key)) ?? null;
  }

  async setMeta(key, value) {
    await this._ensureReady();
    this._maps.meta.set(String(key), value);
    await this._persist("meta");
    return value;
  }

  // ---- Projects ----

  async createProject(input = {}) {
    await this._ensureReady();
    if (!input.name || !String(input.name).trim()) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Project name is required", { operation: "createProject" });
    }
    const id = input.id ? String(input.id).trim() : newId("proj");
    if (this._maps.projects.has(id)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `Project already exists: ${id}`, { operation: "createProject" });
    }
    const ts = now();
    const record = {
      id,
      name: String(input.name).trim(),
      description: input.description != null ? String(input.description) : undefined,
      technologyNode: input.technologyNode != null ? String(input.technologyNode) : undefined,
      createdAt: ts,
      updatedAt: ts,
    };
    this._maps.projects.set(id, record);
    await this._persist("projects");
    return record;
  }

  async getProject(id) {
    await this._ensureReady();
    const rec = this._maps.projects.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Project not found: ${id}`, { operation: "getProject" });
    return rec;
  }

  async listProjects() {
    await this._ensureReady();
    return [...this._maps.projects.values()];
  }

  async updateProject(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getProject(id);
    const next = { ...existing, ...patch, id: existing.id, updatedAt: now() };
    this._maps.projects.set(existing.id, next);
    await this._persist("projects");
    return next;
  }

  async deleteProject(id) {
    await this._ensureReady();
    const existing = await this.getProject(id);
    this._maps.projects.delete(existing.id);
    await this._persist("projects");
    return true;
  }

  // ---- Designs ----

  async createDesign(input = {}) {
    await this._ensureReady();
    if (!input.projectId) {
      throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "createDesign" });
    }
    if (!input.name || !String(input.name).trim()) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Design name is required", { operation: "createDesign" });
    }
    const id = input.id ? String(input.id).trim() : newId("design");
    if (this._maps.designs.has(id)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `Design already exists: ${id}`, { operation: "createDesign" });
    }
    const ts = now();
    const record = {
      id,
      projectId: String(input.projectId),
      name: String(input.name).trim(),
      technologyNode: input.technologyNode != null ? String(input.technologyNode) : undefined,
      library: input.library != null ? String(input.library) : undefined,
      createdAt: ts,
      updatedAt: ts,
    };
    this._maps.designs.set(id, record);
    await this._persist("designs");
    return record;
  }

  async getDesign(id) {
    await this._ensureReady();
    const rec = this._maps.designs.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Design not found: ${id}`, { operation: "getDesign" });
    return rec;
  }

  async listDesigns(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.designs.values()];
    if (filter.projectId) list = list.filter((d) => d.projectId === filter.projectId);
    return list;
  }

  async updateDesign(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getDesign(id);
    const next = { ...existing, ...patch, id: existing.id, projectId: existing.projectId, updatedAt: now() };
    this._maps.designs.set(existing.id, next);
    await this._persist("designs");
    return next;
  }

  async deleteDesign(id) {
    await this._ensureReady();
    const existing = await this.getDesign(id);
    this._maps.designs.delete(existing.id);
    await this._persist("designs");
    return true;
  }

  // ---- Blocks ----

  async createBlock(input = {}) {
    await this._ensureReady();
    if (!input.designId) {
      throw new StorageError(ERROR_CODES.VALIDATION, "designId is required", { operation: "createBlock" });
    }
    if (!input.name || !String(input.name).trim()) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Block name is required", { operation: "createBlock" });
    }
    const id = input.id ? String(input.id).trim() : newId("block");
    if (this._maps.blocks.has(id)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `Block already exists: ${id}`, { operation: "createBlock" });
    }
    const record = {
      id,
      designId: String(input.designId),
      name: String(input.name).trim(),
      isTop: !!input.isTop,
      createdAt: now(),
    };
    this._maps.blocks.set(id, record);
    await this._persist("blocks");
    return record;
  }

  async getBlock(id) {
    await this._ensureReady();
    const rec = this._maps.blocks.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Block not found: ${id}`, { operation: "getBlock" });
    return rec;
  }

  async listBlocks(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.blocks.values()];
    if (filter.designId) list = list.filter((b) => b.designId === filter.designId);
    return list;
  }

  async updateBlock(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getBlock(id);
    const next = { ...existing, ...patch, id: existing.id, designId: existing.designId };
    this._maps.blocks.set(existing.id, next);
    await this._persist("blocks");
    return next;
  }

  async deleteBlock(id) {
    await this._ensureReady();
    const existing = await this.getBlock(id);
    this._maps.blocks.delete(existing.id);
    await this._persist("blocks");
    return true;
  }

  // ---- Blobs & Artifacts (SHA-256 deduplicated) ----

  async putBlob(bytes) {
    await this._ensureReady();
    const buf = toBuffer(bytes);
    const sha256 = sha256Buffer(buf);
    const sizeBytes = buf.byteLength;

    if (!this.dataDir) {
      const existed = this._memoryBlobs.has(sha256);
      if (!existed) this._memoryBlobs.set(sha256, buf);
      return { sha256, sizeBytes, blobReused: existed };
    }

    const blobPath = path.join(this.blobsDir, sha256);
    if (fs.existsSync(blobPath)) {
      return { sha256, sizeBytes, blobReused: true };
    }
    await atomicWriteFile(blobPath, buf);
    return { sha256, sizeBytes, blobReused: false };
  }

  async getBlob(sha256) {
    await this._ensureReady();
    const hex = validateSha256(sha256);
    if (!this.dataDir) {
      const buf = this._memoryBlobs.get(hex);
      if (!buf) throw new StorageError(ERROR_CODES.NOT_FOUND, `Blob not found: ${hex}`, { operation: "getBlob" });
      return buf;
    }
    const blobPath = path.join(this.blobsDir, hex);
    if (!fs.existsSync(blobPath)) {
      throw new StorageError(ERROR_CODES.NOT_FOUND, `Blob not found: ${hex}`, { operation: "getBlob" });
    }
    return fsp.readFile(blobPath);
  }

  async persistArtifact({ runId, name, type, content, encoding, parsedAt, meta }) {
    await this._ensureReady();
    if (!runId) throw new StorageError(ERROR_CODES.VALIDATION, "runId is required", { operation: "persistArtifact" });
    if (name == null || name === "") {
      throw new StorageError(ERROR_CODES.VALIDATION, "artifact name is required", { operation: "persistArtifact" });
    }
    const buf = toBuffer(content, encoding);
    const { sha256, sizeBytes, blobReused } = await this.putBlob(buf);
    // A provenance-only record from an earlier metadata upload is upgraded in
    // place (same id) once the payload arrives - never duplicated.
    const existing = [...this._maps.artifacts.values()].find(
      (a) => a.runId === String(runId) && a.name === String(name)
    );
    const mergedMeta = { ...((existing && existing.meta) || {}), ...(meta || {}) };
    delete mergedMeta.provenanceOnly;
    const artifact = {
      id: existing ? existing.id : newId("art"),
      runId: String(runId),
      name: String(name),
      type: type || "unknown",
      sha256,
      sizeBytes,
      parsedAt: parsedAt || now(),
      meta: Object.keys(mergedMeta).length ? mergedMeta : undefined,
    };
    this._maps.artifacts.set(artifact.id, artifact);
    await this._persist("artifacts");
    return { artifact, blobReused };
  }

  /**
   * Register artifact provenance without a payload (metadata-only uploads).
   * Never fabricates content: the record carries the reported digest/size and
   * `meta.provenanceOnly` when no bytes were uploaded.
   */
  async registerArtifact({ runId, name, type, sha256, sizeBytes, meta }) {
    await this._ensureReady();
    if (!runId) throw new StorageError(ERROR_CODES.VALIDATION, "runId is required", { operation: "registerArtifact" });
    if (name == null || name === "") {
      throw new StorageError(ERROR_CODES.VALIDATION, "artifact name is required", { operation: "registerArtifact" });
    }
    const existing = [...this._maps.artifacts.values()].find(
      (a) => a.runId === String(runId) && a.name === String(name)
    );
    if (existing) return { artifact: existing, reused: true };
    const artifact = {
      id: newId("art"),
      runId: String(runId),
      name: String(name),
      type: type || "unknown",
      sha256: sha256 || null,
      sizeBytes: typeof sizeBytes === "number" ? sizeBytes : 0,
      parsedAt: now(),
      // No bytes were uploaded on this path - never pretend there is a blob.
      meta: { ...(meta || {}), provenanceOnly: true },
    };
    this._maps.artifacts.set(artifact.id, artifact);
    await this._persist("artifacts");
    return { artifact, reused: false };
  }

  /**
   * Persist an artifact whose bytes were streamed to a temp file. The blob is
   * hashed and moved into place without loading the file into memory.
   */
  async persistArtifactFromFile({ runId, name, type, filePath, meta }) {
    await this._ensureReady();
    if (!runId) throw new StorageError(ERROR_CODES.VALIDATION, "runId is required", { operation: "persistArtifactFromFile" });
    if (name == null || name === "") {
      throw new StorageError(ERROR_CODES.VALIDATION, "artifact name is required", { operation: "persistArtifactFromFile" });
    }
    if (!this.dataDir) {
      const buf = await fsp.readFile(filePath);
      await fsp.unlink(filePath).catch(() => {});
      return this.persistArtifact({ runId, name, type, content: buf, meta });
    }
    const sha256 = await sha256File(filePath);
    const stat = await fsp.stat(filePath);
    const blobPath = path.join(this.blobsDir, sha256);
    let blobReused = false;
    if (fs.existsSync(blobPath)) {
      blobReused = true;
      await fsp.unlink(filePath).catch(() => {});
    } else {
      await fsp.rename(filePath, blobPath);
    }
    const existing = [...this._maps.artifacts.values()].find(
      (a) => a.runId === String(runId) && a.name === String(name)
    );
    const mergedMeta = { ...((existing && existing.meta) || {}), ...(meta || {}) };
    delete mergedMeta.provenanceOnly;
    const artifact = {
      id: existing ? existing.id : newId("art"),
      runId: String(runId),
      name: String(name),
      type: type || "unknown",
      sha256,
      sizeBytes: stat.size,
      parsedAt: now(),
      meta: Object.keys(mergedMeta).length ? mergedMeta : undefined,
    };
    this._maps.artifacts.set(artifact.id, artifact);
    await this._persist("artifacts");
    return { artifact, blobReused };
  }

  async getArtifact(id) {
    await this._ensureReady();
    const rec = this._maps.artifacts.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Artifact not found: ${id}`, { operation: "getArtifact" });
    return rec;
  }

  async listArtifactsByRun(runId) {
    await this._ensureReady();
    return [...this._maps.artifacts.values()].filter((a) => a.runId === String(runId));
  }

  async loadArtifactBytes(id) {
    const artifact = await this.getArtifact(id);
    const bytes = await this.getBlob(artifact.sha256);
    return { artifact, bytes };
  }

  // ---- Runs ----

  async nextRunSequence(projectId) {
    await this._ensureReady();
    const key = `seq:${projectId}`;
    const current = Number(this._maps.meta.get(key) || 0);
    const next = current + 1;
    this._maps.meta.set(key, next);
    await this._persist("meta");
    // Sequence restarts per project, so the storage id includes the project.
    return { seq: next, id: formatRunStorageId(projectId, next), displayId: formatRunId(next) };
  }

  async persistRun(run) {
    await this._ensureReady();
    if (!run || (!run.id && !run.projectId)) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Run requires projectId (or explicit id)", { operation: "persistRun" });
    }
    const id = run.id ? String(run.id) : newId("run");
    const existing = this._maps.runs.get(id);
    const record = {
      id,
      displayId: run.displayId || parseRunStorageId(id).displayId || id,
      projectId: run.projectId,
      designId: run.designId,
      blockId: run.blockId,
      stage: run.stage || "synthesis",
      tool: run.tool || "unknown",
      toolVersion: run.toolVersion,
      startedAt: run.startedAt,
      durationSec: typeof run.durationSec === "number" ? run.durationSec : undefined,
      status: clampStatus(run.status),
      tags: Array.isArray(run.tags) ? run.tags : [],
      notes: run.notes,
      changes: run.changes,
      metrics: run.metrics || {},
      metricSources: run.metricSources || {},
      scenarios: Array.isArray(run.scenarios) ? run.scenarios : undefined,
      scenarioMetrics: run.scenarioMetrics && typeof run.scenarioMetrics === "object" ? run.scenarioMetrics : undefined,
      issues: Array.isArray(run.issues) ? run.issues : [],
      paths: Array.isArray(run.paths) ? run.paths : [],
      clockDomains: Array.isArray(run.clockDomains) ? run.clockDomains : [],
      baselineRunId: run.baselineRunId,
      parentRunId: run.parentRunId,
      filename: run.filename,
      seq: run.seq,
      createdAt: (existing && existing.createdAt) || run.createdAt || now(),
      updatedAt: now(),
      gateStatus: run.gateStatus,
      gateEvaluatedAt: run.gateEvaluatedAt,
      gateReport: run.gateReport,
      signoffStatus: run.signoffStatus,
      signoffReport: run.signoffReport,
      actor: run.actor,
    };
    this._maps.runs.set(id, record);
    await this._persist("runs");
    return record;
  }

  async getRunRecord(id) {
    await this._ensureReady();
    const rec = this._maps.runs.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Run not found: ${id}`, { operation: "getRunRecord" });
    return rec;
  }

  async loadRun(id) {
    const rec = await this.getRunRecord(id);
    const artifacts = await this.listArtifactsByRun(rec.id);
    return { ...rec, artifacts };
  }

  async listRuns(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.runs.values()];
    if (filter.projectId) list = list.filter((r) => r.projectId === filter.projectId);
    if (filter.designId) list = list.filter((r) => r.designId === filter.designId);
    if (filter.blockId) list = list.filter((r) => r.blockId === filter.blockId);
    if (filter.stage) list = list.filter((r) => r.stage === filter.stage);
    if (filter.status) list = list.filter((r) => r.status === filter.status);
    return orderRuns(list);
  }

  async updateRun(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getRunRecord(id);
    const next = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: now(),
    };
    if (patch.status !== undefined) {
      if (!RUN_STATUSES.includes(patch.status)) {
        throw new StorageError(ERROR_CODES.VALIDATION, `Unknown run status: ${patch.status}`, { operation: "updateRun" });
      }
      next.status = patch.status;
    }
    this._maps.runs.set(existing.id, next);
    await this._persist("runs");
    return next;
  }

  async updateRunGateStatus(id, gateStatus, { evaluatedAt, gateReport } = {}) {
    if (!gateStatus) {
      throw new StorageError(ERROR_CODES.VALIDATION, "gateStatus is required", { operation: "updateRunGateStatus" });
    }
    return this.updateRun(id, {
      gateStatus: String(gateStatus),
      gateEvaluatedAt: evaluatedAt || now(),
      ...(gateReport !== undefined ? { gateReport } : {}),
    });
  }

  async deleteRun(id) {
    await this._ensureReady();
    const existing = await this.getRunRecord(id);
    this._maps.runs.delete(existing.id);
    for (const [artId, art] of this._maps.artifacts.entries()) {
      if (art.runId === existing.id) this._maps.artifacts.delete(artId);
    }
    await this._persist("runs");
    await this._persist("artifacts");
    return true;
  }

  /**
   * Ingest a run from either:
   *  - raw/base64 files (parsed via src/adapters/index.js + normalizeRun + mergeRun), OR
   *  - a pre-normalized run payload (with optional files attached as artifacts).
   */
  async ingestRun(input = {}) {
    await this._ensureReady();
    const runPayload = input.run && typeof input.run === "object" ? input.run : input;
    const projectId = input.projectId || runPayload.projectId;
    const designId = input.designId || runPayload.designId;
    const blockId = input.blockId || runPayload.blockId;
    if (!projectId) {
      throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "ingestRun" });
    }

    const files = Array.isArray(input.files) ? input.files : [];
    const hasNormalizedData = !!(
      runPayload.metrics &&
      typeof runPayload.metrics === "object" &&
      (Object.keys(runPayload.metrics).length > 0 ||
        (Array.isArray(runPayload.issues) && runPayload.issues.length > 0) ||
        (Array.isArray(runPayload.paths) && runPayload.paths.length > 0))
    );

    const hasArtifactManifest = Array.isArray(runPayload.artifacts) && runPayload.artifacts.length > 0;
    if (!files.length && !hasNormalizedData && !hasArtifactManifest && !input.metadataOnly) {
      throw new StorageError(
        ERROR_CODES.VALIDATION,
        "At least one EDA file or normalized run payload is required",
        { operation: "ingestRun" }
      );
    }

    let merged = emptyRun({
      tool: input.tool || runPayload.tool || "unknown",
      filename: runPayload.filename || null,
    });

    const parsedFiles = [];
    let parsedDurationSec;
    const scenarios = Array.isArray(runPayload.scenarios) ? [...runPayload.scenarios] : [];
    const seenScenarios = new Set(scenarios.map((s) => String(s && s.name ? s.name : "").toUpperCase()).filter(Boolean));
    let detectedTool = input.tool || runPayload.tool || null;

    for (const file of files) {
      const name = file.name || "artifact";
      const buf = toBuffer(file.content ?? "", file.encoding);
      const text = buf.toString("utf8");
      const det = detectAdapter(text, name);
      const type = file.type || det.type || inferType(name) || "log";
      const fileTool = input.tool || det.tool || undefined;
      let artifactParsed = null;
      if (!hasNormalizedData || file.parse !== false) {
        try {
          artifactParsed = parseArtifact({
            type,
            content: text,
            toolHint: fileTool,
            artifactName: name,
          });
        } catch {
          artifactParsed = null;
        }
      }
      if (!detectedTool && det.tool) detectedTool = det.tool;
      if (!merged.filename) merged.filename = name;

      if (artifactParsed) {
        if (parsedDurationSec === undefined && typeof artifactParsed.durationSec === "number") {
          parsedDurationSec = artifactParsed.durationSec;
        }
        const norm = normalizeRun(artifactParsed, {
          filename: name,
          tool: fileTool || artifactParsed.tool || "unknown",
        });
        if (!hasNormalizedData && norm) {
          const fileStage = input.stage || runPayload.stage || guessStage(fileTool || det.tool || detectedTool || "");
          const res = mergeRun(merged, norm, {
            source: { sourceType: type, sourceArtifactId: name, stage: fileStage },
          });
          merged = res.run;
        }
        const scList = [];
        if (Array.isArray(artifactParsed.scenarios)) scList.push(...artifactParsed.scenarios);
        if (artifactParsed.scenario) scList.push(artifactParsed.scenario);
        for (const sc of scList) {
          if (!sc || !sc.name) continue;
          const key = String(sc.name).toUpperCase();
          if (!seenScenarios.has(key)) {
            seenScenarios.add(key);
            scenarios.push(sc);
          }
        }
      }

      parsedFiles.push({ name, type, buf });
    }

    const seqInfo = input.id || runPayload.id
      ? { seq: input.seq ?? runPayload.seq ?? 0, id: String(input.id || runPayload.id) }
      : await this.nextRunSequence(projectId);

    const tool = detectedTool || merged.tool || "unknown";
    const stage = input.stage || runPayload.stage || guessStage(tool);

    let priorRun = null;
    if (blockId) {
      const priorList = (await this.listRuns({ blockId, stage })).filter((r) => r.id !== seqInfo.id);
      priorRun = priorList.length ? priorList[priorList.length - 1] : null;
    }

    const runToSave = {
      ...runPayload,
      id: seqInfo.id,
      seq: seqInfo.seq,
      projectId,
      designId,
      blockId,
      stage,
      tool,
      toolVersion: input.toolVersion ?? runPayload.toolVersion,
      startedAt: input.startedAt ?? runPayload.startedAt,
      durationSec: input.durationSec ?? runPayload.durationSec ?? parsedDurationSec,
      status: input.status || runPayload.status || "completed",
      tags: Array.isArray(input.tags) ? input.tags : (Array.isArray(runPayload.tags) ? runPayload.tags : []),
      notes: input.notes ?? runPayload.notes,
      metrics: hasNormalizedData ? runPayload.metrics : merged.metrics,
      metricSources: hasNormalizedData ? (runPayload.metricSources || {}) : merged.metricSources,
      issues: hasNormalizedData ? (runPayload.issues || []) : merged.issues,
      paths: hasNormalizedData ? (runPayload.paths || []) : merged.paths,
      clockDomains: hasNormalizedData ? (runPayload.clockDomains || []) : merged.clockDomains,
      scenarios: scenarios.length ? scenarios : undefined,
      scenarioMetrics: hasNormalizedData ? runPayload.scenarioMetrics : merged.scenarioMetrics,
      parentRunId: priorRun ? priorRun.id : runPayload.parentRunId,
      filename: runPayload.filename || merged.filename,
      actor: input.actor || runPayload.actor,
    };

    const runRecord = await this.persistRun(runToSave);
    const artifacts = [];
    for (const pf of parsedFiles) {
      const { artifact, blobReused } = await this.persistArtifact({
        runId: seqInfo.id,
        name: pf.name,
        type: pf.type,
        content: pf.buf,
        meta: { tool },
      });
      artifacts.push({ ...artifact, blobReused });
    }
    // Metadata-only ingestion (upload-cli --no-files, or payloads sent later
    // through the streamed artifact endpoint) must still keep provenance:
    // every artifact declared by the run payload becomes a record, never a
    // fabricated blob.
    const uploadedNames = new Set(artifacts.map((a) => a.name));
    for (const meta of Array.isArray(runPayload.artifacts) ? runPayload.artifacts : []) {
      if (!meta || !meta.name || uploadedNames.has(String(meta.name))) continue;
      const { artifact } = await this.registerArtifact({
        runId: seqInfo.id,
        name: meta.name,
        type: meta.type,
        sha256: meta.sha256,
        sizeBytes: meta.sizeBytes,
        meta: { tool, source: "run-manifest" },
      });
      artifacts.push(artifact);
      uploadedNames.add(String(meta.name));
    }

    const fullRun = { ...runRecord, artifacts };
    return { run: fullRun, priorRun, artifacts, seq: seqInfo.seq, id: seqInfo.id };
  }

  // ---- Baselines ----

  async setBaseline({ blockId, stage, runId, note, reason, actor, gateStatus, promotionType }) {
    await this._ensureReady();
    if (!blockId || !stage || !runId) {
      throw new StorageError(ERROR_CODES.VALIDATION, "blockId, stage and runId are required", {
        operation: "setBaseline",
      });
    }
    const id = `${blockId}:${stage}`;
    const existing = this._maps.baselines.get(id) || null;
    const history = Array.isArray(existing && existing.history) ? existing.history : [];
    const ts = now();
    const record = {
      id,
      blockId: String(blockId),
      stage: String(stage),
      runId: String(runId),
      note: note != null ? String(note) : undefined,
      updatedAt: ts,
      history: [
        ...history,
        {
          runId: String(runId),
          promotedAt: ts,
          previousRunId: existing ? existing.runId : null,
          promotionType: promotionType === "override" ? "override" : "promotion",
          gateStatus: gateStatus || undefined,
          actor: actor || undefined,
          reason: reason != null && String(reason).trim() ? String(reason).trim() : undefined,
        },
      ],
    };
    this._maps.baselines.set(id, record);
    await this._persist("baselines");
    return record;
  }

  async getBaseline(blockId, stage) {
    await this._ensureReady();
    return this._maps.baselines.get(`${blockId}:${stage}`) || null;
  }

  async listBaselines(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.baselines.values()];
    if (filter.blockId) list = list.filter((b) => b.blockId === filter.blockId);
    if (filter.stage) list = list.filter((b) => b.stage === filter.stage);
    return list;
  }

  async clearBaseline(blockId, stage) {
    await this._ensureReady();
    const id = `${blockId}:${stage}`;
    const existed = this._maps.baselines.delete(id);
    if (existed) await this._persist("baselines");
    return existed;
  }

  // ---- Targets / GateConfigs ----

  async setGateConfig({ blockId, stage, targets, baselineRules, policy }) {
    await this._ensureReady();
    if (!blockId || !stage) {
      throw new StorageError(ERROR_CODES.VALIDATION, "blockId and stage are required", {
        operation: "setGateConfig",
      });
    }
    if (targets == null || typeof targets !== "object" || Array.isArray(targets)) {
      throw new StorageError(ERROR_CODES.VALIDATION, "targets must be an object", {
        operation: "setGateConfig",
      });
    }
    if (baselineRules != null && !Array.isArray(baselineRules)) {
      throw new StorageError(ERROR_CODES.VALIDATION, "baselineRules must be an array", {
        operation: "setGateConfig",
      });
    }
    if (policy != null && typeof policy !== "object") {
      throw new StorageError(ERROR_CODES.VALIDATION, "policy must be an object", {
        operation: "setGateConfig",
      });
    }
    const id = `${blockId}:${stage}`;
    const record = {
      id,
      blockId: String(blockId),
      stage: String(stage),
      targets,
      baselineRules: Array.isArray(baselineRules) ? baselineRules : [],
      policy: policy != null && typeof policy === "object" ? policy : undefined,
      updatedAt: now(),
    };
    this._maps.targets.set(id, record);
    await this._persist("targets");
    return record;
  }

  async getGateConfig(blockId, stage) {
    await this._ensureReady();
    return this._maps.targets.get(`${blockId}:${stage}`) || null;
  }

  async listTargets(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.targets.values()];
    if (filter.blockId) list = list.filter((t) => t.blockId === filter.blockId);
    if (filter.stage) list = list.filter((t) => t.stage === filter.stage);
    return list;
  }

  async clearTargets(blockId, stage) {
    await this._ensureReady();
    const id = `${blockId}:${stage}`;
    const existed = this._maps.targets.delete(id);
    if (existed) await this._persist("targets");
    return existed;
  }

  // ---- Waivers ----

  async createWaiver(input = {}) {
    await this._ensureReady();
    if (!input.reason || !String(input.reason).trim()) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Waiver reason is required", { operation: "createWaiver" });
    }
    if (!input.metric && !input.code && !input.stableKey && !input.check && !input.gateId && !input.target) {
      throw new StorageError(
        ERROR_CODES.VALIDATION,
        "Waiver must specify at least one target (target, metric, code, stableKey, check, or gateId)",
        { operation: "createWaiver" }
      );
    }
    const id = input.id ? String(input.id).trim() : newId("waiv");
    const ts = now();
    const kind = input.kind || (input.check ? "check" : input.code || input.stableKey ? "issue" : "metric");
    const target = input.target || input.metric || input.check || input.code || input.stableKey || input.gateId;
    const record = {
      id,
      projectId: input.projectId || undefined,
      designId: input.designId || undefined,
      blockId: input.blockId || undefined,
      stage: input.stage || undefined,
      runId: input.runId || undefined,
      scope: input.scope || "gate",
      scopeKey: input.scopeKey || `${input.projectId || "*"}:${input.blockId || "*"}:${input.stage || "*"}`,
      kind,
      target: String(target),
      metric: input.metric || (kind === "metric" ? String(target) : undefined),
      gateId: input.gateId || undefined,
      code: input.code || undefined,
      stableKey: input.stableKey || undefined,
      check: input.check || (kind === "check" ? String(target) : undefined),
      domain: input.domain || undefined,
      reason: String(input.reason).trim(),
      owner: input.owner || undefined,
      createdBy: input.createdBy || input.approvedBy || input.actor || undefined,
      approvedBy: input.approvedBy || input.owner || input.actor || undefined,
      expiresAt: input.expiresAt || undefined,
      status: input.status === "revoked" ? "revoked" : "active",
      createdAt: ts,
      updatedAt: ts,
    };
    this._maps.waivers.set(id, record);
    await this._persist("waivers");
    return record;
  }

  async getWaiver(id) {
    await this._ensureReady();
    const rec = this._maps.waivers.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Waiver not found: ${id}`, { operation: "getWaiver" });
    return rec;
  }

  async listWaivers(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.waivers.values()];
    if (filter.projectId) list = list.filter((w) => !w.projectId || w.projectId === filter.projectId);
    if (filter.blockId) list = list.filter((w) => !w.blockId || w.blockId === filter.blockId);
    if (filter.stage) list = list.filter((w) => !w.stage || w.stage === filter.stage);
    if (filter.runId) list = list.filter((w) => !w.runId || w.runId === filter.runId);
    if (filter.status) {
      const refTime = Date.now();
      list = list.filter((w) => {
        const expired = w.expiresAt && new Date(w.expiresAt).getTime() <= refTime;
        const eff = w.status === "revoked" ? "revoked" : expired ? "expired" : (w.status || "active");
        return eff === filter.status;
      });
    }
    return list;
  }

  async updateWaiver(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getWaiver(id);
    const next = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: now(),
    };
    this._maps.waivers.set(existing.id, next);
    await this._persist("waivers");
    return next;
  }

  async deleteWaiver(id) {
    await this._ensureReady();
    const existing = await this.getWaiver(id);
    this._maps.waivers.delete(existing.id);
    await this._persist("waivers");
    return true;
  }

  // ---- Workflow Audit Events (append-only) ----

  async appendAuditEvent({
    blockId,
    stage,
    runId,
    action,
    previousState,
    newState,
    reason,
    actor,
    gateSummary,
    baselineRunId,
    at,
  } = {}) {
    await this._ensureReady();
    if (!action) {
      throw new StorageError(ERROR_CODES.VALIDATION, "audit event requires an action", {
        operation: "appendAuditEvent",
      });
    }
    const event = {
      id: this._nextAuditId++,
      blockId: blockId || undefined,
      stage: stage || undefined,
      runId: runId || undefined,
      action,
      timestamp: at || now(),
      previousState: previousState == null ? undefined : previousState,
      newState: newState == null ? undefined : newState,
      reason: reason && String(reason).trim() ? String(reason).trim() : undefined,
      actor: actor || undefined,
      gateSummary: gateSummary || undefined,
      baselineRunId: baselineRunId || undefined,
    };
    this._workflowEvents.push(event);
    await this._persist("workflowEvents");
    return event;
  }

  async listAuditEvents({ runId, blockId, action, limit = 200 } = {}) {
    await this._ensureReady();
    let list = this._workflowEvents;
    if (runId) list = list.filter((e) => e.runId === runId);
    if (blockId) list = list.filter((e) => e.blockId === blockId);
    if (action) list = list.filter((e) => e.action === action);
    const sorted = [...list].sort((a, b) => a.id - b.id);
    const lim = Math.max(1, Number(limit) || 200);
    return sorted.slice(-lim);
  }

  // ---- Experiments ----

  async createExperiment(input = {}) {
    await this._ensureReady();
    if (!input.projectId) {
      throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "createExperiment" });
    }
    const cleanName = String(input.name == null ? "" : input.name).trim();
    if (!cleanName) {
      throw new StorageError(ERROR_CODES.VALIDATION, "experiment name is required", { operation: "createExperiment" });
    }
    const id = input.id ? String(input.id).trim() : newId("exp");
    const runIds = sanitizeRunIds(input.runIds);
    const ts = now();
    const record = {
      id,
      projectId: String(input.projectId),
      name: cleanName,
      designId: input.designId || undefined,
      blockId: input.blockId || undefined,
      stage: input.stage || undefined,
      description: input.description != null ? String(input.description).trim() || undefined : undefined,
      status: input.status && EXPERIMENT_STATUSES.includes(input.status) ? input.status : "DRAFT",
      objective: sanitizeObjective(input.objective),
      baselineRunId: input.baselineRunId && runIds.includes(String(input.baselineRunId)) ? String(input.baselineRunId) : null,
      runIds,
      configuration: input.configuration,
      metadata: input.metadata,
      createdAt: ts,
      updatedAt: ts,
    };
    this._maps.experiments.set(id, record);
    await this._persist("experiments");
    return record;
  }

  async getExperiment(id) {
    await this._ensureReady();
    const rec = this._maps.experiments.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Experiment not found: ${id}`, { operation: "getExperiment" });
    return rec;
  }

  async listExperiments(filter = {}) {
    await this._ensureReady();
    let list = [...this._maps.experiments.values()];
    if (filter.projectId) list = list.filter((e) => e.projectId === filter.projectId);
    if (filter.designId) list = list.filter((e) => e.designId === filter.designId);
    if (filter.blockId) list = list.filter((e) => e.blockId === filter.blockId);
    if (filter.stage) list = list.filter((e) => e.stage === filter.stage);
    if (filter.status) list = list.filter((e) => e.status === filter.status);
    return list;
  }

  async updateExperiment(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getExperiment(id);
    const next = { ...existing };
    const MUTABLE = new Set([
      "name", "description", "stage", "status", "objective",
      "baselineRunId", "runIds", "configuration", "metadata",
    ]);
    for (const [key, value] of Object.entries(patch || {})) {
      if (!MUTABLE.has(key)) {
        throw new StorageError(ERROR_CODES.VALIDATION, `Unknown experiment field: ${key}`, {
          operation: "updateExperiment",
        });
      }
      if (key === "status") {
        if (!EXPERIMENT_STATUSES.includes(value)) {
          throw new StorageError(ERROR_CODES.VALIDATION, `Unknown experiment status: ${value}`, {
            operation: "updateExperiment",
          });
        }
        next.status = value;
      } else if (key === "objective") {
        next.objective = sanitizeObjective(value);
      } else if (key === "runIds") {
        next.runIds = sanitizeRunIds(value);
      } else if (key === "name") {
        const clean = String(value == null ? "" : value).trim();
        if (!clean) {
          throw new StorageError(ERROR_CODES.VALIDATION, "experiment name is required", {
            operation: "updateExperiment",
          });
        }
        next.name = clean;
      } else if (key === "baselineRunId") {
        next.baselineRunId = value ? String(value) : null;
      } else {
        next[key] = value;
      }
    }
    if (next.baselineRunId != null && !next.runIds.includes(next.baselineRunId)) {
      next.baselineRunId = null;
    }
    next.updatedAt = now();
    this._maps.experiments.set(existing.id, next);
    await this._persist("experiments");
    return next;
  }

  async deleteExperiment(id) {
    await this._ensureReady();
    const existing = await this.getExperiment(id);
    this._maps.experiments.delete(existing.id);
    await this._persist("experiments");
    return true;
  }

  // ---- Webhooks ----

  async createWebhook(input = {}) {
    await this._ensureReady();
    if (!input.url || !String(input.url).trim()) {
      throw new StorageError(ERROR_CODES.VALIDATION, "Webhook url is required", { operation: "createWebhook" });
    }
    const format = ["slack", "teams", "json"].includes(input.format) ? input.format : "json";
    const id = input.id ? String(input.id).trim() : newId("wh");
    const ts = now();
    const record = {
      id,
      name: input.name ? String(input.name).trim() : `webhook-${id}`,
      url: String(input.url).trim(),
      format,
      events: Array.isArray(input.events) && input.events.length ? input.events.map(String) : ["*"],
      enabled: input.enabled !== false,
      secret: input.secret ? String(input.secret) : undefined,
      headers: input.headers && typeof input.headers === "object" ? input.headers : undefined,
      createdAt: ts,
      updatedAt: ts,
    };
    this._maps.webhookConfigs.set(id, record);
    await this._persist("webhookConfigs");
    return record;
  }

  async getWebhook(id) {
    await this._ensureReady();
    const rec = this._maps.webhookConfigs.get(String(id));
    if (!rec) throw new StorageError(ERROR_CODES.NOT_FOUND, `Webhook not found: ${id}`, { operation: "getWebhook" });
    return rec;
  }

  async listWebhooks() {
    await this._ensureReady();
    return [...this._maps.webhookConfigs.values()];
  }

  async updateWebhook(id, patch = {}) {
    await this._ensureReady();
    const existing = await this.getWebhook(id);
    const next = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: now(),
    };
    if (patch.format !== undefined && !["slack", "teams", "json"].includes(patch.format)) {
      throw new StorageError(ERROR_CODES.VALIDATION, `Unsupported webhook format: ${patch.format}`, {
        operation: "updateWebhook",
      });
    }
    this._maps.webhookConfigs.set(existing.id, next);
    await this._persist("webhookConfigs");
    return next;
  }

  async deleteWebhook(id) {
    await this._ensureReady();
    const existing = await this.getWebhook(id);
    this._maps.webhookConfigs.delete(existing.id);
    await this._persist("webhookConfigs");
    return true;
  }
}

export function createStore(options = {}) {
  return new FileStore(options);
}
