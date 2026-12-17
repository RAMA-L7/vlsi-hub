// Storage artifacts GC, retention, .gz ingest, and parseClient tests.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import "fake-indexeddb/auto";
import {
  closeDB,
  deleteDB,
  createProject,
  createDesign,
  createBlock,
  persistRun,
  loadRun,
  ingestRun,
  persistArtifact,
  updateArtifactContent,
  deleteArtifact,
  loadArtifactBytes,
  listArtifactsByRun,
  StorageError,
  ERROR_CODES,
} from "../src/storage/index.js";
import {
  pruneOrphanedBlobs,
  getStorageStats,
  enforceArtifactRetention,
} from "../src/storage/artifacts.js";
import { parseArtifact } from "../src/adapters/index.js";
import { canUseWorker, parseInWorker } from "../src/workers/parseClient.js";

async function makeContext() {
  const project = await createProject({ name: `GC-${Math.random().toString(36).slice(2, 7)}`, technologyNode: "7nm" });
  const design = await createDesign({ projectId: project.id, name: "aes_core" });
  const block = await createBlock({ designId: design.id, name: "TOP", isTop: true });
  return { project, design, block };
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

test("artifacts: getStorageStats and pruneOrphanedBlobs clean unreferenced blobs safely", async () => {
  const { project, design, block } = await makeContext();
  await persistRun({
    id: "RUN_GC_1",
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "synthesis",
    metrics: {},
    issues: [],
    paths: [],
  });

  const sharedBytes = new TextEncoder().encode("shared-blob-content-12345");
  const uniqueBytes = new TextEncoder().encode("unique-blob-content-67890");
  const updatedBytes = new TextEncoder().encode("updated-blob-content-abcdef");

  const a1 = await persistArtifact({ runId: "RUN_GC_1", name: "a1.log", type: "log", content: sharedBytes });
  const a2 = await persistArtifact({ runId: "RUN_GC_1", name: "a2.log", type: "log", content: sharedBytes });
  const a3 = await persistArtifact({ runId: "RUN_GC_1", name: "a3.log", type: "log", content: uniqueBytes });

  assert.equal(a2.blobReused, true);

  let stats = await getStorageStats();
  assert.equal(stats.artifactCount, 3);
  assert.equal(stats.blobCount, 2);
  assert.equal(stats.orphanedBlobCount, 0);
  assert.equal(stats.sizeBytes, sharedBytes.byteLength + uniqueBytes.byteLength);

  // Deleting a1 leaves sharedBytes referenced by a2; deleting a3 orphans uniqueBytes.
  await deleteArtifact(a1.artifact.id);
  await deleteArtifact(a3.artifact.id);

  // Updating a2 replaces its blob with updatedBytes, orphaning sharedBytes too.
  await updateArtifactContent(a2.artifact.id, updatedBytes);

  stats = await getStorageStats();
  assert.equal(stats.artifactCount, 1);
  assert.equal(stats.blobCount, 3);
  assert.equal(stats.orphanedBlobCount, 2);

  const pruned = await pruneOrphanedBlobs();
  assert.equal(pruned.deletedBlobs, 2);
  assert.equal(pruned.reclaimedBytes, sharedBytes.byteLength + uniqueBytes.byteLength);
  assert.equal(pruned.remainingBlobs, 1);

  stats = await getStorageStats();
  assert.equal(stats.artifactCount, 1);
  assert.equal(stats.blobCount, 1);
  assert.equal(stats.orphanedBlobCount, 0);
  assert.equal(stats.sizeBytes, updatedBytes.byteLength);

  // Remaining artifact's blob is intact.
  const loaded = await loadArtifactBytes(a2.artifact.id);
  assert.deepEqual(new Uint8Array(loaded.bytes), updatedBytes);
});

test("artifacts: enforceArtifactRetention prunes orphans and evicts oldest artifacts to satisfy maxBytes", async () => {
  const { project, design, block } = await makeContext();
  await persistRun({
    id: "RUN_RET_1",
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "sta",
    metrics: {},
    issues: [],
    paths: [],
  });

  const payload1 = new Uint8Array(100).fill(1);
  const payload2 = new Uint8Array(150).fill(2);
  const payload3 = new Uint8Array(120).fill(3);

  const oldArt = await persistArtifact({
    runId: "RUN_RET_1",
    name: "old.log",
    type: "log",
    content: payload1,
    parsedAt: "2026-01-01T00:00:00.000Z",
  });
  const midArt = await persistArtifact({
    runId: "RUN_RET_1",
    name: "mid.log",
    type: "log",
    content: payload2,
    parsedAt: "2026-02-01T00:00:00.000Z",
  });
  const newArt = await persistArtifact({
    runId: "RUN_RET_1",
    name: "new.log",
    type: "log",
    content: payload3,
    parsedAt: "2026-03-01T00:00:00.000Z",
  });

  // Also create and delete an artifact to leave an orphan blob behind.
  const orphanArt = await persistArtifact({
    runId: "RUN_RET_1",
    name: "orphan.log",
    type: "log",
    content: new Uint8Array(80).fill(9),
    parsedAt: "2026-03-02T00:00:00.000Z",
  });
  await deleteArtifact(orphanArt.artifact.id);

  // maxBytes = 270 -> pruning orphan (80) leaves 370; evicting oldArt (100) leaves 270 (mid + new).
  const res = await enforceArtifactRetention({ maxBytes: 270 });
  assert.equal(res.prunedOrphaned, 1);
  assert.equal(res.deletedArtifacts, 1);
  assert.equal(res.deletedBlobs, 2);
  assert.equal(res.reclaimedBytes, 180);
  assert.equal(res.remainingBytes, 270);

  const remaining = await listArtifactsByRun("RUN_RET_1");
  assert.deepEqual(remaining.map((a) => a.id).sort(), [midArt.artifact.id, newArt.artifact.id].sort());
  await assert.rejects(() => loadArtifactBytes(oldArt.artifact.id), (e) => e.code === ERROR_CODES.NOT_FOUND);

  await assert.rejects(
    () => enforceArtifactRetention({ maxBytes: -1 }),
    (e) => e instanceof StorageError && e.code === ERROR_CODES.VALIDATION
  );
});

test("ingestRun: transparently decompresses .gz and magic-byte gzipped EDA files", async () => {
  const { project, design, block } = await makeContext();
  const logText = [
    "Design Compiler 2022.03",
    "Warning: High fanout on net 'clk_en' (OPT-110)",
    "Error: Unresolved reference 'u_sbox' (ELAB-405)",
    "Info: Design area: 54321 um^2",
  ].join("\n");
  const timingText = [
    "  Scenario : ss_0p72V_125C",
    "Startpoint: FF_A/Q",
    "Endpoint: FF_B/D",
    "Path Group: clk_core",
    "Path Type: max",
    "slack (VIOLATED) -0.245",
  ].join("\n");

  const logGz = new Uint8Array(gzipSync(Buffer.from(logText, "utf8")));
  const timingGz = new Uint8Array(gzipSync(Buffer.from(timingText, "utf8")));

  const { run, artifacts } = await ingestRun({
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "sta",
    files: [
      { name: "synth.log.gz", content: logGz },
      { name: "timing_payload", content: timingGz },
    ],
  });

  assert.equal(run.tool, "dc");
  assert.equal(run.metrics.qor.area, 54321);
  assert.equal(artifacts.length, 2);
  assert.equal(artifacts[0].type, "log");
  assert.equal(artifacts[1].type, "timing_rpt");

  // Stored blob keeps the original compressed bytes.
  const { bytes } = await loadArtifactBytes(artifacts[0].id);
  assert.deepEqual(new Uint8Array(bytes), logGz);

  const loaded = await loadRun(run.id);
  assert.equal(loaded.metrics.qor.area, 54321);
  assert.ok(loaded.issues.some((i) => i.code === "OPT-110"));
  assert.ok(loaded.issues.some((i) => i.code === "ELAB-405"));
  assert.equal(loaded.scenarios[0].name, "ss_0p72V_125C");

  const timingIngest = await ingestRun({
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "sta",
    files: [{ name: "timing.rpt.gz", content: timingGz }],
  });
  const loadedTiming = await loadRun(timingIngest.run.id);
  assert.equal(loadedTiming.paths.length, 1);
  assert.equal(loadedTiming.paths[0].slack, -0.245);
  assert.equal(loadedTiming.scenarios[0].name, "ss_0p72V_125C");
});

test("parseClient: parseInWorker falls back cleanly in Node with chunked progress and .gz support", async () => {
  assert.equal(canUseWorker(), false);

  const lines = ["Innovus 21.14", "**INFO: Design area: 88000 um^2"];
  for (let i = 0; i < 45; i++) {
    lines.push(`**WARN: (OPT-110): High fanout on net 'n_${i}'`);
  }
  lines.push("**ERROR: (ELAB-405): Missing macro");
  const logText = lines.join("\n") + "\n";
  const logGz = new Uint8Array(gzipSync(Buffer.from(logText, "utf8")));
  const timingText = "Startpoint: R1/Q\nEndpoint: R2/D\nPath Group: clk\nPath Type: max\nslack (MET) 0.12\n";

  const progressEvents = [];
  const res = await parseInWorker({
    files: [
      { name: "big.log.gz", content: logGz },
      { name: "timing.rpt", content: timingText },
    ],
    chunkLines: 15,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(res.usedWorker, false);
  assert.equal(res.tool, "innovus");
  assert.equal(res.results.length, 2);
  assert.ok(progressEvents.length >= 3, "chunked yielding should emit multiple progress events");

  const expectedLog = parseArtifact({ type: "log", content: logText, artifactName: "big.log.gz" });
  const actualLog = res.results[0].parse;
  assert.equal(actualLog.issues.length, expectedLog.issues.length);
  assert.equal(actualLog.issues.find((i) => i.code === "OPT-110").occurrences, 45);
  assert.deepEqual(actualLog.metrics, expectedLog.metrics);
  assert.equal(res.results[1].type, "timing_rpt");
  assert.equal(res.results[1].parse.paths.length, 1);
});
