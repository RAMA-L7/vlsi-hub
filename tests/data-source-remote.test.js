// Workstream D regression tests: the unified data source.
//
// Pages must read through src/storage/dataSource.js, not local-only storage:
// with a Team Server connected they list server data, switching back lists
// local data, and the two are never silently mixed.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import "fake-indexeddb/auto";
import { closeDB, deleteDB, createProject as createLocalProject, listProjects as listLocalProjects } from "../src/storage/index.js";
import {
  setConnectionConfig,
  subscribeConnection,
  listProjects,
  createProject,
  createDesign,
  createBlock,
  ingestRun,
  loadRun,
  listRunsByBlock,
  listArtifactsByRun,
  loadArtifactBytes,
  setGateConfig,
  getGateConfig,
  createWaiver,
  listWaivers,
  createExperiment,
  listExperimentsByBlock,
} from "../src/storage/dataSource.js";
import { createServer } from "../server/index.js";
import { createRemoteClient } from "../src/storage/remoteClient.js";

const timing = [
  "Startpoint: reg/Q",
  "Endpoint: dst/D",
  "Path Group: clk",
  "Path Type: max",
  "slack (MET) 0.25",
].join("\n");

let dataDir;
let srv;
let serverUrl;

const storageMap = new Map();
const prevWindow = globalThis.window;

before(async () => {
  globalThis.window = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
  };
  await closeDB();
  await deleteDB();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vlsi-hub-ds-"));
  srv = createServer({ dataDir, sseHeartbeatMs: 0 });
  const info = await srv.listen(0, "127.0.0.1");
  serverUrl = info.url;
});

beforeEach(async () => {
  storageMap.clear();
  setConnectionConfig({ mode: "local" });
});

after(async () => {
  setConnectionConfig({ mode: "local" });
  if (srv) await srv.close();
  if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  await closeDB();
  await deleteDB();
  if (prevWindow === undefined) delete globalThis.window;
  else globalThis.window = prevWindow;
});

test("dataSource: remote listing reads the Team Server and never mixes local data", async () => {
  // Local-only data that must NOT appear while the Team Server is connected.
  const localProj = await createLocalProject({ name: "Local Only" });

  const remote = createRemoteClient({ baseUrl: serverUrl });
  const serverProj = await remote.createProject({ name: "Remote Only" });

  const observed = [];
  const unsubscribe = subscribeConnection((cfg) => observed.push(cfg.mode));

  setConnectionConfig({ mode: "remote", serverUrl, token: "" });
  assert.equal(observed.at(-1), "remote");

  const remoteProjects = await listProjects();
  assert.deepEqual(remoteProjects.map((p) => p.id), [serverProj.id]);
  assert.ok(!remoteProjects.some((p) => p.id === localProj.id), "local project leaked into remote listing");

  // Full remote workflow through the unified surface.
  const proj = await createProject({ name: "Remote Workflow" });
  const des = await createDesign({ projectId: proj.id, name: "top" });
  const blk = await createBlock({ designId: des.id, name: "TOP", isTop: true });
  const ingest = await ingestRun({
    projectId: proj.id, designId: des.id, blockId: blk.id, stage: "sta",
    files: [{ name: "timing.rpt", content: timing }],
  });
  const runs = await listRunsByBlock(blk.id);
  assert.ok(runs.some((r) => r.id === ingest.run.id));

  const loaded = await loadRun(ingest.run.id);
  const artifacts = await listArtifactsByRun(ingest.run.id);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].name, "timing.rpt");
  const { bytes } = await loadArtifactBytes(artifacts[0].id);
  assert.ok(Buffer.from(bytes).toString("utf8").includes("Startpoint: reg/Q"));
  assert.equal(loaded.paths[0].startpoint, "reg/Q");

  await setGateConfig({ blockId: blk.id, stage: "sta", targets: { "qor.wns": { operator: ">=", value: -0.1, blocking: true } } });
  const cfg = await getGateConfig(blk.id, "sta");
  assert.equal(cfg.targets["qor.wns"].value, -0.1);

  await createWaiver({ projectId: proj.id, blockId: blk.id, stage: "sta", kind: "metric", target: "qor.wns", metric: "qor.wns", reason: "remote test", owner: "lead" });
  const waivers = await listWaivers({ blockId: blk.id });
  assert.equal(waivers.length, 1);
  assert.equal(waivers[0].reason, "remote test");

  await createExperiment({ projectId: proj.id, designId: des.id, blockId: blk.id, stage: "sta", name: "remote exp" });
  const exps = await listExperimentsByBlock(blk.id);
  assert.equal(exps.length, 1);
  assert.equal(exps[0].name, "remote exp");

  // Switching back shows local data only - no cached remote rows survive.
  setConnectionConfig({ mode: "local" });
  assert.equal(observed.at(-1), "local");
  const localProjects = await listProjects();
  assert.deepEqual(localProjects.map((p) => p.id), [localProj.id]);
  assert.ok(!localProjects.some((p) => p.id === serverProj.id), "server project leaked into local listing");
  unsubscribe();
});
