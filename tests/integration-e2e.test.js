// End-to-End Integration Tests for the VLSI Hub Pipeline:
//   EDA run directory -> upload-cli (buildRunFromDir) -> Team Backend Server
//   (createServer + RBAC + remoteClient + waivers + webhooks + audit) ->
//   Gate & Signoff Readiness engines (MCMM + WAIVED) ->
//   Signoff Export (packet + Markdown + HTML) ->
//   dataSource adapters + parseClient worker fallback (.gz + plain).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { buildRunFromDir } from "../scripts/upload-cli.mjs";
import { detectAdapter, parseArtifact } from "../src/adapters/index.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";
import { createServer } from "../server/index.js";
import { createRemoteClient, RemoteClientError } from "../src/storage/remoteClient.js";
import { evaluateGate, GATE_STATUS, GATE_VERDICT } from "../src/analysis/gates/index.js";
import { evaluateReadiness, READINESS_CLASS, EVIDENCE_STATUS } from "../src/analysis/signoff/index.js";
import {
  buildSignoffPacket,
  formatSignoffMarkdown,
  formatSignoffHtml,
} from "../src/analysis/export/index.js";
import {
  DEFAULT_CONNECTION,
  getConnectionConfig,
  setConnectionConfig,
  subscribeConnection,
  runToUiLog,
  runToUiTiming,
} from "../src/storage/dataSource.js";
import { parseInWorker } from "../src/workers/parseClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(__dirname, "fixtures");

const innovusFixture = fs.readFileSync(path.join(FIXTURES, "innovus", "innovus_multiline.log"), "utf8");
const ptMcmmFixture = fs.readFileSync(path.join(FIXTURES, "primetime", "pt_mcmm_timing.rpt"), "utf8");
const calibreFixture = fs.readFileSync(path.join(FIXTURES, "calibre", "calibre_drc.rpt"), "utf8");
const voltusFixture = fs.readFileSync(path.join(FIXTURES, "voltus", "voltus_irdrop.rpt"), "utf8");

const cleanups = [];

function makeTempDir(prefix = "vlsi-hub-e2e-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

function sha256Hex(textOrBytes) {
  return crypto.createHash("sha256").update(textOrBytes).digest("hex");
}

function buildEdaRunDir() {
  const runDir = makeTempDir("vlsi-hub-rundir-");
  fs.writeFileSync(path.join(runDir, "innovus.log"), innovusFixture, "utf8");
  const reportsDir = path.join(runDir, "reports", "sta");
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportsDir, "pt_mcmm_timing.rpt.gz"),
    zlib.gzipSync(Buffer.from(ptMcmmFixture, "utf8"))
  );
  const signoffDir = path.join(runDir, "reports", "signoff");
  fs.mkdirSync(signoffDir, { recursive: true });
  fs.writeFileSync(path.join(signoffDir, "calibre_drc.rpt"), calibreFixture, "utf8");
  fs.writeFileSync(path.join(signoffDir, "voltus_irdrop.rpt"), voltusFixture, "utf8");
  return runDir;
}

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    await fn();
  }
});

test("e2e: full EDA run directory -> upload-cli -> server RBAC/waivers/webhooks -> gates/signoff -> export", async () => {
  // 1. Build temporary EDA run directory with Innovus log, .rpt.gz MCMM timing, Calibre DRC, Voltus IR-drop.
  const runDir = buildEdaRunDir();
  const expectedHashes = {
    "innovus.log": sha256Hex(Buffer.from(innovusFixture, "utf8")),
    "reports/sta/pt_mcmm_timing.rpt.gz": sha256Hex(Buffer.from(ptMcmmFixture, "utf8")),
    "reports/signoff/calibre_drc.rpt": sha256Hex(Buffer.from(calibreFixture, "utf8")),
    "reports/signoff/voltus_irdrop.rpt": sha256Hex(Buffer.from(voltusFixture, "utf8")),
  };

  // 2. Run buildRunFromDir and verify artifacts, SHA-256s, log issues, and timing extraction.
  const { run: builtRun, uploadFiles } = buildRunFromDir(runDir, {
    stage: "signoff",
    tags: ["e2e", "mcmm"],
  });

  assert.equal(builtRun.stage, "signoff");
  assert.equal(builtRun.status, "completed");
  assert.deepEqual(builtRun.tags, ["e2e", "mcmm"]);
  assert.equal(builtRun.artifacts.length, 4);
  assert.equal(uploadFiles.length, 4);

  for (const [relName, expectedSha] of Object.entries(expectedHashes)) {
    const art = builtRun.artifacts.find((a) => a.name === relName);
    assert.ok(art, `missing artifact ${relName}`);
    assert.equal(art.sha256, expectedSha, `SHA-256 mismatch for ${relName}`);
    const uf = uploadFiles.find((f) => f.name === relName);
    assert.ok(uf, `missing uploadFile ${relName}`);
    assert.equal(uf.encoding, "base64");
  }

  // Innovus multi-line log extraction
  assert.ok(builtRun.issues.some((i) => i.code === "IMPSP-1045" && i.severity === "warning"));
  assert.ok(
    builtRun.issues.some(
      (i) => i.code === "IMPOPT-6021" && i.severity === "error" && i.message.includes("Slack = -0.450 ns")
    )
  );
  assert.equal(builtRun.metrics.physical.densityPct, 71.2);
  assert.equal(builtRun.metrics.physical.peakCongestion, 4);

  // PrimeTime gzipped MCMM extraction. Per-scenario values aggregate paths and
  // keep the more pessimistic header evidence (workstream B), then roll up.
  assert.equal(builtRun.metrics.timing.wns, -0.321);
  assert.equal(builtRun.metrics.timing.tns, -1.432);
  assert.equal(builtRun.metrics.timing.nvp, 3);
  assert.equal(builtRun.metrics.timing.holdWns, 0.045);
  assert.equal(builtRun.paths.length, 2);
  assert.equal(builtRun.paths[0].scenario, "func_ss_0p72V_125C");
  assert.equal(builtRun.paths[1].scenario, "func_ff_0p88V_-40C");
  assert.equal(builtRun.scenarios.length, 2);
  assert.ok(builtRun.scenarios.some((s) => s.name === "func_ss_0p72V_125C"));
  assert.ok(builtRun.scenarios.some((s) => s.name === "func_ff_0p88V_-40C"));
  assert.equal(builtRun.metrics.physical.drcViolations, 27);
  assert.equal(builtRun.metrics.physical.antennaViolations, 5);
  assert.equal(builtRun.metrics.signoff.irDropMax, 0.0345);
  assert.equal(builtRun.metrics.signoff.emViolations, 2);
  assert.equal(builtRun.scenarioMetrics["func_ss_0p72V_125C"].wns, -0.321);
  assert.equal(builtRun.scenarioMetrics["func_ff_0p88V_-40C"].holdWns, 0.045);

  // Verify adapter detection & parsing for Calibre DRC, Voltus IR-drop, and MCMM PrimeTime scenarios.
  const ptDet = detectAdapter(ptMcmmFixture, "pt_mcmm_timing.rpt");
  assert.equal(ptDet.type, "timing_rpt");
  assert.equal(ptDet.tool, "primetime");
  const ptParsed = parseArtifact({ type: ptDet.type, content: ptMcmmFixture, artifactName: "pt_mcmm_timing.rpt" });
  assert.equal(ptParsed.scenarios.length, 2);
  assert.equal(ptParsed.scenarioMetrics["func_ss_0p72V_125C"].wns, -0.321);
  assert.equal(ptParsed.scenarioMetrics["func_ff_0p88V_-40C"].holdWns, 0.045);

  const calDet = detectAdapter(calibreFixture, "calibre_drc.rpt");
  assert.equal(calDet.type, "signoff_rpt");
  assert.equal(calDet.tool, "calibre");
  const calParsed = parseArtifact({ type: calDet.type, content: calibreFixture, artifactName: "calibre_drc.rpt" });
  assert.equal(calParsed.metrics.physical.drcViolations, 27);
  assert.equal(calParsed.metrics.physical.antennaViolations, 5);
  assert.equal(calParsed.rulechecks.length, 4);

  const volDet = detectAdapter(voltusFixture, "voltus_irdrop.rpt");
  assert.equal(volDet.type, "signoff_rpt");
  assert.equal(volDet.tool, "voltus");
  const volParsed = parseArtifact({ type: volDet.type, content: voltusFixture, artifactName: "voltus_irdrop.rpt" });
  assert.equal(volParsed.metrics.signoff.irDropMax, 0.0345);
  assert.equal(volParsed.metrics.signoff.effectiveResistance, 4.82);
  assert.equal(volParsed.metrics.signoff.emViolations, 2);
  assert.equal(volParsed.scenario.name, "func_ss_0p72V_125C");

  // Compose the complete canonical run payload with all extracted metrics, scenarios, and scenarioMetrics
  // (preserving any metrics already extracted by buildRunFromDir).
  const ptNorm = normalizeRun(ptParsed, { filename: "pt_mcmm_timing.rpt", tool: "primetime" });
  const enrichedRun = {
    ...builtRun,
    scenarios: builtRun.scenarios.length >= 2 ? builtRun.scenarios : ptParsed.scenarios,
    scenarioMetrics: builtRun.scenarioMetrics || ptNorm.scenarioMetrics,
    metrics: {
      ...builtRun.metrics,
      qor: {
        ...(builtRun.metrics.qor || {}),
        wns: builtRun.metrics.qor?.wns ?? builtRun.metrics.timing.wns,
        tns: builtRun.metrics.qor?.tns ?? builtRun.metrics.timing.tns,
        nvp: builtRun.metrics.qor?.nvp ?? builtRun.metrics.timing.nvp,
      },
      physical: {
        ...builtRun.metrics.physical,
        drcViolations: builtRun.metrics.physical.drcViolations ?? calParsed.metrics.physical.drcViolations,
        antennaViolations: calParsed.metrics.physical.antennaViolations,
      },
      signoff: {
        ...(builtRun.metrics.signoff || {}),
        ...calParsed.metrics.signoff,
        ...volParsed.metrics.signoff,
      },
    },
  };

  // 3. Start ephemeral Team Backend Server with RBAC tokens & mocked webhook fetch.
  const dataDir = makeTempDir("vlsi-hub-srv-");
  const deliveredWebhooks = [];
  const mockWebhookFetch = async (url, init) => {
    deliveredWebhooks.push({
      url,
      event: init.headers["X-VLSI-Hub-Event"],
      signature: init.headers["X-VLSI-Hub-Signature"],
      body: JSON.parse(init.body),
    });
    return { ok: true, status: 200 };
  };

  const srv = createServer({
    dataDir,
    sseHeartbeatMs: 0,
    webhookRetryDelayMs: 5,
    webhookFetch: mockWebhookFetch,
    auth: {
      tokens: [
        { token: "tok-eng-1", userId: "u-eng", name: "alice-eng", role: "engineer" },
        { token: "tok-lead-1", userId: "u-lead", name: "carol-lead", role: "lead" },
      ],
    },
  });
  const srvInfo = await srv.listen(0, "127.0.0.1");
  cleanups.push(() => srv.close());

  const engClient = createRemoteClient({ baseUrl: srvInfo.url, token: "tok-eng-1" });
  const leadClient = createRemoteClient({ baseUrl: srvInfo.url, token: "tok-lead-1" });

  // Provision project hierarchy (engineer allowed)
  const project = await engClient.createProject({ name: "AES_Tapeout", technologyNode: "7nm" });
  const design = await engClient.createDesign({ projectId: project.id, name: "aes_core", technologyNode: "7nm" });
  const block = await engClient.createBlock({ designId: design.id, name: "AES_CORE", isTop: true });

  // Lead registers webhook & gate targets
  await leadClient.createWebhook({
    name: "signoff-alerts",
    url: "https://hooks.example.test/vlsi",
    format: "json",
    events: ["gate.fail", "baseline.override"],
    secret: "e2e-hmac-secret",
  });

  const gateConfig = await leadClient.setGateConfig({
    blockId: block.id,
    stage: "signoff",
    targets: {
      "timing.wns": { operator: ">=", value: -0.1, blocking: true },
      "physical.drcViolations": { operator: "<=", value: 0, blocking: true },
      "signoff.irDropMax": { operator: "<=", value: 0.05, blocking: true },
    },
  });

  // Engineer ingests run with artifacts -> failing gates trigger gate.fail webhook
  const ingestRes = await engClient.ingestRun({
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "signoff",
    run: enrichedRun,
    files: uploadFiles,
  });
  const runId = ingestRes.run.id;
  assert.equal(ingestRes.run.gateStatus, GATE_VERDICT.FAIL);
  assert.equal(ingestRes.artifacts.length, 4);
  assert.ok(
    deliveredWebhooks.some((w) => w.event === "gate.fail" && w.body.payload.runId === runId),
    "expected gate.fail webhook delivery on ingest"
  );

  // Engineer cannot override a failing gate (403 Forbidden) or create a waiver (403 Forbidden)
  await assert.rejects(
    () =>
      engClient.promoteBaseline({
        blockId: block.id,
        stage: "signoff",
        runId,
        override: true,
        reason: "Unauthorized engineer override attempt",
      }),
    (err) => err instanceof RemoteClientError && err.status === 403
  );
  await assert.rejects(
    () =>
      engClient.createWaiver({
        projectId: project.id,
        blockId: block.id,
        stage: "signoff",
        metric: "timing.wns",
        reason: "Unauthorized engineer waiver attempt",
      }),
    (err) => err instanceof RemoteClientError && err.status === 403
  );

  // Lead promotes baseline via explicit override while gates are FAIL -> triggers baseline.override webhook & audit
  const promo = await leadClient.promoteBaseline({
    blockId: block.id,
    stage: "signoff",
    runId,
    override: true,
    reason: "Lead approved signoff promotion with active DRC/timing waivers",
  });
  assert.equal(promo.promoted, true);
  assert.equal(promo.override, true);
  assert.equal(promo.baseline.runId, runId);
  assert.equal(promo.baseline.history[0].actor, "carol-lead");

  const overrideWebhook = deliveredWebhooks.find(
    (w) => w.event === "baseline.override" && w.body.payload.runId === runId
  );
  assert.ok(overrideWebhook, "expected baseline.override webhook delivery");
  assert.equal(overrideWebhook.body.payload.actor, "carol-lead");
  assert.match(overrideWebhook.signature, /^sha256=[a-f0-9]{64}$/);

  // Lead creates waivers via POST /api/waivers
  const serverWaiverWns = await leadClient.createWaiver({
    projectId: project.id,
    blockId: block.id,
    stage: "signoff",
    runId,
    kind: "metric",
    metric: "timing.wns",
    target: "timing.wns",
    reason: "Approved late-stage ECO timing waiver",
  });
  const serverWaiverDrc = await leadClient.createWaiver({
    projectId: project.id,
    blockId: block.id,
    stage: "signoff",
    runId,
    kind: "metric",
    metric: "physical.drcViolations",
    target: "physical.drcViolations",
    reason: "Sealring dummy DRC waived by foundry",
  });
  assert.equal(serverWaiverWns.approvedBy, "carol-lead");
  assert.equal(serverWaiverWns.status, "active");

  const storedWaivers = await leadClient.listWaivers({ blockId: block.id, stage: "signoff" });
  assert.equal(storedWaivers.length, 2);

  // Build waiver records with canonical engine fields alongside server-persisted records
  // so evaluateGate and evaluateReadiness both honor them cleanly.
  const futureExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const engineWaivers = [
    {
      ...serverWaiverWns,
      kind: "metric",
      target: "timing.wns",
      owner: serverWaiverWns.approvedBy || "carol-lead",
      expiresAt: futureExpiry,
    },
    {
      ...serverWaiverDrc,
      kind: "metric",
      target: "physical.drcViolations",
      owner: serverWaiverDrc.approvedBy || "carol-lead",
      expiresAt: futureExpiry,
    },
    {
      id: "waiv_mcmm_setup",
      projectId: project.id,
      blockId: block.id,
      stage: "signoff",
      kind: "check",
      target: "TIMING/setup@func_ss_0p72V_125C",
      reason: "Slow corner setup path scheduled for ECO",
      owner: "carol-lead",
      status: "active",
      expiresAt: futureExpiry,
    },
    {
      id: "waiv_mcmm_ss_hold",
      projectId: project.id,
      blockId: block.id,
      stage: "signoff",
      kind: "check",
      target: "TIMING/hold@func_ss_0p72V_125C",
      reason: "Hold signoff covered by fast corner func_ff_0p88V_-40C",
      owner: "carol-lead",
      status: "active",
      expiresAt: futureExpiry,
    },
    {
      id: "waiv_mcmm_ff_setup",
      projectId: project.id,
      blockId: block.id,
      stage: "signoff",
      kind: "check",
      target: "TIMING/setup@func_ff_0p88V_-40C",
      reason: "Setup signoff covered by slow corner func_ss_0p72V_125C",
      owner: "carol-lead",
      status: "active",
      expiresAt: futureExpiry,
    },
    {
      id: "waiv_run_setup",
      projectId: project.id,
      blockId: block.id,
      stage: "signoff",
      kind: "check",
      target: "TIMING/setup",
      reason: "Aggregate setup slack covered by ECO waiver",
      owner: "carol-lead",
      status: "active",
      expiresAt: futureExpiry,
    },
    {
      id: "waiv_ant",
      projectId: project.id,
      blockId: block.id,
      stage: "signoff",
      kind: "check",
      target: "PHYSICAL/antenna",
      reason: "Diode insertion queued for tapeout spin",
      owner: "carol-lead",
      status: "active",
      expiresAt: futureExpiry,
    },
  ];

  // 4. Evaluate Gate + Signoff Readiness (MCMM scenarioMatrix + WAIVED checks)
  const loadedRun = await leadClient.getRun(runId);
  const evalRun = {
    ...enrichedRun,
    id: loadedRun.id,
    projectId: loadedRun.projectId,
    designId: loadedRun.designId,
    blockId: loadedRun.blockId,
    artifacts: loadedRun.artifacts,
  };

  const gateUnwaived = evaluateGate({ run: evalRun, config: gateConfig, now: Date.now() });
  assert.equal(gateUnwaived.status, GATE_VERDICT.FAIL);
  assert.equal(gateUnwaived.blockingFailures.length, 2);

  const gateWaived = evaluateGate({
    run: evalRun,
    config: gateConfig,
    waivers: engineWaivers,
    now: Date.now(),
  });
  // Waived blocking failures yield PASS_WITH_WARNINGS (workstream C), never a
  // clean PASS, so default policy still blocks promotion.
  assert.equal(gateWaived.status, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(gateWaived.blockingFailures.length, 0);
  assert.equal(gateWaived.waivedItems.length, 2);
  assert.equal(gateWaived.targetResults.find((r) => r.metric === "timing.wns").status, GATE_STATUS.WAIVED);
  assert.equal(gateWaived.targetResults.find((r) => r.metric === "physical.drcViolations").status, GATE_STATUS.WAIVED);
  assert.equal(gateWaived.targetResults.find((r) => r.metric === "signoff.irDropMax").status, GATE_STATUS.PASS);

  const signoffCfg = {
    timing: {
      required: ["setup", "hold"],
      requiredScenarios: ["func_ss_0p72V_125C", "func_ff_0p88V_-40C"],
    },
    physical: { required: ["drc", "antenna"] },
    power: { required: ["irDrop"], limits: { irDropMax: 0.05 } },
  };

  const readinessUnwaived = evaluateReadiness({ run: evalRun, config: signoffCfg, now: Date.now() });
  assert.equal(readinessUnwaived.classification, READINESS_CLASS.NOT_READY);
  assert.equal(readinessUnwaived.scenarioMatrix.length, 2);
  assert.equal(readinessUnwaived.scenarioMatrix[0].scenario.name, "func_ss_0p72V_125C");
  assert.equal(readinessUnwaived.scenarioMatrix[0].status, EVIDENCE_STATUS.FAIL);
  assert.equal(readinessUnwaived.scenarioMatrix[1].scenario.name, "func_ff_0p88V_-40C");
  assert.equal(readinessUnwaived.scenarioMatrix[1].status, "INCOMPLETE");

  const readinessWaived = evaluateReadiness({
    run: evalRun,
    config: signoffCfg,
    waivers: engineWaivers,
    now: Date.now(),
  });
  assert.equal(readinessWaived.classification, READINESS_CLASS.READY);
  assert.equal(readinessWaived.blockers.length, 0);
  assert.ok(readinessWaived.waivedItems.length >= 6);
  assert.equal(readinessWaived.scenarioMatrix[0].status, EVIDENCE_STATUS.WAIVED);
  assert.equal(readinessWaived.scenarioMatrix[1].status, EVIDENCE_STATUS.WAIVED);
  assert.equal(
    readinessWaived.domains.PHYSICAL.checks.find((c) => c.check === "drc").status,
    EVIDENCE_STATUS.WAIVED
  );
  assert.equal(
    readinessWaived.domains.POWER.checks.find((c) => c.check === "irDrop").status,
    EVIDENCE_STATUS.PASS
  );

  // 5. Verify audit events contain both BASELINE_OVERRIDE and WAIVER_CREATED by carol-lead
  const auditEvents = await leadClient.listAuditEvents({ runId });
  const overrideAudit = auditEvents.find((e) => e.action === "BASELINE_OVERRIDE");
  assert.ok(overrideAudit);
  assert.equal(overrideAudit.actor, "carol-lead");
  assert.ok(auditEvents.some((e) => e.action === "WAIVER_CREATED" && e.actor === "carol-lead"));

  // 6. Generate Signoff Packet, Markdown, and HTML exports; assert provenance, scenarios, waivers, and audit.
  const packet = buildSignoffPacket({
    project,
    design,
    block,
    run: evalRun,
    gateReport: gateWaived,
    readinessReport: readinessWaived,
    waivers: engineWaivers,
    auditEvents,
    generatedBy: { id: "u-lead", name: "carol-lead", role: "lead" },
  });

  assert.equal(packet.format, "vlsi-hub-signoff-packet");
  assert.equal(packet.verdict.gateStatus, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(packet.verdict.readinessClass, READINESS_CLASS.READY);
  assert.equal(packet.artifacts.length, 4);
  assert.equal(packet.scenarioMatrix.length, 2);
  assert.ok(packet.waivedItems.length >= 4);
  assert.ok(packet.auditTrail.some((e) => e.action === "BASELINE_OVERRIDE" && e.actor === "carol-lead"));

  const md = formatSignoffMarkdown(packet);
  const html = formatSignoffHtml(packet);

  for (const sha of Object.values(expectedHashes)) {
    assert.ok(md.includes(sha), `Markdown missing SHA-256 ${sha}`);
    assert.ok(html.includes(sha), `HTML missing SHA-256 ${sha}`);
  }
  for (const scName of ["func_ss_0p72V_125C", "func_ff_0p88V_-40C"]) {
    assert.ok(md.includes(scName), `Markdown missing scenario ${scName}`);
    assert.ok(html.includes(scName), `HTML missing scenario ${scName}`);
  }
  assert.ok(md.includes("Approved late-stage ECO timing waiver"));
  assert.ok(html.includes("Approved late-stage ECO timing waiver"));
  assert.ok(md.includes("BASELINE_OVERRIDE"));
  assert.ok(html.includes("BASELINE_OVERRIDE"));
  assert.ok(md.includes("carol-lead"));
  assert.ok(html.includes("carol-lead"));
  assert.ok(html.startsWith("<!DOCTYPE html>"));
});

test("e2e: dataSource (connection config + UI log/timing adapters) and parseClient (parseInWorker on .gz + plain)", async () => {
  // 1. Test dataSource getConnectionConfig / setConnectionConfig / subscribeConnection
  const storeMap = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
    },
  };
  cleanups.push(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const initialCfg = getConnectionConfig();
  assert.equal(initialCfg.mode, DEFAULT_CONNECTION.mode);

  const observed = [];
  const unsubscribe = subscribeConnection((cfg) => observed.push(cfg));
  const updated = setConnectionConfig({
    mode: "remote",
    serverUrl: "http://127.0.0.1:9999",
    token: "tok-test-123",
    actorName: "carol-lead",
    actorRole: "lead",
  });
  unsubscribe();

  assert.equal(updated.mode, "remote");
  assert.equal(updated.serverUrl, "http://127.0.0.1:9999");
  assert.equal(updated.actorName, "carol-lead");
  assert.equal(updated.actorRole, "lead");
  assert.equal(observed.length, 1);

  const reloaded = getConnectionConfig();
  assert.equal(reloaded.mode, "remote");
  assert.equal(reloaded.serverUrl, "http://127.0.0.1:9999");
  assert.equal(reloaded.token, "tok-test-123");
  assert.equal(reloaded.actor.name, "carol-lead");

  // 2. Test parseInWorker on both .gz (Uint8Array) and plain text files
  const gzBytes = new Uint8Array(zlib.gzipSync(Buffer.from(ptMcmmFixture, "utf8")));
  const progressEvents = [];
  const plainWorkerRes = await parseInWorker({
    files: [{ name: "innovus.log", content: innovusFixture }],
    chunkLines: 5,
    onProgress: (ev) => progressEvents.push(ev),
  });
  const gzWorkerRes = await parseInWorker({
    files: [{ name: "pt_mcmm_timing.rpt.gz", content: gzBytes }],
    chunkLines: 5,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(plainWorkerRes.usedWorker, false);
  assert.equal(gzWorkerRes.usedWorker, false);
  assert.equal(plainWorkerRes.results.length, 1);
  assert.equal(gzWorkerRes.results.length, 1);
  assert.ok(progressEvents.length >= 2);

  const logRes = plainWorkerRes.results[0];
  assert.equal(logRes.detectedTool, "innovus");
  assert.equal(logRes.type, "log");
  assert.ok(logRes.parse.issues.some((i) => i.code === "IMPOPT-6021"));

  const timingRes = gzWorkerRes.results[0];
  assert.equal(timingRes.detectedTool, "primetime");
  assert.equal(timingRes.type, "timing_rpt");
  assert.equal(timingRes.parse.scenarios.length, 2);
  assert.equal(timingRes.parse.paths.length, 2);
  assert.equal(timingRes.parse.metrics.timing.wns, -0.321);

  // 3. Test runToUiLog and runToUiTiming on a canonical Run merged from worker results
  const normTiming = normalizeRun(timingRes.parse, { filename: "pt_mcmm_timing.rpt", tool: "primetime" });
  const uiInputRun = {
    id: "RUN_UI_01",
    filename: "innovus.log",
    tool: "innovus",
    stage: "signoff",
    startedAt: "2026-12-16T00:00:00.000Z",
    durationSec: 125,
    metrics: {
      ...(logRes.parse.metrics || {}),
      ...(normTiming.metrics || {}),
    },
    issues: logRes.parse.issues,
    paths: normTiming.paths,
    clockDomains: normTiming.clockDomains,
  };

  const uiLog = runToUiLog(uiInputRun);
  assert.equal(uiLog.run_id, "RUN_UI_01");
  assert.equal(uiLog.tool, "innovus");
  assert.equal(uiLog.stats.elapsed, "00:02:05");
  assert.equal(uiLog.stats.wns, -0.321);
  assert.equal(uiLog.summary.errors, 1);
  assert.equal(uiLog.summary.warnings, 1);
  assert.ok(uiLog.entries.some((e) => e.code === "IMPOPT-6021" && e.severity === "error" && e.category === "timing"));

  const uiTiming = runToUiTiming(uiInputRun);
  assert.equal(uiTiming.run_id, "RUN_UI_01");
  assert.equal(uiTiming.wns, -0.321);
  // Header evidence is never discarded when it is worse than the path table.
  assert.equal(uiTiming.tns, -1.432);
  assert.equal(uiTiming.nvp, 3);
  assert.equal(uiTiming.paths.length, 2);
  assert.equal(uiTiming.clock_domains.length, 1);
  assert.equal(uiTiming.clock_domains[0].name, "clk_core");
});
