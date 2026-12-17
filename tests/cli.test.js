// CLI tests: upload-cli.mjs, gate-cli.mjs (--waivers, --server), experiment-cli.mjs (--dir, --run).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { createServer } from "../server/index.js";
import { createRemoteClient } from "../src/storage/remoteClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const dcLog = fs.readFileSync(path.join(__dirname, "fixtures", "design-compiler", "dc_synth.log"), "utf8");
const ptRpt = fs.readFileSync(path.join(__dirname, "fixtures", "primetime", "pt_timing.rpt"), "utf8");

const cleanups = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vlsi-hub-cli-"));
  cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    await fn();
  }
});

const execFileAsync = promisify(execFile);

async function runNodeCli(scriptRel, args) {
  const scriptPath = path.join(root, scriptRel);
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      cwd: root,
      encoding: "utf8",
    });
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (err) {
    return {
      code: err.code ?? 1,
      stdout: err.stdout ? String(err.stdout) : "",
      stderr: err.stderr ? String(err.stderr) : "",
    };
  }
}

test("upload-cli: discovers .log + .rpt.gz up to depth 4, writes --out run.json, and uploads to --server", async () => {
  const runDir = makeTempDir();
  const outDir = makeTempDir();
  const outJson = path.join(outDir, "run.json");

  // Depth 1: dc_synth.log
  fs.writeFileSync(path.join(runDir, "dc_synth.log"), dcLog, "utf8");
  // Depth 3: reports/sta/pt_timing.rpt.gz
  const nested = path.join(runDir, "reports", "sta");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, "pt_timing.rpt.gz"), zlib.gzipSync(Buffer.from(ptRpt, "utf8")));
  // Depth 5 (beyond depth 4 limit): should be ignored
  const tooDeep = path.join(runDir, "a", "b", "c", "d");
  fs.mkdirSync(tooDeep, { recursive: true });
  fs.writeFileSync(path.join(tooDeep, "ignored.log"), "Warning: Should not be discovered\n", "utf8");

  const localRes = await runNodeCli("scripts/upload-cli.mjs", [
    "--dir", runDir,
    "--out", outJson,
    "--tags", "experiment:optA,nightly",
    "--id", "RUN_FARM_01",
  ]);
  assert.equal(localRes.code, 0, localRes.stderr);
  const parsed = JSON.parse(fs.readFileSync(outJson, "utf8"));
  assert.equal(parsed.id, "RUN_FARM_01");
  assert.equal(parsed.tool, "dc");
  assert.equal(parsed.stage, "synthesis");
  assert.equal(parsed.status, "completed");
  assert.deepEqual(parsed.tags, ["experiment:optA", "nightly"]);
  assert.equal(parsed.metrics.qor.area, 12450);
  assert.ok(parsed.issues.length > 0);
  assert.ok(parsed.paths.length > 0);
  assert.equal(parsed.artifacts.length, 2);
  assert.ok(parsed.artifacts.every((a) => /^[a-f0-9]{64}$/.test(a.sha256)));
  assert.ok(!parsed.artifacts.some((a) => a.name.includes("ignored.log")));

  // Upload directly to ephemeral server
  const dataDir = makeTempDir();
  const srv = createServer({ dataDir, sseHeartbeatMs: 0 });
  const info = await srv.listen(0, "127.0.0.1");
  cleanups.push(() => srv.close());

  const client = createRemoteClient({ baseUrl: info.url });
  const proj = await client.createProject({ name: "FarmProj" });
  const des = await client.createDesign({ projectId: proj.id, name: "aes" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP" });

  const uploadRes = await runNodeCli("scripts/upload-cli.mjs", [
    "--dir", runDir,
    "--server", info.url,
    "--project", proj.id,
    "--design", des.id,
    "--block", blk.id,
    "--stage", "synthesis",
    "--tags", "experiment:farm",
  ]);
  assert.equal(uploadRes.code, 0, uploadRes.stderr);
  const upOut = JSON.parse(uploadRes.stdout);
  assert.equal(upOut.ok, true);
  assert.equal(upOut.artifacts.length, 2);

  const remoteRuns = await client.listRuns({ projectId: proj.id });
  assert.equal(remoteRuns.length, 1);
  assert.equal(remoteRuns[0].metrics.qor.area, 12450);
});

test("experiment-cli: supports --dir and multiple --run flags in addition to --runs", async () => {
  const tmp = makeTempDir();
  const r1 = {
    id: "r1",
    startedAt: "2026-06-01T00:00:00.000Z",
    tags: ["experiment:sweep"],
    metrics: { qor: { wns: -0.4, area: 12000 } },
  };
  const r2 = {
    id: "r2",
    startedAt: "2026-06-02T00:00:00.000Z",
    tags: ["experiment:sweep"],
    metrics: { qor: { wns: -0.1, area: 12300 } },
  };
  const f1 = path.join(tmp, "r1.json");
  const f2 = path.join(tmp, "r2.json");
  fs.writeFileSync(f1, JSON.stringify(r1), "utf8");
  fs.writeFileSync(f2, JSON.stringify(r2), "utf8");

  // Multiple --run flags
  const multiRes = await runNodeCli("scripts/experiment-cli.mjs", ["--run", f1, "--run", f2]);
  assert.equal(multiRes.code, 0, multiRes.stderr);
  const multiReport = JSON.parse(multiRes.stdout);
  assert.equal(multiReport.runCount, 2);
  assert.equal(multiReport.groupCount, 1);
  assert.equal(multiReport.groups[0].best.runId, "r2");

  // --dir <runs-dir>
  const dirRes = await runNodeCli("scripts/experiment-cli.mjs", ["--dir", tmp]);
  assert.equal(dirRes.code, 0, dirRes.stderr);
  const dirReport = JSON.parse(dirRes.stdout);
  assert.equal(dirReport.runCount, 2);
  assert.equal(dirReport.groups[0].best.runId, "r2");

  // Backward-compatible --runs array
  const arrFile = path.join(makeTempDir(), "runs.json");
  fs.writeFileSync(arrFile, JSON.stringify([r1, r2]), "utf8");
  const arrRes = await runNodeCli("scripts/experiment-cli.mjs", ["--runs", arrFile]);
  assert.equal(arrRes.code, 0, arrRes.stderr);
  assert.equal(JSON.parse(arrRes.stdout).groups[0].best.runId, "r2");
});

test("gate-cli: supports --waivers (active vs expired/revoked) and --server", async () => {
  const tmp = makeTempDir();
  const runPath = path.join(tmp, "run.json");
  const cfgPath = path.join(tmp, "config.json");
  const activeWaiversPath = path.join(tmp, "waivers-active.json");
  const inactiveWaiversPath = path.join(tmp, "waivers-inactive.json");

  const run = {
    id: "RUN_GATE_1",
    blockId: "blk_1",
    stage: "synthesis",
    status: "completed",
    metrics: { qor: { wns: -0.6, area: 11000 } },
    artifacts: [{ id: "a1", type: "qor_rpt" }],
  };
  const cfg = {
    targets: {
      "qor.wns": { operator: ">=", value: -0.2, blocking: true },
      "qor.area": { operator: "<=", value: 12000, blocking: true },
    },
  };

  fs.writeFileSync(runPath, JSON.stringify(run), "utf8");
  fs.writeFileSync(cfgPath, JSON.stringify(cfg), "utf8");

  // Without waivers -> FAIL (exit code 1)
  const failRes = await runNodeCli("scripts/gate-cli.mjs", ["--run", runPath, "--config", cfgPath]);
  assert.equal(failRes.code, 1);
  assert.equal(JSON.parse(failRes.stdout).status, "FAIL");

  // Active waiver on qor.wns -> PASS_WITH_WARNINGS (exit code 0)
  fs.writeFileSync(
    activeWaiversPath,
    JSON.stringify([
      {
        id: "waiv_1",
        metric: "qor.wns",
        stage: "synthesis",
        reason: "Approved early synthesis waiver",
        approvedBy: "lead",
        status: "active",
      },
    ]),
    "utf8"
  );
  const waivedRes = await runNodeCli("scripts/gate-cli.mjs", [
    "--run", runPath,
    "--config", cfgPath,
    "--waivers", activeWaiversPath,
  ]);
  assert.equal(waivedRes.code, 0, waivedRes.stderr);
  const waivedReport = JSON.parse(waivedRes.stdout);
  assert.equal(waivedReport.status, "PASS_WITH_WARNINGS");
  assert.equal(waivedReport.waivedFailures.length, 1);
  assert.equal(waivedReport.waivedFailures[0].metric, "qor.wns");
  assert.equal(waivedReport.summary.waived, 1);

  // Expired / revoked waivers do NOT waive -> FAIL (exit code 1)
  fs.writeFileSync(
    inactiveWaiversPath,
    JSON.stringify([
      { id: "w_exp", metric: "qor.wns", reason: "Old", expiresAt: "2020-01-01T00:00:00.000Z", status: "active" },
      { id: "w_rev", metric: "qor.wns", reason: "Revoked", status: "revoked" },
    ]),
    "utf8"
  );
  const unwaivedRes = await runNodeCli("scripts/gate-cli.mjs", [
    "--run", runPath,
    "--config", cfgPath,
    "--waivers", inactiveWaiversPath,
  ]);
  assert.equal(unwaivedRes.code, 1);
  assert.equal(JSON.parse(unwaivedRes.stdout).status, "FAIL");

  // --server mode fetching run, targets, and active waivers from team backend
  const dataDir = makeTempDir();
  const srv = createServer({ dataDir, sseHeartbeatMs: 0 });
  const info = await srv.listen(0, "127.0.0.1");
  cleanups.push(() => srv.close());

  const client = createRemoteClient({ baseUrl: info.url });
  const proj = await client.createProject({ name: "GateSrvProj" });
  const des = await client.createDesign({ projectId: proj.id, name: "d" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP" });
  await client.setGateConfig({ blockId: blk.id, stage: "synthesis", ...cfg });
  const ing = await client.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "synthesis",
    run: { tool: "design_compiler", status: "completed", metrics: run.metrics },
  });
  await client.createWaiver({
    blockId: blk.id,
    stage: "synthesis",
    metric: "qor.wns",
    reason: "Server waiver active",
  });

  const srvGateRes = await runNodeCli("scripts/gate-cli.mjs", [
    "--server", info.url,
    "--run", ing.id,
  ]);
  assert.equal(srvGateRes.code, 0, srvGateRes.stderr);
  const srvReport = JSON.parse(srvGateRes.stdout);
  assert.equal(srvReport.status, "PASS_WITH_WARNINGS");
  assert.equal(srvReport.waivedFailures.length, 1);
});
