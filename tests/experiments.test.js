// Multi-run experiment / design-space analysis tests (docs/experiments.md).
//
// Coverage: tag grouping (prefixes, first-tag-wins, ungrouped), metric
// extraction/ranking (direction-aware, tie-break, no fabrication), spread
// statistics (min/max/mean/stdev/range), group reports (best run, ranking,
// spread, per-run + winner classification vs baseline), determinism, the
// text renderer, and the safety invariants:
//   • a missing metric is absent, never 0,
//   • same inputs + same clock → byte-identical JSON,
//   • grouping never mutates the input runs.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  analyzeExperiments,
  formatExperimentsText,
  groupRuns,
  experimentGroupOf,
  groupNameOfTag,
  GROUP_PREFIXES,
  metricValue,
  rankRuns,
  spreadStats,
  spreadForRuns,
  bestRunFor,
  primaryMetricOf,
  DEFAULT_METRICS,
} from "../src/analysis/experiments/index.js";
import { RUN_CLASS } from "../src/analysis/comparison/index.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeRun(id, over = {}) {
  return {
    id,
    startedAt: "2026-06-01T00:00:00.000Z",
    tags: [],
    metrics: { qor: { wns: -0.5, nvp: 2, area: 12000 } },
    ...over,
  };
}

const expA = [
  makeRun("rA1", { startedAt: "2026-06-01T00:00:00.000Z", tags: ["experiment:expA"], metrics: { qor: { wns: -1.0, nvp: 4, area: 12000 } } }),
  makeRun("rA2", { startedAt: "2026-06-02T00:00:00.000Z", tags: ["experiment:expA"], metrics: { qor: { wns: -0.5, nvp: 2, area: 13000 } } }),
  makeRun("rA3", { startedAt: "2026-06-03T00:00:00.000Z", tags: ["experiment:expA"], metrics: { qor: { wns: 0.0, nvp: 3, area: 12500 } } }),
];

const expB = [
  makeRun("rB1", { startedAt: "2026-06-04T00:00:00.000Z", tags: ["group:expB"], metrics: { qor: { wns: -1.5 } } }),
];

const ungrouped = [
  makeRun("rU1", { startedAt: "2026-06-05T00:00:00.000Z", tags: [] }),
  makeRun("rU2", { startedAt: "2026-06-06T00:00:00.000Z", tags: ["baseline", "sweep"] }),
];

// Baseline carries only wns+nvp: area is absent so it never becomes a signal.
const baseline = makeRun("RUN_000", { metrics: { qor: { wns: -0.7, nvp: 3 } } });

const ALL = [...expA, ...expB, ...ungrouped];

// ── Tags: grouping ─────────────────────────────────────────────────────────────

test("tags: groupNameOfTag recognizes experiment/exp/group prefixes only", () => {
  assert.equal(groupNameOfTag("experiment:util70"), "util70");
  assert.equal(groupNameOfTag("exp:fanout-128"), "fanout-128");
  assert.equal(groupNameOfTag("group:phys-ct"), "phys-ct");
  assert.equal(groupNameOfTag("baseline"), null);
  assert.equal(groupNameOfTag("sweep"), null);
  assert.equal(groupNameOfTag("experiment:"), null);
  assert.equal(groupNameOfTag(""), null);
  assert.equal(groupNameOfTag(null), null);
  assert.equal(groupNameOfTag(42), null);
  assert.equal(GROUP_PREFIXES.length, 3);
});

test("tags: experimentGroupOf takes the FIRST prefixed tag in order", () => {
  assert.equal(experimentGroupOf(makeRun("r", { tags: ["baseline", "experiment:a", "exp:b"] })), "a");
  assert.equal(experimentGroupOf(makeRun("r", { tags: ["sweep"] })), null);
  assert.equal(experimentGroupOf(makeRun("r", { tags: [] })), null);
  assert.equal(experimentGroupOf({ id: "r" }), null);
});

test("tags: groupRuns partitions deterministically and never mutates input", () => {
  const { groups, ungrouped: un } = groupRuns(ALL);
  assert.deepEqual(groups.map((g) => g.name), ["expA", "expB"]);
  assert.deepEqual(groups[0].runs.map((r) => r.id), ["rA1", "rA2", "rA3"]);
  assert.deepEqual(un.map((r) => r.id), ["rU1", "rU2"]);
  assert.equal(groups[0].runs[0].tags.length, 1);
  assert.equal(ALL[0].startedAt, "2026-06-01T00:00:00.000Z");
});

test("tags: groupRuns sorts group names lexicographically", () => {
  const z = makeRun("z1", { tags: ["experiment:zeta"] });
  const a = makeRun("a1", { tags: ["experiment:alpha"] });
  const { groups } = groupRuns([z, a]);
  assert.deepEqual(groups.map((g) => g.name), ["alpha", "zeta"]);
});

// ── Metrics: extraction ───────────────────────────────────────────────────────

test("metrics: metricValue reads namespaced keys and never invents 0", () => {
  assert.equal(metricValue(expA[0], "qor.wns"), -1.0);
  assert.equal(metricValue(expA[0], "qor.missing"), undefined);
  assert.equal(metricValue(expA[0], "timing.holdWns"), undefined);
  assert.equal(metricValue({ metrics: { qor: { nvp: NaN } } }, "qor.nvp"), undefined);
  assert.equal(metricValue(null, "qor.wns"), undefined);
  assert.equal(metricValue(expA[0], ""), undefined);
});

test("metrics: rankRuns orders higher-better descending, lower-better ascending", () => {
  assert.deepEqual(rankRuns(expA, "qor.wns").map((e) => e.runId), ["rA3", "rA2", "rA1"]);
  assert.deepEqual(rankRuns(expA, "qor.nvp").map((e) => e.runId), ["rA2", "rA3", "rA1"]);
  assert.deepEqual(rankRuns(expA, "qor.area").map((e) => e.runId), ["rA1", "rA3", "rA2"]);
});

test("metrics: rankRuns tie-breaks by runId and drops runs without the metric", () => {
  const tied = [
    makeRun("rB", { metrics: { qor: { wns: -0.5 } } }),
    makeRun("rA", { metrics: { qor: { wns: -0.5 } } }),
    makeRun("rC", { metrics: { qor: {} } }),
  ];
  assert.deepEqual(rankRuns(tied, "qor.wns"), [
    { runId: "rA", value: -0.5 },
    { runId: "rB", value: -0.5 },
  ]);
});

test("metrics: rankRuns on an unknown-direction metric sorts descending without judgment", () => {
  const runs = [makeRun("a", { metrics: { misc: { foo: 3 } } }), makeRun("b", { metrics: { misc: { foo: 7 } } })];
  assert.deepEqual(rankRuns(runs, "misc.foo").map((e) => e.value), [7, 3]);
});

// ── Metrics: spread / variance ─────────────────────────────────────────────────

test("metrics: spreadStats computes min/max/mean/stdev/range", () => {
  const s = spreadStats([-1.0, -0.5, 0.0]);
  assert.deepEqual(
    { count: s.count, min: s.min, max: s.max, mean: s.mean, range: s.range },
    { count: 3, min: -1.0, max: 0.0, mean: -0.5, range: 1.0 }
  );
  assert.ok(Math.abs(s.stdev - 0.5) < 1e-9);
});

test("metrics: spreadStats single value has stdev 0, empty input is null", () => {
  const one = spreadStats([42]);
  assert.deepEqual(one, { count: 1, min: 42, max: 42, mean: 42, stdev: 0, range: 0 });
  assert.equal(spreadStats([]), null);
  assert.equal(spreadStats([NaN, "x"]), null);
});

test("metrics: spreadForRuns only counts defined values per metric", () => {
  const runs = [
    makeRun("a", { metrics: { qor: { wns: -1.0 } } }),
    makeRun("b", { metrics: { qor: { wns: -0.5, nvp: 4 } } }),
    makeRun("c", { metrics: { qor: { nvp: 2 } } }),
  ];
  const wns = spreadForRuns(runs, "qor.wns");
  const nvp = spreadForRuns(runs, "qor.nvp");
  assert.equal(wns.count, 2);
  assert.equal(wns.min, -1.0);
  assert.equal(nvp.count, 2);
  assert.equal(spreadForRuns(runs, "qor.area"), null);
});

// ── Metrics: best run / primary metric ────────────────────────────────────────

test("metrics: bestRunFor uses the first present metric key in order", () => {
  const best = bestRunFor(expA, DEFAULT_METRICS);
  assert.deepEqual(best, { runId: "rA3", metric: "qor.wns", value: 0.0 });
  const noData = bestRunFor([makeRun("r", { metrics: {} })], DEFAULT_METRICS);
  assert.equal(noData, null);
});

test("metrics: primaryMetricOf is the first key any run carries", () => {
  assert.equal(primaryMetricOf(expA, DEFAULT_METRICS), "qor.wns");
  const areaOnly = [makeRun("r", { metrics: { qor: { area: 5 } } })];
  assert.equal(primaryMetricOf(areaOnly, DEFAULT_METRICS), "qor.area");
  assert.equal(primaryMetricOf([makeRun("r", { metrics: {} })], DEFAULT_METRICS), null);
});

// ── analyzeExperiments: report shape ───────────────────────────────────────────

test("experiments: empty input yields an empty deterministic report", () => {
  const report = analyzeExperiments({ runs: [], now: 0 });
  assert.equal(report.runCount, 0);
  assert.equal(report.groupCount, 0);
  assert.equal(report.ungroupedCount, 0);
  assert.deepEqual(report.groups, []);
  assert.equal(report.primaryMetric, null);
});

test("experiments: groups, ungrouped and per-group structure", () => {
  const report = analyzeExperiments({ runs: ALL, baselineRun: baseline, now: 1_700_000_000_000 });
  assert.equal(report.engine, "experiments-engine");
  assert.equal(report.version, 1);
  assert.equal(report.runCount, 6);
  assert.equal(report.groupCount, 2);
  assert.equal(report.ungroupedCount, 2);
  assert.equal(report.primaryMetric, "qor.wns");

  const [gA, gB] = report.groups;
  assert.equal(gA.name, "expA");
  assert.deepEqual(gA.runs, ["rA1", "rA2", "rA3"]);
  assert.equal(gA.count, 3);
  assert.deepEqual(gA.best, { runId: "rA3", metric: "qor.wns", value: 0.0 });

  // Ranking: best-first per metric, only metrics with values.
  assert.deepEqual(gA.ranking["qor.wns"].map((e) => e.runId), ["rA3", "rA2", "rA1"]);
  assert.deepEqual(gA.ranking["qor.nvp"].map((e) => e.runId), ["rA2", "rA3", "rA1"]);

  // Spread rows, one per metric present in the group.
  const wnsSpread = gA.spread.find((s) => s.metric === "qor.wns");
  assert.deepEqual({ min: wnsSpread.min, max: wnsSpread.max, mean: wnsSpread.mean, count: wnsSpread.count }, { min: -1.0, max: 0.0, mean: -0.5, count: 3 });

  // Group B keeps its own group shape.
  assert.equal(gB.name, "expB");
  assert.deepEqual(gB.best, { runId: "rB1", metric: "qor.wns", value: -1.5 });

  assert.deepEqual(report.ungrouped, ["rU1", "rU2"]);
});

test("experiments: winner vs baseline verdict + per-run classification reuse compareRuns", () => {
  const report = analyzeExperiments({ runs: ALL, baselineRun: baseline });
  const [gA, gB] = report.groups;

  assert.equal(gA.vsBaseline.runId, "rA3");
  assert.equal(gA.vsBaseline.metric, "qor.wns");
  assert.equal(gA.vsBaseline.value, 0.0);
  assert.equal(gA.vsBaseline.classification, RUN_CLASS.IMPROVED);
  assert.ok(gA.vsBaseline.summary.metricCounts.IMPROVED >= 1);
  assert.ok(gA.vsBaseline.summary.metricCounts.REGRESSED === 0);

  assert.equal(gB.vsBaseline.classification, RUN_CLASS.REGRESSED);

  // Per-run classification: chronological order.
  assert.deepEqual(gA.perRun.map((p) => [p.runId, p.classification]), [
    ["rA1", RUN_CLASS.REGRESSED],
    ["rA2", RUN_CLASS.IMPROVED],
    ["rA3", RUN_CLASS.IMPROVED],
  ]);
  assert.deepEqual(gB.perRun.map((p) => [p.runId, p.classification]), [["rB1", RUN_CLASS.REGRESSED]]);
});

test("experiments: without a baseline there are no per-run or verdict classifications", () => {
  const report = analyzeExperiments({ runs: ALL });
  for (const g of report.groups) {
    assert.equal(g.vsBaseline, null);
    assert.equal(g.perRun, null);
  }
  assert.equal(report.summary.verdictGroupCount, 0);
});

test("experiments: a malformed run never sinks the report", () => {
  const report = analyzeExperiments({
    runs: [...expA, null, "junk", { id: "broken", tags: ["experiment:expA"] }],
    baselineRun: baseline,
  });
  const gA = report.groups.find((g) => g.name === "expA");
  assert.ok(gA);
  assert.equal(gA.count, 4);
  assert.ok(Array.isArray(gA.ranking["qor.wns"]));
});

test("experiments: determinism - same inputs and clock produce identical JSON", () => {
  const a = analyzeExperiments({ runs: ALL, baselineRun: baseline, now: 1_700_000_000_000 });
  const b = analyzeExperiments({ runs: ALL, baselineRun: baseline, now: 1_700_000_000_000 });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(a), JSON.stringify(JSON.parse(JSON.stringify(a))));
});

test("experiments: run objects are never mutated by analysis", () => {
  const snapshot = JSON.stringify(ALL);
  analyzeExperiments({ runs: ALL, baselineRun: baseline });
  assert.equal(JSON.stringify(ALL), snapshot);
});

test("experiments: summary counts ranked/verdict groups", () => {
  const report = analyzeExperiments({ runs: ALL, baselineRun: baseline });
  assert.deepEqual(report.summary, {
    primaryMetric: "qor.wns",
    rankedGroupCount: 2,
    verdictGroupCount: 2,
    ungroupedCount: 2,
  });
});

test("experiments: custom metric list is honored", () => {
  const report = analyzeExperiments({ runs: expA, metrics: ["qor.area"] });
  assert.deepEqual(report.metrics, ["qor.area"]);
  assert.equal(report.primaryMetric, "qor.area");
  assert.deepEqual(report.groups[0].best, { runId: "rA1", metric: "qor.area", value: 12000 });
  assert.equal(report.groups[0].ranking["qor.wns"], undefined);
});

// ── formatExperimentsText ──────────────────────────────────────────────────────

test("text: formatExperimentsText renders groups, winners, spread and verdicts", () => {
  const report = analyzeExperiments({ runs: ALL, baselineRun: baseline, now: 0 });
  const text = formatExperimentsText(report);
  assert.ok(text.includes("Experiments: 6 runs in 2 group(s)"));
  assert.ok(text.includes("Primary metric: qor.wns"));
  assert.ok(text.includes("Group: expA (3 runs)"));
  assert.ok(text.includes("Winner: rA3 · qor.wns = 0.000"));
  assert.ok(text.includes("vs baseline: IMPROVED (rA3)"));
  assert.ok(text.includes("qor.wns: min -1.000"));
  assert.ok(text.includes("Ungrouped: 2 run(s)"));
});

test("text: detail mode includes per-run classifications", () => {
  const report = analyzeExperiments({ runs: ALL, baselineRun: baseline });
  const text = formatExperimentsText(report, { detail: true });
  assert.ok(text.includes("rA1: REGRESSED"));
  assert.ok(text.includes("rA2: IMPROVED"));
});
