// Demo-data seeding (docs/persistence.md §10). DEV-ONLY: imports the golden
// run fixtures under a clearly-labeled demo project so persistent history can
// be explored without real EDA files. USER DATA is never seeded here.
//
// Seeding is IDEMPOTENT and SELF-HEALING:
//   - re-runs reuse the existing demo project/design/block (no duplicates),
//   - fixture-id runs that point at stale designs (e.g. from old versions or
//     the Live Run page) are re-pointed at the demo design/block,
//   - empty legacy designs inside the demo project are cleaned up.

import { createProject, listProjects, deleteProject } from "./projects.js";
import { createDesign, listDesignsByProject, deleteDesign } from "./designs.js";
import { getOrCreateTopBlock, listBlocksByDesign, deleteBlock } from "./blocks.js";
import { persistRun, getRunRecord, nextRunSequence, orderRuns, listRunsByDesign } from "./runs.js";
import { setBaseline } from "./baselines.js";
import { setTargets } from "./targets.js";
import { listExperimentsByProject, deleteExperiment } from "./experiments.js";

export const DEMO_PROJECT_NAME = "Demo - AES Core";
export const DEMO_DESIGN_NAME = "aes_core";

/** Case-insensitive design lookup within a project. */
export async function findDesignByName(projectId, name) {
  const ds = await listDesignsByProject(projectId);
  const needle = String(name).toLowerCase();
  return ds.find((d) => d.name.toLowerCase() === needle);
}

/** Resolve (or create) the demo design and its TOP block - idempotent. */
export async function getOrCreateDemoDesign(projectId) {
  const existing = await findDesignByName(projectId, DEMO_DESIGN_NAME);
  const design = existing
    ? existing
    : await createDesign({ projectId, name: DEMO_DESIGN_NAME, technologyNode: "7nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");
  return { design, block };
}

/**
 * Remove designs inside the demo project that are not the demo design and
 * hold no runs (legacy leftovers, e.g. "AES Core" created by Live Run page
 * boot paths). Runs are never deleted; if a legacy design still holds runs
 * they are re-pointed at the demo design/block so history is preserved.
 */
export async function cleanLegacyDemoDesigns(projectId, keepDesignId, targetBlockId) {
  const ds = await listDesignsByProject(projectId);
  for (const d of ds) {
    if (d.id === keepDesignId) continue;
    const runs = await listRunsByDesign(d.id);
    const blocks = await listBlocksByDesign(d.id);
    for (const b of blocks) await deleteBlock(b.id);
    await deleteDesign(d.id);
    for (const r of runs) {
      const existing = await getRunRecord(r.id).catch(() => null);
      if (existing) {
        await persistRun({ ...existing, projectId, designId: keepDesignId, blockId: targetBlockId });
      }
    }
  }
}

/** Import golden run fixtures (tests/fixtures/runs/*.json) as a demo project. */
export async function seedDemoFixtures(fixtureRuns) {
  const all = await listProjects();
  const demos = all.filter((p) => p.name === DEMO_PROJECT_NAME);
  const project = demos[0]
    ? demos[0]
    : await createProject({
        name: DEMO_PROJECT_NAME,
        description: "Imported from tests/fixtures/runs - demo only.",
        technologyNode: "7nm",
      });

  const { design, block } = await getOrCreateDemoDesign(project.id);
  await cleanLegacyDemoDesigns(project.id, design.id, block.id);

  // Merge duplicate demo projects (e.g. two tabs booted concurrently, or
  // legacy Live Run boot paths): their runs are re-pointed at the kept
  // project's demo design/block, then the empty shells are deleted.
  for (const dup of demos.slice(1)) {
    for (const d of await listDesignsByProject(dup.id)) {
      for (const r of await listRunsByDesign(d.id)) {
        const existing = await getRunRecord(r.id).catch(() => null);
        if (existing) {
          await persistRun({ ...existing, projectId: project.id, designId: design.id, blockId: block.id });
        }
      }
      for (const b of await listBlocksByDesign(d.id)) await deleteBlock(b.id);
      await deleteDesign(d.id);
    }
    for (const exp of await listExperimentsByProject(dup.id)) await deleteExperiment(exp.id);
    await deleteProject(dup.id);
  }

  const persisted = [];
  for (const fx of fixtureRuns) {
    const id = fx.id || null;
    const existingRun = id ? await getRunRecord(id).catch(() => null) : null;
    const { seq } = existingRun ? { seq: existingRun.seq } : await nextRunSequence(project.id);
    const priorList = orderRuns(persisted);
    const prior = priorList.length ? priorList[priorList.length - 1] : null;
    const run = {
      id,
      seq,
      projectId: project.id,
      designId: design.id,
      blockId: block.id,
      stage: fx.stage || "synthesis",
      tool: fx.tool || "unknown",
      toolVersion: fx.toolVersion,
      startedAt: fx.startedAt || new Date().toISOString(),
      status: fx.status || "completed",
      tags: fx.tags || [],
      notes: fx.notes,
      metrics: fx.metrics || {},
      issues: fx.issues || [],
      paths: fx.paths || [],
      clockDomains: fx.clockDomains || [],
      parentRunId: prior ? prior.id : existingRun ? existingRun.parentRunId : undefined,
      filename: fx.filename,
    };
    const record = await persistRun(run);
    persisted.push(record);
  }

  // Baseline = earliest seeded run for the block+stage; QoR target = its qor.
  if (persisted.length) {
    const first = orderRuns(persisted)[0];
    const qor = first.metrics?.qor || {};
    await setBaseline({ blockId: block.id, stage: first.stage, runId: first.id, note: "auto (demo seed)" });
    const targets = {};
    if (typeof qor.wns === "number") targets["qor.wns"] = { operator: ">=", value: Math.max(qor.wns, 0), blocking: true };
    if (typeof qor.tns === "number") targets["qor.tns"] = { operator: ">=", value: Math.max(qor.tns, 0), blocking: true };
    if (typeof qor.nvp === "number") targets["qor.nvp"] = { operator: "<=", value: 0, blocking: true };
    if (typeof qor.area === "number") targets["qor.area"] = { operator: "<=", value: qor.area, blocking: true };
    await setTargets({ blockId: block.id, stage: first.stage, targets });
  }

  return { project, design, block, runs: persisted };
}

/**
 * Demo bootstrap for first launch: seed demo data when the DB holds no
 * projects, or heal an empty demo project (e.g. created by the Live Run page
 * before any runs existed). Returns true when seeding ran.
 */
export async function ensureDemoSeeded(fixtureRuns) {
  const ps = await listProjects();
  if (!ps.length) {
    await seedDemoFixtures(fixtureRuns);
    return true;
  }
  const demo = ps.find((p) => p.name === DEMO_PROJECT_NAME);
  if (!demo) return false;
  const design = await findDesignByName(demo.id, DEMO_DESIGN_NAME);
  const hasRuns = design ? (await listRunsByDesign(design.id)).length > 0 : false;
  if (design && hasRuns) return false;
  await seedDemoFixtures(fixtureRuns);
  return true;
}