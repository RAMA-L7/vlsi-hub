// Waivers, Schema v4 Migration, MCMM Scenario Metrics, Workflow Actor Attribution,
// and Tapeout Signoff Export tests.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

import "fake-indexeddb/auto";
import {
  closeDB,
  deleteDB,
  openDB,
  migrate,
  DB_VERSION,
  SCHEMA,
  createProject,
  createDesign,
  getOrCreateTopBlock,
  persistRun,
  setGateConfig,
  createWaiver,
  getWaiver,
  listWaivers,
  revokeWaiver,
  isWaiverActive,
  matchWaiversForRun,
  StorageError,
} from "../src/storage/index.js";
import {
  evaluateGate,
  evaluateTargets,
  evaluateBaseline,
  GATE_STATUS,
  GATE_VERDICT,
  formatGateText,
} from "../src/analysis/gates/index.js";
import {
  evaluateReadiness,
  READINESS_CLASS,
  EVIDENCE_STATUS,
  formatReadinessText,
} from "../src/analysis/signoff/index.js";
import { compareRuns } from "../src/analysis/comparison/index.js";
import {
  appendAuditEvent,
  listAuditEvents,
  finalizeRunGates,
  promoteBaseline,
  RUN_GATE_STATUS,
} from "../src/workflow/index.js";
import {
  buildSignoffPacket,
  formatSignoffMarkdown,
  formatSignoffHtml,
} from "../src/analysis/export/index.js";

before(async () => { await closeDB(); await deleteDB(); });
beforeEach(async () => { await closeDB(); await deleteDB(); });
after(async () => { await closeDB(); await deleteDB(); });

// ── Schema v4 & migration ────────────────────────────────────────────────────

test("schema v4: upgrades an existing v3 IndexedDB to v4 and creates waivers store + indexes", async () => {
  assert.ok(DB_VERSION >= 4);
  assert.ok(SCHEMA.waivers);

  // Create a v3 database first.
  const v3Db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("vlsi-hub-mig-test", 3);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      // Simulate v3 stores without waivers.
      db.createObjectStore("projects", { keyPath: "id" });
      db.createObjectStore("runs", { keyPath: "id" });
      db.createObjectStore("experiments", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(v3Db.objectStoreNames.contains("waivers"), false);
  v3Db.close();

  // Upgrade v3 -> v4 via openDB / migrate.
  const v4Db = await openDB("vlsi-hub-mig-test", 4);
  assert.equal(v4Db.version, 4);
  assert.equal(v4Db.objectStoreNames.contains("waivers"), true);
  const tx = v4Db.transaction("waivers", "readonly");
  const store = tx.objectStore("waivers");
  for (const idx of ["projectId", "blockId", "stage", "scopeKey", "status"]) {
    assert.equal(store.indexNames.contains(idx), true, `missing index ${idx}`);
  }
  v4Db.close();
  await deleteDB("vlsi-hub-mig-test");
});

// ── Waiver CRUD & lifecycle ──────────────────────────────────────────────────

test("waivers: create, list, expiry, revoke, and scope matching", async () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();

  const wActive = await createWaiver({
    projectId: "proj_1",
    blockId: "blk_1",
    stage: "sta",
    kind: "metric",
    target: "qor.wns",
    reason: "Approved late-stage ECO path",
    owner: "alice",
    expiresAt: future,
    createdBy: { id: "u1", name: "Alice", role: "STA Lead" },
  });
  assert.equal(wActive.status, "active");
  assert.ok(wActive.id.startsWith("waiv"));
  assert.equal(isWaiverActive(wActive), true);

  const wExpired = await createWaiver({
    projectId: "proj_1",
    blockId: "blk_1",
    stage: "sta",
    kind: "check",
    target: "PHYSICAL/antenna",
    reason: "Temporary flow bringup",
    owner: "bob",
    expiresAt: past,
  });
  assert.equal(isWaiverActive(wExpired), false);

  const activeList = await listWaivers({ blockId: "blk_1", stage: "sta" });
  assert.deepEqual(activeList.map((w) => w.id), [wActive.id]);

  const allList = await listWaivers({ blockId: "blk_1", includeInactive: true });
  assert.equal(allList.length, 2);

  // Scope matching against runs.
  const matchingRun = { id: "r1", projectId: "proj_1", blockId: "blk_1", stage: "sta" };
  const wrongStageRun = { id: "r2", projectId: "proj_1", blockId: "blk_1", stage: "synthesis" };
  assert.equal(matchWaiversForRun({ waivers: [wActive, wExpired], run: matchingRun }).length, 1);
  assert.equal(matchWaiversForRun({ waivers: [wActive], run: wrongStageRun }).length, 0);

  // Revoke waiver.
  const revoked = await revokeWaiver(wActive.id, { revokedBy: "lead", reason: "Fixed in RTL" });
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokeReason, "Fixed in RTL");
  assert.equal(isWaiverActive(revoked), false);

  const got = await getWaiver(wActive.id);
  assert.equal(got.status, "revoked");

  const activeAfterRevoke = await listWaivers({ blockId: "blk_1" });
  assert.equal(activeAfterRevoke.length, 0);
});

test("waivers: validation rejects invalid kind, empty target, or empty reason", async () => {
  await assert.rejects(
    () => createWaiver({ kind: "bogus", target: "qor.wns", reason: "r" }),
    (e) => e instanceof StorageError
  );
  await assert.rejects(
    () => createWaiver({ kind: "metric", target: "   ", reason: "r" }),
    (e) => e instanceof StorageError
  );
  await assert.rejects(
    () => createWaiver({ kind: "metric", target: "qor.wns", reason: "  " }),
    (e) => e instanceof StorageError
  );
});

// ── Gate Engine Waivers ──────────────────────────────────────────────────────

test("gates: active waiver marks failing target & baseline gates WAIVED and unblocks verdict", () => {
  const base = { id: "base1", stage: "sta", status: "completed", metrics: { qor: { wns: -0.05, area: 10000 } } };
  const run = { id: "run1", blockId: "b1", stage: "sta", status: "completed", metrics: { qor: { wns: -0.25, area: 10000 } } };
  const config = {
    targets: { "qor.wns": -0.1, "qor.area": 12000 },
    baselineRules: [{ metric: "qor.wns", allowedRegression: 0.05, blocking: true }],
  };

  // Without waivers: FAIL.
  const unwaived = evaluateGate({ run, baselineRun: base, config, now: 1000 });
  assert.equal(unwaived.status, GATE_VERDICT.FAIL);
  assert.equal(unwaived.blockingFailures.length, 2);

  // With active waiver on qor.wns: WAIVED, and the verdict is
  // PASS_WITH_WARNINGS (never a clean PASS) unless policy allows promotion.
  const waivers = [{
    id: "w_wns",
    blockId: "b1",
    stage: "sta",
    kind: "metric",
    target: "qor.wns",
    reason: "Known clock-gating false path",
    owner: "sta-lead",
    status: "active",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  }];
  const waived = evaluateGate({ run, baselineRun: base, config, waivers });
  assert.equal(waived.status, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(waived.blockingFailures.length, 0);
  assert.equal(waived.waivedItems.length, 2);
  assert.equal(waived.summary.waived, 2);
  assert.equal(waived.summary.passed, 1);
  assert.equal(waived.summary.failed, 0);
  assert.equal(waived.targetResults.find((r) => r.metric === "qor.wns").status, GATE_STATUS.WAIVED);
  assert.equal(waived.targetResults.find((r) => r.metric === "qor.wns").waived, true);
  assert.equal(waived.targetResults.find((r) => r.metric === "qor.wns").waiverId, "w_wns");
  assert.equal(waived.targetResults.find((r) => r.metric === "qor.wns").waiverOwner, "sta-lead");
  assert.match(formatGateText(waived), /WAIVED ITEMS/);

  // Expired or revoked waivers do NOT waive.
  const expiredWaiver = { ...waivers[0], expiresAt: new Date(Date.now() - 1000).toISOString() };
  const expiredRes = evaluateGate({ run, baselineRun: base, config, waivers: [expiredWaiver] });
  assert.equal(expiredRes.status, GATE_VERDICT.FAIL);
  assert.equal(expiredRes.waivedItems.length, 0);

  // Direct evaluateTargets / evaluateBaseline with waivers.
  const tOnly = evaluateTargets({ run, targets: config.targets, waivers });
  assert.equal(tOnly.results.find((r) => r.metric === "qor.wns").status, GATE_STATUS.WAIVED);
  const bOnly = evaluateBaseline({ run, baselineRun: base, baselineRules: config.baselineRules, waivers });
  assert.equal(bOnly.results[0].status, GATE_STATUS.WAIVED);
});

// ── Signoff Readiness Waivers & MCMM scenarioMetrics ───────────────────────────

test("signoff: active waivers mark checks, issues, and paths WAIVED with attribution", () => {
  const run = {
    id: "r1",
    blockId: "b1",
    stage: "signoff",
    tool: "primetime",
    metrics: {
      qor: { wns: -0.12 },
      timing: { holdWns: 0.04 },
      physical: { drcViolations: 3, antennaViolations: 0 },
    },
    issues: [{ id: "i1", stableKey: "TIM-101", code: "TIM-101", severity: "warning", message: "Unconstrained path" }],
    paths: [{ id: "p1", stableKey: "U_A/Q|U_B/D|CLK_CORE", startpoint: "U_A/Q", endpoint: "U_B/D", clock: "CLK_CORE", slack: -0.12 }],
  };
  const config = { power: { required: [], optional: ["dynamicPower"] } };
  const waivers = [
    { id: "w1", blockId: "b1", kind: "check", target: "TIMING/setup", reason: "Async CDC exception", owner: "alice", status: "active" },
    { id: "w2", blockId: "b1", kind: "metric", target: "physical.drcViolations", reason: "Sealring dummy DRC", owner: "bob", status: "active" },
    { id: "w3", blockId: "b1", kind: "issue", target: "TIM-101", reason: "Debug port", owner: "alice", status: "active" },
    { id: "w4", blockId: "b1", kind: "path", target: "U_A/Q|U_B/D|CLK_CORE", reason: "False path pending SDC", owner: "carol", status: "active" },
  ];

  const report = evaluateReadiness({ run, config, waivers });
  assert.equal(report.classification, READINESS_CLASS.READY);
  assert.equal(report.blockers.length, 0);

  const setup = report.domains.TIMING.checks.find((c) => c.check === "setup");
  assert.equal(setup.status, EVIDENCE_STATUS.WAIVED);
  assert.equal(setup.originalStatus, EVIDENCE_STATUS.FAIL);
  assert.equal(setup.waiverId, "w1");
  assert.equal(setup.waiverOwner, "alice");

  const drc = report.domains.PHYSICAL.checks.find((c) => c.check === "drc");
  assert.equal(drc.status, EVIDENCE_STATUS.WAIVED);
  assert.equal(drc.waiverId, "w2");

  assert.equal(report.waivedItems.length, 4);
  assert.ok(report.waivedItems.some((w) => w.kind === "issue" && w.waiverId === "w3"));
  assert.ok(report.waivedItems.some((w) => w.kind === "path" && w.waiverId === "w4"));
  assert.match(formatReadinessText(report), /Waived \(4\)/);
});

test("signoff: MCMM scenarioMetrics evaluates per-scenario setup/hold/power without inventing scenarios", () => {
  const config = {
    power: { required: ["dynamicPower"], limits: { dynamicPower: 500 } },
  };
  const run = {
    id: "mcmm_run",
    blockId: "b1",
    stage: "signoff",
    tool: "tempus",
    metrics: {
      qor: { wns: 0.05, dynamicPower: 320 },
      timing: { holdWns: 0.02 },
      physical: { drcViolations: 0, antennaViolations: 0 },
    },
    scenarioMetrics: {
      "func_ss_0p72V_125C": { qor: { wns: -0.18, dynamicPower: 410 }, timing: { holdWns: 0.04 } },
      "func_ff_0p88V_-40C": { qor: { wns: 0.14, dynamicPower: 610 }, timing: { holdWns: 0.01 } },
    },
  };

  const r = evaluateReadiness({ run, config });
  assert.equal(r.classification, READINESS_CLASS.NOT_READY);
  assert.equal(r.scenarioMatrix.length, 2);
  assert.ok(r.blockers.some((b) => b.domain === "TIMING" && b.check === "setup" && b.scenario === "func_ss_0p72V_125C"));
  assert.ok(r.blockers.some((b) => b.domain === "POWER" && b.check === "dynamicPower" && b.scenario === "func_ff_0p88V_-40C"));

  // Waiving the exact failing scenario checks makes readiness READY.
  const waivers = [
    { id: "ws1", kind: "check", target: "TIMING/setup@func_ss_0p72V_125C", reason: "ECO pending", owner: "alice", status: "active" },
    { id: "ws2", kind: "check", target: "POWER/dynamicPower@func_ff_0p88V_-40C", reason: "Peak vector overestimated", owner: "bob", status: "active" },
  ];
  const rWaived = evaluateReadiness({ run, config, waivers });
  assert.equal(rWaived.classification, READINESS_CLASS.READY);
  assert.equal(rWaived.waivedItems.length, 2);
  assert.equal(rWaived.scenarioMatrix[0].status, EVIDENCE_STATUS.WAIVED);
  assert.equal(rWaived.scenarioMatrix[1].status, EVIDENCE_STATUS.WAIVED);
});

// ── Workflow actor identity & stored waiver integration ──────────────────────

test("workflow: actor object and local-user default persist in workflowEvents, honoring stored waivers", async () => {
  const project = await createProject({ name: "P_WAIV", technologyNode: "5nm" });
  const design = await createDesign({ projectId: project.id, name: "cpu_core", technologyNode: "5nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");

  await setGateConfig({
    blockId: block.id,
    stage: "sta",
    targets: { "qor.wns": -0.1 },
    baselineRules: [],
  });

  await persistRun({
    id: "RUN_W1",
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "sta",
    tool: "primetime",
    status: "completed",
    metrics: { qor: { wns: -0.25 } },
    artifacts: [],
  });

  // Default actor -> "local-user" in appendAuditEvent.
  const evDefault = await appendAuditEvent({ blockId: block.id, stage: "sta", runId: "RUN_W1", action: "RUN_MARKED_COMPLETE" });
  assert.equal(evDefault.actor, "local-user");

  // Create active waiver in IndexedDB for this block + stage.
  await createWaiver({
    projectId: project.id,
    blockId: block.id,
    stage: "sta",
    kind: "metric",
    target: "qor.wns",
    reason: "Signed off by arch",
    owner: "lead",
  });

  const actorObj = { id: "eng-42", name: "Priya", role: "Signoff Engineer" };
  const wf = await finalizeRunGates({ blockId: block.id, stage: "sta", runId: "RUN_W1", actor: actorObj });
  // A waived blocking failure is PASS_WITH_WARNINGS, not PASS (workstream C).
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.PASS_WITH_WARNINGS);
  assert.equal(wf.report.waivedItems.length, 1);

  // Promotion of a warned run requires the explicit policy opt-in.
  const promo = await promoteBaseline({
    blockId: block.id, stage: "sta", runId: "RUN_W1",
    policy: { allowPassWithWarnings: true },
  });
  assert.equal(promo.promoted, true);

  const events = await listAuditEvents({ runId: "RUN_W1" });
  const evalEvt = events.find((e) => e.action === "RUN_GATE_EVALUATED");
  assert.deepEqual(evalEvt.actor, actorObj);
  const promoEvt = events.find((e) => e.action === "BASELINE_PROMOTED");
  assert.equal(promoEvt.actor, "local-user");
});

// ── Tapeout Signoff & Regression Export Engine ───────────────────────────────

test("export: buildSignoffPacket, formatSignoffMarkdown, and formatSignoffHtml (including XSS escaping)", () => {
  const project = { id: "p1", name: "Project <Alpha> & Co", technologyNode: "5nm" };
  const design = { id: "d1", name: "soc_top", technologyNode: "5nm" };
  const block = { id: "b1", name: "core_tile" };
  const baseRun = {
    id: "RUN_BASE",
    stage: "signoff",
    tool: "primetime",
    status: "completed",
    metrics: { qor: { wns: 0.02, area: 10000 }, timing: { holdWns: 0.03 }, physical: { drcViolations: 0, antennaViolations: 0 } },
    artifacts: [],
  };
  const run = {
    id: "RUN_CAND",
    blockId: "b1",
    stage: "signoff",
    tool: "primetime",
    toolVersion: "2025.03",
    status: "completed",
    metrics: { qor: { wns: -0.08, area: 10200 }, timing: { holdWns: 0.02 }, physical: { drcViolations: 1, antennaViolations: 0 } },
    scenarioMetrics: {
      "func_ss_0p72V_125C": { qor: { wns: -0.08 }, timing: { holdWns: 0.02 } },
    },
    artifacts: [
      { id: "art1", name: "timing_ss.rpt", type: "timing_rpt", sha256: "deadbeef1234567890", bytes: 4096 },
    ],
  };
  const waivers = [
    { id: "w1", blockId: "b1", stage: "signoff", kind: "metric", target: "qor.wns", owner: "alice", reason: "Waive <script>alert(1)</script> edge", status: "active" },
  ];
  const gateConfig = { targets: { "qor.wns": 0, "physical.drcViolations": 0 } };
  const gateReport = evaluateGate({ run, baselineRun: baseRun, config: gateConfig, waivers, now: 1700000000000 });
  const readinessReport = evaluateReadiness({ run, config: { power: { required: [] } }, waivers, now: 1700000000000 });
  const comparison = compareRuns(baseRun, run);
  const auditEvents = [
    { id: 1, timestamp: "2026-01-01T00:00:00.000Z", action: "RUN_GATE_EVALUATED", actor: { id: "u1", name: "Bob", role: "RTL" }, reason: "Initial eval", newState: "FAIL" },
  ];

  const packet = buildSignoffPacket({
    project,
    design,
    block,
    run,
    baselineRun: baseRun,
    gateReport,
    readinessReport,
    comparison,
    waivers,
    auditEvents,
    generatedBy: { id: "u2", name: "Carol", role: "Tapeout Lead" },
    now: 1700000000000,
  });

  assert.equal(packet.format, "vlsi-hub-signoff-packet");
  assert.equal(packet.artifacts[0].sha256, "deadbeef1234567890");
  assert.equal(packet.scenarioMatrix.length, 1);
  assert.ok(packet.blockers.length >= 1);
  assert.ok(packet.waivedItems.length >= 1);
  assert.equal(packet.auditTrail.length, 1);

  const md = formatSignoffMarkdown(packet);
  assert.ok(md.includes("# Tapeout Signoff & Regression Review"));
  assert.ok(md.includes("deadbeef1234567890"));
  assert.ok(md.includes("func_ss_0p72V_125C"));
  assert.ok(md.includes("Carol (Tapeout Lead)"));

  const md2 = formatSignoffMarkdown(packet);
  assert.equal(md, md2, "Markdown export is deterministic");

  const html = formatSignoffHtml(packet);
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(!/<script>/i.test(html), "raw <script> must never appear in HTML output");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("Project &lt;Alpha&gt; &amp; Co"));
  assert.ok(!/https?:\/\//i.test(html), "zero external network dependencies");
});
