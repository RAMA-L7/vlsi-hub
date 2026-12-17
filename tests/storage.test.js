// Storage layer tests (docs/persistence.md). Runs against fake-indexeddb so
// the same browser-oriented code is exercised under the Node test runner.
// Coverage: project/design/block CRUD, run persist/load/round-trip, artifact
// SHA-256 + content dedup, history ordering + out-of-order imports, baseline
// set/clear, and comparison integrity across persisted runs.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import "fake-indexeddb/auto";
import {
  closeDB,
  deleteDB,
  createProject,
  getProject,
  listProjects,
  createDesign,
  createBlock,
  listDesignsByProject,
  listBlocksByDesign,
  persistRun,
  loadRun,
  listRunsByBlock,
  listRunsByBlockStage,
  orderRuns,
  nextRunSequence,
  ingestRun,
  persistArtifact,
  getArtifact,
  listArtifactsByRun,
  loadArtifactBytes,
  deleteRun,
  updateRunTags,
  setBaseline,
  getBaseline,
  clearBaseline,
  setTargets,
  getTargets,
  seedDemoFixtures,
  ensureDemoSeeded,
  findDesignByName,
  getOrCreateDemoDesign,
  hashArtifactContent,
  StorageError,
  ERROR_CODES,
} from "../src/storage/index.js";
import { compareRuns } from "../src/analysis/comparison/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readFixture(name) {
  return JSON.parse(readFileSync(path.join(__dirname, "fixtures", "runs", `${name}.json`), "utf8"));
}

// ── Fixture helpers ───────────────────────────────────────────────────────────

const baseFixture = () => readFixture("run-001");
const fixtureNames = ["run-001", "run-002", "run-regression", "run-improvement", "run-mixed"];

async function makeProject() {
  return createProject({ name: `Proj ${Math.random().toString(36).slice(2, 8)}`, technologyNode: "7nm" });
}

async function makeProjectWithBlock() {
  const p = await makeProject();
  const d = await createDesign({ projectId: p.id, name: "aes_core" });
  const b = await createBlock({ designId: d.id, name: "TOP", isTop: true });
  return { p, d, b };
}

function toRun(fx, overrides = {}) {
  return { ...fx, ...overrides };
}

// ── Setup / teardown: fresh database per test file ────────────────────────────

before(async () => {
  await closeDB();
  await deleteDB();
});

// Fresh database per test - tests share fixture ids ("run-001") so state must
// not leak across tests.
beforeEach(async () => {
  await closeDB();
  await deleteDB();
});

after(async () => {
  await closeDB();
  await deleteDB();
});

test("storage: project CRUD", async () => {
  const p = await createProject({ name: "AES", description: "desc", technologyNode: "7nm" });
  assert.ok(p.id.startsWith("proj_"));
  const got = await getProject(p.id);
  assert.equal(got.name, "AES");
  assert.equal(got.technologyNode, "7nm");

  const list = await listProjects();
  assert.ok(list.some((x) => x.id === p.id));

  const updated = await createProject({ name: "AES2" });
  assert.notEqual(updated.id, p.id);
  assert.equal(updated.name, "AES2");
});

test("storage: project requires a name", async () => {
  await assert.rejects(() => createProject({ name: "   " }), (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION);
});

test("storage: design + block hierarchy", async () => {
  const p = await makeProject();
  const d = await createDesign({ projectId: p.id, name: "top" });
  const b = await createBlock({ designId: d.id, name: "blockA" });
  assert.ok(b.id.startsWith("block_"));
  const blocks = await listBlocksByDesign(d.id);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].id, b.id);
});

test("storage: ingestRun merges scenario banners across artifacts (deduped, preserved)", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const { run } = await ingestRun({
    projectId: p.id,
    designId: d.id,
    blockId: b.id,
    stage: "sta",
    tool: "primetime",
    files: [
      { name: "timing_ss.rpt", content: "  Scenario : ss_0p72V_125C\nStartpoint: A/Q\nEndpoint: B/D\nPath Group: clk_core\nPath Type: max\nslack (MET) 0.5" },
      { name: "timing_ff.rpt", content: "  Scenario : ff_0p88V_-40C\nStartpoint: A/Q\nEndpoint: B/D\nPath Group: clk_core\nPath Type: max\nslack (MET) 0.5" },
      { name: "timing_ss_dup.rpt", content: "  Scenario : ss_0p72V_125C\nStartpoint: A/Q\nEndpoint: B/D\nPath Group: clk_core\nPath Type: max\nslack (MET) 0.5" },
    ],
  });
  assert.deepEqual(run.scenarios.map((s) => s.name), ["ss_0p72V_125C", "ff_0p88V_-40C"]);
  assert.equal(run.scenarios[0].voltageC, 0.72);
  const loaded = await loadRun(run.id);
  assert.deepEqual(loaded.scenarios.map((s) => s.name), ["ss_0p72V_125C", "ff_0p88V_-40C"]);
});

test("storage: ingestRun without scenario banners leaves run.scenarios absent", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const { run } = await ingestRun({
    projectId: p.id,
    designId: d.id,
    blockId: b.id,
    stage: "sta",
    tool: "primetime",
    files: [{ name: "timing.rpt", content: "Startpoint: A/Q\nEndpoint: B/D\nPath Group: clk_core\nPath Type: max\nslack (MET) 0.5" }],
  });
  assert.equal(run.scenarios, undefined);
});

test("storage: seeding is idempotent - no duplicate designs, runs preserved", async () => {
  const fx = [baseFixture(), readFixture("run-002")];
  const a = await seedDemoFixtures(fx);
  const b = await seedDemoFixtures(fx);
  assert.equal(a.project.id, b.project.id);
  const ds = await listDesignsByProject(b.project.id);
  assert.equal(ds.length, 1);
  assert.equal(ds[0].name, "aes_core");
  const blocks = await listBlocksByDesign(ds[0].id);
  assert.equal(blocks.length, 1);
  assert.equal((await listRunsByBlock(blocks[0].id)).length, 2);
});

test("storage: seeding heals runs stranded under a legacy demo design", async () => {
  const fx = [baseFixture(), readFixture("run-002")];
  const a = await seedDemoFixtures(fx);
  const legacy = await createDesign({ projectId: a.project.id, name: "AES Core", technologyNode: "7nm" });
  const legacyBlock = await createBlock({ designId: legacy.id, name: "TOP", isTop: true });
  const { run } = await ingestRun({
    projectId: a.project.id,
    designId: legacy.id,
    blockId: legacyBlock.id,
    stage: "synthesis",
    tool: "design_compiler",
    files: [{ name: "synth.log", content: "Info: Finished design rule checking\n" }],
  });
  const b = await seedDemoFixtures(fx);
  const ds = await listDesignsByProject(b.project.id);
  assert.equal(ds.length, 1, "legacy design removed");
  const design = await findDesignByName(b.project.id, "aes_core");
  const block = (await listBlocksByDesign(design.id))[0];
  const runIds = (await listRunsByBlock(block.id)).map((r) => r.id);
  assert.ok(runIds.includes(run.id), "stranded run re-pointed to demo block");
  assert.equal(runIds.length, 3);
});

test("storage: ensureDemoSeeded seeds only when DB is empty or demo is empty", async () => {
  assert.equal(await ensureDemoSeeded([baseFixture()]), true);
  assert.equal(await ensureDemoSeeded([baseFixture()]), false, "demo exists with design → no-op");
  const { project } = await makeProject();
  assert.equal(await ensureDemoSeeded([baseFixture()]), false, "user project present → no-op");
});

test("storage: seeding merges duplicate demo projects (runs re-pointed, shells removed)", async () => {
  const dup = await createProject({ name: "Demo - AES Core", technologyNode: "7nm" });
  const dupDesign = await createDesign({ projectId: dup.id, name: "AES Core", technologyNode: "7nm" });
  const dupBlock = await createBlock({ designId: dupDesign.id, name: "TOP", isTop: true });
  const { run } = await ingestRun({
    projectId: dup.id,
    designId: dupDesign.id,
    blockId: dupBlock.id,
    stage: "synthesis",
    tool: "design_compiler",
    files: [{ name: "synth.log", content: "Information: WNS = -0.5 ns\n" }],
  });
  await seedDemoFixtures([baseFixture(), readFixture("run-002")]);
  const projects = await listProjects();
  assert.equal(projects.filter((p) => p.name === "Demo - AES Core").length, 1, "duplicate project merged");
  const kept = projects.find((p) => p.name === "Demo - AES Core");
  const design = await findDesignByName(kept.id, "aes_core");
  const block = (await listBlocksByDesign(design.id))[0];
  const runIds = (await listRunsByBlock(block.id)).map((r) => r.id);
  assert.ok(runIds.includes(run.id), "duplicate project's run re-pointed");
  assert.equal(runIds.length, 3);
});

test("storage: persistRun + loadRun round-trips full Run", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const fx = baseFixture();
  const run = toRun(fx, {
    projectId: p.id,
    designId: d.id,
    blockId: b.id,
    stage: "synthesis",
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  await persistRun(run);

  const loaded = await loadRun(run.id);
  assert.equal(loaded.id, run.id);
  assert.equal(loaded.projectId, p.id);
  assert.equal(loaded.stage, "synthesis");
  assert.equal(loaded.tool, "design_compiler");
  assert.equal(loaded.metrics.qor.area, 12450);
  assert.equal(loaded.metrics.qor.wns, -0.321);

  // issues carry stableKey
  assert.ok(loaded.issues.length >= 5);
  for (const i of loaded.issues) {
    assert.ok(i.stableKey, `issue missing stableKey: ${JSON.stringify(i)}`);
    assert.equal(i.runId, run.id);
  }

  // paths carry stableKey
  assert.ok(loaded.paths.length >= 1);
  for (const pt of loaded.paths) {
    assert.ok(pt.stableKey, "path missing stableKey");
    assert.equal(pt.runId, run.id);
  }

  // clockDomains (if any) are linked
  for (const cd of loaded.clockDomains) assert.equal(cd.runId, run.id);
});

test("storage: persisted run is equivalent for comparison", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const a = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis", startedAt: "2026-01-01T00:00:00.000Z" });
  const c = toRun(readFixture("run-002"), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis", startedAt: "2026-01-02T00:00:00.000Z" });
  await persistRun(a);
  await persistRun(c);

  const la = await loadRun(a.id);
  const lc = await loadRun(c.id);
  const fresh = compareRuns(a, c);
  const persisted = compareRuns(la, lc);
  assert.equal(persisted.class, fresh.class);
  assert.deepEqual(persisted.metricChanges.map((m) => m.metric), fresh.metricChanges.map((m) => m.metric));
});

test("storage: artifact hashing is over actual bytes + content dedup", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis" });
  await persistRun(run);

  const content = "module aes();\nendmodule\n";
  const a1 = await persistArtifact({ runId: run.id, name: "rtl.v", type: "log", content });
  const a2 = await persistArtifact({ runId: run.id, name: "copy.v", type: "log", content });

  assert.equal(a1.artifact.sha256, a2.artifact.sha256);
  assert.equal(a1.artifact.sizeBytes, Buffer.byteLength(content));
  assert.equal(a2.blobReused, true);

  // different content → different hash
  const a3 = await persistArtifact({ runId: run.id, name: "other.v", type: "log", content: "module b();\nendmodule\n" });
  assert.notEqual(a1.artifact.sha256, a3.artifact.sha256);

  const list = await listArtifactsByRun(run.id);
  assert.equal(list.length, 3);
});

test("storage: hashArtifactContent supports bytes, string, typed arrays", async () => {
  const s = "module aes()\nendmodule\n";
  const h1 = await hashArtifactContent(s);
  const h2 = await hashArtifactContent(new TextEncoder().encode(s));
  assert.equal(h1.sha256, h2.sha256);
  assert.equal(h1.sizeBytes, h2.sizeBytes);
});

test("storage: loadArtifactBytes returns original bytes", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis" });
  await persistRun(run);
  const content = new TextEncoder().encode("hello artifact");
  const { artifact } = await persistArtifact({ runId: run.id, name: "a.txt", type: "log", content });
  const { bytes } = await loadArtifactBytes(artifact.id);
  assert.deepEqual(new Uint8Array(bytes), new Uint8Array(content));
});

test("storage: runs ordered by startedAt then seq (out-of-order import)", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  // Import latest first, then earliest - ordering must be chronological.
  const late = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "sta", startedAt: "2026-03-01T00:00:00.000Z", metrics: { qor: { wns: -0.5 } } });
  const early = toRun(readFixture("run-002"), { projectId: p.id, designId: d.id, blockId: b.id, stage: "sta", startedAt: "2026-01-01T00:00:00.000Z", metrics: { qor: { wns: -0.9 } } });
  await persistRun(late);
  await persistRun(early);

  const ordered = orderRuns(await listRunsByBlockStage(b.id, "sta"));
  assert.equal(ordered.length, 2);
  assert.equal(ordered[0].id, early.id);
  assert.equal(ordered[1].id, late.id);
});

test("storage: identical startedAt ties broken by seq", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const r1 = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "sta", startedAt: "2026-02-02T00:00:00.000Z" });
  const r2 = toRun(readFixture("run-002"), { projectId: p.id, designId: d.id, blockId: b.id, stage: "sta", startedAt: "2026-02-02T00:00:00.000Z" });
  await persistRun(r1);
  await persistRun(r2);
  const ordered = orderRuns(await listRunsByBlockStage(b.id, "sta"));
  assert.equal(ordered[0].id, r1.id);
  assert.equal(ordered[1].id, r2.id);
});

test("storage: nextRunSequence is monotonic per project", async () => {
  const p = await makeProject();
  const a = await nextRunSequence(p.id);
  const b = await nextRunSequence(p.id);
  assert.equal(b.seq, a.seq + 1);
  assert.ok(a.id.startsWith(`${p.id}::`));
  assert.ok(a.displayId.startsWith("RUN_"));
});

test("storage: baseline set/get/clear + target persistence", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis" });
  await persistRun(run);

  await setBaseline({ blockId: b.id, stage: "synthesis", runId: run.id });
  const bl = await getBaseline(b.id, "synthesis");
  assert.equal(bl.runId, run.id);

  await clearBaseline(b.id, "synthesis");
  assert.equal(await getBaseline(b.id, "synthesis"), null);

  await setTargets({ blockId: b.id, stage: "synthesis", targets: { wns: 0, tns: 0 } });
  const t = await getTargets(b.id, "synthesis");
  assert.equal(t.targets.wns, 0);
});

test("storage: persist/load across DB close/reopen (browser restart)", async () => {
  const p = await makeProject();
  const d = await createDesign({ projectId: p.id, name: "persist" });
  const b = await createBlock({ designId: d.id, name: "TOP", isTop: true });
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "sta" });
  await persistRun(run);

  // simulate restart: close DB, reopen via same factory
  await closeDB();
  const reloaded = await loadRun(run.id);
  assert.equal(reloaded.metrics.qor.wns, -0.321);
  assert.equal(reloaded.issues.length, run.issues.length);
});

test("storage: seedDemoFixtures imports golden runs under demo project", async () => {
  const fixtures = fixtureNames.map(readFixture);
  const { project, runs } = await seedDemoFixtures(fixtures);
  assert.equal(runs.length, fixtures.length);
  const loaded = await loadRun(runs[0].id);
  assert.equal(loaded.metrics.qor.area, 12450);
  assert.equal(project.name, "Demo - AES Core");
});

test("storage: deleteRun removes related records", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis" });
  await persistRun(run);
  await persistArtifact({ runId: run.id, name: "x.txt", type: "log", content: "x" });
  await deleteRun(run.id);
  await assert.rejects(() => loadRun(run.id), (e) => e.code === ERROR_CODES.NOT_FOUND);
});

test("storage: missing run raises NOT_FOUND", async () => {
  await assert.rejects(() => loadRun("RUN_nope"), (e) => e.code === ERROR_CODES.NOT_FOUND);
});

test("storage: updateRunTags rewrites only tags, preserving the rest of the run", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = toRun(baseFixture(), { projectId: p.id, designId: d.id, blockId: b.id, stage: "synthesis" });
  await persistRun(run);

  const tagged = await updateRunTags(run.id, ["baseline", "experiment:util75"]);
  assert.deepEqual(tagged.tags, ["baseline", "experiment:util75"]);
  assert.equal(tagged.status, "completed");

  const reloaded = await loadRun(run.id);
  assert.deepEqual(reloaded.tags, ["baseline", "experiment:util75"]);
  assert.equal(reloaded.metrics.qor.wns, -0.321);
  assert.equal(reloaded.issues.length, run.issues.length);

  await updateRunTags(run.id, []);
  assert.deepEqual((await loadRun(run.id)).tags, []);
  await assert.rejects(() => updateRunTags("RUN_nope", ["x"]), (e) => e.code === ERROR_CODES.NOT_FOUND);
});

test("storage: performance - 10 runs with realistic path counts", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    const fx = baseFixture();
    const run = toRun(fx, {
      id: `perf-run-${i}`,
      projectId: p.id,
      designId: d.id,
      blockId: b.id,
      stage: "sta",
      startedAt: `2026-05-0${(i % 9) + 1}T00:00:00.000Z`,
      metrics: { qor: { wns: -0.3 - i * 0.05, tns: -1 - i * 0.1, area: 12000 + i * 50 } },
    });
    await persistRun(run);
  }
  const t1 = Date.now();
  const all = orderRuns(await listRunsByBlock(b.id));
  assert.equal(all.length, 10);
  assert.ok(t1 - t0 < 5000, `persist 10 runs took ${t1 - t0}ms`);
});