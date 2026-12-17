// Workstream E regression tests: large run upload.
//
// The old upload path sent every artifact base64-encoded in ONE JSON POST, so
// a 235 MB run could not be uploaded (25 MB body limit) and --no-files lost
// artifact provenance. Now: metadata is always persisted, payloads stream in
// chunks with retry/backoff, and the limits are configurable.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createServer } from "../server/index.js";
import { createRemoteClient } from "../src/storage/remoteClient.js";
import {
  uploadRunToServer,
  chunkArtifactManifest,
} from "../scripts/upload-cli.mjs";

const cleanups = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vlsi-hub-big-"));
  cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

async function startServer(opts = {}) {
  const srv = createServer({ dataDir: makeTempDir(), sseHeartbeatMs: 0, ...opts });
  const info = await srv.listen(0, "127.0.0.1");
  cleanups.push(() => srv.close());
  return { srv, ...info };
}

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function makeWorkspace(client) {
  const proj = await client.createProject({ name: "Big Run" });
  const des = await client.createDesign({ projectId: proj.id, name: "top" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP", isTop: true });
  return { proj, des, blk };
}

test("upload: manifest batching respects maxRequestBytes", () => {
  const arts = Array.from({ length: 10 }, (_, i) => ({ name: `a${i}.log`, type: "log", sha256: "f".repeat(64), sizeBytes: 100 }));
  const batches = chunkArtifactManifest(arts, 600);
  assert.ok(batches.length > 1);
  assert.equal(batches.flat().length, arts.length);
  for (const b of batches) assert.ok(Buffer.byteLength(JSON.stringify({ artifacts: b })) <= 600);
});

test("upload: --no-files keeps every artifact provenance record", async () => {
  const { url } = await startServer();
  const client = createRemoteClient({ baseUrl: url });
  const { proj, des, blk } = await makeWorkspace(client);

  const artifacts = [
    { id: "a1", name: "cmds.log", type: "log", sha256: "1".repeat(64), sizeBytes: 11 },
    { id: "a2", name: "metrics.csv", type: "metrics", sha256: "2".repeat(64), sizeBytes: 22 },
  ];
  const run = {
    projectId: proj.id, designId: des.id, blockId: blk.id, stage: "signoff",
    tool: "openlane", status: "completed", tags: [], metrics: {}, issues: [], paths: [], clockDomains: [],
    artifacts,
  };

  const result = await uploadRunToServer({
    serverUrl: url, run, files: [], includeFiles: false,
    maxRequestBytes: 4096,
  });

  const stored = await client.getRun(result.runId);
  assert.equal(stored.artifacts.length, 2);
  assert.deepEqual(stored.artifacts.map((a) => a.name).sort(), ["cmds.log", "metrics.csv"]);
  assert.ok(stored.artifacts.every((a) => a.meta && a.meta.provenanceOnly === true));
  // No payload was uploaded, so content must stay unavailable (never faked).
  await assert.rejects(() => client.loadArtifactBytes(stored.artifacts[0].id));
});

test("upload: 200 MB run streams in chunks, survives a retry, and matches SHA-256", async () => {
  const { url } = await startServer({ maxBodyBytes: 1024 * 1024, maxFileBytes: 512 * 1024 * 1024 });
  const client = createRemoteClient({ baseUrl: url });
  const { proj, des, blk } = await makeWorkspace(client);

  const small = Buffer.from("hello streamed upload\n", "utf8");
  const big = Buffer.alloc(200 * 1024 * 1024, 0x5a);
  const bigSha = sha256(big);

  const run = {
    projectId: proj.id, designId: des.id, blockId: blk.id, stage: "signoff",
    tool: "openlane", status: "completed", tags: [], metrics: {}, issues: [], paths: [], clockDomains: [],
    artifacts: [
      { id: "as", name: "small.txt", type: "log", sha256: sha256(small), sizeBytes: small.length },
      { id: "ab", name: "big.bin", type: "unknown", sha256: bigSha, sizeBytes: big.length },
    ],
  };
  const files = [
    { name: "small.txt", type: "log", content: small },
    { name: "big.bin", type: "unknown", content: big },
  ];

  // JSON bodies are capped by maxBodyBytes (configurable), independent of the
  // streamed per-file limit.
  const tooBig = await fetch(`${url}/api/runs/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ padding: "x".repeat(2 * 1024 * 1024) }),
  });
  assert.equal(tooBig.status, 413);

  let injectedFailure = false;
  const flakyFetch = async (target, init) => {
    if (!injectedFailure && String(target).includes("/artifacts") && !String(target).includes("/register")) {
      injectedFailure = true;
      throw new Error("simulated network drop");
    }
    return fetch(target, init);
  };

  const progress = [];
  const result = await uploadRunToServer({
    serverUrl: url,
    run,
    files,
    includeFiles: true,
    maxRequestBytes: 8 * 1024 * 1024,
    retries: 2,
    fetch: flakyFetch,
    onProgress: (ev) => progress.push(ev),
  });

  assert.equal(injectedFailure, true);
  assert.ok(progress.some((ev) => ev.phase === "retry"), "progress reports the retry");
  assert.ok(progress.some((ev) => ev.phase === "file" && ev.bytesTotal === small.length + big.length));

  const stored = await client.getRun(result.runId);
  assert.equal(stored.artifacts.length, 2);
  const bigArt = stored.artifacts.find((a) => a.name === "big.bin");
  const smallArt = stored.artifacts.find((a) => a.name === "small.txt");
  assert.equal(bigArt.sha256, bigSha);
  assert.equal(bigArt.sizeBytes, big.length);
  assert.equal(bigArt.meta && bigArt.meta.provenanceOnly, undefined);

  const { bytes } = await client.loadArtifactBytes(smallArt.id);
  assert.equal(Buffer.from(bytes).toString("utf8"), small.toString("utf8"));
});

test("upload: per-file limit rejects an oversized artifact", async () => {
  const { url } = await startServer({ maxBodyBytes: 1024 * 1024, maxFileBytes: 1024 });
  const client = createRemoteClient({ baseUrl: url });
  const { proj, des, blk } = await makeWorkspace(client);

  const run = {
    projectId: proj.id, designId: des.id, blockId: blk.id, stage: "signoff",
    tool: "openlane", status: "completed", tags: [], metrics: {}, issues: [], paths: [], clockDomains: [],
    artifacts: [{ name: "too-big.bin", type: "unknown", sha256: "3".repeat(64), sizeBytes: 4096 }],
  };
  await assert.rejects(
    () => uploadRunToServer({
      serverUrl: url,
      run,
      files: [{ name: "too-big.bin", type: "unknown", content: Buffer.alloc(4096, 1) }],
      maxRequestBytes: 2048,
      retries: 0,
    }),
    /per-file limit/
  );
});
