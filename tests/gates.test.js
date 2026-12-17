// Engineering Gates tests (docs/regression-gates.md).
// Coverage: target gates (operators, defaults, blocking, boundaries, missing
// data, structured config errors), baseline regression gates (allowed
// regression, boundaries, missing data, no-baseline), overall verdict
// classification, correlation evidence for failures, metric source precedence,
// invariants, persistence of gate config, and performance.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

import "fake-indexeddb/auto";
import { closeDB, deleteDB, createProject, createDesign, getOrCreateTopBlock, setGateConfig, getGateConfig, setTargets, getTargets, setBaselineRules, clearTargets } from "../src/storage/index.js";
import {
  evaluateGate,
  evaluateTargets,
  evaluateBaseline,
  evaluateCompleteness,
  classifyGate,
  normalizeTargets,
  normalizeBaselineRules,
  applyOperator,
  defaultOperator,
  GATE_STATUS,
  GATE_VERDICT,
  formatGateText,
  metricValue,
} from "../src/analysis/gates/index.js";
import { mergeRun, emptyRun } from "../src/ingestion/live/liveRun.js";
import { compareRuns } from "../src/analysis/comparison/index.js";

const P = (m, o) => ({ metrics: m, issues: [], paths: [], clockDomains: [], artifacts: o && o.artifacts ? o.artifacts : [] });

function makeRun(metrics, extra = {}) {
  return {
    id: "r1",
    stage: "synthesis",
    status: "completed",
    metrics,
    issues: [],
    paths: [],
    clockDomains: [],
    artifacts: [{ id: "a1", type: "qor_rpt" }],
    ...extra,
  };
}

const QOR_PASS = { qor: { wns: -0.05, tns: -1.0, nvp: 0, area: 11000 }, physical: { utilizationPct: 68 }, timing: { holdWns: 0.02 } };
const QOR_FAIL = { qor: { wns: -0.9, tns: -6.0, nvp: 4, area: 14000 }, physical: { utilizationPct: 79 }, timing: { holdWns: -0.3 } };

// ── Setup / teardown ─────────────────────────────────────────────────────────

before(async () => { await closeDB(); await deleteDB(); });
beforeEach(async () => { await closeDB(); await deleteDB(); });
after(async () => { await closeDB(); await deleteDB(); });

// ── Target gates ─────────────────────────────────────────────────────────────

test("targets: legacy numeric target gets the documented default operator + blocking", () => {
  const { entries, errors } = normalizeTargets({ "qor.wns": -0.1, "qor.area": 12000 });
  assert.equal(errors.length, 0);
  assert.deepEqual(entries, [
    { metric: "qor.area", operator: "<=", value: 12000, blocking: true },
    { metric: "qor.wns", operator: ">=", value: -0.1, blocking: true },
  ]);
});

test("targets: explicit object target honors operator and blocking", () => {
  const { entries } = normalizeTargets({ "qor.wns": { operator: "<", value: 0, blocking: false } });
  assert.deepEqual(entries, [{ metric: "qor.wns", operator: "<", value: 0, blocking: false }]);
});

test("targets: pass/fail and exact boundary semantics for >= and <=", () => {
  // >= : actual == expected is a pass (floor).
  assert.equal(evaluateTargets({ run: makeRun({ qor: { wns: -0.1 } }), targets: { "qor.wns": -0.1 } }).results[0].status, GATE_STATUS.PASS);
  assert.equal(evaluateTargets({ run: makeRun({ qor: { wns: -0.11 } }), targets: { "qor.wns": -0.1 } }).results[0].status, GATE_STATUS.FAIL);
  // <= : actual == expected is a pass (ceiling).
  assert.equal(evaluateTargets({ run: makeRun({ qor: { area: 12000 } }), targets: { "qor.area": 12000 } }).results[0].status, GATE_STATUS.PASS);
  assert.equal(evaluateTargets({ run: makeRun({ qor: { area: 12001 } }), targets: { "qor.area": 12000 } }).results[0].status, GATE_STATUS.FAIL);
  // explicit operator
  assert.equal(evaluateTargets({ run: makeRun({ qor: { wns: 0 } }), targets: { "qor.wns": { operator: "!=", value: 0, blocking: true } } }).results[0].status, GATE_STATUS.FAIL);
});

test("targets: missing metric → NOT_EVALUATED, never fabricated as zero", () => {
  const res = evaluateTargets({ run: makeRun({ qor: { wns: -0.1 } }), targets: { "qor.wns": -0.1, "physical.drcViolations": 0 } });
  const missing = res.results.find((r) => r.metric === "physical.drcViolations");
  assert.equal(missing.status, GATE_STATUS.NOT_EVALUATED);
  assert.equal(missing.actual, undefined);
  assert.ok(/not observed/.test(missing.reason));
});

test("targets: structured config errors for bad operator / bad value / NaN", () => {
  const a = evaluateTargets({ run: makeRun(QOR_PASS), targets: { "qor.wns": { operator: "~", value: 0, blocking: true } } });
  assert.equal(a.errors.length, 1);
  assert.equal(a.errors[0].code, "GATE_BAD_OPERATOR");
  assert.equal(a.results.length, 0);

  const b = evaluateTargets({ run: makeRun(QOR_PASS), targets: { "qor.wns": { operator: ">=", value: NaN, blocking: true } } });
  assert.equal(b.errors[0].code, "GATE_BAD_VALUE");

  const c = evaluateTargets({ run: makeRun(QOR_PASS), targets: { "qor.wns": "not-a-number" } });
  assert.equal(c.errors[0].code, "GATE_BAD_ENTRY");
});

test("targets: a metric without a defined direction has no default operator (never guessed)", () => {
  const { entries, errors } = normalizeTargets({ "foo.bar": 5 });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "GATE_NO_OPERATOR");
  assert.equal(entries.length, 0);
  // Explicit operator makes it evaluable without any direction knowledge.
  const res = evaluateTargets({ run: makeRun({ foo: { bar: 3 } }), targets: { "foo.bar": { operator: "<=", value: 4, blocking: true } } });
  assert.equal(res.results[0].status, GATE_STATUS.PASS);
});

// ── Baseline regression gates ────────────────────────────────────────────────

const BASE = makeRun({ qor: { wns: -0.1, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } });

test("baseline: regression exceeding allowedRegression → FAIL (blocking)", () => {
  const run = makeRun({ qor: { wns: -0.5, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } });
  const { results } = evaluateBaseline({ run, baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.2, blocking: true }] });
  const r = results[0];
  assert.equal(r.status, GATE_STATUS.FAIL);
  assert.equal(r.blocking, true);
  assert.equal(r.delta, -0.4);
});

test("baseline: exact allowedRegression boundary is a PASS", () => {
  const run = makeRun({ qor: { wns: -0.3, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } });
  const { results } = evaluateBaseline({ run, baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.2, blocking: true }] });
  assert.equal(results[0].status, GATE_STATUS.PASS);
});

test("baseline: improvement and allowed regression are PASSes", () => {
  const improved = evaluateBaseline({ run: makeRun({ qor: { wns: 0.2, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } }), baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0, blocking: true }] });
  assert.equal(improved.results[0].status, GATE_STATUS.PASS);
  assert.equal(improved.results[0].classification, "IMPROVED");

  const allowed = evaluateBaseline({ run: makeRun({ qor: { wns: -0.25, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } }), baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.2, blocking: true }] });
  assert.equal(allowed.results[0].status, GATE_STATUS.PASS);
  assert.equal(allowed.results[0].classification, "ALLOWED_REGRESSION");
});

test("baseline: missing metric on either side → NOT_EVALUATED (never zero)", () => {
  const noBase = evaluateBaseline({ run: makeRun({ qor: { tns: -2.0 } }), baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] });
  assert.equal(noBase.results[0].status, GATE_STATUS.NOT_EVALUATED);
  assert.ok(/missing/.test(noBase.results[0].reason));

  const noCand = evaluateBaseline({ run: makeRun({ qor: { tns: -2.0, area: 12000 } }), baselineRun: BASE, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] });
  assert.equal(noCand.results[0].status, GATE_STATUS.NOT_EVALUATED);
  assert.ok(/candidate metric missing/.test(noCand.results[0].reason));
});

test("baseline: no baseline run selected → NOT_EVALUATED for every rule", () => {
  const { results } = evaluateBaseline({ run: makeRun(QOR_PASS), baselineRun: null, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] });
  assert.equal(results[0].status, GATE_STATUS.NOT_EVALUATED);
  assert.ok(/no baseline run/.test(results[0].reason));
});

test("baseline: rule for a direction-less metric is a structured error", () => {
  const { errors } = normalizeBaselineRules([{ metric: "foo.bar", allowedRegression: 0.1, blocking: true }]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "GATE_NO_DIRECTION");
});

test("baseline: negative or non-numeric allowedRegression is a structured error", () => {
  assert.equal(normalizeBaselineRules([{ metric: "qor.wns", allowedRegression: -1, blocking: true }]).errors[0].code, "GATE_BAD_REGRESSION");
  assert.equal(normalizeBaselineRules([{ metric: "qor.wns", allowedRegression: "x", blocking: true }]).errors[0].code, "GATE_BAD_REGRESSION");
});

// ── Overall verdict classification ───────────────────────────────────────────

test("verdict: no config → NOT_EVALUATED with hasConfig false", () => {
  const rep = evaluateGate({ run: makeRun(QOR_PASS), baselineRun: null, config: {}, now: 0 });
  assert.equal(rep.status, GATE_VERDICT.NOT_EVALUATED);
  assert.equal(rep.hasConfig, false);
  assert.equal(rep.summary.total, 0);
});

test("verdict: blocking FAIL beats NOT_EVALUATED (real failure wins)", () => {
  const rep = evaluateGate({
    run: makeRun({ qor: { wns: -0.9 } }, { status: "running" }),
    baselineRun: null,
    config: { targets: { "qor.wns": -0.1, "physical.drcViolations": 0 } },
    now: 0,
  });
  assert.equal(rep.status, GATE_VERDICT.FAIL);
  assert.equal(rep.blockingFailures.length, 1);
});

test("verdict: NOT_EVALUATED on a live run → INCOMPLETE; on a complete run → NOT_EVALUATED", () => {
  const live = evaluateGate({ run: makeRun({ qor: { wns: -0.05 } }, { status: "running" }), baselineRun: null, config: { targets: { "qor.wns": -0.1, "physical.drcViolations": 0 } }, now: 0 });
  assert.equal(live.status, GATE_VERDICT.INCOMPLETE);
  assert.equal(live.completeness, "INCOMPLETE");

  const done = evaluateGate({ run: makeRun({ qor: { wns: -0.05 } }, { status: "completed" }), baselineRun: null, config: { targets: { "qor.wns": -0.1, "physical.drcViolations": 0 } }, now: 0 });
  assert.equal(done.status, GATE_VERDICT.NOT_EVALUATED);
  assert.equal(done.completeness, "COMPLETE");
});

test("verdict: only non-blocking failures → PASS_WITH_WARNINGS", () => {
  const rep = evaluateGate({
    run: makeRun({ qor: { wns: -0.05 }, physical: { utilizationPct: 79 } }, { status: "completed" }),
    baselineRun: null,
    config: { targets: { "qor.wns": -0.1, "physical.utilizationPct": { operator: "<=", value: 75, blocking: false } } },
    now: 0,
  });
  assert.equal(rep.status, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(rep.warnings.length, 1);
});

test("verdict: all gates met → PASS", () => {
  const rep = evaluateGate({ run: makeRun(QOR_PASS), baselineRun: BASE, config: { targets: { "qor.wns": -0.1, "qor.area": 12000 }, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] }, now: 0 });
  assert.equal(rep.status, GATE_VERDICT.PASS);
});

// ── Correlation evidence on failures ─────────────────────────────────────────

test("correlations: failed gates surface related evidence from the correlation engine", () => {
  const base = makeRun({ qor: { wns: 0.1, area: 128000 }, physical: { utilizationPct: 68, congestionPct: 32 } }, { id: "base" });
  const reg = makeRun({ qor: { wns: -0.85, area: 133000 }, physical: { utilizationPct: 74, congestionPct: 50 } }, { id: "reg" });
  const rep = evaluateGate({
    run: reg,
    baselineRun: base,
    config: { targets: { "physical.utilizationPct": 70 }, baselineRules: [{ metric: "physical.utilizationPct", allowedRegression: 1, blocking: true }] },
    now: 0,
  });
  assert.equal(rep.status, GATE_VERDICT.FAIL);
  assert.ok(rep.correlations.length >= 1, "correlation engine supplies related evidence for the failed metric");
});

test("correlations: no baseline → no correlation evidence; all-pass → none", () => {
  const noBase = evaluateGate({ run: makeRun(QOR_FAIL), baselineRun: null, config: { targets: { "qor.wns": -0.1 } }, now: 0 });
  assert.equal(noBase.correlations.length, 0);

  const allPass = evaluateGate({ run: makeRun(QOR_PASS), baselineRun: BASE, config: { targets: { "qor.wns": -0.1 } }, now: 0 });
  assert.equal(allPass.correlations.length, 0);
});

// ── Metric source precedence (unit level) ────────────────────────────────────

test("precedence: higher-precedence source wins; later lower-precedence is rejected", () => {
  let run = emptyRun({ id: "x" });
  let m = mergeRun(run, P({ qor: { wns: -0.5 } }), { source: { sourceType: "log", sourceArtifactId: "L1" } });
  run = m.run;
  assert.equal(run.metricSources.qor.wns.sourceType, "log");

  m = mergeRun(run, P({ qor: { wns: -0.08, tns: -1.0 } }), { source: { sourceType: "qor_rpt", sourceArtifactId: "Q1" } });
  run = m.run;
  assert.equal(run.metrics.qor.wns, -0.08);
  assert.equal(run.metricSources.qor.wns.sourceType, "qor_rpt");
  assert.deepEqual(m.changed.metrics, ["qor.wns", "qor.tns"]);

  m = mergeRun(run, P({ qor: { wns: -0.7 } }), { source: { sourceType: "log", sourceArtifactId: "L2" } });
  run = m.run;
  assert.equal(run.metrics.qor.wns, -0.08, "later log must not overwrite the qor report value");
  assert.equal(m.changed.metrics.length, 0, "rejected change fires no metric_changed event");
  assert.equal(run.metricSources.qor.wns.sourceArtifactId, "Q1");
});

test("precedence: equal precedence is last-write-wins (two qor reports)", () => {
  let run = emptyRun({ id: "x" });
  run = mergeRun(run, P({ qor: { wns: -0.1 } }), { source: { sourceType: "qor_rpt", sourceArtifactId: "Q1" } }).run;
  run = mergeRun(run, P({ qor: { wns: -0.08 } }), { source: { sourceType: "qor_rpt", sourceArtifactId: "Q2" } }).run;
  assert.equal(run.metrics.qor.wns, -0.08);
  assert.equal(run.metricSources.qor.wns.sourceArtifactId, "Q2");
});

test("precedence: missing / NaN / undefined values never write, never become zero", () => {
  let run = emptyRun({ id: "x" });
  run = mergeRun(run, P({ qor: { wns: -0.1 } }), { source: { sourceType: "qor_rpt" } }).run;
  const m = mergeRun(run, P({ qor: { wns: undefined, tns: NaN, area: 5 } }), { source: { sourceType: "log" } });
  assert.equal(m.run.metrics.qor.wns, -0.1, "undefined does not overwrite");
  assert.equal(m.run.metrics.qor.tns, undefined, "NaN never stored");
  assert.equal(m.run.metrics.qor.area, 5, "valid values still land");
});

test("precedence: no source (legacy caller) keeps last-write-wins semantics", () => {
  let run = emptyRun({ id: "x" });
  run = mergeRun(run, P({ qor: { wns: -0.1 } }), { source: { sourceType: "qor_rpt" } }).run;
  run = mergeRun(run, P({ qor: { wns: -0.9 } })).run;
  assert.equal(run.metrics.qor.wns, -0.9);
});

// ── Invariants ───────────────────────────────────────────────────────────────

test("invariants: summary counts are consistent; status ∈ verdict set; gate id deterministic", () => {
  const rep = evaluateGate({ run: makeRun(QOR_FAIL), baselineRun: BASE, config: { targets: { "qor.wns": -0.1, "qor.area": 12000 }, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] }, now: 0 });
  const s = rep.summary;
  assert.equal(s.total, s.passed + s.failed + s.notEvaluated);
  assert.ok(Object.values(GATE_VERDICT).includes(rep.status));
  assert.equal(rep.blockingFailures.length, s.blockingFailures);
  const ids = [...rep.targetResults, ...rep.baselineResults].map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, "gate ids are unique");
});

test("invariants: evaluation is deterministic (same inputs → same report)", () => {
  const config = { targets: { "qor.wns": -0.1, "qor.area": 12000 }, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] };
  const a = evaluateGate({ run: makeRun(QOR_FAIL), baselineRun: BASE, config, now: 1 });
  const b = evaluateGate({ run: makeRun(QOR_FAIL), baselineRun: BASE, config, now: 2 });
  delete a.timestamp; delete a.durationMs;
  delete b.timestamp; delete b.durationMs;
  assert.deepEqual(a, b);
});

test("invariants: metricValue never returns fabricated values", () => {
  assert.equal(metricValue({ qor: { wns: -0.1 } }, "qor.wns"), -0.1);
  assert.equal(metricValue({ qor: { wns: NaN } }, "qor.wns"), undefined);
  assert.equal(metricValue({ qor: {} }, "qor.wns"), undefined);
  assert.equal(metricValue(null, "qor.wns"), undefined);
});

test("invariants: formatGateText renders a human report with the verdict", () => {
  const rep = evaluateGate({ run: makeRun(QOR_FAIL), baselineRun: BASE, config: { targets: { "qor.wns": -0.1 } }, now: 0 });
  const text = formatGateText(rep);
  assert.ok(/ENGINEERING GATES - FAIL/.test(text));
  assert.ok(/qor.wns/.test(text));
});

// ── Gate config persistence ──────────────────────────────────────────────────

test("storage: gate config round-trips; setTargets/setBaselineRules preserve the other half", async () => {
  const project = await createProject({ name: "g", technologyNode: "7nm" });
  const design = await createDesign({ projectId: project.id, name: "d", technologyNode: "7nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");

  await setGateConfig({ blockId: block.id, stage: "synthesis", targets: { "qor.wns": -0.1 }, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] });
  const got = await getGateConfig(block.id, "synthesis");
  assert.equal(got.targets["qor.wns"], -0.1);
  assert.equal(got.baselineRules[0].allowedRegression, 0.1);

  await setTargets({ blockId: block.id, stage: "synthesis", targets: { "qor.wns": -0.2 } });
  const afterTargets = await getTargets(block.id, "synthesis");
  assert.equal(afterTargets.targets["qor.wns"], -0.2);
  assert.equal(afterTargets.baselineRules.length, 1, "setTargets preserves baseline rules");

  await setBaselineRules({ blockId: block.id, stage: "synthesis", baselineRules: [{ metric: "qor.wns", allowedRegression: 0.3, blocking: false }] });
  const afterRules = await getGateConfig(block.id, "synthesis");
  assert.equal(afterRules.baselineRules[0].allowedRegression, 0.3);
  assert.equal(afterRules.targets["qor.wns"], -0.2, "setBaselineRules preserves targets");

  await clearTargets(block.id, "synthesis");
  assert.equal(await getGateConfig(block.id, "synthesis"), null);
});

// ── Performance ──────────────────────────────────────────────────────────────

test("performance: 100 targets + 20 baseline rules evaluate within budget", () => {
  const targets = {};
  for (let i = 0; i < 100; i++) targets[`qor.m${i}`] = { operator: ">=", value: i, blocking: true };
  const known = ["qor.wns","qor.tns","qor.nvp","qor.area","qor.cells","qor.nets","qor.dynamicPower","qor.leakagePower","qor.maxFanout","physical.utilizationPct","physical.congestionPct","physical.drcViolations","physical.wireLength","physical.clockSkew","physical.insertionDelay","physical.clockBuffers","physical.worstHoldSlack","physical.worstSetupSlack","timing.holdWns","timing.holdTns","timing.holdNvp","timing.minTransitionViolations","timing.minCapViolations"];
  const rules = [];
  for (let i = 0; i < 20; i++) rules.push({ metric: known[i % known.length], allowedRegression: 0.1, blocking: true });
  const metrics = {};
  const physical = {};
  for (let i = 0; i < 100; i++) (metrics.qor = metrics.qor || {})[`m${i}`] = i * 1.5;
  for (const k of known.slice(9, 18)) physical[k.slice(9)] = 5;
  metrics.physical = physical;
  const run = makeRun(metrics);
  const baselineRun = makeRun(metrics, { id: "base" });

  const t0 = Date.now();
  const rep = evaluateGate({ run, baselineRun, config: { targets, baselineRules: rules } });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 500, `120 gates within budget (${elapsed}ms)`);
  assert.equal(rep.summary.total, 120);
});

// ── Engine composition (evaluateGate ties the pieces together) ───────────────

test("evaluateGate: end-to-end report for a failing run exposes traceable evidence", () => {
  const rep = evaluateGate({
    run: makeRun(QOR_FAIL),
    baselineRun: BASE,
    config: { targets: { "qor.wns": -0.1 }, baselineRules: [{ metric: "qor.wns", allowedRegression: 0.1, blocking: true }] },
    now: 0,
  });
  assert.equal(rep.status, GATE_VERDICT.FAIL);
  assert.equal(rep.runId, "r1");
  assert.equal(rep.baselineRunId, "r1".length ? BASE.id : null);
  const failed = rep.targetResults.find((r) => r.metric === "qor.wns");
  assert.equal(failed.actual, -0.9);
  assert.ok(failed.source, "every gate carries source provenance");
  assert.equal(failed.source.sourceType, "qor_rpt");
});

test("evaluateGate: compareRuns baseline evaluation uses the shared comparison engine", () => {
  const comp = compareRuns(BASE, makeRun({ qor: { wns: -0.5, tns: -2.0, area: 12000 }, physical: { utilizationPct: 70 } }));
  const delta = comp.metricChanges.find((m) => m.metric === "qor.wns").delta;
  assert.equal(delta, -0.4);
});

test("classifyGate: helper directly", () => {
  const ok = classifyGate({ results: [{ blocking: true, status: GATE_STATUS.PASS }], runCompleteness: { complete: true } });
  assert.equal(ok.verdict, GATE_VERDICT.PASS);
  const na = classifyGate({ results: [{ blocking: true, status: GATE_STATUS.NOT_EVALUATED }], runCompleteness: { complete: false } });
  assert.equal(na.verdict, GATE_VERDICT.INCOMPLETE);
  assert.equal(classifyGate({ results: [], runCompleteness: { complete: true } }).verdict, GATE_VERDICT.NOT_EVALUATED);
});

test("applyOperator: all documented operators behave", () => {
  assert.equal(applyOperator(5, ">=", 5), true);
  assert.equal(applyOperator(5, ">", 5), false);
  assert.equal(applyOperator(5, "<=", 5), true);
  assert.equal(applyOperator(5, "<", 5), false);
  assert.equal(applyOperator(5, "==", 5), true);
  assert.equal(applyOperator(5, "!=", 5), false);
  assert.equal(defaultOperator("qor.wns"), ">=");
  assert.equal(defaultOperator("qor.area"), "<=");
  assert.equal(defaultOperator("foo.bar"), null);
});

test("evaluateCompleteness: terminal statuses are COMPLETE, everything else INCOMPLETE", () => {
  assert.equal(evaluateCompleteness({ status: "completed" }).complete, true);
  assert.equal(evaluateCompleteness({ status: "failed" }).complete, true);
  assert.equal(evaluateCompleteness({ status: "running" }).complete, false);
  assert.equal(evaluateCompleteness({ status: "discovered" }).complete, false);
  assert.equal(evaluateCompleteness({ status: null }).complete, false);
});