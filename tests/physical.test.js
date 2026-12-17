// Physical-Design Intelligence tests (docs/physical-design-intelligence.md).
//
// Coverage per phase-10 contract §28:
//   METRICS      utilization / congestion / wirelength / DRC / missing / zero /
//                negative-if-valid (qor.area is NOT a physical metric)
//   COMPARISON   improved / regressed / unchanged / not available, absolute-vs-
//                relative delta distinction (deltaPp vs relativePct)
//   STAGE        floorplan / placement / CTS / routing / signoff relevance
//   CORRELATION  physical+timing, physical+issues, no evidence → no correlation
//   EXPERIMENT   multiple runs, tradeoffs, missing metrics, explicit objectives
//   PROVENANCE   correct source artifact, explicit metricSources precedence

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PHYSICAL_METRIC_KEYS,
  PHYSICAL_METRICS,
  STAGE_PHYSICAL_METRICS,
  relevantForStage,
  physicalMetricValue,
  physicalMetricsOf,
  comparePhysicalMetrics,
  physicalMetricAnalysis,
  congestionAnalysis,
  wireLengthAnalysis,
  drcAnalysis,
  mostRegressedPhysicalMetric,
  classifyPhysicalMetric,
  physicalVerdict,
  PHYSICAL_VERDICT,
  METRIC_CLASS,
  physicalSourceArtifact,
  physicalProvenance,
  correlatePhysicalTiming,
  correlatePhysicalIssues,
  physicalInvestigation,
  experimentTradeoffs,
  objectiveKeys,
} from "../src/analysis/physical/index.js";
import { analyzeExperiments } from "../src/analysis/experiments/index.js";

// ── Fixture helpers ───────────────────────────────────────────────────────────

function makeRun(id, physical = {}, over = {}) {
  return {
    id,
    startedAt: "2026-06-01T00:00:00.000Z",
    metrics: {
      qor: { wns: -0.5, tns: -2.0, nvp: 3, area: 12450 },
      physical: { utilizationPct: 70, congestionPct: 7.2, wireLength: 3200000, drcViolations: 0, ...physical },
    },
    ...over,
  };
}

const base = makeRun("RUN_BASE", { utilizationPct: 70, congestionPct: 7.2, wireLength: 3200000, drcViolations: 0 });
const regressed = makeRun("RUN_CAND", { utilizationPct: 74, congestionPct: 13.8, wireLength: 3470000, drcViolations: 12 }, {
  startedAt: "2026-06-02T00:00:00.000Z",
  metrics: {
    qor: { wns: -0.62, tns: -4.5, nvp: 5, area: 12450 },
    physical: { utilizationPct: 74, congestionPct: 13.8, wireLength: 3470000, drcViolations: 12 },
  },
});
const improved = makeRun("RUN_IMPR", { utilizationPct: 66, congestionPct: 5.1, wireLength: 3000000, drcViolations: 0 });

// ── METRICS ──────────────────────────────────────────────────────────────────

test("physical: registry covers run-model physical.* keys only", () => {
  assert.ok(PHYSICAL_METRIC_KEYS.includes("physical.utilizationPct"));
  assert.ok(PHYSICAL_METRIC_KEYS.includes("physical.congestionPct"));
  assert.ok(PHYSICAL_METRIC_KEYS.includes("physical.wireLength"));
  assert.ok(PHYSICAL_METRIC_KEYS.includes("physical.drcViolations"));
  assert.ok(!PHYSICAL_METRIC_KEYS.includes("qor.area"), "qor.area is not a physical metric");
  assert.ok(!PHYSICAL_METRIC_KEYS.includes("physical.inventedMetric"), "no invented metrics");
  assert.equal(PHYSICAL_METRICS.find((m) => m.key === "physical.wireLength").unit, "µm");
});

test("physical: metric value extraction - missing is undefined, zero is defined", () => {
  assert.equal(physicalMetricValue(base, "physical.congestionPct"), 7.2);
  assert.equal(physicalMetricValue(base, "physical.utilizationPct"), 70);
  assert.equal(physicalMetricValue(base, "physical.wireLength"), 3200000);
  assert.equal(physicalMetricValue(base, "physical.drcViolations"), 0, "zero is a real value");
  assert.equal(physicalMetricValue(base, "physical.peakCongestion"), undefined, "missing never 0");
  assert.equal(physicalMetricValue(base, "physical.antennaViolations"), undefined);
  const neg = makeRun("NEG", { worstSetupSlack: -0.35 });
  assert.equal(physicalMetricValue(neg, "physical.worstSetupSlack"), -0.35, "negative values are valid");
  assert.deepEqual(physicalMetricsOf(makeRun("R")), [
    { key: "physical.congestionPct", value: 7.2 },
    { key: "physical.drcViolations", value: 0 },
    { key: "physical.utilizationPct", value: 70 },
    { key: "physical.wireLength", value: 3200000 },
  ], "sorted by key, defined values only");
});

// ── COMPARISON ───────────────────────────────────────────────────────────────

test("physical: comparison classifies regression/improvement/unchanged/na", () => {
  const r = comparePhysicalMetrics(base, regressed, { stage: "placement" });
  const byKey = Object.fromEntries(r.map((c) => [c.metric, c]));
  assert.equal(byKey["physical.congestionPct"].classification, METRIC_CLASS.REGRESSED);
  assert.equal(byKey["physical.wireLength"].classification, METRIC_CLASS.REGRESSED);
  assert.equal(byKey["physical.drcViolations"].classification, METRIC_CLASS.REGRESSED);
  assert.equal(byKey["physical.utilizationPct"].classification, METRIC_CLASS.REGRESSED);

  const i = comparePhysicalMetrics(base, improved, { stage: "placement" });
  const byKeyI = Object.fromEntries(i.map((c) => [c.metric, c]));
  assert.equal(byKeyI["physical.congestionPct"].classification, METRIC_CLASS.IMPROVED);
  assert.equal(byKeyI["physical.wireLength"].classification, METRIC_CLASS.IMPROVED);

  const same = comparePhysicalMetrics(base, makeRun("RUN_SAME"), { stage: "placement" });
  const byKeyS = Object.fromEntries(same.map((c) => [c.metric, c]));
  assert.equal(byKeyS["physical.congestionPct"].classification, METRIC_CLASS.UNCHANGED);

  const missing = comparePhysicalMetrics(base, makeRun("RUN_NO_PHYS", {}, { metrics: { qor: { wns: -0.5 } } }), { stage: "placement" });
  const byKeyM = Object.fromEntries(missing.map((c) => [c.metric, c]));
  assert.equal(byKeyM["physical.congestionPct"].classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(byKeyM["physical.wireLength"].classification, METRIC_CLASS.NOT_AVAILABLE);

  assert.ok(!missing.some((c) => c.metric === "qor.area"), "qor metrics never leak into physical comparison");
});

test("physical: absolute vs relative deltas are distinct", () => {
  const a = congestionAnalysis(base, regressed);
  assert.equal(a.deltaPp, 6.6, "absolute delta in percentage points");
  assert.equal(a.relativePct, 91.6667, "relative change computed separately");
  assert.equal(a.verdict, "CONGESTION_REGRESSION");
  assert.equal(a.available, true);

  const w = wireLengthAnalysis(base, regressed);
  assert.equal(w.delta, 270000, "absolute delta in µm");
  assert.equal(w.relativePct, 8.4375);
  assert.equal(w.verdict, "WIRELENGTH_REGRESSION");

  const d = drcAnalysis(base, regressed);
  assert.equal(d.classification, METRIC_CLASS.REGRESSED);
  assert.equal(d.verdict, "DRC_REGRESSION");

  // 12 → 0 improves; missing → NOT_AVAILABLE, never 0.
  assert.equal(drcAnalysis(regressed, base).classification, METRIC_CLASS.IMPROVED);
  assert.equal(drcAnalysis(regressed, improved).verdict, "DRC_IMPROVEMENT");
  const na = drcAnalysis(base, makeRun("R", {}, { metrics: { qor: {}, physical: { congestionPct: 5 } } }));
  assert.equal(na.available, false);
  assert.equal(na.classification, METRIC_CLASS.NOT_AVAILABLE);
});

test("physical: which metric regressed most (deterministic)", () => {
  const changes = comparePhysicalMetrics(base, regressed, { stage: "routing" });
  const most = mostRegressedPhysicalMetric(changes);
  assert.equal(most.metric, "physical.congestionPct", "largest relativePct wins");
  assert.equal(mostRegressedPhysicalMetric(comparePhysicalMetrics(base, improved)), null);
});

// ── STAGE ─────────────────────────────────────────────────────────────────────

test("physical: stage relevance map (floorplan/placement/cts/routing/signoff)", () => {
  assert.deepEqual(STAGE_PHYSICAL_METRICS.floorplan, ["physical.utilizationPct", "physical.densityPct"]);
  assert.ok(STAGE_PHYSICAL_METRICS.placement.includes("physical.congestionPct"));
  assert.ok(STAGE_PHYSICAL_METRICS.cts.includes("physical.clockSkew"));
  assert.ok(STAGE_PHYSICAL_METRICS.routing.includes("physical.wireLength"));
  assert.ok(STAGE_PHYSICAL_METRICS.routing.includes("physical.drcViolations"));
  assert.ok(STAGE_PHYSICAL_METRICS.signoff.includes("physical.drcViolations"));

  assert.equal(relevantForStage("physical.utilizationPct", "floorplan"), true);
  assert.equal(relevantForStage("physical.congestionPct", "placement"), true);
  assert.equal(relevantForStage("physical.clockSkew", "cts"), true);
  assert.equal(relevantForStage("physical.wireLength", "routing"), true);
  assert.equal(relevantForStage("physical.drcViolations", "signoff"), true);
  assert.equal(relevantForStage("physical.drcViolations", "floorplan"), false, "not everything is relevant everywhere");
  assert.equal(relevantForStage("physical.congestionPct", "unknown"), false);

  const changes = comparePhysicalMetrics(base, regressed, { stage: "cts" });
  for (const c of changes) {
    if (c.metric === "physical.clockSkew" || c.metric === "physical.insertionDelay") {
      // not present in fixtures - just check the annotation field exists
      assert.equal("relevant" in c, true);
    }
  }
});

// ── CORRELATION ──────────────────────────────────────────────────────────────

test("physical: physical regression + timing regression → correlation with clocks", () => {
  const b = {
    ...base,
    paths: [
      { stableKey: "p1", startpoint: "A", endpoint: "B", clock: "clk_core", pathGroup: "clk_core", slack: 0.1, logicDelay: 0.5, netDelay: 0.18 },
      { stableKey: "p2", startpoint: "C", endpoint: "D", clock: "clk_core", pathGroup: "clk_core", slack: 0.2, logicDelay: 0.3, netDelay: 0.12 },
    ],
  };
  const c = {
    ...regressed,
    paths: [
      { stableKey: "p1", startpoint: "A", endpoint: "B", clock: "clk_core", pathGroup: "clk_core", slack: -0.3, logicDelay: 0.5, netDelay: 0.42 },
      { stableKey: "p2", startpoint: "C", endpoint: "D", clock: "clk_core", pathGroup: "clk_core", slack: -0.2, logicDelay: 0.3, netDelay: 0.3 },
    ],
  };
  const { correlations, timing, netDelay } = correlatePhysicalTiming(b, c);
  assert.equal(correlations.length, 1);
  assert.equal(correlations[0].type, "PHYSICAL_TIMING_CORRELATION");
  assert.ok(correlations[0].explanation.includes("correlation"), "never claims causality");
  assert.ok(correlations[0].evidence.some((e) => e.key === "physical.congestionPct"));
  assert.ok(correlations[0].evidence.some((e) => e.kind === "cluster"));
  assert.deepEqual(timing.affectedClocks, [{ clock: "clk_core", regressedPathCount: 2 }]);
  assert.equal(netDelay.regressedCount, 2);
  assert.ok(correlations[0].strength === "STRONG" || correlations[0].strength === "MEDIUM");
});

test("physical: physical regression + new error issues → issues correlation", () => {
  const c = {
    ...regressed,
    issues: [
      { stableKey: "DRC-9", severity: "error", code: "DRC-9", message: "short violation", category: "drc" },
      { stableKey: "DRC-12", severity: "error", code: "DRC-12", message: "spacing violation", category: "drc" },
    ],
    issuesBaseline: [],
  };
  const { correlations } = correlatePhysicalIssues(base, c);
  assert.equal(correlations.length, 1);
  assert.equal(correlations[0].type, "PHYSICAL_ISSUES_CORRELATION");
  assert.ok(correlations[0].evidence.some((e) => e.kind === "issue"));
});

test("physical: no evidence → no correlation", () => {
  const quiet = makeRun("RUN_QUIET", { congestionPct: 7.2, wireLength: 3200000, drcViolations: 0 });
  const { correlations } = correlatePhysicalTiming(base, quiet);
  assert.deepEqual(correlations, []);
  const { correlations: c2 } = correlatePhysicalIssues(base, quiet);
  assert.deepEqual(c2, []);
});

test("physical: physicalVerdict is deterministic and evidence-only", () => {
  assert.equal(physicalVerdict(comparePhysicalMetrics(base, regressed)).status, PHYSICAL_VERDICT.REGRESSION);
  assert.equal(physicalVerdict(comparePhysicalMetrics(base, improved)).status, PHYSICAL_VERDICT.IMPROVEMENT);
  assert.equal(physicalVerdict(comparePhysicalMetrics(base, makeRun("RUN_S"))).status, PHYSICAL_VERDICT.UNCHANGED);
  assert.equal(physicalVerdict(comparePhysicalMetrics(base, makeRun("R", {}, { metrics: {} }))).status, PHYSICAL_VERDICT.NO_EVIDENCE);
  const mixed = comparePhysicalMetrics(makeRun("M1", { congestionPct: 10, wireLength: 4000000 }), makeRun("M2", { congestionPct: 8, wireLength: 5000000 }));
  assert.equal(physicalVerdict(mixed).status, PHYSICAL_VERDICT.MIXED);
});

// ── INVESTIGATION ────────────────────────────────────────────────────────────

test("physical: investigation hints have reasons and deterministic order", () => {
  const changes = comparePhysicalMetrics(base, regressed, { stage: "routing" });
  const hints = physicalInvestigation({
    changes,
    affectedClocks: [{ clock: "clk_core", regressedPathCount: 24 }, { clock: "clk_mem", regressedPathCount: 3 }],
    netDelay: { regressedCount: 7, totalDeltaRegressed: 0.5, anyCount: 9 },
    baselineRun: base,
    candidateRun: regressed,
  });
  assert.ok(hints.length >= 4, `expected multiple hints, got ${hints.length}`);
  const first = hints[0];
  assert.ok(first.title.includes("congestion"), "congestion leads the list");
  assert.ok(first.reason.length > 10, "every hint carries a reason");
  assert.ok(first.reason.includes("percentage point"), "deltaPp wording, not a vague % claim");
  assert.ok(hints.some((h) => h.title.includes("clk_core")));
  assert.ok(hints.some((h) => h.title.includes("net-delay")));
  assert.ok(hints.every((h) => h.id.startsWith("phys-inv-") && h.priority > 0));
  assert.ok(!hints.some((h) => /optimize/i.test(h.title)), "no generic fix advice");
});

// ── EXPERIMENT ───────────────────────────────────────────────────────────────

test("physical: analyzeExperiments groupName builds one named group", () => {
  const runs = [
    makeRun("RUN_A", { utilizationPct: 70, congestionPct: 7 }, { startedAt: "2026-06-01T00:00:00.000Z", tags: ["experiment:util70"] }),
    makeRun("RUN_B", { utilizationPct: 75, congestionPct: 12 }, { startedAt: "2026-06-02T00:00:00.000Z", tags: ["experiment:util75"] }),
  ];
  const tagged = analyzeExperiments({ runs, baselineRun: base, metrics: ["qor.wns", "qor.area"] });
  assert.equal(tagged.groupCount, 2);

  const named = analyzeExperiments({ runs, baselineRun: base, metrics: ["qor.wns", "qor.area"], groupName: "Utilization Sweep" });
  assert.equal(named.groupCount, 1);
  assert.equal(named.groups[0].name, "Utilization Sweep");
  assert.equal(named.groups[0].count, 2);
  assert.equal(named.ungroupedCount, 0);
});

test("physical: experiment tradeoffs over explicit objectives, no hidden score", () => {
  const runs = [
    makeRun("RUN_A", { congestionPct: 7 }, { startedAt: "2026-06-01T00:00:00.000Z", metrics: { qor: { wns: -0.3 }, physical: { congestionPct: 7 } } }),
    makeRun("RUN_B", { congestionPct: 12 }, { startedAt: "2026-06-02T00:00:00.000Z", metrics: { qor: { wns: -0.62 }, physical: { congestionPct: 12 } } }),
    makeRun("RUN_C", { congestionPct: 21 }, { startedAt: "2026-06-03T00:00:00.000Z", metrics: { qor: { wns: -0.5 }, physical: { congestionPct: 21 } } }),
  ];
  const objective = {
    primary: "qor.wns",
    secondary: ["physical.congestionPct"],
    constraints: ["physical.drcViolations"],
  };
  const { objectiveKeys: keys, runs: rows } = experimentTradeoffs({ runs, baselineRun: base, objective });
  assert.deepEqual(keys.rankKeys, ["qor.wns", "physical.congestionPct"]);
  assert.deepEqual(keys.constraintKeys, ["physical.drcViolations"]);

  const bRow = rows.find((r) => r.runId === "RUN_B");
  const bMetrics = Object.fromEntries(bRow.metrics.map((m) => [m.key, m.classification]));
  assert.equal(bMetrics["qor.wns"], METRIC_CLASS.REGRESSED);
  assert.equal(bMetrics["physical.congestionPct"], METRIC_CLASS.REGRESSED);
  assert.ok(bRow.tradeoff, "a tradeoff row exists");
  assert.ok(bRow.summary.some((s) => s.includes("worse")));
  assert.ok(!bRow.summary.includes("better"), "no run is declared better overall");

  const cRow = rows.find((r) => r.runId === "RUN_C");
  assert.equal(cRow.metrics.find((m) => m.key === "physical.drcViolations").classification, METRIC_CLASS.NOT_AVAILABLE, "missing constraint metric reported, never fabricated");
  assert.equal(rows.length, 3, "chronological order");
});

test("physical: tradeoffs with no baseline report values, no verdicts", () => {
  const { runs: rows } = experimentTradeoffs({
    runs: [makeRun("RUN_A")],
    baselineRun: null,
    objective: { primary: "qor.wns" },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].metrics[0].classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(rows[0].metrics[0].value, -0.5);
  assert.deepEqual(rows[0].summary, []);
});

// ── PROVENANCE ───────────────────────────────────────────────────────────────

test("physical: provenance prefers explicit metricSources artifactId", () => {
  const run = {
    ...base,
    id: "RUN_P",
    artifacts: [
      { id: "art-log", runId: "RUN_P", name: "place.log", type: "log" },
      { id: "art-qor", runId: "RUN_P", name: "qor.rpt", type: "qor_rpt" },
    ],
    metricSources: {
      "physical.congestionPct": { sourceType: "log", artifactId: "art-log" },
    },
  };
  const src = physicalSourceArtifact(run, "physical.congestionPct");
  assert.equal(src.id, "art-log", "explicit metricSources wins over type preference");

  const run2 = { ...base, id: "RUN_Q", artifacts: [{ id: "art-qor2", name: "qor.rpt", type: "qor_rpt" }] };
  const src2 = physicalSourceArtifact(run2, "physical.congestionPct");
  assert.equal(src2.id, "art-qor2", "falls back to preferred source type");

  assert.equal(physicalSourceArtifact(run2, "qor.wns"), null, "non-physical keys have no provenance");
  const prov = physicalProvenance(run, run2, "physical.congestionPct");
  assert.equal(prov.baseline.sourceArtifact.id, "art-log");
  assert.equal(prov.candidate.sourceArtifact.id, "art-qor2");
  assert.equal(prov.baseline.runId, "RUN_P");
});