// Runs store (docs/run-model.md §4, §10). Persists identity + environment +
// metrics + artifact refs in `runs`; issues/paths/clockDomains/artifacts live
// in their own stores indexed by runId. loadRun reassembles the full Run so
// the comparison engine (compareRuns → normalizeRun) consumes it unchanged.

import {
  withStore,
  withStores,
  storeGet,
  storeGetAll,
  storeGetAllIndex,
  storePut,
  storeDelete,
  storeCountIndex,
} from "./db.js";
import { newId, formatRunId, formatRunStorageId, parseRunStorageId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

export const RUN_STATUSES = ["discovered", "running", "completed", "failed", "aborted"];

function now() {
  return new Date().toISOString();
}

function clampStatus(status) {
  return RUN_STATUSES.includes(status) ? status : "completed";
}

/**
 * Persist a run and its full analysis content in one transaction.
 *
 * @param {object} run  full Run (run-model §4): identity, hierarchy refs,
 *   metrics, issues[], paths[], clockDomains[], artifacts[], startedAt, ...
 * @returns {Promise<object>} the stored run record
 */
export async function persistRun(run) {
  if (!run.id && !run.projectId) {
    throw new StorageError(ERROR_CODES.VALIDATION, "Run requires projectId (and id is auto-assigned)", { operation: "persistRun" });
  }
  const id = run.id || newId("run");
  const createdAt = run.createdAt || now();

  const runRecord = {
    id,
    // Human-readable RUN_NNN label. The storage id is globally unique, so the
    // display id is kept separately and never used as a key (workstream A).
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
    baselineRunId: run.baselineRunId,
    parentRunId: run.parentRunId,
    filename: run.filename,
    seq: run.seq,
    createdAt,
    // Run-level engineering gate status (workflow-automation.md §3). Kept
    // independent of `status`: a completed run can hold a FAIL gate status,
    // a failed run always holds NOT_EVALUATED.
    gateStatus: run.gateStatus,
    gateEvaluatedAt: run.gateEvaluatedAt,
  };

  const issues = (run.issues || []).map((i, idx) => ({
    id: i.id || newId("iss"),
    runId: id,
    artifactId: i.artifactId,
    severity: i.severity,
    code: i.code,
    toolCode: i.toolCode || i.code,
    category: i.category,
    message: i.message,
    lineNumber: i.lineNumber,
    fixHint: i.fixHint,
    firstSeenRunId: i.firstSeenRunId,
    lastSeenRunId: i.lastSeenRunId,
    occurrences: typeof i.occurrences === "number" ? i.occurrences : 1,
    stableKey: i.stableKey,
  }));

  const paths = (run.paths || []).map((p, idx) => ({
    id: p.id || newId("path"),
    runId: id,
    pathIndex: typeof p.pathIndex === "number" ? p.pathIndex : idx,
    startpoint: p.startpoint,
    endpoint: p.endpoint,
    clock: p.clock,
    pathGroup: p.pathGroup,
    pathType: p.pathType,
    slack: p.slack,
    violated: !!p.violated,
    logicDelay: p.logicDelay,
    netDelay: p.netDelay,
    scenario: p.scenario,
    stableKey: p.stableKey,
  }));

  const clockDomains = (run.clockDomains || []).map((cd, idx) => ({
    id: cd.id || newId("clk"),
    runId: id,
    name: cd.name,
    period: cd.period,
    wns: cd.wns,
    tns: cd.tns,
    nvp: cd.nvp,
    skew: cd.skew,
    insertionDelay: cd.insertionDelay,
    sinks: cd.sinks,
    source: cd.source,
    isVirtual: !!cd.isVirtual,
  }));

  await withStores(["runs", "issues", "paths", "clockDomains"], "readwrite", async (stores) => {
    const putAll = (store, list) => {
      for (const rec of list) storePut(store, rec);
    };
    // Idempotent re-persist: clear this run's analysis rows first so a live
    // run re-written every poll never accumulates stale/duplicate rows, and a
    // path/issue that disappears on rewrite is not returned by loadRun.
    await storeDeleteIndexed(stores.issues, "runId", id);
    await storeDeleteIndexed(stores.paths, "runId", id);
    await storeDeleteIndexed(stores.clockDomains, "runId", id);
    storePut(stores.runs, runRecord);
    putAll(stores.issues, issues);
    putAll(stores.paths, paths);
    putAll(stores.clockDomains, clockDomains);
  });

  return runRecord;
}

/** Persist many runs in one transaction (bulk seed/import). */
export async function persistRuns(runs) {
  const records = [];
  for (const run of runs) records.push(await persistRun(run));
  return records;
}

export async function getRunRecord(id) {
  const record = await withStore("runs", "readonly", (s) => storeGet(s, id));
  if (!record) throw new StorageError(ERROR_CODES.NOT_FOUND, `Run not found: ${id}`, { operation: "getRunRecord" });
  return record;
}

/**
 * Lightweight status update for a live run. Rewrites only the `runs` record
 * (issues/paths/clockDomains/artifacts are untouched) so Mark Complete /
 * Failed / Cancelled does not churn analysis rows.
 */
export async function updateRunStatus(id, status) {
  if (!RUN_STATUSES.includes(status)) {
    throw new StorageError(ERROR_CODES.VALIDATION, `Unknown run status: ${status}`, { operation: "updateRunStatus" });
  }
  const record = await getRunRecord(id);
  const next = { ...record, status, updatedAt: now() };
  await withStore("runs", "readwrite", (s) => storePut(s, next));
  return next;
}

/**
 * Persist the run-level engineering gate status (workflow-automation.md §3).
 * Never touches execution status - the two dimensions stay independent.
 */
export async function updateRunGateStatus(id, gateStatus, { evaluatedAt } = {}) {
  if (!gateStatus) {
    throw new StorageError(ERROR_CODES.VALIDATION, "gateStatus is required", { operation: "updateRunGateStatus" });
  }
  const record = await getRunRecord(id);
  const next = {
    ...record,
    gateStatus: String(gateStatus),
    gateEvaluatedAt: evaluatedAt || now(),
    updatedAt: now(),
  };
  await withStore("runs", "readwrite", (s) => storePut(s, next));
  return next;
}

/**
 * Replace a run's experiment/metadata tags (experiments.md §3). Tags with an
 * experiment prefix ("experiment:NAME", "exp:NAME", "group:NAME") group the
 * run in the Experiments page; any other tag is plain metadata. Rewrites only
 * the `runs` record - analysis rows and artifacts are untouched.
 */
export async function updateRunTags(id, tags) {
  const record = await getRunRecord(id);
  const next = {
    ...record,
    tags: Array.isArray(tags) ? tags : [],
    updatedAt: now(),
  };
  await withStore("runs", "readwrite", (s) => storePut(s, next));
  return next;
}

/**
 * Load the FULL run (identity + metrics + issues + paths + clockDomains).
 * Shape matches what normalizeRun / compareRuns consume.
 */
export async function loadRun(id) {
  const record = await getRunRecord(id);
  const [issues, paths, clockDomains, artifacts] = await withStores(
    ["issues", "paths", "clockDomains", "artifacts"],
    "readonly",
    (stores) => Promise.all([
      storeGetAllIndex(stores.issues, "runId", id),
      storeGetAllIndex(stores.paths, "runId", id),
      storeGetAllIndex(stores.clockDomains, "runId", id),
      storeGetAllIndex(stores.artifacts, "runId", id),
    ])
  );
  return { ...record, issues, paths, clockDomains, artifacts };
}

export async function deleteRun(id) {
  await withStores(["runs", "issues", "paths", "clockDomains", "artifacts"], "readwrite", (stores) => {
    storeDelete(stores.runs, id);
    storeDeleteIndexed(stores.issues, "runId", id);
    storeDeleteIndexed(stores.paths, "runId", id);
    storeDeleteIndexed(stores.clockDomains, "runId", id);
    storeDeleteIndexed(stores.artifacts, "runId", id);
  });
}

// Delete all records matching an index value by collecting keys then deleting.
async function storeDeleteIndexed(store, indexName, value) {
  const keys = await new Promise((resolve, reject) => {
    const req = store.index(indexName).openKeyCursor(IDBKeyRange.only(value));
    const out = [];
    req.onsuccess = (ev) => {
      const cur = ev.target.result;
      if (cur) { out.push(cur.primaryKey); cur.continue(); }
      else resolve(out);
    };
    req.onerror = () => reject(req.error);
  });
  for (const k of keys) storeDelete(store, k);
}

export async function listRunsByProject(projectId) {
  return withStore("runs", "readonly", (s) => storeGetAllIndex(s, "projectId", projectId));
}

export async function listRunsByDesign(designId) {
  return withStore("runs", "readonly", (s) => storeGetAllIndex(s, "designId", designId));
}

export async function listRunsByBlock(blockId) {
  return withStore("runs", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
}

export async function listRunsByBlockStage(blockId, stage) {
  const runs = await listRunsByBlock(blockId);
  return runs.filter((r) => r.stage === stage);
}

export async function countRunsByBlock(blockId) {
  return withStore("runs", "readonly", (s) => storeCountIndex(s, "blockId", blockId));
}

/**
 * Deterministic run ordering (docs/persistence.md §7).
 * primary: startedAt ?? createdAt (ISO strings sort chronologically),
 * tiebreak: seq, then id.
 */
export function orderRuns(runs) {
  return [...runs].sort((a, b) => {
    const aTime = a.startedAt || a.createdAt || "";
    const bTime = b.startedAt || b.createdAt || "";
    if (aTime !== bTime) return aTime < bTime ? -1 : 1;
    const aSeq = a.seq ?? Number.MAX_SAFE_INTEGER;
    const bSeq = b.seq ?? Number.MAX_SAFE_INTEGER;
    if (aSeq !== bSeq) return aSeq - bSeq;
    return String(a.id).localeCompare(String(b.id));
  });
}

/** Assign the next readable RUN_NNN id + seq for a project (from meta). */
export async function nextRunSequence(projectId) {
  const metaKey = `seq:${projectId}`;
  const current = await withStore("meta", "readonly", (s) => storeGet(s, metaKey));
  const next = (current && current.value ? current.value : 0) + 1;
  await withStore("meta", "readwrite", (s) => storePut(s, { key: metaKey, value: next }));
  return { seq: next, id: formatRunStorageId(projectId, next), displayId: formatRunId(next) };
}

/** Human-readable label for a stored run (never the storage key). */
export function runDisplayId(run) {
  if (!run) return null;
  return run.displayId || parseRunStorageId(run.id).displayId || run.id;
}

/**
 * Runs that may serve as a comparison baseline: everything except the run
 * currently being inspected (it can never be its own baseline).
 */
export function baselineCandidates(runs, currentRunId) {
  return (Array.isArray(runs) ? runs : []).filter((r) => r && r.id !== currentRunId);
}

/**
 * Run display name built from project/design/block/stage + run id - never from
 * the first artifact filename (e.g. cmds.log). Context names are optional: a
 * caller that only has ids still gets a stable, readable label.
 */
export function runDisplayName(run, context = {}) {
  if (!run) return "unknown";
  const hierarchy = [context.projectName, context.designName, context.blockName].filter(Boolean);
  const stage = run.stage ? String(run.stage) : null;
  const id = runDisplayId(run);
  const tool = run.tool && run.tool !== "unknown" ? String(run.tool) : null;
  return [hierarchy.length ? hierarchy.join(" / ") : null, stage, id, tool]
    .filter(Boolean)
    .join(" - ");
}