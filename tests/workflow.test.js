// Safe Gate-Driven Workflow Automation tests (docs/workflow-automation.md).
//
// Coverage: baseline eligibility policy matrix, the machine-readable workflow
// result shape, explicit + safe baseline promotion, override with mandatory
// reason, live-run immutability, execution-vs-gate status separation, baseline
// history preservation, append-only audit, auto-promotion policy, session
// integration (markComplete), determinism, and the safety invariants:
//   • a blocked run can never silently promote,
//   • a promotion always creates an audit event,
//   • an override always records a non-empty reason,
//   • same inputs → same decision.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

import "fake-indexeddb/auto";
import {
  closeDB, deleteDB, createProject, createDesign, getOrCreateTopBlock,
  persistRun, loadRun, getBaseline, setGateConfig, getGateConfig,
  SCHEMA, DB_VERSION, StorageError,
} from "../src/storage/index.js";
import {
  createLiveSession, createFixtureSource,
} from "../src/ingestion/live/index.js";
import {
  evaluateWorkflow, finalizeRunGates, promoteBaseline, baselineEligibility,
  DEFAULT_POLICY, RUN_GATE_STATUS, WORKFLOW_ACTION,
  listAuditEvents, countAuditEvents, gateEvidenceOf,
} from "../src/workflow/index.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stream = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures", "live", "run-stream", "stream.json"), "utf8")
);

const TARGETS = { "qor.wns": { operator: ">=", value: -0.1, blocking: true } };
const PASS_METRICS = { qor: { wns: -0.05, tns: -1.0, nvp: 0, area: 11000 } };
const FAIL_METRICS = { qor: { wns: -0.9, tns: -6.0, nvp: 4, area: 14000 } };

// ── Setup / teardown ─────────────────────────────────────────────────────────

before(async () => { await closeDB(); await deleteDB(); });
beforeEach(async () => { await closeDB(); await deleteDB(); });
after(async () => { await closeDB(); await deleteDB(); });

async function makeContext() {
  const project = await createProject({ name: `WF ${Math.random().toString(36).slice(2, 8)}`, technologyNode: "7nm" });
  const design = await createDesign({ projectId: project.id, name: "aes_core", technologyNode: "7nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");
  return { project, design, block };
}

async function seedRun(ctx, id, metrics, status = "completed", stage = "synthesis") {
  return persistRun({
    id,
    projectId: ctx.project.id,
    designId: ctx.design.id,
    blockId: ctx.block.id,
    stage,
    tool: "openroad",
    toolVersion: "8.1",
    status,
    metrics,
    issues: [],
    paths: [],
    clockDomains: [],
    artifacts: [{ id: `art-${id}`, type: "qor_rpt" }],
  });
}

async function seedGateConfig(ctx, targets = TARGETS, policy) {
  return setGateConfig({ blockId: ctx.block.id, stage: "synthesis", targets, baselineRules: [], policy });
}

function makeClock() {
  let t = 1_700_000_000_000;
  return {
    now() { return t; },
    advance(ms) { t += ms; return t; },
  };
}

// ── Schema ───────────────────────────────────────────────────────────────────

test("workflow: schema v4 adds waivers alongside workflowEvents + experiments stores", () => {
  assert.equal(DB_VERSION, 4);
  assert.ok(SCHEMA.workflowEvents, "workflowEvents store exists");
  assert.equal(SCHEMA.workflowEvents.autoIncrement, true);
  const idx = SCHEMA.workflowEvents.indexes.map((i) => i.name);
  assert.ok(idx.includes("runId") && idx.includes("blockId") && idx.includes("action"));
  assert.ok(SCHEMA.experiments, "experiments store exists (phase 10)");
  const eIdx = SCHEMA.experiments.indexes.map((i) => i.name);
  assert.ok(eIdx.includes("projectId") && eIdx.includes("blockId") && eIdx.includes("stage") && eIdx.includes("status"));
  assert.ok(SCHEMA.waivers, "waivers store exists (v4)");
  const wIdx = SCHEMA.waivers.indexes.map((i) => i.name);
  assert.ok(["projectId", "blockId", "stage", "scopeKey", "status"].every((n) => wIdx.includes(n)));
});

// ── Baseline eligibility policy (pure) ──────────────────────────────────────

test("policy: PASS + completed → eligible", () => {
  const d = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.PASS, policy: {} });
  assert.equal(d.eligible, true);
  assert.equal(d.blocked, false);
  assert.equal(d.overrideRequired, false);
  assert.equal(d.promotionAllowed, true);
});

test("policy: FAIL + completed → blocked, override required", () => {
  const d = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.FAIL, policy: {} });
  assert.equal(d.eligible, false);
  assert.equal(d.blocked, true);
  assert.equal(d.overrideRequired, true);
  assert.equal(d.promotionAllowed, false);
});

test("policy: INCOMPLETE / NOT_EVALUATED + completed → blocked", () => {
  for (const gs of [RUN_GATE_STATUS.INCOMPLETE, RUN_GATE_STATUS.NOT_EVALUATED]) {
    const d = baselineEligibility({ executionStatus: "completed", gateStatus: gs, policy: {} });
    assert.equal(d.eligible, false);
    assert.equal(d.overrideRequired, true);
  }
});

test("policy: PASS_WITH_WARNINGS blocked by default, eligible when allowPassWithWarnings", () => {
  const blocked = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.PASS_WITH_WARNINGS, policy: {} });
  assert.equal(blocked.eligible, false);
  const allowed = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.PASS_WITH_WARNINGS, policy: { allowPassWithWarnings: true } });
  assert.equal(allowed.eligible, true);
});

test("policy: running / discovered runs are never eligible - even with override", () => {
  for (const exec of ["running", "discovered"]) {
    const d = baselineEligibility({ executionStatus: exec, gateStatus: RUN_GATE_STATUS.PASS, policy: {} });
    assert.equal(d.eligible, false);
    assert.equal(d.overrideRequired, false, "no override exists for a live run");
  }
});

test("policy: failed / aborted execution is blocked and non-overridable", () => {
  for (const exec of ["failed", "aborted"]) {
    const d = baselineEligibility({ executionStatus: exec, gateStatus: RUN_GATE_STATUS.PASS, policy: {} });
    assert.equal(d.eligible, false);
    assert.equal(d.overrideRequired, false);
  }
});

test("policy: conservative toggles can open or keep blocks", () => {
  const failOpen = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.FAIL, policy: { blockFailedGates: false } });
  assert.equal(failOpen.eligible, true);
  const incompleteOpen = baselineEligibility({ executionStatus: "completed", gateStatus: RUN_GATE_STATUS.NOT_EVALUATED, policy: { blockIncomplete: false } });
  assert.equal(incompleteOpen.eligible, true);
});

test("policy: defaults are the conservative set", () => {
  assert.deepEqual(DEFAULT_POLICY, {
    autoPromotePassedRuns: false,
    allowPassWithWarnings: false,
    blockIncomplete: true,
    blockFailedGates: true,
    requireOverrideReason: true,
  });
});

test("policy: unknown / absent values normalize to conservative defaults", () => {
  const d = baselineEligibility({ executionStatus: "completed", gateStatus: "BOGUS", policy: { allowPassWithWarnings: "yes" } });
  assert.equal(d.eligible, false);
  assert.equal(d.reasons.length, 1);
});

// ── Machine-readable workflow result (§21) ──────────────────────────────────

test("workflow: evaluateWorkflow returns the exact §21 shape", () => {
  const wf = evaluateWorkflow({
    run: { id: "RUN_041", status: "completed", stage: "synthesis", metrics: PASS_METRICS },
    baselineRun: null,
    config: { targets: TARGETS },
    policy: {},
  });
  const keys = Object.keys(wf).filter((k) => !["report", "policy"].includes(k));
  assert.deepEqual(keys.sort(), [
    "baselineEligible", "baselineRunId", "executionStatus", "gateStatus",
    "overrideRequired", "promotionAllowed", "reasons", "runId",
  ].sort());
  assert.equal(wf.runId, "RUN_041");
  assert.equal(wf.executionStatus, "completed");
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.PASS);
  assert.equal(wf.baselineEligible, true);
  assert.equal(wf.promotionAllowed, true);
  assert.equal(wf.overrideRequired, false);
  assert.ok(Array.isArray(wf.reasons) && wf.reasons.length > 0);
  assert.equal(wf.report.status, "PASS");
});

test("workflow: same inputs → identical decision (determinism)", () => {
  const input = {
    run: { id: "RUN_042", status: "completed", stage: "synthesis", metrics: FAIL_METRICS },
    baselineRun: { id: "RUN_041", status: "completed", stage: "synthesis", metrics: PASS_METRICS },
    config: { targets: TARGETS, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.05, blocking: true }] },
    policy: {},
  };
  // The DECISION (not wall-clock fields like report.timestamp) must be stable.
  const decision = (wf) => ({
    runId: wf.runId, executionStatus: wf.executionStatus, gateStatus: wf.gateStatus,
    baselineRunId: wf.baselineRunId, baselineEligible: wf.baselineEligible,
    promotionAllowed: wf.promotionAllowed, overrideRequired: wf.overrideRequired,
    reasons: wf.reasons,
  });
  const a = evaluateWorkflow(input);
  const b = evaluateWorkflow(input);
  assert.deepEqual(decision(a), decision(b));
  assert.equal(a.gateStatus, RUN_GATE_STATUS.FAIL);
  assert.equal(a.baselineEligible, false);
  assert.equal(a.overrideRequired, true);
});

test("workflow: evaluateWorkflow with stored policy:null (legacy config) does not crash", () => {
  const wf = evaluateWorkflow({
    run: { id: "RUN_043", status: "completed", stage: "synthesis", metrics: PASS_METRICS },
    baselineRun: null,
    config: { targets: TARGETS, policy: null },
    policy: null,
  });
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.PASS);
  assert.equal(wf.baselineEligible, true);
  assert.equal(wf.policy.autoPromotePassedRuns, false, "null policy falls back to defaults");
  assert.equal(wf.policy.requireOverrideReason, true);
});

test("workflow: baselineEligibility with policy null / non-object is safe", () => {
  for (const policy of [null, undefined, "yes", 42]) {
    const r = baselineEligibility({ executionStatus: "completed", gateStatus: "PASS", policy });
    assert.equal(r.eligible, true, `policy=${String(policy)}`);
  }
});

// ── Execution vs gate status separation ─────────────────────────────────────

test("workflow: completed run with failing target → execution COMPLETED + gate FAIL", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_050", FAIL_METRICS, "completed");

  const wf = await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_050", actor: "test" });
  assert.equal(wf.executionStatus, "completed");
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.FAIL);
  assert.equal(wf.baselineEligible, false);

  const reloaded = await loadRun("RUN_050");
  assert.equal(reloaded.status, "completed");
  assert.equal(reloaded.gateStatus, RUN_GATE_STATUS.FAIL);
});

test("workflow: failed run → execution FAILED + gate NOT_EVALUATED", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_051", PASS_METRICS, "failed");

  const wf = await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_051", actor: "test" });
  assert.equal(wf.executionStatus, "failed");
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.NOT_EVALUATED);

  const reloaded = await loadRun("RUN_051");
  assert.equal(reloaded.status, "failed");
  assert.equal(reloaded.gateStatus, RUN_GATE_STATUS.NOT_EVALUATED);
});

// ── Safe promotion ──────────────────────────────────────────────────────────

test("promote: PASS run promotes safely and records BASELINE_PROMOTED", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_041", PASS_METRICS, "completed");
  await seedRun(ctx, "RUN_042", PASS_METRICS, "completed");

  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  assert.equal(res.promoted, true);
  assert.equal(res.override, undefined);
  assert.equal(res.gateStatus, RUN_GATE_STATUS.PASS);
  assert.equal(res.baselineEligible, true);

  const baseline = await getBaseline(ctx.block.id, "synthesis");
  assert.equal(baseline.runId, "RUN_042");

  const events = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_PROMOTED });
  assert.equal(events.length, 1);
  assert.equal(events[0].newState.baselineRunId, "RUN_042");
});

test("promote: previous baseline is preserved in history (RUN_041 → RUN_042 → RUN_044)", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  for (const id of ["RUN_041", "RUN_042", "RUN_044"]) await seedRun(ctx, id, PASS_METRICS, "completed");

  await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_041", actor: "test" });
  await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_044", actor: "test" });

  const baseline = await getBaseline(ctx.block.id, "synthesis");
  assert.equal(baseline.runId, "RUN_044");
  assert.deepEqual(baseline.history.map((h) => h.runId), ["RUN_041", "RUN_042", "RUN_044"]);
  assert.deepEqual(baseline.history.map((h) => h.previousRunId), [null, "RUN_041", "RUN_042"]);
  assert.ok(baseline.history.every((h) => h.promotionType === "promotion"));
});

test("promote: blocked run never silently promotes (INVARIANT)", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_041", PASS_METRICS, "completed");
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");

  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  assert.equal(res.promoted, false);
  assert.equal(res.overrideRequired, true);
  assert.equal(res.baselineEligible, false);

  const baseline = await getBaseline(ctx.block.id, "synthesis");
  assert.equal(baseline, null, "baseline is untouched by a blocked promotion");

  const events = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_PROMOTION_BLOCKED });
  assert.equal(events.length, 1);
  assert.ok(events[0].gateSummary, "blocked promotion carries gate evidence");
  assert.equal(events[0].gateSummary.status, "FAIL");
});

test("promote: a failed blocking gate can never promote even with override=false (INVARIANT)", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");
  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test", override: false });
  assert.equal(res.promoted, false);
  assert.equal(await getBaseline(ctx.block.id, "synthesis"), null);
});

// ── Override ────────────────────────────────────────────────────────────────

test("override: blocked run promotes with override + non-empty reason", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");

  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", override: true, reason: "exploratory run - accepted temporary WNS regression", actor: "test" });
  assert.equal(res.promoted, true);
  assert.equal(res.override, true);

  const baseline = await getBaseline(ctx.block.id, "synthesis");
  assert.equal(baseline.runId, "RUN_042");
  assert.equal(baseline.history[0].promotionType, "override");
  assert.equal(baseline.history[0].reason, "exploratory run - accepted temporary WNS regression");
  assert.equal(baseline.history[0].gateStatus, RUN_GATE_STATUS.FAIL);

  const events = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_OVERRIDE });
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "exploratory run - accepted temporary WNS regression");
});

test("override: empty reason → rejected, baseline untouched, event recorded (INVARIANT)", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");

  await assert.rejects(
    () => promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", override: true, reason: "   ", actor: "test" }),
    (e) => e instanceof StorageError && /reason is required/i.test(e.message)
  );

  assert.equal(await getBaseline(ctx.block.id, "synthesis"), null, "no promotion on empty override reason");
  const blocked = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_PROMOTION_BLOCKED });
  assert.equal(blocked.length, 1, "rejected override is still audited");
  assert.ok(/reason/i.test(blocked[0].reason));
});

test("override: requireOverrideReason=false permits an unreasoned override", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx, TARGETS, { requireOverrideReason: false });
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");

  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", override: true, reason: "", actor: "test" });
  assert.equal(res.promoted, true);
  assert.equal(res.override, true);
});

// ── Live-run immutability ───────────────────────────────────────────────────

test("promote: a running run can never be promoted, even with override", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", PASS_METRICS, "running");

  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", override: true, reason: "any", actor: "test" });
  assert.equal(res.promoted, false);
  assert.equal(res.overrideRequired, false);
  assert.equal(await getBaseline(ctx.block.id, "synthesis"), null);
});

// ── Auto-promotion policy (the ONLY automatic exception) ────────────────────

test("promote: autoPromotePassedRuns promotes a PASS run on finalize", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx, TARGETS, { autoPromotePassedRuns: true });
  await seedRun(ctx, "RUN_042", PASS_METRICS, "completed");

  const wf = await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  assert.equal(wf.gateStatus, RUN_GATE_STATUS.PASS);

  const baseline = await getBaseline(ctx.block.id, "synthesis");
  assert.equal(baseline.runId, "RUN_042");
  const evts = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_PROMOTED });
  assert.equal(evts.length, 1);
});

test("promote: auto-promotion still goes through audit + never fires on a blocked run", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx, TARGETS, { autoPromotePassedRuns: true });
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");

  await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  assert.equal(await getBaseline(ctx.block.id, "synthesis"), null, "FAIL run is never auto-promoted");
});

// ── Audit append-only invariants ────────────────────────────────────────────

test("audit: events append oldest-first with stable ids and never mutate", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", PASS_METRICS, "completed");

  await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  const first = await listAuditEvents({ runId: "RUN_042" });
  await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  const second = await listAuditEvents({ runId: "RUN_042" });

  // Idempotent re-finalization must not duplicate the evaluation event.
  const evals = (evs) => evs.filter((e) => e.action === WORKFLOW_ACTION.RUN_GATE_EVALUATED);
  assert.equal(evals(first).length, 1);
  assert.equal(evals(second).length, 1, "unchanged gate status does not re-audit");

  const ids = second.map((e) => e.id);
  assert.deepEqual([...ids].sort((a, b) => a - b), ids, "insertion order is the audit order");
  const snap = JSON.stringify(second);
  assert.equal(snap, JSON.stringify(await listAuditEvents({ runId: "RUN_042" })), "list is stable/append-only");
});

test("audit: promotion always creates an audit event (INVARIANT)", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", PASS_METRICS, "completed");
  const before = await countAuditEvents();
  const res = await promoteBaseline({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  assert.equal(res.promoted, true);
  const after = await countAuditEvents();
  assert.ok(after > before, "a promotion adds audit events");
  const promoted = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.BASELINE_PROMOTED });
  assert.equal(promoted.length, 1);
});

test("audit: gate evidence is included on evaluated + blocked events", async () => {
  const ctx = await makeContext();
  await seedGateConfig(ctx);
  await seedRun(ctx, "RUN_042", FAIL_METRICS, "completed");
  await finalizeRunGates({ blockId: ctx.block.id, stage: "synthesis", runId: "RUN_042", actor: "test" });
  const evals = await listAuditEvents({ runId: "RUN_042", action: WORKFLOW_ACTION.RUN_GATE_EVALUATED });
  assert.equal(evals.length, 1);
  assert.equal(evals[0].gateSummary.status, "FAIL");
  assert.ok(evals[0].gateSummary.blockingFailures.length >= 1);
  assert.ok(evals[0].gateSummary.blockingFailures[0].metric, "evidence names the failed metric");
  assert.ok("expected" in evals[0].gateSummary.blockingFailures[0]);
  assert.ok("actual" in evals[0].gateSummary.blockingFailures[0]);
});

// ── gateEvidenceOf helper ───────────────────────────────────────────────────

test("workflow: gateEvidenceOf returns a compact serializable summary", () => {
  const wf = evaluateWorkflow({ run: { id: "RUN_042", status: "completed", metrics: FAIL_METRICS }, baselineRun: null, config: { targets: TARGETS }, policy: {} });
  const ev = gateEvidenceOf(wf.report);
  assert.equal(ev.status, "FAIL");
  assert.equal(ev.blockingFailures.length, 1);
  assert.equal(ev.blockingFailures[0].metric, "qor.wns");
  assert.equal(ev.blockingFailures[0].expected, -0.1);
  assert.equal(ev.blockingFailures[0].actual, -0.9);
  assert.deepEqual(JSON.parse(JSON.stringify(ev)), ev);
});

// ── Session integration (live run lifecycle) ────────────────────────────────

test("live: markComplete audits RUN_MARKED_COMPLETE + RUN_GATE_EVALUATED and persists gateStatus", async () => {
  const ctx = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = createLiveSession({
    projectId: ctx.project.id, designId: ctx.design.id, blockId: ctx.block.id,
    stage: "synthesis", tool: "openroad", source,
    opts: { persist: true, clock: clock.now },
  });
  await session.processSnapshot(source.list(), clock.now());
  await session.markComplete();

  assert.equal(session.status, "completed");
  const events = await listAuditEvents({ runId: session.runId });
  assert.ok(events.some((e) => e.action === WORKFLOW_ACTION.RUN_MARKED_COMPLETE));
  assert.ok(events.some((e) => e.action === WORKFLOW_ACTION.RUN_GATE_EVALUATED));

  const reloaded = await loadRun(session.runId);
  assert.equal(reloaded.status, "completed");
  assert.equal(reloaded.gateStatus, RUN_GATE_STATUS.NOT_EVALUATED, "no gates configured → NOT_EVALUATED");
});

test("live: a live run is never baseline-eligible while running", async () => {
  const ctx = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = createLiveSession({
    projectId: ctx.project.id, designId: ctx.design.id, blockId: ctx.block.id,
    stage: "synthesis", tool: "openroad", source,
    opts: { persist: true, clock: clock.now },
  });
  await session.processSnapshot(source.list(), clock.now());
  const wf = evaluateWorkflow({
    run: session.run,
    baselineRun: null,
    config: { targets: TARGETS },
    policy: {},
  });
  assert.equal(wf.executionStatus, "running");
  assert.equal(wf.baselineEligible, false);
  assert.equal(wf.overrideRequired, false);
});

// ── Gate config persists workflow policy ────────────────────────────────────

test("config: gate config persists workflow policy alongside gates", async () => {
  const ctx = await makeContext();
  const policy = { autoPromotePassedRuns: true, requireOverrideReason: false };
  await seedGateConfig(ctx, TARGETS, policy);
  const cfg = await getGateConfig(ctx.block.id, "synthesis");
  assert.deepEqual(cfg.policy, policy);
});