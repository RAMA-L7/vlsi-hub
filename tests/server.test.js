// Team Backend Server tests (auth/RBAC, ingestion, SHA-256 dedup, baseline
// promotion/override + audit, waivers, SSE stream, webhooks, remoteClient).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "../server/index.js";
import { createRemoteClient, RemoteClientError } from "../src/storage/remoteClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dcLog = fs.readFileSync(path.join(__dirname, "fixtures", "design-compiler", "dc_synth.log"), "utf8");
const ptRpt = fs.readFileSync(path.join(__dirname, "fixtures", "primetime", "pt_timing.rpt"), "utf8");

const cleanups = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vlsi-hub-srv-"));
  cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    await fn();
  }
});

async function startTestServer(opts = {}) {
  const dataDir = opts.dataDir !== undefined ? opts.dataDir : makeTempDir();
  const srv = createServer({
    dataDir,
    sseHeartbeatMs: 0,
    webhookRetryDelayMs: 5,
    ...opts,
  });
  const info = await srv.listen(0, "127.0.0.1");
  cleanups.push(() => srv.close());
  return { srv, ...info, dataDir };
}

test("server: health, CORS preflight, and RBAC token enforcement", async () => {
  const { url } = await startTestServer({
    auth: {
      tokens: [
        { token: "tok-view", userId: "u-view", name: "alice-viewer", role: "viewer" },
        { token: "tok-eng", userId: "u-eng", name: "bob-eng", role: "engineer" },
        { token: "tok-lead", userId: "u-lead", name: "carol-lead", role: "lead" },
      ],
    },
  });

  // Health is reachable without auth
  const healthRes = await fetch(`${url}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.rbacEnabled, true);
  assert.equal(health.authMode, "token");

  // CORS preflight
  const preflight = await fetch(`${url}/api/projects`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  // Unauthenticated request -> 401
  const unauth = await fetch(`${url}/api/projects`);
  assert.equal(unauth.status, 401);

  const viewerClient = createRemoteClient({ baseUrl: url, token: "tok-view" });
  const engClient = createRemoteClient({ baseUrl: url, token: "tok-eng" });
  const leadClient = createRemoteClient({ baseUrl: url, token: "tok-lead" });

  // Viewer can read auth/me and projects, blocked from creating projects
  const me = await viewerClient.authMe();
  assert.equal(me.user.name, "alice-viewer");
  assert.equal(me.user.role, "viewer");
  assert.deepEqual(await viewerClient.listProjects(), []);
  await assert.rejects(
    () => viewerClient.createProject({ name: "P1" }),
    (err) => err instanceof RemoteClientError && err.status === 403
  );

  // Engineer can create project/design/block and ingest run
  const proj = await engClient.createProject({ name: "CryptoSoC", technologyNode: "7nm" });
  const des = await engClient.createDesign({ projectId: proj.id, name: "aes_core" });
  const blk = await engClient.createBlock({ designId: des.id, name: "TOP", isTop: true });

  // Engineer is blocked from setting gate targets or creating waivers
  await assert.rejects(
    () => engClient.setGateConfig({ blockId: blk.id, stage: "synthesis", targets: { "qor.wns": -0.5 } }),
    (err) => err instanceof RemoteClientError && err.status === 403
  );

  // Lead sets gate target requiring wns >= -0.5 (dc_synth.log has wns = -1.23 -> FAIL)
  await leadClient.setGateConfig({
    blockId: blk.id,
    stage: "synthesis",
    targets: { "qor.wns": { operator: ">=", value: -0.5, blocking: true } },
  });

  // Engineer ingests failing run
  const ingest1 = await engClient.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "synthesis",
    files: [{ name: "dc_synth.log", content: dcLog }],
  });
  assert.equal(ingest1.run.displayId, "RUN_001");
  assert.ok(ingest1.id.startsWith(`${proj.id}::`));
  assert.equal(ingest1.run.gateStatus, "FAIL");
  assert.equal(ingest1.artifacts[0].blobReused, false);

  // Engineer is blocked from promoting / overriding baseline (403)
  await assert.rejects(
    () => engClient.promoteBaseline({ blockId: blk.id, stage: "synthesis", runId: ingest1.id, override: true, reason: "trying" }),
    (err) => err instanceof RemoteClientError && err.status === 403
  );

  // Lead cannot override without reason (400)
  await assert.rejects(
    () => leadClient.promoteBaseline({ blockId: blk.id, stage: "synthesis", runId: ingest1.id, override: true, reason: "" }),
    (err) => err instanceof RemoteClientError && err.status === 400
  );

  // Lead overrides failing gate with explicit reason
  const promoted = await leadClient.promoteBaseline({
    blockId: blk.id,
    stage: "synthesis",
    runId: ingest1.id,
    override: true,
    reason: "Known RTL fix pending in next tapeout drop",
  });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.override, true);
  assert.equal(promoted.baseline.runId, ingest1.id);

  // Audit log attributes action to authenticated lead user (carol-lead)
  const audit = await viewerClient.listAuditEvents({ runId: ingest1.id });
  const overrideEv = audit.find((e) => e.action === "BASELINE_OVERRIDE");
  assert.ok(overrideEv);
  assert.equal(overrideEv.actor, "carol-lead");
  assert.equal(overrideEv.reason, "Known RTL fix pending in next tapeout drop");
});

test("server: SSO reverse-proxy headers honored only when sso.enabled is true", async () => {
  // SSO disabled -> X-Forwarded-User must NOT grant access when RBAC enabled
  const s1 = await startTestServer({
    auth: {
      rbacEnabled: true,
      allowAnonymous: false,
      sso: { enabled: false },
    },
  });
  const blockedRes = await fetch(`${s1.url}/api/auth/me`, {
    headers: { "X-Forwarded-User": "spoof", "X-Forwarded-Role": "admin" },
  });
  assert.equal(blockedRes.status, 401);

  // SSO enabled -> headers authenticate user and role
  const s2 = await startTestServer({
    auth: {
      sso: { enabled: true, defaultRole: "viewer" },
    },
  });
  const okRes = await fetch(`${s2.url}/api/auth/me`, {
    headers: { "X-Forwarded-User": "dana", "X-Forwarded-Role": "lead" },
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.user.id, "dana");
  assert.equal(body.user.role, "lead");
  assert.equal(body.user.authMethod, "sso");
});

test("server: SHA-256 artifact dedup, disk persistence across restart, and waivers CRUD", async () => {
  const dataDir = makeTempDir();
  const s1 = await startTestServer({ dataDir });
  const client1 = createRemoteClient({ baseUrl: s1.url });

  const proj = await client1.createProject({ name: "DedupProj" });
  const des = await client1.createDesign({ projectId: proj.id, name: "core" });
  const blk = await client1.createBlock({ designId: des.id, name: "TOP", isTop: true });

  const r1 = await client1.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "sta",
    files: [
      { name: "pt_timing.rpt", content: Buffer.from(ptRpt, "utf8").toString("base64"), encoding: "base64" },
    ],
  });
  assert.equal(r1.artifacts.length, 1);
  assert.equal(r1.artifacts[0].blobReused, false);
  const hash1 = r1.artifacts[0].sha256;
  assert.match(hash1, /^[a-f0-9]{64}$/);

  // Second run with identical bytes reuses the SHA-256 blob and links parentRunId
  const r2 = await client1.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "sta",
    files: [{ name: "pt_timing_copy.rpt", content: ptRpt }],
  });
  assert.equal(r2.artifacts[0].sha256, hash1);
  assert.equal(r2.artifacts[0].blobReused, true);
  assert.equal(r2.run.parentRunId, r1.id);

  // Download raw artifact bytes and verify exact match
  const rawRes = await fetch(`${s1.url}/api/runs/${r1.id}/artifacts/${r1.artifacts[0].id}/content`);
  assert.equal(rawRes.status, 200);
  assert.equal(await rawRes.text(), ptRpt);

  // Waiver CRUD
  const waiver = await client1.createWaiver({
    projectId: proj.id,
    blockId: blk.id,
    stage: "sta",
    metric: "qor.wns",
    reason: "Pre-CTS estimate accepted",
  });
  assert.equal(waiver.status, "active");
  const listW = await client1.listWaivers({ blockId: blk.id, status: "active" });
  assert.equal(listW.length, 1);
  const revoked = await client1.updateWaiver(waiver.id, { status: "revoked" });
  assert.equal(revoked.status, "revoked");
  assert.equal((await client1.listWaivers({ blockId: blk.id, status: "active" })).length, 0);
  await client1.deleteWaiver(waiver.id);
  assert.equal((await client1.listWaivers({ blockId: blk.id })).length, 0);

  // Close server and restart pointing to the same dataDir
  await s1.srv.close();
  const s2 = await startTestServer({ dataDir });
  const client2 = createRemoteClient({ baseUrl: s2.url });
  const loaded = await client2.getRun(r2.id);
  assert.equal(loaded.id, r2.id);
  assert.equal(loaded.parentRunId, r1.id);
  assert.equal(loaded.artifacts[0].sha256, hash1);
});

test("server: webhooks dispatch on gate FAIL, signoff NOT_READY, baseline override, and test-fire", async () => {
  const delivered = [];
  let attemptCount = 0;
  const mockFetch = async (url, init) => {
    attemptCount += 1;
    // Simulate transient failure on first attempt to verify retry
    if (url.includes("flaky") && attemptCount === 1) {
      return { ok: false, status: 503 };
    }
    delivered.push({
      url,
      headers: init.headers,
      body: JSON.parse(init.body),
    });
    return { ok: true, status: 200 };
  };

  const { url } = await startTestServer({
    webhookFetch: mockFetch,
    webhookRetries: 2,
  });
  const client = createRemoteClient({ baseUrl: url });

  const whSlack = await client.createWebhook({
    name: "slack-alerts",
    url: "https://hooks.example.test/slack",
    format: "slack",
    events: ["gate.fail", "baseline.override"],
  });
  const whTeams = await client.createWebhook({
    name: "teams-signoff",
    url: "https://hooks.example.test/teams-flaky",
    format: "teams",
    events: ["signoff.not_ready"],
    secret: "super-secret",
  });

  // Test-fire endpoint
  const testRes = await client.testWebhook(whSlack.id, { runId: "RUN_TEST" });
  assert.equal(testRes.result.ok, true);
  assert.equal(delivered[0].body.blocks[0].type, "header");

  const proj = await client.createProject({ name: "WhProj" });
  const des = await client.createDesign({ projectId: proj.id, name: "d" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP" });

  await client.setGateConfig({
    blockId: blk.id,
    stage: "synthesis",
    targets: { "qor.wns": { operator: ">=", value: -0.1, blocking: true } },
  });

  // Ingest run that triggers BOTH gate FAIL (Slack) and signoff NOT_READY (Teams with retry + HMAC)
  const ing = await client.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "synthesis",
    run: {
      tool: "design_compiler",
      status: "completed",
      metrics: { qor: { wns: -0.9, area: 12000 } },
      signoffStatus: "NOT_READY",
    },
  });
  assert.equal(ing.run.gateStatus, "FAIL");

  const slackFail = delivered.find((d) => d.url.includes("slack") && d.headers["X-VLSI-Hub-Event"] === "gate.fail");
  assert.ok(slackFail, "Slack gate.fail webhook dispatched");
  assert.ok(Array.isArray(slackFail.body.blocks));

  const teamsSignoff = delivered.find((d) => d.url.includes("teams") && d.headers["X-VLSI-Hub-Event"] === "signoff.not_ready");
  assert.ok(teamsSignoff, "Teams signoff.not_ready webhook dispatched after retry");
  assert.equal(teamsSignoff.body["@type"], "MessageCard");
  assert.match(teamsSignoff.headers["X-VLSI-Hub-Signature"], /^sha256=[a-f0-9]{64}$/);

  // Baseline override fires baseline.override webhook
  await client.promoteBaseline({
    blockId: blk.id,
    stage: "synthesis",
    runId: ing.id,
    override: true,
    reason: "Emergency tapeout branch",
  });
  const slackOverride = delivered.find((d) => d.headers["X-VLSI-Hub-Event"] === "baseline.override");
  assert.ok(slackOverride, "baseline.override webhook dispatched");
  assert.match(slackOverride.body.text, /Emergency tapeout branch/);

  // Update & delete webhook
  const updatedWh = await client.updateWebhook(whTeams.id, { enabled: false });
  assert.equal(updatedWh.enabled, false);
  await client.deleteWebhook(whTeams.id);
  assert.equal((await client.listWebhooks()).length, 1);
});

test("server: SSE /api/events emits run.ingested, gate.evaluated, and baseline.promoted", async () => {
  const { url } = await startTestServer();
  const client = createRemoteClient({ baseUrl: url });

  const proj = await client.createProject({ name: "SseProj" });
  const des = await client.createDesign({ projectId: proj.id, name: "d" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP" });
  await client.setGateConfig({
    blockId: blk.id,
    stage: "synthesis",
    targets: { "qor.wns": { operator: ">=", value: -0.5, blocking: true } },
  });

  const controller = new AbortController();
  const res = await fetch(`${url}/api/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];

  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const raw = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const lines = raw.split("\n");
          let evName = "message";
          let data = "";
          for (const line of lines) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (data) events.push({ event: evName, data: JSON.parse(data) });
        }
      }
    } catch {
      // aborted cleanly
    }
  })();

  // Wait briefly for initial connected event
  await new Promise((r) => setTimeout(r, 30));

  const ing = await client.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "synthesis",
    run: { tool: "design_compiler", status: "completed", metrics: { qor: { wns: -0.1 } } },
  });
  await client.promoteBaseline({ blockId: blk.id, stage: "synthesis", runId: ing.id });

  await new Promise((r) => setTimeout(r, 50));
  controller.abort();
  await pump;

  const names = events.map((e) => e.event);
  assert.ok(names.includes("connected"));
  assert.ok(names.includes("gate.evaluated"));
  assert.ok(names.includes("run.ingested"));
  assert.ok(names.includes("baseline.promoted"));
});
