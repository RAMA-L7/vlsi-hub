// Demo Lab scenario tests (tests/demo-scenarios.test.js) - every scenario in
// the Demo Lab catalog is verified against the REAL engines:
//   - the log text parses with the real adapters and yields the expected WNS
//   - the expected gate verdict matches evaluateWorkflow
//   - the expected signoff readiness matches evaluateReadiness (default config)
//   - scenario-coverage behavior (missing required scenarios → INCOMPLETE)
//   - ingest round-trip through real IndexedDB (status/tool/stage/artifacts)
//   - buildScenarioStream is deterministic, append-only and unique per build
//   - a live session replays a scenario stream to its expected terminal state
// If the catalog drifts from engine behavior, THIS file fails.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

import "fake-indexeddb/auto";
import {
  SCENARIOS, SCENARIO_MAP, scenarioById,
} from "../src/demo/scenarios.js";
import { buildScenarioStream, scenarioFinalFiles } from "../src/demo/streams.js";
import { parseLogText, parseTimingRpt } from "../src/adapters/compat.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { parseLogContent } from "../src/adapters/log.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";
import { evaluateWorkflow, RUN_GATE_STATUS } from "../src/workflow/index.js";
import { evaluateReadiness, READINESS_CLASS } from "../src/analysis/signoff/index.js";
import { createLiveSession, createFixtureSource } from "../src/ingestion/live/index.js";
import {
  closeDB, deleteDB, createProject, createDesign, getOrCreateTopBlock,
  ingestRun, loadRun, listRunsByBlock, listArtifactsByRun,
} from "../src/storage/index.js";

beforeEach(async () => {
  await closeDB();
  await deleteDB();
});

after(async () => {
  await closeDB();
  await deleteDB();
});

async function makeContext() {
  const project = await createProject({ name: `Demo ${Math.random().toString(36).slice(2, 8)}`, technologyNode: "7nm" });
  const design = await createDesign({ projectId: project.id, name: "aes_core", technologyNode: "7nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");
  return { project, design, block };
}

function makeClock() {
  let t = 1_700_000_000_000;
  return { now() { return t; }, advance(ms) { t += ms; return t; } };
}

/** Normalized run for the engine tests - same shape the ingest layer produces:
 *  the FULL adapter parse (metrics incl. physical namespace), not the lossy
 *  legacy compat shape. */
function runObject(sc) {
  const parsed = parseLogContent(sc.log);
  return {
    ...normalizeRun(parsed, { id: `t-${sc.id}`, filename: sc.filename, tool: sc.tool || parsed.tool }),
    status: sc.expected.status,
    stage: sc.stage,
  };
}

// ── Catalog integrity ─────────────────────────────────────────────────────────

test("catalog: complete metadata, unique ids, valid tools/stages/statuses", () => {
  assert.ok(SCENARIOS.length >= 10, `expected >= 10 scenarios, got ${SCENARIOS.length}`);
  const ids = new Set();
  for (const sc of SCENARIOS) {
    assert.ok(!ids.has(sc.id), `duplicate scenario id ${sc.id}`);
    ids.add(sc.id);
    assert.ok(sc.title && sc.description && sc.log, `${sc.id}: title/description/log required`);
    assert.ok(sc.expected && sc.expected.status, `${sc.id}: expected.status required`);
    assert.ok(["completed", "failed", "aborted"].includes(sc.expected.status), `${sc.id}: bad expected.status`);
    assert.ok(sc.tool && sc.stage, `${sc.id}: tool+stage required`);
    assert.equal(scenarioById(sc.id), sc, "scenarioById lookup must round-trip");
  }
  assert.ok(SCENARIOS.some((s) => s.expected.gate === "PASS"), "at least one PASS scenario");
  assert.ok(SCENARIOS.some((s) => s.expected.gate === "FAIL"), "at least one FAIL scenario");
  assert.ok(SCENARIOS.some((s) => s.expected.status === "failed"), "at least one failed-run scenario");
});

// ── Adapter truth ─────────────────────────────────────────────────────────────

test("catalog: every log parses with the real adapter and yields the expected WNS", () => {
  for (const sc of SCENARIOS) {
    const parsed = parseLogText(sc.log, sc.filename);
    assert.equal(parsed.filename, sc.filename, `${sc.id}: filename`);
    assert.equal(parsed.tool, sc.tool, `${sc.id}: tool detection`);
    assert.ok(Array.isArray(parsed.entries), `${sc.id}: entries`);
    if (sc.expected.wns !== undefined) {
      assert.equal(parsed.stats.wns, sc.expected.wns, `${sc.id}: WNS must match the log`);
    }
    for (const e of parsed.entries) {
      assert.ok(["error", "warning", "info", "note"].includes(e.severity), `${sc.id}: bad severity`);
      assert.ok(e.message, `${sc.id}: every entry needs a message`);
    }
  }
});

test("catalog: timing reports parse and their header WNS matches", () => {
  const withRpt = SCENARIOS.filter((s) => s.timingReport);
  assert.ok(withRpt.length >= 2, "at least two scenarios carry timing reports");
  for (const sc of withRpt) {
    const t = parseTimingRpt(sc.timingReport, "timing.rpt");
    assert.ok(Array.isArray(t.paths) && t.paths.length >= 1, `${sc.id}: paths`);
    if (sc.expected.wns !== undefined) assert.equal(t.wns, sc.expected.wns, `${sc.id}: timing WNS`);
  }
});

// ── Engine verdicts ───────────────────────────────────────────────────────────

test("catalog: expected gate verdict matches evaluateWorkflow", () => {
  const mismatches = [];
  for (const sc of SCENARIOS) {
    const run = runObject(sc);
    const wf = evaluateWorkflow({
      run,
      baselineRun: null,
      config: { targets: sc.targets || {}, baselineRules: sc.baselineRules || [] },
      policy: null,
    });
    if (wf.gateStatus !== sc.expected.gate) {
      mismatches.push(`${sc.id}: engine=${wf.gateStatus} catalog=${sc.expected.gate} (${wf.report && wf.report.summary})`);
    }
  }
  assert.deepEqual(mismatches, [], "every scenario's expected gate must match the engine");
});

test("catalog: expected signoff readiness matches evaluateReadiness (default config)", () => {
  const mismatches = [];
  for (const sc of SCENARIOS) {
    const { classification } = evaluateReadiness({ run: runObject(sc) });
    if (classification !== sc.expected.readiness) {
      mismatches.push(`${sc.id}: engine=${classification} catalog=${sc.expected.readiness}`);
    }
  }
  assert.deepEqual(mismatches, [], "every scenario's expected readiness must match the engine");
});

test("catalog: failed-run scenarios are never baseline-eligible and never fabricate a verdict", () => {
  for (const sc of SCENARIOS.filter((s) => s.expected.status === "failed")) {
    const wf = evaluateWorkflow({ run: runObject(sc), baselineRun: null, config: { targets: sc.targets || {} }, policy: null });
    assert.equal(wf.baselineEligible, false, `${sc.id}: failed runs are not promotable`);
    assert.equal(wf.executionStatus, "failed");
  }
});

// ── Scenario-coverage behavior (signoff-readiness.md §5) ──────────────────────

test("catalog: missing required scenarios → scenarioCoverage NOT_AVAILABLE → INCOMPLETE", () => {
  const sc = SCENARIO_MAP["pt-missing-scenario"];
  const { scenario } = parseTimingContent(sc.timingReport);
  assert.ok(scenario && scenario.name, "timing report must name a scenario");
  assert.equal(scenario.name, "func_slow_max");

  const run = { ...runObject(sc), scenarios: [scenario] };
  const { classification, domains } = evaluateReadiness({ run, config: sc.signoffConfig });
  assert.equal(classification, READINESS_CLASS.INCOMPLETE, "missing scenarios must block readiness");
  const cov = domains.TIMING.checks.find((c) => c.check === "scenarioCoverage");
  assert.equal(cov.status, "NOT_AVAILABLE");
  assert.ok(cov.missingScenarios.includes("func_typ_max"));
  assert.ok(cov.missingScenarios.includes("func_fast_min"));
  assert.ok(!cov.missingScenarios.includes("func_slow_max"), "reported scenario is not missing");

  // With all three reported the coverage check must clear.
  const full = { ...run, scenarios: [
    scenario, { name: "func_typ_max" }, { name: "func_fast_min" },
  ] };
  const fullRes = evaluateReadiness({ run: full, config: sc.signoffConfig });
  assert.equal(fullRes.domains.TIMING.checks.find((c) => c.check === "scenarioCoverage").status, "PASS");
});

// ── Ingest round-trip through real storage ────────────────────────────────────

test("ingest: every scenario persists and reloads with expected status/tool/stage/artifacts", async () => {
  const ctx = await makeContext();
  for (const sc of SCENARIOS) {
    const files = [{ name: sc.filename, content: sc.log }];
    if (sc.timingReport) files.push({ name: "timing.rpt", content: sc.timingReport });
    const { run } = await ingestRun({
      projectId: ctx.project.id,
      designId: ctx.design.id,
      blockId: ctx.block.id,
      stage: sc.stage,
      tool: sc.tool,
      status: sc.expected.status,
      id: `t-${sc.id}`,
      files,
    });
    const loaded = await loadRun(run.id);
    assert.equal(loaded.status, sc.expected.status, `${sc.id}: status`);
    assert.equal(loaded.stage, sc.stage, `${sc.id}: stage`);
    assert.equal(loaded.tool, sc.tool, `${sc.id}: tool`);
    assert.ok((loaded.issues || []).length >= 0, `${sc.id}: issues`);
    const arts = await listArtifactsByRun(run.id);
    assert.equal(arts.length, files.length, `${sc.id}: artifact count`);
  }
  const runs = await listRunsByBlock(ctx.block.id);
  assert.equal(runs.length, SCENARIOS.length, "all scenarios landed in the block");
});

// ── Stream builder ────────────────────────────────────────────────────────────

test("stream: deterministic with a fixed base, append-only, unique run ids", () => {
  const sc = SCENARIO_MAP["pt-sta-regression"];
  const base = "2026-08-18T08:00:00.000Z";
  const a = buildScenarioStream(sc, { baseTime: base, chunkCount: 4 });
  const b = buildScenarioStream(sc, { baseTime: base, chunkCount: 4 });
  assert.deepEqual(a.steps, b.steps, "same inputs → same steps");
  assert.notEqual(a.id, b.id, "every build gets a unique run id");
  assert.equal(a.steps.length, 4);

  const final = scenarioFinalFiles(sc);
  const last = a.steps[a.steps.length - 1];
  assert.equal(last.files[sc.filename], final[sc.filename], "last step = full log");
  assert.equal(last.files["timing.rpt"], final["timing.rpt"], "last step = full timing report");

  for (let i = 1; i < a.steps.length; i++) {
    assert.ok(a.steps[i].files[sc.filename].startsWith(a.steps[0].files[sc.filename]), "append-only: each step starts with the first");
    assert.ok(a.steps[i].files[sc.filename].length > a.steps[i - 1].files[sc.filename].length, "append-only: strictly growing");
  }
  const gap = new Date(a.steps[1].at) - new Date(a.steps[0].at);
  assert.equal(gap, 120_000, "steps are 2 minutes apart");
});

test("stream: short logs still produce a usable stream", () => {
  const sc = SCENARIO_MAP["genus-elab-fail"];
  const stream = buildScenarioStream(sc, { baseTime: "2026-08-18T08:00:00.000Z" });
  assert.ok(stream.steps.length >= 2, "even short logs are chunked");
  assert.ok(stream.steps[0].files[sc.filename].length > 0);
});

// ── Live session replay ───────────────────────────────────────────────────────

test("live: scenario stream replays to its expected terminal state end-to-end", async () => {
  const sc = SCENARIO_MAP["dc-synth-timing-fail"];
  const ctx = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(buildScenarioStream(sc, { baseTime: "2026-08-18T08:00:00.000Z" }));
  const session = createLiveSession({
    projectId: ctx.project.id, designId: ctx.design.id, blockId: ctx.block.id,
    stage: sc.stage, tool: sc.tool, source,
    opts: { persist: true, clock: clock.now },
  });

  let discovered = 0;
  while (!source.atEnd()) {
    const res = await session.processSnapshot(source.list(), clock.now());
    clock.advance(2_000);
    if (res.events.some((e) => e.kind === "artifact_discovered" || e.kind === "artifact_appended")) discovered += 1;
    source.advance();
  }
  await session.processSnapshot(source.list(), clock.now());
  await session.markComplete();

  assert.equal(session.status, "completed");
  assert.ok(session.runId && session.runId === session.run.id, "run id assigned and consistent");
  assert.ok(session.run.metrics.qor.wns <= -1.2, "timing-fail scenario must carry negative WNS");
  assert.equal(session.run.stage, sc.stage);
  assert.equal(session.run.tool, sc.tool);
  assert.ok(discovered >= 2, "log chunking must produce multiple observation cycles");
  assert.ok((session.run.issues || []).length >= 3, "issues must accumulate from the log");

  const persisted = await loadRun(session.runId);
  assert.equal(persisted.status, "completed");
  assert.equal(persisted.gateStatus, RUN_GATE_STATUS.NOT_EVALUATED, "no gate config → honest NOT_EVALUATED");
  const arts = await listArtifactsByRun(session.runId);
  assert.ok(arts.length >= 1);
});

test("live: aborted scenarios terminate as FAILED with error events observed", async () => {
  const sc = SCENARIO_MAP["innovus-tool-abort"];
  const ctx = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(buildScenarioStream(sc, { baseTime: "2026-08-18T08:00:00.000Z" }));
  const session = createLiveSession({
    projectId: ctx.project.id, designId: ctx.design.id, blockId: ctx.block.id,
    stage: sc.stage, tool: sc.tool, source,
    opts: { persist: true, clock: clock.now },
  });
  while (!source.atEnd()) {
    const res = await session.processSnapshot(source.list(), clock.now());
    clock.advance(2_000);
    assert.ok(res.events.some((e) => e.kind === "artifact_discovered" || e.kind === "artifact_appended"),
      `step produced an artifact event (got ${res.events.map((e) => e.kind).join(",")})`);
    source.advance();
  }
  await session.processSnapshot(source.list(), clock.now());
  await session.markFailed();

  assert.equal(session.status, "failed");
  const persisted = await loadRun(session.runId);
  assert.equal(persisted.status, "failed");
});

test("catalog: scenario count and ids are stable (no accidental renames)", () => {
  assert.deepEqual(
    SCENARIOS.map((s) => s.id),
    [
      "dc-synth-clean", "dc-synth-timing-fail", "genus-elab-fail", "pt-sta-regression",
      "innovus-congestion", "icc2-drc-clean", "pt-missing-scenario", "pt-power-violation",
      "dc-synth-improvement", "innovus-tool-abort",
    ],
  );
});