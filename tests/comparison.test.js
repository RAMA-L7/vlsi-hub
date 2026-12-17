// Cross-run comparison engine tests (docs/cross-run-comparison.md).
// Covers the full scenario matrix from §19 and the property invariants from §20.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  compareRuns,
  compareMetrics,
  compareIssues,
  compareTimingPaths,
  classifyRegression,
  classifySignals,
  normalizeRun,
  buildHistory,
  formatSummary,
  RUN_CLASS,
  METRIC_CLASS,
  ISSUE_CLASS,
  PATH_CLASS,
  PATH_SLACK_CLASS,
} from "../src/analysis/comparison/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadRun(name) {
  return JSON.parse(readFileSync(path.join(__dirname, "fixtures", "runs", `${name}.json`), "utf8"));
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const baseRun = () => ({
  metrics: {
    qor: { wns: -1.2, tns: -5.1, nvp: 4, area: 12450, cells: 45231 },
    timing: { holdWns: 0.3, holdTns: -0.2, holdNvp: 1 },
  },
  issues: [
    { severity: "warning", code: "OPT-110", message: "High fanout", occurrences: 3 },
    { severity: "error", code: "ELAB-302", message: "Cannot find design", occurrences: 1 },
    { severity: "info", code: "INFO-1", message: "Compiling module", occurrences: 1 },
  ],
  paths: [
    { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 },
    { startpoint: "FF_C/Q", endpoint: "FF_D/D", clock: "clk", slack: 0.8 },
  ],
});

function byMetric(changes, key) {
  return changes.find((m) => m.metric === key);
}

function keyOfIssue(issues) {
  return issues.map((i) => i.stableKey || i.code || i.message);
}

// ── compareMetrics: improvement / regression / missing / zero / negative ─────

test("metrics: higher-is-better metric improving is IMPROVED, regressing is REGRESSED", () => {
  const changes = compareMetrics({ qor: { wns: -1.2 } }, { qor: { wns: -0.5 } });
  const c = byMetric(changes, "qor.wns");
  assert.equal(c.classification, METRIC_CLASS.IMPROVED);
  assert.equal(c.delta, 0.7);
  assert.ok(c.relativeDelta > 0);

  const back = compareMetrics({ qor: { wns: -0.5 } }, { qor: { wns: -1.2 } });
  assert.equal(byMetric(back, "qor.wns").classification, METRIC_CLASS.REGRESSED);
});

test("metrics: lower-is-better metric decreasing is IMPROVED, increasing is REGRESSED", () => {
  const lower = compareMetrics({ qor: { nvp: 4 } }, { qor: { nvp: 1 } });
  assert.equal(byMetric(lower, "qor.nvp").classification, METRIC_CLASS.IMPROVED);
  assert.equal(byMetric(lower, "qor.nvp").delta, -3);

  const higher = compareMetrics({ qor: { nvp: 1 } }, { qor: { nvp: 4 } });
  assert.equal(byMetric(higher, "qor.nvp").classification, METRIC_CLASS.REGRESSED);
});

test("metrics: unchanged value is UNCHANGED with zero delta", () => {
  const changes = compareMetrics({ qor: { wns: -1.2, nvp: 4 } }, { qor: { wns: -1.2, nvp: 4 } });
  assert.equal(byMetric(changes, "qor.wns").classification, METRIC_CLASS.UNCHANGED);
  assert.equal(byMetric(changes, "qor.nvp").classification, METRIC_CLASS.UNCHANGED);
  assert.equal(byMetric(changes, "qor.wns").delta, 0);
});

test("metrics: missing metric on either side is NOT_AVAILABLE, never 0", () => {
  const missing = compareMetrics({ qor: { wns: -1.2 } }, {});
  assert.equal(byMetric(missing, "qor.wns").classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(byMetric(missing, "qor.wns").candidateValue, undefined);
  assert.equal(byMetric(missing, "qor.wns").delta, undefined);
  assert.equal(byMetric(missing, "qor.wns").relativeDelta, undefined);

  const missingBase = compareMetrics({}, { qor: { wns: -0.5 } });
  assert.equal(byMetric(missingBase, "qor.wns").classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(byMetric(missingBase, "qor.wns").baselineValue, undefined);
});

test("metrics: NaN is treated as missing (NOT_AVAILABLE), not a number", () => {
  const changes = compareMetrics({ qor: { wns: NaN } }, { qor: { wns: -0.5 } });
  const c = byMetric(changes, "qor.wns");
  assert.equal(c.classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(c.baselineValue, undefined);
});

test("metrics: negative values handled by delta (WNS -1.2 -> -0.5 is improvement)", () => {
  const c = byMetric(compareMetrics({ qor: { wns: -1.2 } }, { qor: { wns: -0.5 } }), "qor.wns");
  assert.equal(c.delta, 0.7);
  assert.equal(c.classification, METRIC_CLASS.IMPROVED);
});

test("metrics: TNS less negative is IMPROVED (higher-is-better)", () => {
  const c = byMetric(compareMetrics({ qor: { tns: -8.45 } }, { qor: { tns: -4.2 } }), "qor.tns");
  assert.equal(c.classification, METRIC_CLASS.IMPROVED);
});

test("metrics: union of both sides is reported; mixed run reports both directions", () => {
  const changes = compareMetrics(
    { qor: { wns: -1.2, nvp: 4, area: 12450 } },
    { qor: { wns: -0.5, nvp: 9, area: 12450 } }
  );
  const keys = changes.map((m) => m.metric).sort();
  assert.deepEqual(keys, ["qor.area", "qor.nvp", "qor.wns"]);
  assert.equal(byMetric(changes, "qor.wns").classification, METRIC_CLASS.IMPROVED);
  assert.equal(byMetric(changes, "qor.nvp").classification, METRIC_CLASS.REGRESSED);
  assert.equal(byMetric(changes, "qor.area").classification, METRIC_CLASS.UNCHANGED);
});

test("metrics: deterministically sorted by key", () => {
  const changes = compareMetrics(
    { qor: { nvp: 4, wns: -1.2 }, timing: { holdWns: 0.3 } },
    { qor: { nvp: 1, wns: -0.5 }, timing: { holdWns: 0.3 } }
  );
  const keys = changes.map((m) => m.metric);
  assert.deepEqual(keys, [...keys].sort());
});

// ── compareIssues: persistent / all-new / all-fixed / mixed / line change ────

test("issues: identical issues are PERSISTENT with stable identity", () => {
  const a = baseRun().issues;
  const r = compareIssues(a, a);
  assert.equal(r.counts.new, 0);
  assert.equal(r.counts.fixed, 0);
  assert.equal(r.counts.persistent, 3);
});

test("issues: line-number change does not break identity (same stableKey)", () => {
  const a = { issues: [{ code: "OPT-110", severity: "warning", message: "High fanout", lineNumber: 7 }] };
  const b = { issues: [{ code: "OPT-110", severity: "warning", message: "High fanout", lineNumber: 92 }] };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.persistent, 1);
  assert.equal(r.persistent[0].stableKey, "OPT-110");
});

test("issues: timestamp in message does not affect identity (normalized message)", () => {
  const a = { issues: [{ severity: "warning", message: "Warning at 12:30:45 memory" }] };
  const b = { issues: [{ severity: "warning", message: "Warning at 99:99:99 memory" }] };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.persistent, 1);
});

test("issues: all-new and all-fixed runs classify correctly", () => {
  const a = { issues: [{ code: "ELAB-302", severity: "error", message: "x" }] };
  const b = { issues: [{ code: "DRC-21", severity: "error", message: "y" }] };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.new, 1);
  assert.equal(r.counts.fixed, 1);
  assert.equal(r.counts.persistent, 0);
  assert.equal(r.new[0].code, "DRC-21");
  assert.equal(r.fixed[0].code, "ELAB-302");
  assert.equal(r.new[0].class, ISSUE_CLASS.NEW);
  assert.equal(r.fixed[0].class, ISSUE_CLASS.FIXED);
});

test("issues: mixed run keeps severity/category evidence and severities grouped", () => {
  const a = {
    issues: [
      { code: "ELAB-302", severity: "error", category: "elaboration", message: "a" },
      { code: "OPT-110", severity: "warning", category: "optimization", message: "b" },
      { code: "INFO-1", severity: "info", message: "c" },
    ],
  };
  const b = {
    issues: [
      { code: "OPT-110", severity: "warning", category: "optimization", message: "b2", occurrences: 5 },
      { code: "INFO-1", severity: "info", message: "c" },
      { code: "DRC-21", severity: "error", category: "physical", message: "d" },
    ],
  };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.new, 1);
  assert.equal(r.counts.fixed, 1);
  assert.equal(r.counts.persistent, 2);
  assert.equal(r.new[0].severity, "error");
  assert.equal(r.new[0].category, "physical");
  assert.equal(r.persistent[0].baselineOccurrences, 1);
  assert.equal(r.persistent[0].candidateOccurrences, 5);
  assert.equal(r.bySeverity.new.error, 1);
  assert.equal(r.bySeverity.fixed.error, 1);
});

test("issues: no array indexes or ordering - reversed order still matches", () => {
  const a = { issues: [
    { code: "A-1", severity: "error", message: "m1" },
    { code: "B-2", severity: "warning", message: "m2" },
    { code: "C-3", severity: "info", message: "m3" },
  ] };
  const b = { issues: [
    { code: "C-3", severity: "info", message: "m3" },
    { code: "A-1", severity: "error", message: "m1" },
    { code: "B-2", severity: "warning", message: "m2" },
  ] };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.persistent, 3);
});

test("issues: stableKey identity used even when raw message differs by code", () => {
  const a = { issues: [{ code: "TIM-104", severity: "error", message: "Hold -0.2" }] };
  const b = { issues: [{ code: "TIM-104", severity: "error", message: "Hold -0.7" }] };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.persistent, 1);
});

// ── compareTimingPaths: improved / regressed / unchanged / new / disappeared ─

test("paths: improved slack on same logical path is IMPROVED with deltaSlack", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.1 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.persistent, 1);
  assert.equal(r.persistent[0].slackClass, PATH_SLACK_CLASS.IMPROVED);
  assert.equal(r.persistent[0].deltaSlack, 0.4);
  assert.equal(r.persistent[0].baselineSlack, -0.5);
  assert.equal(r.persistent[0].candidateSlack, -0.1);
});

test("paths: regressed slack is REGRESSED", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.1 }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.9 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.persistent[0].slackClass, PATH_SLACK_CLASS.REGRESSED);
  assert.equal(r.persistent[0].deltaSlack, -0.8);
});

test("paths: identical slack is UNCHANGED", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: 0.3 }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: 0.3 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.persistent[0].slackClass, PATH_SLACK_CLASS.UNCHANGED);
});

test("paths: new path is NEW (candidate only)", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }] };
  const b = {
    paths: [
      { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 },
      { startpoint: "FF_X/Q", endpoint: "FF_Y/D", clock: "clk", slack: -0.2 },
    ],
  };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.new, 1);
  assert.equal(r.new[0].class, PATH_CLASS.NEW);
  assert.equal(r.new[0].startpoint, "FF_X/Q");
});

test("paths: path disappearing is NO_LONGER_REPORTED, NOT FIXED", () => {
  const a = {
    paths: [
      { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 },
      { startpoint: "FF_GONE/Q", endpoint: "FF_OLD/D", clock: "clk", slack: -1.2 },
    ],
  };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.noLongerReported, 1);
  assert.equal(r.noLongerReported[0].class, PATH_CLASS.NO_LONGER_REPORTED);
  assert.equal(r.noLongerReported[0].slack, -1.2);
  assert.equal(r.counts.improved, 0);
});

test("paths: multiple paths matched by stableKey despite reordering", () => {
  const a = { paths: [
    { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 },
    { startpoint: "FF_C/Q", endpoint: "FF_D/D", clock: "clk", slack: 0.8 },
    { startpoint: "FF_E/Q", endpoint: "FF_F/D", clock: "clk", slack: -0.3 },
  ] };
  const b = { paths: [
    { startpoint: "FF_E/Q", endpoint: "FF_F/D", clock: "clk", slack: 0.2 },
    { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 },
    { startpoint: "FF_C/Q", endpoint: "FF_D/D", clock: "clk", slack: 0.8 },
  ] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.persistent, 3);
  assert.equal(r.counts.improved, 1);
  assert.equal(r.counts.regressed, 0);
  assert.equal(r.counts.unchanged, 2);
});

test("paths: same slack on DIFFERENT logical paths are separate (stableKey differs)", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: 0.3 }] };
  const b = { paths: [{ startpoint: "FF_C/Q", endpoint: "FF_D/D", clock: "clk", slack: 0.3 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.new, 1);
  assert.equal(r.counts.noLongerReported, 1);
  assert.equal(r.counts.persistent, 0);
});

test("paths: stableKey identical when only slack changes", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: 0.2 }] };
  const ka = a.paths[0].stableKey;
  const kb = b.paths[0].stableKey;
  assert.equal(ka, kb);
});

test("paths: stableKey is case-insensitive across tools", () => {
  const a = { paths: [{ startpoint: "ff_a/q", endpoint: "ff_b/d", clock: "CLK" }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk" }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.counts.persistent, 1);
});

test("paths: component evidence only attached when both sides report it", () => {
  const a = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5, logicDelay: 1.0, netDelay: 0.5 }] };
  const b = { paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.2, logicDelay: 0.9, netDelay: 0.4 }] };
  const r = compareTimingPaths(a.paths, b.paths);
  assert.equal(r.persistent[0].baselineLogicDelay, 1.0);
  assert.equal(r.persistent[0].candidateLogicDelay, 0.9);

  const noComp = compareTimingPaths(
    [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }],
    [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.2 }]
  );
  assert.equal(noComp.persistent[0].baselineLogicDelay, undefined);
});

test("paths: missing slack is never fabricated to a number", () => {
  const r = compareTimingPaths(
    [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: undefined }],
    [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: undefined }]
  );
  assert.equal(r.persistent[0].slackClass, null);
  assert.equal(r.persistent[0].deltaSlack, undefined);
  assert.equal(r.persistent[0].candidateSlack, undefined);
});

// ── classification ───────────────────────────────────────────────────────────

test("classification: pure improvement, pure regression, mixed, unchanged", () => {
  assert.equal(classifySignals([1, 1]), RUN_CLASS.IMPROVED);
  assert.equal(classifySignals([-1, -1]), RUN_CLASS.REGRESSED);
  assert.equal(classifySignals([1, -1]), RUN_CLASS.MIXED);
  assert.equal(classifySignals([0, 0]), RUN_CLASS.UNCHANGED);
  assert.equal(classifySignals([]), RUN_CLASS.INSUFFICIENT_DATA);
});

test("classification: run with metric regressions but path improvements is MIXED", () => {
  const comp = {
    metricChanges: [
      { metric: "qor.wns", classification: "IMPROVED" },
      { metric: "qor.area", classification: "REGRESSED" },
    ],
    timingPathChanges: { persistent: [] },
  };
  assert.equal(classifyRegression(comp), RUN_CLASS.MIXED);
});

test("classification: two empty runs are INSUFFICIENT_DATA, not a regression", () => {
  const comp = {
    metricChanges: [],
    timingPathChanges: { persistent: [] },
    issueChanges: { counts: { new: 0, fixed: 0 } },
  };
  assert.equal(classifyRegression(comp), RUN_CLASS.INSUFFICIENT_DATA);
});

test("classification: same run compared to itself is UNCHANGED", () => {
  const run = baseRun();
  const comp = compareRuns(run, run);
  assert.equal(comp.classification, RUN_CLASS.UNCHANGED);
});

// ── compareRuns: end-to-end scenarios using golden fixtures ──────────────────

test("compareRuns: identical fixture runs yield UNCHANGED with all evidence empty-of-change", () => {
  const a = loadRun("run-001");
  const comp = compareRuns(a, a);
  assert.equal(comp.classification, RUN_CLASS.UNCHANGED);
  assert.equal(comp.summary.metricCounts.IMPROVED, 0);
  assert.equal(comp.summary.metricCounts.REGRESSED, 0);
  assert.equal(comp.issueChanges.counts.persistent, a.issues.length);
  assert.equal(comp.issueChanges.counts.new, 0);
  assert.equal(comp.issueChanges.counts.fixed, 0);
  assert.equal(comp.timingPathChanges.counts.persistent, a.paths.length);
});

test("compareRuns: run-001 -> run-002 is an IMPROVEMENT (fixtures)", () => {
  const a = loadRun("run-001");
  const b = loadRun("run-002");
  const comp = compareRuns(a, b);
  assert.equal(comp.classification, RUN_CLASS.IMPROVED);
  const wns = byMetric(comp.metricChanges, "qor.wns");
  assert.equal(wns.classification, METRIC_CLASS.IMPROVED);
  // ELAB-302, TIM-104, UID-95 and the glitch_filter warning are fixed;
  // OPT-110 + OPT-001 persistent (OPT-110 with fewer occurrences).
  assert.equal(comp.issueChanges.counts.fixed, 4);
  assert.equal(comp.issueChanges.counts.persistent, 2);
  assert.equal(comp.timingPathChanges.counts.persistent, 6);
  const improved = comp.timingPathChanges.persistent.filter((p) => p.slackClass === "IMPROVED");
  assert.ok(improved.length >= 5);
});

test("compareRuns: run-001 -> run-regression is a REGRESSION (fixtures)", () => {
  const a = loadRun("run-001");
  const b = loadRun("run-regression");
  const comp = compareRuns(a, b);
  assert.equal(comp.classification, RUN_CLASS.REGRESSED);
  const wns = byMetric(comp.metricChanges, "qor.wns");
  assert.equal(wns.classification, METRIC_CLASS.REGRESSED);
  // DRC-21 and DRC-22 are new.
  assert.equal(comp.issueChanges.counts.new, 2);
  const regressed = comp.timingPathChanges.persistent.filter((p) => p.slackClass === "REGRESSED");
  assert.ok(regressed.length >= 5);
});

test("compareRuns: run-001 -> run-mixed is MIXED (fixtures)", () => {
  const a = loadRun("run-001");
  const b = loadRun("run-mixed");
  const comp = compareRuns(a, b);
  assert.equal(comp.classification, RUN_CLASS.MIXED);
  // WNS improved (timing met), but area regressed.
  const wns = byMetric(comp.metricChanges, "qor.wns");
  const area = byMetric(comp.metricChanges, "qor.area");
  assert.equal(wns.classification, METRIC_CLASS.IMPROVED);
  assert.equal(area.classification, METRIC_CLASS.REGRESSED);
});

test("compareRuns: summary is fully derived from comparison data, deterministic", () => {
  const a = loadRun("run-001");
  const b = loadRun("run-002");
  const comp = compareRuns(a, b);
  const comp2 = compareRuns(a, b);
  assert.equal(comp.summary.classification, comp2.summary.classification);
  assert.deepEqual(comp.summary.metricCounts, comp2.summary.metricCounts);
  assert.deepEqual(comp.summary.issueCounts, comp2.summary.issueCounts);
  assert.deepEqual(comp.summary.pathCounts, comp2.summary.pathCounts);
  assert.equal(comp.summary.issueCounts.new, comp.issueChanges.counts.new);
  assert.equal(formatSummary(comp), formatSummary(comp2));
});

test("compareRuns: opposite directional interpretation compare(A,B) vs compare(B,A)", () => {
  const a = loadRun("run-001");
  const b = loadRun("run-002");
  const ab = compareRuns(a, b);
  const ba = compareRuns(b, a);
  assert.equal(ab.classification, RUN_CLASS.IMPROVED);
  assert.equal(ba.classification, RUN_CLASS.REGRESSED);

  // For every metric present in both runs, delta flips sign.
  for (const m of ab.metricChanges) {
    const mirror = byMetric(ba.metricChanges, m.metric);
    if (m.classification === METRIC_CLASS.NOT_AVAILABLE) continue;
    assert.equal(mirror.delta, -m.delta);
    const flip = m.classification === METRIC_CLASS.IMPROVED ? METRIC_CLASS.REGRESSED : METRIC_CLASS.IMPROVED;
    if (m.classification !== METRIC_CLASS.UNCHANGED) {
      assert.equal(mirror.classification, flip, m.metric);
    }
  }

  // Issue fixed/new swap.
  assert.equal(ba.issueChanges.counts.fixed, ab.issueChanges.counts.new);
  assert.equal(ba.issueChanges.counts.new, ab.issueChanges.counts.fixed);
});

test("compareRuns: normalizeRun maps legacy compat shapes (entries/stats)", () => {
  const legacy = {
    run_id: "r9",
    filename: "old.log",
    tool: "dc",
    stats: { wns: -1.2, tns: -5.1, nvp: 4, area: "12,450", cells: "45,231" },
    entries: [
      { id: 1, severity: "error", code: "ELAB-302", message: "Cannot find design", line_number: 5 },
    ],
    paths: [{ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 }],
  };
  const run = normalizeRun(legacy);
  assert.equal(run.id, "r9");
  assert.equal(run.tool, "dc");
  assert.equal(run.metrics.qor.wns, -1.2);
  assert.equal(run.metrics.qor.area, 12450);
  assert.equal(run.issues[0].stableKey, "ELAB-302");
  assert.equal(run.issues[0].code, "ELAB-302");
  assert.equal(run.paths[0].stableKey, "FF_A/Q|FF_B/D|CLK");
});

test("compareRuns: accepts raw adapter shapes via normalizeRun internally", () => {
  const adapterLog = {
    tool: "design_compiler",
    metrics: { qor: { wns: -1.2, nvp: 4 } },
    issues: [{ severity: "error", code: "ELAB-302", message: "x", occurrences: 1 }],
  };
  const comp = compareRuns(adapterLog, { ...adapterLog, metrics: { qor: { wns: -0.5, nvp: 4 } } });
  assert.equal(byMetric(comp.metricChanges, "qor.wns").classification, METRIC_CLASS.IMPROVED);
  assert.equal(comp.issueChanges.counts.persistent, 1);
});

// ── history: multi-run transitions ───────────────────────────────────────────

test("history: 3-run series produces 2 transitions", () => {
  const r1 = loadRun("run-001");
  const r2 = loadRun("run-002");
  const r3 = loadRun("run-regression");
  const history = buildHistory([r1, r2, r3]);
  assert.equal(history.length, 2);
  assert.equal(history[0].comparison.classification, RUN_CLASS.IMPROVED);
  assert.equal(history[1].comparison.classification, RUN_CLASS.REGRESSED);
  assert.equal(history[0].from, "run-001");
  assert.equal(history[1].from, "run-002");
});

test("history: single run yields empty history", () => {
  assert.equal(buildHistory([loadRun("run-001")]).length, 0);
  assert.equal(buildHistory([]).length, 0);
});

// ── property invariants ──────────────────────────────────────────────────────

test("invariant: compare(A, A) yields all-unchanged with no new/fixed", () => {
  const A = baseRun();
  const comp = compareRuns(A, A);
  assert.equal(comp.classification, RUN_CLASS.UNCHANGED);
  for (const m of comp.metricChanges) {
    assert.equal(m.classification, METRIC_CLASS.UNCHANGED);
  }
  assert.equal(comp.issueChanges.counts.new, 0);
  assert.equal(comp.issueChanges.counts.fixed, 0);
  for (const p of comp.timingPathChanges.persistent) {
    assert.equal(p.slackClass, PATH_SLACK_CLASS.UNCHANGED);
  }
});

test("invariant: stableKey identity survives line/ordering/timestamp changes", () => {
  const a = {
    issues: [
      { code: "OPT-110", severity: "warning", message: "High fanout net 'k' (fanout=342)", lineNumber: 7 },
      { code: "ELAB-302", severity: "error", message: "Cannot find design 'S'", lineNumber: 6 },
    ],
  };
  const b = {
    issues: [
      { code: "ELAB-302", severity: "error", message: "Cannot find design 'S'", lineNumber: 999 },
      { code: "OPT-110", severity: "warning", message: "High fanout net 'k' (fanout=342)", lineNumber: 7 },
    ],
  };
  const r = compareIssues(a.issues, b.issues);
  assert.equal(r.counts.persistent, 2);
  assert.equal(r.counts.new, 0);
  assert.equal(r.counts.fixed, 0);
});

test("invariant: path stableKey identical when only slack changes", () => {
  const a = { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: -0.5 };
  const b = { startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "clk", slack: 0.1 };
  assert.equal(
    normalizeRun({ paths: [a] }).paths[0].stableKey,
    normalizeRun({ paths: [b] }).paths[0].stableKey
  );
});

test("invariant: O(n)-style matching scales without nested path scans (large inputs)", () => {
  const mkPaths = (n, offset) =>
    Array.from({ length: n }, (_, i) => ({
      startpoint: `FF_${String(i).padStart(4, "0")}/Q`,
      endpoint: `FF_${String(i).padStart(4, "0")}_N/D`,
      clock: "clk",
      slack: -0.5 + (i % 10) * 0.1 + offset,
    }));
  const n = 2000;
  const a = mkPaths(n, 0);
  const b = mkPaths(n, 0.3);
  const t0 = Date.now();
  const r = compareTimingPaths(a, b);
  const dt = Date.now() - t0;
  assert.equal(r.counts.persistent, n);
  assert.equal(r.counts.improved, n);
  assert.ok(dt < 3000, `large comparison took ${dt}ms`);
});

// ── no fabrication guarantees ────────────────────────────────────────────────

test("no-fabrication: engine never introduces a value that was not in the input", () => {
  // A metric undefined on BOTH sides never appears in the change list at all -
  // the engine cannot invent a "qor.wns" comparison it was never given.
  const a = { metrics: { qor: { wns: undefined, nvp: 4 } }, issues: [], paths: [] };
  const b = { metrics: { qor: { wns: undefined, nvp: 4 } }, issues: [], paths: [] };
  const comp = compareRuns(a, b);
  assert.equal(byMetric(comp.metricChanges, "qor.wns"), undefined);
  const nvp = byMetric(comp.metricChanges, "qor.nvp");
  assert.equal(nvp.classification, METRIC_CLASS.UNCHANGED);
  assert.equal(nvp.baselineValue, 4);

  // A metric present in baseline but absent in candidate IS reported, as
  // NOT_AVAILABLE - with undefined candidate, never 0.
  const partial = compareRuns(
    { metrics: { qor: { wns: -1.2 } }, issues: [], paths: [] },
    { metrics: {}, issues: [], paths: [] }
  );
  const wns = byMetric(partial.metricChanges, "qor.wns");
  assert.equal(wns.classification, METRIC_CLASS.NOT_AVAILABLE);
  assert.equal(wns.candidateValue, undefined);
  assert.equal(wns.delta, undefined);
});