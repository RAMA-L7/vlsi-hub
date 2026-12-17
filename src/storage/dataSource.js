// Unified Data Source (src/storage/dataSource.js)
// Wraps local IndexedDB storage (src/storage/index.js) and the Team Backend
// client (src/storage/remoteClient.js), plus worker-backed EDA file ingestion
// and canonical-Run-to-UI adapters.

import * as localStore from "./index.js";
import { createRemoteClient } from "./remoteClient.js";
import { parseInWorker } from "../workers/parseClient.js";
import { stripGzExtension } from "../ingestion/live/decompress.js";
import { FIX_HINTS } from "../adapters/fixhints.js";
import { ensureDemoData } from "../bootstrapDemo.js";
import { markAutoSeedSkipped } from "../realData/caravelBootstrap.js";

export const CONNECTION_STORAGE_KEY = "vlsi_hub_connection";

export const DEFAULT_CONNECTION = {
  mode: "local",
  serverUrl: "http://localhost:8787",
  token: "",
  actorName: "local-user",
  actorRole: "engineer",
};

const listeners = new Set();
let cachedClient = null;
let cachedClientKey = null;

function safeGetStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access restrictions
  }
  return null;
}

export function getConnectionConfig() {
  const storage = safeGetStorage();
  if (!storage) return { ...DEFAULT_CONNECTION };
  try {
    const raw = storage.getItem(CONNECTION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONNECTION };
    const parsed = JSON.parse(raw);
    const url = parsed.serverUrl || parsed.baseUrl || DEFAULT_CONNECTION.serverUrl;
    const actorName = (parsed.actor && (parsed.actor.name || parsed.actor.id))
      || parsed.actorName
      || DEFAULT_CONNECTION.actorName;
    const actorRole = (parsed.actor && parsed.actor.role)
      || parsed.actorRole
      || DEFAULT_CONNECTION.actorRole;
    return {
      mode: parsed.mode === "remote" ? "remote" : "local",
      serverUrl: typeof url === "string" && url.trim() ? url.trim() : DEFAULT_CONNECTION.serverUrl,
      baseUrl: typeof url === "string" && url.trim() ? url.trim() : DEFAULT_CONNECTION.serverUrl,
      token: typeof parsed.token === "string" ? parsed.token : "",
      actorName: typeof actorName === "string" && actorName.trim() ? actorName.trim() : DEFAULT_CONNECTION.actorName,
      actorRole: typeof actorRole === "string" && actorRole.trim() ? actorRole.trim() : DEFAULT_CONNECTION.actorRole,
      actor: parsed.actor || { id: actorName, name: actorName, role: actorRole },
      authMethod: parsed.authMethod || "local",
    };
  } catch {
    return { ...DEFAULT_CONNECTION };
  }
}

export function setConnectionConfig(patch) {
  const prev = getConnectionConfig();
  const next = {
    ...prev,
    ...(patch || {}),
  };
  next.mode = next.mode === "remote" ? "remote" : "local";
  const url = String((patch && (patch.serverUrl || patch.baseUrl)) || next.serverUrl || next.baseUrl || DEFAULT_CONNECTION.serverUrl).trim();
  next.serverUrl = url;
  next.baseUrl = url;
  next.token = String(next.token || "");
  next.actorName = String(next.actorName || DEFAULT_CONNECTION.actorName).trim() || "local-user";
  next.actorRole = String(next.actorRole || DEFAULT_CONNECTION.actorRole).trim() || "engineer";
  next.actor = { id: next.actorName, name: next.actorName, role: next.actorRole };

  const storage = safeGetStorage();
  if (storage) {
    try {
      storage.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota/storage errors
    }
  }
  cachedClient = null;
  cachedClientKey = null;
  for (const fn of listeners) {
    try { fn(next); } catch { /* ignore listener errors */ }
  }
  return next;
}

export function subscribeConnection(listener) {
  if (typeof listener !== "function") return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isRemoteMode() {
  return getConnectionConfig().mode === "remote";
}

export function getRemoteClient(cfgOverride = null) {
  const cfg = cfgOverride || getConnectionConfig();
  const key = `${cfg.serverUrl}|${cfg.token || ""}`;
  if (!cfgOverride && cachedClient && cachedClientKey === key) {
    return cachedClient;
  }
  const client = createRemoteClient({
    baseUrl: cfg.serverUrl || DEFAULT_CONNECTION.serverUrl,
    token: cfg.token || undefined,
  });
  if (!cfgOverride) {
    cachedClient = client;
    cachedClientKey = key;
  }
  return client;
}

export async function testRemoteConnection(cfgOverride = null) {
  const cfg = cfgOverride || getConnectionConfig();
  const client = getRemoteClient(cfg);
  const health = await client.health();
  let auth = null;
  try {
    auth = await client.authMe();
  } catch {
    auth = null;
  }
  return { ok: true, health, auth };
}

// Unified storage operations (local IndexedDB or remote server)

export async function listProjects() {
  if (isRemoteMode()) return getRemoteClient().listProjects();
  return localStore.listProjects();
}

export async function createProject(data) {
  if (isRemoteMode()) return getRemoteClient().createProject(data);
  markAutoSeedSkipped(false);
  return localStore.createProject(data);
}

export async function clearWorkspaceData() {
  if (!isRemoteMode()) {
    markAutoSeedSkipped(true);
    await localStore.clearAllStores();
  }
  return { cleared: true };
}

export async function listDesignsByProject(projectId) {
  if (isRemoteMode()) return getRemoteClient().listDesigns(projectId);
  return localStore.listDesignsByProject(projectId);
}

export async function createDesign(data) {
  if (isRemoteMode()) return getRemoteClient().createDesign(data);
  return localStore.createDesign(data);
}

export async function listBlocksByDesign(designId) {
  if (isRemoteMode()) return getRemoteClient().listBlocks(designId);
  return localStore.listBlocksByDesign(designId);
}

export async function createBlock(data) {
  if (isRemoteMode()) return getRemoteClient().createBlock(data);
  return localStore.createBlock(data);
}

export async function getOrCreateTopBlock(designId, name = "TOP") {
  if (isRemoteMode()) {
    const blocks = await getRemoteClient().listBlocks(designId);
    const existing = blocks.find((b) => String(b.name).toLowerCase() === String(name).toLowerCase());
    if (existing) return existing;
    return getRemoteClient().createBlock({ designId, name });
  }
  return localStore.getOrCreateTopBlock(designId, name);
}

export function orderRuns(runs) {
  return localStore.orderRuns(runs || []);
}

export function runDisplayName(run, context = {}) {
  return localStore.runDisplayName(run, context);
}

export function baselineCandidates(runs, currentRunId) {
  return localStore.baselineCandidates(runs, currentRunId);
}

export async function listRunsByBlock(blockId) {
  if (isRemoteMode()) return getRemoteClient().listRuns({ blockId });
  return localStore.listRunsByBlock(blockId);
}

export async function listRunsByProject(projectId) {
  if (isRemoteMode()) return getRemoteClient().listRuns({ projectId });
  return localStore.listRunsByProject(projectId);
}

export async function loadRun(runId) {
  if (isRemoteMode()) return getRemoteClient().getRun(runId);
  return localStore.loadRun(runId);
}

export async function deleteRun(runId) {
  if (isRemoteMode()) return getRemoteClient().deleteRun(runId);
  return localStore.deleteRun(runId);
}

export async function ingestRun(input) {
  if (isRemoteMode()) {
    const cfg = getConnectionConfig();
    return getRemoteClient().ingestRun({
      ...input,
      actor: cfg.actorName,
    });
  }
  return localStore.ingestRun(input);
}

export async function updateRunTags(runId, tags) {
  if (isRemoteMode()) return getRemoteClient().updateRunTags(runId, tags);
  return localStore.updateRunTags(runId, tags);
}

export async function listArtifactsByRun(runId) {
  if (isRemoteMode()) return getRemoteClient().listArtifactsByRun(runId);
  return localStore.listArtifactsByRun(runId);
}

export async function loadArtifactBytes(id) {
  if (isRemoteMode()) return getRemoteClient().loadArtifactBytes(id);
  return localStore.loadArtifactBytes(id);
}

export async function getBaseline(blockId, stage) {
  if (isRemoteMode()) return getRemoteClient().getBaseline(blockId, stage);
  return localStore.getBaseline(blockId, stage);
}

export async function setBaseline(data) {
  if (isRemoteMode()) return getRemoteClient().setBaseline(data);
  return localStore.setBaseline(data);
}

export async function getTargets(blockId, stage) {
  if (isRemoteMode()) return getRemoteClient().getTargets(blockId, stage);
  return localStore.getTargets(blockId, stage);
}

export async function setTargets(data) {
  if (isRemoteMode()) return getRemoteClient().setGateConfig(data);
  return localStore.setTargets(data);
}

export async function setGateConfig(data) {
  if (isRemoteMode()) return getRemoteClient().setGateConfig(data);
  return localStore.setGateConfig(data);
}

export async function getGateConfig(blockId, stage) {
  if (isRemoteMode()) return getRemoteClient().getGateConfig(blockId, stage);
  return localStore.getGateConfig(blockId, stage);
}

export async function listWaivers(filter = {}) {
  if (isRemoteMode()) return getRemoteClient().listWaivers(filter);
  return localStore.listWaivers(filter);
}

export async function createWaiver(data) {
  if (isRemoteMode()) return getRemoteClient().createWaiver(data);
  return localStore.createWaiver(data);
}

export async function revokeWaiver(id, opts = {}) {
  if (isRemoteMode()) return getRemoteClient().revokeWaiver(id, opts);
  return localStore.revokeWaiver(id, opts);
}

export async function listExperimentsByBlock(blockId) {
  if (isRemoteMode()) return getRemoteClient().listExperiments({ blockId });
  return localStore.listExperimentsByBlock(blockId);
}

export async function createExperiment(data) {
  if (isRemoteMode()) return getRemoteClient().createExperiment(data);
  return localStore.createExperiment(data);
}

export async function addExperimentRuns(id, runIds) {
  if (isRemoteMode()) return getRemoteClient().addExperimentRuns(id, runIds);
  return localStore.addExperimentRuns(id, runIds);
}

export async function removeExperimentRun(id, runId) {
  if (isRemoteMode()) return getRemoteClient().removeExperimentRun(id, runId);
  return localStore.removeExperimentRun(id, runId);
}

export async function setExperimentBaseline(id, runId) {
  if (isRemoteMode()) return getRemoteClient().setExperimentBaseline(id, runId);
  return localStore.setExperimentBaseline(id, runId);
}

export async function setExperimentStatus(id, status) {
  if (isRemoteMode()) return getRemoteClient().setExperimentStatus(id, status);
  return localStore.setExperimentStatus(id, status);
}

export async function setExperimentObjective(id, objective) {
  if (isRemoteMode()) return getRemoteClient().setExperimentObjective(id, objective);
  return localStore.setExperimentObjective(id, objective);
}

export async function deleteExperiment(id) {
  if (isRemoteMode()) return getRemoteClient().deleteExperiment(id);
  return localStore.deleteExperiment(id);
}

export async function loadExperimentRuns(id) {
  if (isRemoteMode()) return getRemoteClient().loadExperimentRuns(id);
  return localStore.loadExperimentRuns(id);
}

/**
 * Resolve or ensure a default { project, design, block } context and load its
 * full persisted runs in chronological order.
 */
export async function resolveBlockContext({ projectId, designId, blockId } = {}) {
  if (!isRemoteMode()) {
    await ensureDemoData().catch(() => {});
  }
  const projects = await listProjects();
  if (!projects.length) {
    return { projects: [], designs: [], blocks: [], project: null, design: null, block: null, runs: [] };
  }
  const project = (projectId && projects.find((p) => p.id === projectId)) || projects[0];
  const designs = await listDesignsByProject(project.id);
  const design = (designId && designs.find((d) => d.id === designId)) || designs[0] || null;
  const rawBlocks = design ? await listBlocksByDesign(design.id) : [];
  const blocks = [...rawBlocks].sort((a, b) => {
    if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
  const block = (blockId && blocks.find((b) => b.id === blockId)) || blocks[0] || null;

  let runs = [];
  if (block) {
    const rawRuns = orderRuns(await listRunsByBlock(block.id));
    runs = await Promise.all(rawRuns.map((r) => loadRun(r.id).catch(() => r)));
  }
  return { projects, designs, blocks, project, design, block, runs };
}

/**
 * Ensure a writable { projectId, designId, blockId } exists when uploading
 * files before any project was created (e.g. fresh remote server).
 */
export async function ensureTargetBlock({ projectId, designId, blockId } = {}) {
  if (projectId && designId && blockId) {
    return { projectId, designId, blockId };
  }
  const ctx = await resolveBlockContext({ projectId, designId, blockId });
  let proj = ctx.project;
  if (!proj) {
    proj = await createProject({ name: "Workspace", description: "Default VLSI Hub project" });
  }
  let design = ctx.design;
  if (!design) {
    design = await createDesign({ projectId: proj.id, name: "top_design" });
  }
  let block = ctx.block;
  if (!block) {
    block = await getOrCreateTopBlock(design.id, "TOP");
  }
  return { projectId: proj.id, designId: design.id, blockId: block.id };
}

/**
 * Parse one or more uploaded EDA files (.log, .rpt, .txt, .gz) off the main
 * thread via parseInWorker, then persist each as a canonical Run via ingestRun
 * so Overview, Log Analyzer, Timing Viewer, Workspace, Signoff, and Comparison
 * all see the newly ingested run(s).
 */
export async function parseAndIngestFiles({
  files = [],
  projectId,
  designId,
  blockId,
  stage,
  toolHint,
  onProgress,
  multiAsSeparateRuns = false,
} = {}) {
  if (!files.length) return { runs: [], workerResult: null };

  const target = await ensureTargetBlock({ projectId, designId, blockId });
  const workerResult = await parseInWorker({
    files,
    toolHint: toolHint || null,
    onProgress,
  });

  const remote = isRemoteMode();
  const prepareRemoteFile = (f, idx) => {
    const parsedItem = workerResult.results && workerResult.results[idx];
    if (parsedItem && typeof parsedItem.text === "string") {
      return { name: stripGzExtension(f.name), content: parsedItem.text };
    }
    return { name: stripGzExtension(f.name), content: typeof f.content === "string" ? f.content : "" };
  };

  const ingestedRuns = [];
  if (multiAsSeparateRuns) {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const parsedItem = workerResult.results && workerResult.results[i];
      const fileTool = (parsedItem && parsedItem.detectedTool) || workerResult.tool || undefined;
      const payloadFiles = remote ? [prepareRemoteFile(f, i)] : [f];
      const res = await ingestRun({
        projectId: target.projectId,
        designId: target.designId,
        blockId: target.blockId,
        stage,
        tool: fileTool,
        files: payloadFiles,
      });
      const full = await loadRun(res.run.id).catch(() => res.run);
      ingestedRuns.push(full);
    }
  } else {
    const payloadFiles = remote
      ? files.map((f, i) => prepareRemoteFile(f, i))
      : files;
    const res = await ingestRun({
      projectId: target.projectId,
      designId: target.designId,
      blockId: target.blockId,
      stage,
      tool: workerResult.tool || undefined,
      files: payloadFiles,
    });
    const full = await loadRun(res.run.id).catch(() => res.run);
    ingestedRuns.push(full);
  }

  return { runs: ingestedRuns, workerResult, target };
}

// Canonical Run -> UI view adapters (never fabricate missing values)

export function formatDurationSec(sec) {
  if (typeof sec !== "number" || Number.isNaN(sec)) return undefined;
  const s = Math.max(0, Math.round(sec));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function runToUiLog(run) {
  if (!run) return null;
  const qor = run.metrics?.qor || {};
  const timing = run.metrics?.timing || {};
  const wns = qor.wns ?? timing.wns;
  const tns = qor.tns ?? timing.tns;
  const nvp = qor.nvp ?? timing.nvp;

  const entries = (run.issues || []).map((iss, idx) => {
    const code = iss.code || iss.toolCode || null;
    return {
      id: iss.id || String(idx),
      line_number: iss.lineNumber ?? iss.line_number ?? 0,
      severity: iss.severity || "info",
      code,
      // Grouping identity: vendor/family code when present, otherwise the
      // normalized message (never an arbitrary 50-char prefix).
      group_key: iss.stableKey || code || null,
      message: iss.message || "",
      tool: run.tool || "unknown",
      category: iss.category || null,
      fix_hint: iss.fixHint || iss.fix_hint || (code ? FIX_HINTS[code] || null : null),
      occurrences: typeof iss.occurrences === "number" ? iss.occurrences : 1,
    };
  });

  const errors = entries.filter((e) => e.severity === "error").length;
  const warnings = entries.filter((e) => e.severity === "warning").length;
  const infos = entries.filter((e) => e.severity === "info").length;

  const stats = {};
  if (qor.cells !== undefined) stats.cells = Number(qor.cells).toLocaleString();
  if (qor.area !== undefined) stats.area = Number(qor.area).toLocaleString();
  if (qor.nets !== undefined) stats.nets = Number(qor.nets).toLocaleString();
  if (wns !== undefined) stats.wns = wns;
  if (tns !== undefined) stats.tns = tns;
  if (nvp !== undefined) stats.nvp = nvp;
  if (run.durationSec !== undefined) stats.elapsed = formatDurationSec(run.durationSec);
  if (run.startedAt) stats.date = String(run.startedAt).slice(0, 10);

  return {
    run_id: run.id,
    display_id: run.displayId || run.id,
    display_name: localStore.runDisplayName(run),
    filename: run.filename || `${run.id}.log`,
    tool: run.tool || "unknown",
    stage: run.stage,
    stats,
    summary: {
      tool: run.tool || "unknown",
      errors,
      warnings,
      infos,
      total: entries.length,
    },
    entries,
  };
}

export function runToUiTiming(run) {
  if (!run) return null;
  const qor = run.metrics?.qor || {};
  const timing = run.metrics?.timing || {};
  const paths = (run.paths || []).map((p, idx) => ({
    path_id: p.pathIndex ?? p.path_id ?? idx,
    startpoint: p.startpoint,
    endpoint: p.endpoint,
    clock: p.clock || null,
    path_group: p.pathGroup || p.path_group || null,
    slack: p.slack,
    path_type: p.pathType || p.path_type || "setup",
    violated: !!p.violated,
    scenario: p.scenario || null,
    logicDelay: p.logicDelay,
    netDelay: p.netDelay,
  }));

  const clock_domains = (run.clockDomains || []).map((cd) => ({
    name: cd.name,
    period: cd.period ?? null,
    wns: cd.wns ?? null,
    tns: cd.tns ?? null,
    nvp: cd.nvp ?? 0,
  }));

  // Per-scenario rollup (never fabricated: only scenarios present on the run).
  const scenario_metrics = Object.entries(run.scenarioMetrics || {}).map(([name, e]) => ({
    name,
    wns: e && e.wns !== undefined ? e.wns : null,
    tns: e && e.tns !== undefined ? e.tns : null,
    nvp: e && e.nvp !== undefined ? e.nvp : null,
    holdWns: e && e.holdWns !== undefined ? e.holdWns : null,
    holdTns: e && e.holdTns !== undefined ? e.holdTns : null,
    holdNvp: e && e.holdNvp !== undefined ? e.holdNvp : null,
  }));

  const wns = timing.wns ?? qor.wns ?? null;
  const tns = timing.tns ?? qor.tns ?? null;
  const nvp = timing.nvp ?? qor.nvp ?? paths.filter((p) => p.violated).length;
  const clockPeriod = clock_domains.find((cd) => typeof cd.period === "number");

  return {
    run_id: run.id,
    display_id: run.displayId || run.id,
    display_name: localStore.runDisplayName(run),
    filename: run.filename || `${run.id}.rpt`,
    tool: run.tool || "unknown",
    wns,
    tns,
    nvp,
    paths,
    clock_domains,
    scenario_metrics,
    clock_period: clockPeriod ? clockPeriod.period : null,
    clock_period_domain: clockPeriod ? clockPeriod.name : null,
    elapsed: formatDurationSec(run.durationSec),
  };
}
