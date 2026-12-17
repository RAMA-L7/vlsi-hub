// Workstream A regression tests: run identity is globally unique.
//
// Run sequences restart per project (seq:<projectId>), while artifacts,
// issues, paths and clock domains used to be indexed by runId alone. Two
// projects could therefore both own RUN_001 and mix each other's data.
// Storage ids are now project-scoped; displayId keeps the readable RUN_NNN.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import "fake-indexeddb/auto";
import {
  closeDB, deleteDB, openDB, DB_VERSION,
  createProject, createDesign, createBlock,
  ingestRun, loadRun,
} from "../src/storage/index.js";
import { createServer } from "../server/index.js";
import { createRemoteClient } from "../src/storage/remoteClient.js";

before(async () => { await closeDB(); await deleteDB(); });
beforeEach(async () => { await closeDB(); await deleteDB(); });
after(async () => { await closeDB(); await deleteDB(); });

const timingA = [
  "Startpoint: reg_a/Q",
  "Endpoint: dst_a/D",
  "Path Group: clk_a",
  "Path Type: max",
  "slack (VIOLATED) -0.25",
].join("\n");
const timingB = [
  "Startpoint: reg_b/Q",
  "Endpoint: dst_b/D",
  "Path Group: clk_b",
  "Path Type: max",
  "slack (VIOLATED) -0.75",
].join("\n");
const logA = "[ERROR] routing failed for net alpha\n";
const logB = "[ERROR] routing failed for net beta\n";

async function makeBlock(projectName) {
  const p = await createProject({ name: projectName });
  const d = await createDesign({ projectId: p.id, name: "top" });
  const b = await createBlock({ designId: d.id, name: "TOP", isTop: true });
  return { p, d, b };
}

test("run identity: two projects both starting at RUN_001 never share artifacts, issues or paths", async () => {
  const a = await makeBlock("Project A");
  const b = await makeBlock("Project B");

  const runA = (await ingestRun({
    projectId: a.p.id, designId: a.d.id, blockId: a.b.id, stage: "sta", tool: "primetime",
    files: [
      { name: "a_timing.rpt", content: timingA },
      { name: "a_pnr.log", content: logA },
    ],
  })).run;
  const runB = (await ingestRun({
    projectId: b.p.id, designId: b.d.id, blockId: b.b.id, stage: "sta", tool: "primetime",
    files: [
      { name: "b_timing.rpt", content: timingB },
      { name: "b_pnr.log", content: logB },
    ],
  })).run;

  // Both runs are sequence 1 in their own project, but storage ids differ.
  assert.equal(runA.seq, 1);
  assert.equal(runB.seq, 1);
  assert.equal(runA.displayId, "RUN_001");
  assert.equal(runB.displayId, "RUN_001");
  assert.notEqual(runA.id, runB.id);
  assert.ok(runA.id.startsWith(`${a.p.id}::`));
  assert.ok(runB.id.startsWith(`${b.p.id}::`));

  const loadedA = await loadRun(runA.id);
  const loadedB = await loadRun(runB.id);

  assert.ok(loadedA.artifacts.length > 0);
  assert.ok(loadedA.artifacts.every((art) => art.runId === runA.id && art.name.startsWith("a_")));
  assert.ok(loadedA.paths.length > 0);
  assert.ok(loadedA.paths.every((p) => p.runId === runA.id && p.startpoint === "reg_a/Q"));
  assert.ok(loadedA.issues.length > 0);
  assert.ok(loadedA.issues.every((i) => i.runId === runA.id && /alpha/.test(i.message)));

  assert.ok(loadedB.artifacts.length > 0);
  assert.ok(loadedB.artifacts.every((art) => art.runId === runB.id && art.name.startsWith("b_")));
  assert.ok(loadedB.paths.length > 0);
  assert.ok(loadedB.paths.every((p) => p.runId === runB.id && p.startpoint === "reg_b/Q"));
  assert.ok(loadedB.issues.length > 0);
  assert.ok(loadedB.issues.every((i) => i.runId === runB.id && /beta/.test(i.message)));
});

test("run identity: v4 -> v5 IndexedDB migration remaps run ids and references", async () => {
  assert.ok(DB_VERSION >= 5);
  const v4 = await new Promise((resolve, reject) => {
    const req = indexedDB.open("vlsi-hub", 4);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      db.createObjectStore("runs", { keyPath: "id" });
      db.createObjectStore("artifacts", { keyPath: "id" }).createIndex("runId", "runId");
      db.createObjectStore("issues", { keyPath: "id" }).createIndex("runId", "runId");
      db.createObjectStore("paths", { keyPath: "id" }).createIndex("runId", "runId");
      db.createObjectStore("clockDomains", { keyPath: "id" }).createIndex("runId", "runId");
      db.createObjectStore("baselines", { keyPath: "id" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise((resolve, reject) => {
    const tx = v4.transaction(["runs", "artifacts", "issues", "paths", "baselines"], "readwrite");
    tx.objectStore("runs").put({ id: "RUN_001", projectId: "proj_A", blockId: "blk_A", stage: "sta" });
    tx.objectStore("artifacts").put({ id: "art_1", runId: "RUN_001", name: "a.rpt", sha256: "x" });
    tx.objectStore("issues").put({ id: "iss_1", runId: "RUN_001", message: "boom" });
    tx.objectStore("paths").put({ id: "path_1", runId: "RUN_001", startpoint: "a" });
    tx.objectStore("baselines").put({ id: "blk_A:sta", blockId: "blk_A", stage: "sta", runId: "RUN_001", history: [{ runId: "RUN_001", previousRunId: null }] });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  v4.close();

  const upgraded = await openDB();
  assert.equal(upgraded.version, DB_VERSION);
  const tx = upgraded.transaction(["runs", "artifacts", "issues", "paths", "baselines"], "readonly");
  const readAll = (name) => new Promise((resolve, reject) => {
    const req = tx.objectStore(name).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const runs = await readAll("runs");
  const artifacts = await readAll("artifacts");
  const issues = await readAll("issues");
  const paths = await readAll("paths");
  const baselines = await readAll("baselines");
  upgraded.close();

  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, "proj_A::RUN_001");
  assert.equal(runs[0].displayId, "RUN_001");
  assert.equal(artifacts[0].runId, "proj_A::RUN_001");
  assert.equal(issues[0].runId, "proj_A::RUN_001");
  assert.equal(paths[0].runId, "proj_A::RUN_001");
  assert.equal(baselines[0].runId, "proj_A::RUN_001");
  assert.equal(baselines[0].history[0].runId, "proj_A::RUN_001");
});

test("run identity: server keeps RUN_001 per project distinct and migrates legacy data", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vlsi-hub-runid-"));
  fs.mkdirSync(path.join(dataDir, "db"), { recursive: true });
  // Legacy server data: RUN_001 already stored for proj_A.
  fs.writeFileSync(
    path.join(dataDir, "db", "runs.json"),
    JSON.stringify([{ id: "RUN_001", projectId: "proj_A", blockId: "blk_A", stage: "sta", status: "completed", metrics: {}, issues: [], paths: [], clockDomains: [] }])
  );
  fs.writeFileSync(
    path.join(dataDir, "db", "artifacts.json"),
    JSON.stringify([{ id: "art_legacy", runId: "RUN_001", name: "legacy.rpt", type: "timing_rpt", sha256: "0".repeat(64), sizeBytes: 1 }])
  );

  const srv = createServer({ dataDir, sseHeartbeatMs: 0 });
  const info = await srv.listen(0, "127.0.0.1");
  try {
    const client = createRemoteClient({ baseUrl: info.url });
    // Legacy run was remapped under its project scope.
    const legacy = await client.getRun("proj_A::RUN_001");
    assert.equal(legacy.displayId, "RUN_001");
    assert.equal(legacy.artifacts[0].runId, "proj_A::RUN_001");

    const projA = await client.createProject({ name: "Server A" });
    const desA = await client.createDesign({ projectId: projA.id, name: "top" });
    const blkA = await client.createBlock({ designId: desA.id, name: "TOP", isTop: true });
    const projB = await client.createProject({ name: "Server B" });
    const desB = await client.createDesign({ projectId: projB.id, name: "top" });
    const blkB = await client.createBlock({ designId: desB.id, name: "TOP", isTop: true });

    const ingestA = await client.ingestRun({
      projectId: projA.id, designId: desA.id, blockId: blkA.id, stage: "sta",
      files: [{ name: "srv_a.rpt", content: timingA }],
    });
    const ingestB = await client.ingestRun({
      projectId: projB.id, designId: desB.id, blockId: blkB.id, stage: "sta",
      files: [{ name: "srv_b.rpt", content: timingB }],
    });
    assert.equal(ingestA.run.displayId, "RUN_001");
    assert.equal(ingestB.run.displayId, "RUN_001");
    assert.notEqual(ingestA.id, ingestB.id);

    const gotA = await client.getRun(ingestA.id);
    const gotB = await client.getRun(ingestB.id);
    assert.ok(gotA.artifacts.every((art) => art.runId === ingestA.id && art.name === "srv_a.rpt"));
    assert.ok(gotB.artifacts.every((art) => art.runId === ingestB.id && art.name === "srv_b.rpt"));
    assert.ok((gotA.paths || []).length > 0 && (gotA.paths || []).every((p) => p.startpoint === "reg_a/Q"));
    assert.ok((gotB.paths || []).length > 0 && (gotB.paths || []).every((p) => p.startpoint === "reg_b/Q"));
  } finally {
    await srv.close();
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
});
