// Real Caravel Sky130 (Efabless) silicon data bootstrap.
// Lazily loads the real OpenLane signoff artifacts in examples/caravel/ via
// Vite's import.meta.glob so initial bundle stays small and Node tests stay
// isolated from Vite's glob macro.

import {
  createProject, listProjects, deleteProject,
  createDesign, listDesignsByProject, deleteDesign,
  createBlock, listBlocksByDesign, deleteBlock,
  listRunsByProject, listRunsByBlock, persistRun, loadRun, deleteRun,
  listBaselinesByBlock, clearBaseline,
  listTargetsByBlock, clearTargets,
  listExperimentsByProject, deleteExperiment,
  setBaseline, setGateConfig, ingestRun, pruneOrphanedBlobs,
  DEMO_PROJECT_NAME,
} from "../storage/index.js";

export const CARAVEL_PROJECT_NAME = "Caravel Sky130 (Efabless)";
export const CARAVEL_DESIGN_NAME = "caravel_user_project";
export const CARAVEL_MACRO_BLOCK = "user_proj_example";
export const CARAVEL_TOP_BLOCK = "user_project_wrapper";

const SKIP_AUTOSEED_KEY = "vlsi_hub_skip_autoseed";

function getLocalStorageSafe() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // ignore storage restrictions
  }
  return null;
}

export function markAutoSeedSkipped(skip = true) {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    if (skip) ls.setItem(SKIP_AUTOSEED_KEY, "1");
    else ls.removeItem(SKIP_AUTOSEED_KEY);
  } catch {
    // ignore
  }
}

export function isAutoSeedSkipped() {
  const ls = getLocalStorageSafe();
  if (!ls) return false;
  try {
    return ls.getItem(SKIP_AUTOSEED_KEY) === "1";
  } catch {
    return false;
  }
}

function getCaravelGlob() {
  try {
    return import.meta.glob("../../examples/caravel/**/*", { query: "?raw", import: "default" });
  } catch {
    return null;
  }
}

async function loadCaravelBlockFiles(blockFolder) {
  const glob = getCaravelGlob();
  if (!glob) return [];
  const prefix = `/${blockFolder}/`;
  const entries = Object.entries(glob)
    .filter(([p]) => p.includes(prefix))
    .sort(([a], [b]) => a.localeCompare(b));

  const files = [];
  for (const [fullPath, loader] of entries) {
    const name = fullPath.split("/").pop() || fullPath;
    const content = await loader();
    files.push({ name, content: typeof content === "string" ? content : String(content ?? "") });
  }
  // Put openlane.log first so ingestRun extracts OpenROAD tool attribution and log issues.
  files.sort((a, b) => {
    if (a.name === "openlane.log") return -1;
    if (b.name === "openlane.log") return 1;
    return a.name.localeCompare(b.name);
  });
  return files;
}

function parseDurationToSec(str) {
  if (!str) return undefined;
  const m = /(\d+)h(\d+)m(\d+)s/i.exec(String(str));
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseConfigTimestamp(cfg) {
  // OpenLane config format: YY_MM_DD_HH_MM (e.g. 23_07_19_18_14)
  const m = /^(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})$/.exec(String(cfg || "").trim());
  if (!m) return new Date().toISOString();
  return `20${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z`;
}

function parseMetricsCsvRow(text) {
  if (!text) return {};
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return {};
  const headers = lines[0].split(",").map((s) => s.trim());
  const values = lines[1].split(",").map((s) => s.trim());
  const row = {};
  for (let i = 0; i < headers.length; i++) {
    row[headers[i]] = values[i];
  }
  return row;
}

function numOrUndef(val) {
  if (val === undefined || val === null || val === "") return undefined;
  const n = Number(val);
  return Number.isFinite(n) && n !== -1 ? n : undefined;
}

function extractCaravelMetadata(files) {
  const csvEntry = files.find((f) => f.name === "metrics.csv");
  const csv = parseMetricsCsvRow(csvEntry ? csvEntry.content : "");
  return {
    startedAt: parseConfigTimestamp(csv.config),
    durationSec: parseDurationToSec(csv.total_runtime),
    toolVersion: csv.config ? `OpenLane ${csv.config}` : "OpenLane",
    clockPeriod: numOrUndef(csv.CLOCK_PERIOD),
    notes: csv.flow_status
      ? `Real Efabless Caravel Sky130 (${csv.design_name || "block"}) - ${csv.flow_status}`
      : "Real Efabless Caravel Sky130 signoff artifacts",
  };
}

/**
 * Remove any legacy synthetic "Demo - AES Core" project and all of its
 * designs, blocks, runs, baselines, targets, and experiments cleanly.
 */
export async function purgeLegacySyntheticProjects() {
  const projects = await listProjects();
  const legacy = projects.filter((p) => p.name === DEMO_PROJECT_NAME);
  if (!legacy.length) return 0;

  let removed = 0;
  for (const proj of legacy) {
    const projRuns = await listRunsByProject(proj.id).catch(() => []);
    for (const r of projRuns) {
      await deleteRun(r.id).catch(() => {});
    }
    const designs = await listDesignsByProject(proj.id).catch(() => []);
    for (const d of designs) {
      const blocks = await listBlocksByDesign(d.id).catch(() => []);
      for (const b of blocks) {
        const bRuns = await listRunsByBlock(b.id).catch(() => []);
        for (const r of bRuns) await deleteRun(r.id).catch(() => {});
        const bls = await listBaselinesByBlock(b.id).catch(() => []);
        for (const bl of bls) await clearBaseline(b.id, bl.stage).catch(() => {});
        const tgts = await listTargetsByBlock(b.id).catch(() => []);
        for (const tg of tgts) await clearTargets(b.id, tg.stage).catch(() => {});
        await deleteBlock(b.id).catch(() => {});
      }
      await deleteDesign(d.id).catch(() => {});
    }
    const exps = await listExperimentsByProject(proj.id).catch(() => []);
    for (const exp of exps) await deleteExperiment(exp.id).catch(() => {});
    await deleteProject(proj.id).catch(() => {});
    removed += 1;
  }
  await pruneOrphanedBlobs().catch(() => {});
  return removed;
}

async function ensureBlockIngested({ projectId, designId, block, folderName, tags }) {
  const existingRuns = await listRunsByBlock(block.id);
  if (existingRuns.length > 0) {
    const full = await loadRun(existingRuns[0].id).catch(() => existingRuns[0]);
    return full;
  }

  const files = await loadCaravelBlockFiles(folderName);
  if (!files.length) return null;

  const meta = extractCaravelMetadata(files);
  const res = await ingestRun({
    projectId,
    designId,
    blockId: block.id,
    stage: "signoff",
    tool: "openroad",
    toolVersion: meta.toolVersion,
    startedAt: meta.startedAt,
    durationSec: meta.durationSec,
    status: "completed",
    tags,
    notes: meta.notes,
    files,
  });

  const fullRun = await loadRun(res.run.id);
  const clockDomains = (fullRun.clockDomains || []).map((cd) => ({
    ...cd,
    period: cd.period ?? meta.clockPeriod ?? null,
  }));
  const updated = await persistRun({
    ...fullRun,
    clockDomains,
    filename: `${folderName}/openlane.log`,
  });

  await setBaseline({
    blockId: block.id,
    stage: "signoff",
    runId: updated.id,
    note: `Caravel Sky130 ${block.isTop ? "top-level" : "block-level"} baseline`,
  });

  const qor = (updated.metrics && updated.metrics.qor) || {};
  const targets = {};
  if (typeof qor.wns === "number") targets["qor.wns"] = { operator: ">=", value: 0, blocking: true };
  if (typeof qor.tns === "number") targets["qor.tns"] = { operator: ">=", value: 0, blocking: true };
  if (typeof qor.nvp === "number") targets["qor.nvp"] = { operator: "<=", value: 0, blocking: true };
  if (typeof qor.area === "number") targets["qor.area"] = { operator: "<=", value: qor.area, blocking: false };
  await setGateConfig({
    blockId: block.id,
    stage: "signoff",
    targets,
    policy: {
      signoff: {
        power: { limits: { irDropMax: 0.05 } },
      },
    },
  });

  return loadRun(updated.id).catch(() => updated);
}

/**
 * Seed (or heal) the real Efabless Caravel Sky130 project with both
 * Block-Level (user_proj_example, isTop: false) and Top-Level
 * (user_project_wrapper, isTop: true) under caravel_user_project.
 */
export async function seedRealCaravelProject() {
  markAutoSeedSkipped(false);
  await purgeLegacySyntheticProjects();

  const projects = await listProjects();
  let project = projects.find((p) => p.name === CARAVEL_PROJECT_NAME);
  if (!project) {
    project = await createProject({
      name: CARAVEL_PROJECT_NAME,
      description: "Real Efabless Caravel Sky130 open-source silicon (OpenLane signoff artifacts: user_proj_example macro + user_project_wrapper top).",
      technologyNode: "sky130A",
    });
  }

  const designs = await listDesignsByProject(project.id);
  let design = designs.find((d) => d.name.toLowerCase() === CARAVEL_DESIGN_NAME);
  if (!design) {
    design = await createDesign({
      projectId: project.id,
      name: CARAVEL_DESIGN_NAME,
      technologyNode: "sky130A",
    });
  }

  const blocks = await listBlocksByDesign(design.id);
  let macroBlock = blocks.find((b) => b.name === CARAVEL_MACRO_BLOCK);
  if (!macroBlock) {
    macroBlock = await createBlock({ designId: design.id, name: CARAVEL_MACRO_BLOCK, isTop: false });
  }
  let topBlock = blocks.find((b) => b.name === CARAVEL_TOP_BLOCK);
  if (!topBlock) {
    topBlock = await createBlock({ designId: design.id, name: CARAVEL_TOP_BLOCK, isTop: true });
  }

  const macroRun = await ensureBlockIngested({
    projectId: project.id,
    designId: design.id,
    block: macroBlock,
    folderName: CARAVEL_MACRO_BLOCK,
    tags: ["sky130", "block-level", "macro"],
  });
  const topRun = await ensureBlockIngested({
    projectId: project.id,
    designId: design.id,
    block: topBlock,
    folderName: CARAVEL_TOP_BLOCK,
    tags: ["sky130", "top-level", "wrapper"],
  });

  const runs = [macroRun, topRun].filter(Boolean);
  return { project, design, macroBlock, topBlock, runs };
}

let seedingPromise = null;

/**
 * Ensure legacy synthetic demo projects are removed and real Caravel Sky130
 * data is loaded when appropriate. Safe under concurrent calls.
 */
export function ensureRealDataSeeded() {
  if (!seedingPromise) {
    seedingPromise = (async () => {
      await purgeLegacySyntheticProjects();
      const projects = await listProjects();
      if (!projects.length && isAutoSeedSkipped()) {
        return false;
      }
      const caravel = projects.find((p) => p.name === CARAVEL_PROJECT_NAME);
      if (!projects.length) {
        const res = await seedRealCaravelProject();
        return res.runs.length > 0;
      }
      if (!caravel) return false;
      const designs = await listDesignsByProject(caravel.id);
      const design = designs.find((d) => d.name.toLowerCase() === CARAVEL_DESIGN_NAME);
      if (!design) {
        const res = await seedRealCaravelProject();
        return res.runs.length > 0;
      }
      const blocks = await listBlocksByDesign(design.id);
      const macro = blocks.find((b) => b.name === CARAVEL_MACRO_BLOCK);
      const top = blocks.find((b) => b.name === CARAVEL_TOP_BLOCK);
      if (!macro || !top) {
        const res = await seedRealCaravelProject();
        return res.runs.length > 0;
      }
      const macroRuns = await listRunsByBlock(macro.id);
      const topRuns = await listRunsByBlock(top.id);
      if (!macroRuns.length || !topRuns.length) {
        const res = await seedRealCaravelProject();
        return res.runs.length > 0;
      }
      return false;
    })().finally(() => { seedingPromise = null; });
  }
  return seedingPromise;
}
