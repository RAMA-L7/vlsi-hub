// Signoff Readiness Cockpit tests (docs/signoff-readiness.md, phase 11).
// Covers: readiness classification, timing scenarios, physical/power evidence,
// provenance, lifecycle, cross-run comparison, live re-evaluation, gates,
// experiments. Missing evidence is NEVER PASS and NEVER 0.

import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluateReadiness,
  READINESS_CLASS,
  DEFAULT_SIGNOFF_CONFIG,
  normalizeConfig,
  coverageForAll,
  compareReadiness,
  TRANSITION,
  signoffGateContribution,
  readinessByExperiment,
  EVIDENCE_STATUS,
  EVIDENCE_LIFECYCLE,
  lifecycleOf,
  normalizeScenario,
  formatReadinessText,
} from "../src/analysis/signoff/index.js";

// Explicit config that makes the default fixture READY: power evidence
// (IR drop, limits) is design-specific policy, so the default config honestly
// reports INCOMPLETE for every run without it. Tests asserting READY use this.
const READY_CONFIG = { power: { required: [], optional: ["dynamicPower"] } };

function runWith(overrides = {}) {
  return {
    id: "RUN_1",
    stage: "sta",
    tool: "primetime",
    metrics: {
      qor: { wns: 0.12, tns: 0, nvp: 0 },
      timing: { holdWns: 0.05 },
      physical: { drcViolations: 0, antennaViolations: 0 },
    },
    artifacts: [],
    ...overrides,
  };
}

// ── READINESS ────────────────────────────────────────────────────────────────

test("signoff: all required evidence passes → READY", () => {
  const r = evaluateReadiness({ run: runWith(), config: READY_CONFIG });
  assert.equal(r.classification, READINESS_CLASS.READY);
  assert.equal(r.domains.TIMING.status, "PASS");
  assert.equal(r.domains.PHYSICAL.status, "PASS");
  assert.equal(r.blockers.length, 0);
});

test("signoff: default config honestly reports INCOMPLETE without power/IR evidence", () => {
  const r = evaluateReadiness({ run: runWith() });
  assert.equal(r.classification, READINESS_CLASS.INCOMPLETE);
  assert.equal(r.domains.POWER.status, "INCOMPLETE");
  const irDrop = r.domains.POWER.checks.find((c) => c.check === "irDrop");
  assert.equal(irDrop.status, EVIDENCE_STATUS.NOT_AVAILABLE);
});

test("signoff: required failure → NOT_READY", () => {
  const r = evaluateReadiness({
    run: runWith({ metrics: { qor: { wns: -0.5 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }),
  });
  assert.equal(r.classification, READINESS_CLASS.NOT_READY);
  assert.equal(r.domains.TIMING.status, "FAIL");
  assert.equal(r.blockers.some((b) => b.check === "setup" && b.kind === "FAIL"), true);
});

test("signoff: missing required evidence → INCOMPLETE, never 0, never PASS", () => {
  const r = evaluateReadiness({ run: runWith({ metrics: {} }) });
  assert.equal(r.classification, READINESS_CLASS.INCOMPLETE);
  const drc = r.domains.PHYSICAL.checks.find((c) => c.check === "drc");
  assert.equal(drc.status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.equal(drc.value, null);
});

test("signoff: optional missing evidence does not block READY", () => {
  const r = evaluateReadiness({ run: runWith(), config: READY_CONFIG });
  const congestion = r.domains.PHYSICAL.checks.find((c) => c.check === "congestion");
  assert.equal(congestion.required, false);
  assert.equal(congestion.status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.equal(r.classification, READINESS_CLASS.READY);
});

test("signoff: no configured checks → NOT_EVALUATED", () => {
  const config = { timing: { required: [], optional: [] }, physical: { required: [], optional: [] }, power: { required: [], optional: [] } };
  const r = evaluateReadiness({ run: runWith(), config });
  assert.equal(r.classification, READINESS_CLASS.NOT_EVALUATED);
  assert.equal(r.domains.TIMING.status, "NOT_EVALUATED");
});

test("signoff: policy onMissingRequired=FAIL keeps readiness honest (INCOMPLETE) and blocks at gate level", () => {
  const config = { policy: { onMissingRequired: "FAIL" } };
  const r = evaluateReadiness({ run: runWith({ metrics: {} }), config });
  assert.equal(r.policy, "FAIL");
  // Readiness rules are fixed: missing evidence is INCOMPLETE, never FAIL.
  assert.equal(r.classification, READINESS_CLASS.INCOMPLETE);
  const g = signoffGateContribution(r);
  assert.equal(g.results.every((x) => x.status === "FAIL"), true);
});

test("signoff: same run + same config → identical readiness (determinism)", () => {
  const a = evaluateReadiness({ run: runWith(), config: READY_CONFIG });
  const b = evaluateReadiness({ run: runWith(), config: READY_CONFIG });
  assert.equal(a.classification, b.classification);
  assert.deepEqual(a.blockers, b.blockers);
  assert.deepEqual(a.domains.PHYSICAL.checks, b.domains.PHYSICAL.checks);
});

test("signoff: unknown check in config is reported as config error", () => {
  const { errors } = normalizeConfig({ timing: { required: ["setup", "nope"] } });
  assert.equal(errors.some((e) => e.includes("nope")), true);
});

test("signoff: config cannot list a check as both required and optional", () => {
  const { errors } = normalizeConfig({ timing: { required: ["setup"], optional: ["setup"] } });
  assert.equal(errors.some((e) => e.includes("both required and optional")), true);
});

// ── TIMING + SCENARIOS ───────────────────────────────────────────────────────

test("signoff: hold violation makes TIMING fail (hold check)", () => {
  const r = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: -0.2 }, physical: { drcViolations: 0 } } }) });
  assert.equal(r.domains.TIMING.status, "FAIL");
  const hold = r.domains.TIMING.checks.find((c) => c.check === "hold");
  assert.equal(hold.status, EVIDENCE_STATUS.FAIL);
});

test("signoff: multiple scenarios are preserved, never collapsed", () => {
  const r = evaluateReadiness({
    run: runWith({ scenarios: [{ name: "ss_0p72V_125C" }, { name: "ff_0p88V_-40C" }, { name: "tt_0p80V_25C" }] }),
  });
  const setup = r.domains.TIMING.checks.find((c) => c.check === "setup");
  assert.equal(setup.scenarios.length, 3);
  assert.deepEqual(setup.scenarios.map((s) => s.name), ["ss_0p72V_125C", "ff_0p88V_-40C", "tt_0p80V_25C"]);
  // More than one scenario → no single collapsed value is claimed.
  assert.equal(setup.scenario, null);
});

test("signoff: scenario coverage gap with configured required scenarios → INCOMPLETE", () => {
  const config = { timing: { requiredScenarios: ["ss_0p72V_125C", "ff_0p88V_-40C", "tt_0p80V_25C"] } };
  const r = evaluateReadiness({
    run: runWith({ scenarios: [{ name: "ss_0p72V_125C" }, { name: "ff_0p88V_-40C" }] }),
    config,
  });
  assert.equal(r.domains.TIMING.status, "INCOMPLETE");
  const cov = r.domains.TIMING.checks.find((c) => c.check === "scenarioCoverage");
  assert.equal(cov.status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.deepEqual(cov.missingScenarios, ["tt_0p80V_25C"]);
  assert.equal(r.classification, READINESS_CLASS.INCOMPLETE);
});

test("signoff: all required scenarios reported → scenario coverage PASS", () => {
  const config = { timing: { requiredScenarios: ["ss_0p72V_125C", "ff_0p88V_-40C"] } };
  const r = evaluateReadiness({
    run: runWith({ scenarios: [{ name: "ss_0p72V_125C" }, { name: "ff_0p88V_-40C" }] }),
    config,
  });
  const cov = r.domains.TIMING.checks.find((c) => c.check === "scenarioCoverage");
  assert.equal(cov.status, EVIDENCE_STATUS.PASS);
  assert.equal(r.domains.TIMING.status, "PASS");
});

test("signoff: scenario normalization decodes mode/voltage/temperature", () => {
  const s = normalizeScenario("ss_0p72V_125C");
  assert.equal(s.mode, "ss");
  assert.equal(s.voltageC, 0.72);
  assert.equal(s.temperatureC, 125);
  assert.equal(normalizeScenario("scenario_foo").mode, null);
  assert.equal(normalizeScenario(null), null);
});

// ── PHYSICAL ─────────────────────────────────────────────────────────────────

test("signoff: DRC 0 → PASS; DRC 27 → FAIL; missing DRC → NOT_AVAILABLE (never 0)", () => {
  const pass = evaluateReadiness({ run: runWith() });
  assert.equal(pass.domains.PHYSICAL.checks.find((c) => c.check === "drc").status, EVIDENCE_STATUS.PASS);
  const fail = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 27 } } }) });
  const drcFail = fail.domains.PHYSICAL.checks.find((c) => c.check === "drc");
  assert.equal(drcFail.status, EVIDENCE_STATUS.FAIL);
  assert.equal(drcFail.value, 27);
  const missing = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 } } }) });
  const drcMissing = missing.domains.PHYSICAL.checks.find((c) => c.check === "drc");
  assert.equal(drcMissing.status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.equal(drcMissing.value, null);
  assert.notEqual(drcMissing.value, 0);
});

test("signoff: threshold check without configured bound → NOT_EVALUATED, value still reported", () => {
  const r = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0, congestionPct: 74 } } }) });
  const congestion = r.domains.PHYSICAL.checks.find((c) => c.check === "congestion");
  assert.equal(congestion.status, EVIDENCE_STATUS.NOT_EVALUATED);
  assert.equal(congestion.value, 74);
});

test("signoff: configured threshold gives congestion PASS/FAIL", () => {
  const config = { physical: { thresholds: { congestionPct: 70 } } };
  const ok = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0, congestionPct: 50 } } }), config });
  assert.equal(ok.domains.PHYSICAL.checks.find((c) => c.check === "congestion").status, EVIDENCE_STATUS.PASS);
  const bad = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0, congestionPct: 74 } } }), config });
  assert.equal(bad.domains.PHYSICAL.checks.find((c) => c.check === "congestion").status, EVIDENCE_STATUS.FAIL);
});

// ── POWER ────────────────────────────────────────────────────────────────────

test("signoff: power limits configured → PASS/FAIL; unavailable → NOT_AVAILABLE", () => {
  const config = { power: { limits: { dynamicPower: 500 } } };
  const ok = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1, dynamicPower: 120 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }), config });
  assert.equal(ok.domains.POWER.checks.find((c) => c.check === "dynamicPower").status, EVIDENCE_STATUS.PASS);
  const none = evaluateReadiness({ run: runWith() });
  assert.equal(none.domains.POWER.checks.find((c) => c.check === "dynamicPower").status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.equal(none.domains.POWER.checks.find((c) => c.check === "irDrop").status, EVIDENCE_STATUS.NOT_AVAILABLE);
});

test("signoff: power value without configured limit → NOT_EVALUATED", () => {
  const r = evaluateReadiness({ run: runWith({ metrics: { qor: { wns: 0.1, dynamicPower: 120 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }) });
  assert.equal(r.domains.POWER.checks.find((c) => c.check === "dynamicPower").status, EVIDENCE_STATUS.NOT_EVALUATED);
  assert.equal(r.domains.POWER.checks.find((c) => c.check === "dynamicPower").value, 120);
});

// ── PROVENANCE ───────────────────────────────────────────────────────────────

test("signoff: every evaluated evidence item carries provenance (tool/artifact)", () => {
  const r = evaluateReadiness({
    run: runWith({
      artifacts: [{ id: "art-1", name: "timing_ss_0p72.rpt", type: "timing_rpt", sha256: "abc123" }],
    }),
  });
  const setup = r.domains.TIMING.checks.find((c) => c.check === "setup");
  assert.equal(setup.sourceTool, "primetime");
  assert.equal(setup.sourceArtifact, "timing_ss_0p72.rpt");
  assert.equal(setup.artifactId, "art-1");
  assert.equal(setup.sha256, "abc123");
});

test("signoff: explicit metricSources precedence in provenance", () => {
  const r = evaluateReadiness({
    run: runWith({
      metricSources: { "qor.wns": { artifactId: "art-2", tool: "tempus" } },
      artifacts: [{ id: "art-1", name: "timing_ss_0p72.rpt", type: "timing_rpt", sha256: "abc123" }, { id: "art-2", name: "hold_check.rpt", type: "timing_rpt", sha256: "def456" }],
    }),
  });
  const setup = r.domains.TIMING.checks.find((c) => c.check === "setup");
  assert.equal(setup.sourceTool, "tempus");
  assert.equal(setup.artifactId, "art-2");
});

// ── LIFECYCLE ────────────────────────────────────────────────────────────────

test("signoff: lifecycle CURRENT / SUPERSEDED / MISSING / INVALID", () => {
  const artifacts = [{ id: "a1", sha256: "old" }];
  const current = { artifactId: "a1", sha256: "old" };
  const superseded = { artifactId: "a1", sha256: "new" };
  const missing = { artifactId: "a2", sha256: "old" };
  const invalid = { artifactId: "a1", sha256: null };
  assert.equal(lifecycleOf(current, artifacts), EVIDENCE_LIFECYCLE.CURRENT);
  assert.equal(lifecycleOf(superseded, artifacts), EVIDENCE_LIFECYCLE.SUPERSEDED);
  assert.equal(lifecycleOf(missing, artifacts), EVIDENCE_LIFECYCLE.MISSING);
  assert.equal(lifecycleOf(invalid, artifacts), EVIDENCE_LIFECYCLE.INVALID);
  assert.equal(lifecycleOf({}, artifacts), EVIDENCE_LIFECYCLE.CURRENT);
});

test("signoff: evidence lifecycle is CURRENT against its own artifacts", () => {
  const a = evaluateReadiness({
    run: runWith({ artifacts: [{ id: "a1", name: "drc.rpt", type: "def", sha256: "old" }] }),
  });
  const drcA = a.domains.PHYSICAL.checks.find((c) => c.check === "drc");
  assert.equal(drcA.lifecycle, EVIDENCE_LIFECYCLE.CURRENT);
  // An artifact content change is detected ACROSS versions: comparison reports
  // STALE (see "artifact content change on previous evidence → STALE").
});

// ── COMPARISON ───────────────────────────────────────────────────────────────

test("signoff: comparison ready → ready = UNCHANGED", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1" }), config: READY_CONFIG });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2" }), config: READY_CONFIG });
  const cmp = compareReadiness(prev, curr);
  assert.equal(cmp.overall.transition, TRANSITION.UNCHANGED);
  assert.equal(cmp.summary.evidenceLost, 0);
  assert.equal(cmp.summary.regressed, 0);
});

test("signoff: comparison ready → not_ready = REGRESSED", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1" }), config: READY_CONFIG });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2", metrics: { qor: { wns: -0.5 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }), config: READY_CONFIG });
  const cmp = compareReadiness(prev, curr);
  assert.equal(cmp.overall.transition, TRANSITION.REGRESSED);
  const setup = cmp.transitions.find((t) => t.check === "setup");
  assert.equal(setup.transition, TRANSITION.REGRESSED);
});

test("signoff: evidence loss (available → NOT_AVAILABLE) is NOT a regression", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1" }), config: READY_CONFIG });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2", metrics: {} }), config: READY_CONFIG });
  const cmp = compareReadiness(prev, curr);
  assert.equal(cmp.overall.transition, TRANSITION.EVIDENCE_LOST);
  const drc = cmp.transitions.find((t) => t.check === "drc");
  assert.equal(drc.transition, TRANSITION.EVIDENCE_LOST);
  assert.notEqual(drc.transition, TRANSITION.REGRESSED);
  assert.equal(cmp.summary.evidenceLost >= 1, true);
});

test("signoff: comparison incomplete → ready = EVIDENCE_GAINED", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1", metrics: {} }), config: READY_CONFIG });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2" }), config: READY_CONFIG });
  const cmp = compareReadiness(prev, curr);
  assert.equal(cmp.overall.transition, TRANSITION.EVIDENCE_GAINED);
});

test("signoff: FAIL → PASS is RESOLVED", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1", metrics: { qor: { wns: -0.5 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }), config: READY_CONFIG });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2" }), config: READY_CONFIG });
  const cmp = compareReadiness(prev, curr);
  assert.equal(cmp.overall.transition, TRANSITION.RESOLVED);
  assert.equal(cmp.transitions.find((t) => t.check === "setup").transition, TRANSITION.RESOLVED);
});

test("signoff: artifact content change on previous evidence → STALE", () => {
  const prev = evaluateReadiness({ run: runWith({ id: "RUN_1", artifacts: [{ id: "a1", name: "drc.rpt", type: "def", sha256: "old" }] }) });
  const curr = evaluateReadiness({ run: runWith({ id: "RUN_2", artifacts: [{ id: "a1", name: "drc.rpt", type: "def", sha256: "new" }] }) });
  const cmp = compareReadiness(prev, curr);
  const drc = cmp.transitions.find((t) => t.check === "drc");
  assert.equal(drc.transition, TRANSITION.STALE);
});

// ── LIVE ─────────────────────────────────────────────────────────────────────

test("signoff: readiness updates as reports arrive during a live run", () => {
  const early = runWith({ metrics: { qor: { wns: 0.12 } }, artifacts: [] });
  const rEarly = evaluateReadiness({ run: early, config: READY_CONFIG });
  assert.equal(rEarly.domains.PHYSICAL.status, "INCOMPLETE");
  const later = runWith({ metrics: { qor: { wns: 0.12, tns: 0, nvp: 0 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0, antennaViolations: 0 } } });
  const rLater = evaluateReadiness({ run: later, config: READY_CONFIG });
  assert.equal(rLater.domains.PHYSICAL.status, "PASS");
  assert.equal(rLater.classification, READINESS_CLASS.READY);
  const cmp = compareReadiness(rEarly, rLater);
  assert.equal(cmp.overall.transition, TRANSITION.EVIDENCE_GAINED);
});

test("signoff: evaluation is cheap (no report parsing inside readiness)", () => {
  // Assert the readiness engine consumes only normalized run data.
  const bigText = "x".repeat(1e6);
  const run = runWith({ metrics: { qor: { wns: 0.1 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0, antennaViolations: 0 } } });
  run.notes = bigText; // irrelevant payload must not affect evaluation
  const t0 = Date.now();
  const r = evaluateReadiness({ run, config: READY_CONFIG });
  const t1 = Date.now();
  assert.equal(r.classification, READINESS_CLASS.READY);
  assert.ok(t1 - t0 < 50, "readiness evaluation must stay cheap");
});

// ── GATES ────────────────────────────────────────────────────────────────────

test("signoff: gate contribution maps PASS/FAIL/missing per explicit policy", () => {
  const ready = evaluateReadiness({ run: runWith(), config: READY_CONFIG });
  const g = signoffGateContribution(ready);
  assert.equal(g.results.every((r) => r.status === "PASS"), true);
  assert.equal(g.results.every((r) => r.blocking === true), true);

  const missing = evaluateReadiness({ run: runWith({ metrics: {} }) });
  const gMissing = signoffGateContribution(missing);
  assert.equal(gMissing.results.every((r) => r.status === "NOT_EVALUATED"), true);

  const gFail = signoffGateContribution(missing, { onMissingRequired: "FAIL" });
  assert.equal(gFail.results.every((r) => r.status === "FAIL"), true);
  assert.equal(gFail.policy.onMissingRequired, "FAIL");
});

// ── EXPERIMENTS ──────────────────────────────────────────────────────────────

test("signoff: experiment readiness is categorical, never a numeric ranking", () => {
  const exp = { id: "exp-1", name: "latency sweep", runIds: ["RUN_1", "RUN_2", "RUN_3"] };
  const runs = [
    runWith({ id: "RUN_1" }),
    runWith({ id: "RUN_2", metrics: { qor: { wns: -0.5 }, timing: { holdWns: 0.05 }, physical: { drcViolations: 0 } } }),
    runWith({ id: "RUN_3", metrics: {} }),
  ];
  const out = readinessByExperiment(exp, runs, READY_CONFIG);
  assert.deepEqual(out.runs.map((r) => [r.runId, r.readiness]), [
    ["RUN_1", "READY"],
    ["RUN_2", "NOT_READY"],
    ["RUN_3", "INCOMPLETE"],
  ]);
  for (const row of out.runs) {
    assert.equal(typeof row.readiness, "string");
    assert.equal("score" in row, false);
  }
});

test("signoff: experiment readiness ignores non-member runs", () => {
  const exp = { id: "exp-1", name: "sweep", runIds: ["RUN_1"] };
  const out = readinessByExperiment(exp, [runWith({ id: "RUN_1" }), runWith({ id: "RUN_9" })]);
  assert.deepEqual(out.runs.map((r) => r.runId), ["RUN_1"]);
});

// ── COVERAGE / FORMAT ────────────────────────────────────────────────────────

test("signoff: coverage is per-domain and transparent", () => {
  const r = evaluateReadiness({ run: runWith() });
  const cov = coverageForAll(r);
  const timing = cov.find((c) => c.domain === "TIMING");
  assert.equal(timing.evaluated, 3); // setup + hold + violatingPaths (scenarioCoverage is informational)
  assert.equal(timing.total, 4);
  const physical = cov.find((c) => c.domain === "PHYSICAL");
  assert.equal(physical.evaluated, 2); // drc + antenna have evidence
  assert.equal(physical.total, 6);
  assert.equal(physical.ratio, Math.round((2 / 6) * 100));
});

test("signoff: formatReadinessText renders classification + blockers", () => {
  const r = evaluateReadiness({ run: runWith({ metrics: {} }) });
  const text = formatReadinessText(r);
  assert.match(text, /Signoff readiness: INCOMPLETE/);
  assert.match(text, /Blockers \(5\)/);
  assert.match(text, /TIMING\/setup: no qor\.wns evidence/);
});

test("signoff: DEFAULT_SIGNOFF_CONFIG documents explicit required checks", () => {
  assert.deepEqual(DEFAULT_SIGNOFF_CONFIG.timing.required, ["setup", "hold"]);
  assert.deepEqual(DEFAULT_SIGNOFF_CONFIG.physical.required, ["drc", "antenna"]);
  assert.deepEqual(DEFAULT_SIGNOFF_CONFIG.power.required, ["irDrop"]);
});