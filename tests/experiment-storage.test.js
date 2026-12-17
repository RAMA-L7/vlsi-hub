// Persistent experiment storage tests (docs/experiments.md §6, docs/persistence.md).
//
// Runs against fake-indexeddb like storage.test.js. Coverage: create/load,
// update whitelist + statuses, membership (add/remove/dedupe/order), baseline
// invariant (baseline must be a member), objective shape, reload persistence,
// out-of-order imports, missing runs (reported, never fabricated), duplicate
// runs, project isolation, and the full pipeline
// IndexedDB → Experiment → run refs → loadRun.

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
  createDesign,
  createBlock,
  persistRun,
  loadRun,
  createExperiment,
  getExperiment,
  updateExperiment,
  addExperimentRuns,
  removeExperimentRun,
  setExperimentBaseline,
  setExperimentObjective,
  setExperimentStatus,
  listExperimentsByProject,
  listExperimentsByBlock,
  deleteExperiment,
  loadExperimentRuns,
  EXPERIMENT_STATUSES,
  StorageError,
  ERROR_CODES,
} from "../src/storage/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readFixture(name) {
  return JSON.parse(readFileSync(path.join(__dirname, "fixtures", "runs", `${name}.json`), "utf8"));
}

async function makeProject() {
  return createProject({ name: `ExpProj ${Math.random().toString(36).slice(2, 8)}`, technologyNode: "7nm" });
}

async function makeProjectWithBlock() {
  const p = await makeProject();
  const d = await createDesign({ projectId: p.id, name: "aes_core" });
  const b = await createBlock({ designId: d.id, name: "TOP", isTop: true });
  return { p, d, b };
}

async function persistFixture(p, d, b, name, over = {}) {
  const run = { ...readFixture(name), projectId: p.id, designId: d.id, blockId: b.id, ...over };
  await persistRun(run);
  return run;
}

before(async () => {
  await closeDB();
  await deleteDB();
});

beforeEach(async () => {
  await closeDB();
  await deleteDB();
});

after(async () => {
  await closeDB();
  await deleteDB();
});

test("experiments: create + load a DRAFT experiment", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Utilization Sweep", stage: "placement" });
  assert.ok(exp.id.startsWith("exp_"));
  assert.equal(exp.status, "DRAFT");
  assert.equal(exp.name, "Utilization Sweep");
  assert.equal(exp.stage, "placement");
  assert.deepEqual(exp.runIds, []);
  assert.equal(exp.baselineRunId, null);

  const got = await getExperiment(exp.id);
  assert.equal(got.id, exp.id);
  assert.equal(got.projectId, p.id);
});

test("experiments: create requires projectId and a name", async () => {
  await assert.rejects(
    () => createExperiment({ name: "x" }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
  await assert.rejects(
    () => createExperiment({ projectId: "p", name: "   " }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
});

test("experiments: update whitelists fields and validates status", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "A" });
  const updated = await updateExperiment(exp.id, { name: "B", description: "desc", stage: "routing" });
  assert.equal(updated.name, "B");
  assert.equal(updated.description, "desc");
  assert.equal(updated.stage, "routing");
  assert.equal(updated.updatedAt >= exp.updatedAt, true);

  await assert.rejects(
    () => updateExperiment(exp.id, { status: "BOGUS" }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
  await assert.rejects(
    () => updateExperiment(exp.id, { mysteryField: 1 }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
});

test("experiments: status transitions DRAFT→ACTIVE→COMPLETED→ARCHIVED", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Sweep" });
  assert.equal(EXPERIMENT_STATUSES.length, 4);
  for (const s of ["ACTIVE", "COMPLETED", "ARCHIVED"]) {
    const next = await setExperimentStatus(exp.id, s);
    assert.equal(next.status, s);
  }
  const got = await getExperiment(exp.id);
  assert.equal(got.status, "ARCHIVED");
});

test("experiments: membership add/remove with dedupe, order preserved", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Sweep" });

  // Out-of-order import: membership must keep insertion order as given.
  const e1 = await addExperimentRuns(exp.id, ["RUN_041", "RUN_042", "RUN_043", "RUN_044"]);
  assert.deepEqual(e1.runIds, ["RUN_041", "RUN_042", "RUN_043", "RUN_044"]);

  // Duplicates are ignored.
  const e2 = await addExperimentRuns(exp.id, ["RUN_043", "RUN_044", "RUN_044", "RUN_045"]);
  assert.deepEqual(e2.runIds, ["RUN_041", "RUN_042", "RUN_043", "RUN_044", "RUN_045"]);

  const e3 = await removeExperimentRun(exp.id, "RUN_042");
  assert.deepEqual(e3.runIds, ["RUN_041", "RUN_043", "RUN_044", "RUN_045"]);

  // Removing a non-member is a no-op.
  const e4 = await removeExperimentRun(exp.id, "RUN_999");
  assert.deepEqual(e4.runIds, ["RUN_041", "RUN_043", "RUN_044", "RUN_045"]);

  assert.equal(b.id.startsWith("block_"), true);
});

test("experiments: baseline must be a member run (auto-cleared otherwise)", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Sweep" });
  await addExperimentRuns(exp.id, ["RUN_041", "RUN_042"]);

  const withBaseline = await setExperimentBaseline(exp.id, "RUN_041");
  assert.equal(withBaseline.baselineRunId, "RUN_041");

  // Non-member baseline is rejected via the invariant.
  const rejected = await setExperimentBaseline(exp.id, "RUN_999");
  assert.equal(rejected.baselineRunId, null);

  // Clearing works explicitly too.
  const cleared = await setExperimentBaseline(exp.id, null);
  assert.equal(cleared.baselineRunId, null);

  // Removing the baseline member clears the baseline.
  const b2 = await setExperimentBaseline(exp.id, "RUN_041");
  assert.equal(b2.baselineRunId, "RUN_041");
  const afterRemove = await removeExperimentRun(exp.id, "RUN_041");
  assert.equal(afterRemove.baselineRunId, null);
});

test("experiments: objective is explicit and shape-validated", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Sweep" });
  const withObj = await setExperimentObjective(exp.id, {
    primary: "qor.wns",
    secondary: ["qor.area"],
    constraints: ["physical.drcViolations"],
  });
  assert.deepEqual(withObj.objective, {
    primary: "qor.wns",
    secondary: ["qor.area"],
    constraints: ["physical.drcViolations"],
  });

  const withBlanks = await setExperimentObjective(exp.id, { primary: "  qor.tns  ", secondary: ["", "qor.area", "qor.area"] });
  assert.deepEqual(withBlanks.objective, { primary: "qor.tns", secondary: ["qor.area"] });

  const cleared = await setExperimentObjective(exp.id, {});
  assert.equal(cleared.objective, undefined);

  await assert.rejects(
    () => setExperimentObjective(exp.id, { primary: ["not-a-string"] }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
  await assert.rejects(
    () => setExperimentObjective(exp.id, { secondary: "not-an-array" }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
});

test("experiments: reload persistence across a fresh connection", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Persistent", stage: "placement" });
  await addExperimentRuns(exp.id, ["RUN_041", "RUN_042"]);
  await setExperimentBaseline(exp.id, "RUN_041");
  await setExperimentObjective(exp.id, { primary: "qor.wns" });

  // Simulate a browser close/reopen: data must survive without deleteDB.
  await closeDB();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const got = await getExperiment(exp.id);
  assert.equal(got.name, "Persistent");
  assert.deepEqual(got.runIds, ["RUN_041", "RUN_042"]);
  assert.equal(got.baselineRunId, "RUN_041");
  assert.deepEqual(got.objective, { primary: "qor.wns" });
  assert.equal(got.status, "DRAFT");
});

test("experiments: project isolation in listings", async () => {
  const p1 = await makeProject();
  const p2 = await makeProject();
  await createExperiment({ projectId: p1.id, name: "P1 Exp" });
  await createExperiment({ projectId: p2.id, name: "P2 Exp" });
  const l1 = await listExperimentsByProject(p1.id);
  const l2 = await listExperimentsByProject(p2.id);
  assert.equal(l1.length, 1);
  assert.equal(l1[0].name, "P1 Exp");
  assert.equal(l2.length, 1);
  assert.equal(l2[0].name, "P2 Exp");
});

test("experiments: loadExperimentRuns loads full runs, reports missing", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run1 = await persistFixture(p, d, b, "run-phys-base");
  const run2 = await persistFixture(p, d, b, "run-phys-regress");

  const exp = await createExperiment({ projectId: p.id, name: "Phys", blockId: b.id });
  await addExperimentRuns(exp.id, [run2.id, "RUN_DOES_NOT_EXIST", run1.id]);

  const { experiment, runs, missingRunIds } = await loadExperimentRuns(exp.id);
  assert.equal(experiment.id, exp.id);
  assert.equal(runs.length, 2);
  assert.deepEqual(missingRunIds, ["RUN_DOES_NOT_EXIST"]);
  assert.deepEqual(runs.map((r) => r.id), [run2.id, run1.id], "membership order preserved");
  assert.equal(runs[0].metrics.physical.congestionPct, 50);
  assert.ok(runs[1].issues.length >= 2, "members load as FULL runs (issues included)");
  assert.ok(runs[1].paths.length >= 1, "members load as FULL runs (paths included)");
});

test("experiments: duplicate members never duplicated on load", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = await persistFixture(p, d, b, "run-phys-base");
  const exp = await createExperiment({ projectId: p.id, name: "Sweep" });
  await addExperimentRuns(exp.id, [run.id, run.id, run.id]);
  const { runs, missingRunIds } = await loadExperimentRuns(exp.id);
  assert.equal(runs.length, 1);
  assert.deepEqual(missingRunIds, []);
});

test("experiments: delete removes the record; runs are untouched", async () => {
  const { p, d, b } = await makeProjectWithBlock();
  const run = await persistFixture(p, d, b, "run-phys-base");
  const exp = await createExperiment({ projectId: p.id, name: "Temp", blockId: b.id });
  await addExperimentRuns(exp.id, [run.id]);
  await deleteExperiment(exp.id);
  await assert.rejects(
    () => getExperiment(exp.id),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.NOT_FOUND
  );
  const loaded = await loadRun(run.id);
  assert.equal(loaded.id, run.id, "deleting an experiment never touches runs");
  const byBlock = await listExperimentsByBlock(b.id);
  assert.equal(byBlock.length, 0);
});

test("experiments: archive is a status, not a delete", async () => {
  const { p } = await makeProjectWithBlock();
  const exp = await createExperiment({ projectId: p.id, name: "Old" });
  await setExperimentStatus(exp.id, "ARCHIVED");
  const got = await getExperiment(exp.id);
  assert.equal(got.status, "ARCHIVED");
});