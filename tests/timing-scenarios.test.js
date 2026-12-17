// Workstream B regression tests: multi-scenario (MCMM) timing merge.
//
// Path identity used to be startpoint|endpoint|clock only, so max/min/nom or
// pre/post-CTS paths for the same logical path overwrote each other. Identity
// now includes the scenario when one is named, per-scenario aggregation is
// path-derived, and a final-stage metrics.csv can correct earlier reports.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { parseTimingContent } from "../src/adapters/timing.js";
import { timingPathStableKey } from "../src/adapters/contract.js";
import { mergeRun, emptyRun } from "../src/ingestion/live/liveRun.js";
import { sourceLevel } from "../src/ingestion/live/sourcePrecedence.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readFixture = (dir, name) => readFileSync(path.join(__dirname, "fixtures", dir, name), "utf8");

test("scenario identity: stableKey is unchanged without a scenario and scenario-scoped with one", () => {
  const base = { startpoint: "a/Q", endpoint: "b/D", clock: "clk" };
  assert.equal(timingPathStableKey(base), "A/Q|B/D|CLK");
  const ss = timingPathStableKey({ ...base, scenario: "func_ss_0p72V_125C" });
  const ff = timingPathStableKey({ ...base, scenario: "func_ff_0p88V_-40C" });
  assert.equal(ss, "A/Q|B/D|CLK|FUNCSS0P72V125C");
  assert.notEqual(ss, ff);
});

test("mergeRun: the same path in two scenarios is preserved for both, never last-write-wins", () => {
  const pathA = {
    startpoint: "reg/Q", endpoint: "dst/D", clock: "clk", pathType: "setup",
    slack: -0.4, violated: true, scenario: "ss_0p72V_125C",
    stableKey: timingPathStableKey({ startpoint: "reg/Q", endpoint: "dst/D", clock: "clk", scenario: "ss_0p72V_125C" }),
  };
  const pathB = {
    ...pathA, slack: -0.1, scenario: "ff_0p88V_-40C",
    stableKey: timingPathStableKey({ startpoint: "reg/Q", endpoint: "dst/D", clock: "clk", scenario: "ff_0p88V_-40C" }),
  };
  const res = mergeRun(
    emptyRun(),
    { paths: [pathA, pathB], scenarioMetrics: { ss_0p72V_125C: { wns: -0.4, tns: -0.4, nvp: 1 }, "ff_0p88V_-40C": { wns: -0.1, tns: -0.1, nvp: 1 } } }
  );
  assert.equal(res.run.paths.length, 2);
  assert.deepEqual(res.run.paths.map((p) => p.scenario).sort(), ["ff_0p88V_-40C", "ss_0p72V_125C"]);

  // A second artifact for one scenario merges inside that scenario only.
  const second = mergeRun(res.run, {
    paths: [{ ...pathA, slack: -0.6, stableKey: pathA.stableKey }],
    scenarioMetrics: { ss_0p72V_125C: { tns: -0.6, nvp: 2 } },
  });
  assert.equal(second.run.paths.length, 2);
  assert.equal(second.run.scenarioMetrics.ss_0p72V_125C.wns, -0.4);
  assert.equal(second.run.scenarioMetrics.ss_0p72V_125C.tns, -0.6);
  assert.equal(second.run.scenarioMetrics.ss_0p72V_125C.nvp, 2);
  assert.equal(second.run.scenarioMetrics["ff_0p88V_-40C"].wns, -0.1);
});

test("parseTimingContent: MCMM per-scenario WNS/TNS/NVP aggregate from paths and roll up worst-case", () => {
  const r = parseTimingContent(readFixture("primetime", "pt_mcmm_timing.rpt"));
  const ss = r.scenarioMetrics["func_ss_0p72V_125C"];
  const ff = r.scenarioMetrics["func_ff_0p88V_-40C"];
  assert.equal(ss.wns, -0.321);
  // Header TNS/NVP are worse than the single listed path: keep the header.
  assert.equal(ss.tns, -1.432);
  assert.equal(ss.nvp, 3);
  assert.equal(ff.holdWns, 0.045);
  // Top-level: WNS is the minimum across scenarios, TNS the sum.
  assert.equal(r.metrics.timing.wns, Math.min(ss.wns, ff.wns ?? ss.wns));
  assert.equal(r.metrics.timing.tns, ss.tns + (ff.tns ?? 0));
  assert.equal(r.metrics.timing.nvp, ss.nvp + (ff.nvp ?? 0));
});

test("parseTimingContent: a worse path table is never hidden by the header (real-run regression)", () => {
  const txt = [
    "Scenario : slow",
    "WNS (VIOLATED) -0.10",
    "TNS (VIOLATED) -0.10",
    "NVP (VIOLATED) 1",
    "",
    "Startpoint: a/Q",
    "Endpoint: b/D",
    "Path Group: clk",
    "Path Type: max",
    "slack (VIOLATED) -0.50",
    "",
    "Startpoint: c/Q",
    "Endpoint: d/D",
    "Path Group: clk",
    "Path Type: max",
    "slack (VIOLATED) -0.30",
  ].join("\n");
  const r = parseTimingContent(txt);
  const sc = r.scenarioMetrics.slow;
  assert.equal(sc.wns, -0.5);
  assert.equal(sc.tns, -0.8);
  assert.equal(sc.nvp, 2);
  assert.equal(r.metrics.timing.wns, -0.5);
});

test("parseTimingContent: max and min paths with identical endpoints stay distinct per scenario", () => {
  const txt = [
    "Scenario : ss_0p72V_125C",
    "Startpoint: reg/Q",
    "Endpoint: dst/D",
    "Path Group: clk",
    "Path Type: max",
    "slack (VIOLATED) -0.25",
    "",
    "Scenario : ss_0p72V_125C",
    "Startpoint: reg/Q",
    "Endpoint: dst/D",
    "Path Group: clk",
    "Path Type: min",
    "slack (VIOLATED) -0.05",
  ].join("\n");
  const r = parseTimingContent(txt);
  assert.equal(r.paths.length, 2);
  assert.deepEqual(r.paths.map((p) => p.pathType), ["setup", "hold"]);
  // Setup keeps the legacy key shape; hold is distinguished so max and min
  // can never overwrite each other during a merge.
  assert.notEqual(r.paths[0].stableKey, r.paths[1].stableKey);
  assert.equal(r.paths[0].stableKey, timingPathStableKey(r.paths[0]));
  assert.ok(r.paths[1].stableKey.endsWith("|HOLD"));
});

test("stage-aware precedence: final signoff metrics.csv corrects an earlier qor report", () => {
  assert.ok(sourceLevel("metrics", { stage: "signoff" }) > sourceLevel("qor_rpt"));
  assert.ok(sourceLevel("metrics", { stage: "synthesis" }) < sourceLevel("qor_rpt"));

  let res = mergeRun(
    emptyRun(),
    { metrics: { qor: { wns: -0.5, tns: -2 } } },
    { source: { sourceType: "qor_rpt", sourceArtifactId: "qor.rpt", stage: "sta" } }
  );
  // A mid-flow metrics dump may not override the QoR report.
  res = mergeRun(res.run, { metrics: { qor: { wns: -0.1 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "early.csv", stage: "synthesis" } });
  assert.equal(res.run.metrics.qor.wns, -0.5);

  // The final metrics.csv is the end-of-flow authority and corrects it.
  res = mergeRun(res.run, { metrics: { qor: { wns: -0.8, tns: -3.5 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "metrics.csv", stage: "signoff" } });
  assert.equal(res.run.metrics.qor.wns, -0.8);
  assert.equal(res.run.metrics.qor.tns, -3.5);
  assert.equal(res.run.metricSources.qor.wns.sourceKind, "final-summary");
});

test("stage-aware precedence: same-stage final summary never replaces path-derived timing", () => {
  let res = mergeRun(
    emptyRun(),
    { metrics: { qor: { wns: 7.79, tns: 0, nvp: 0 } } },
    { source: { sourceType: "timing_rpt", sourceArtifactId: "sta.max.rpt", stage: "signoff" } }
  );
  // Same stage: the path table stays authoritative for timing fields.
  res = mergeRun(res.run, { metrics: { qor: { wns: 0, tns: 0, nvp: 0 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "metrics.csv", stage: "signoff" } });
  assert.equal(res.run.metrics.qor.wns, 7.79);

  // Earlier-stage timing evidence can still be corrected by the final summary.
  let earlier = mergeRun(
    emptyRun(),
    { metrics: { qor: { wns: -1.2 } } },
    { source: { sourceType: "timing_rpt", sourceArtifactId: "pre_cts.rpt", stage: "cts" } }
  );
  earlier = mergeRun(earlier.run, { metrics: { qor: { wns: -0.4 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "metrics.csv", stage: "signoff" } });
  assert.equal(earlier.run.metrics.qor.wns, -0.4);

  // File order is arbitrary: timing parsed after the final summary reclaims it.
  let reversed = mergeRun(
    emptyRun(),
    { metrics: { qor: { wns: 0 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "metrics.csv", stage: "signoff" } }
  );
  reversed = mergeRun(reversed.run, { metrics: { qor: { wns: 7.79 } } },
    { source: { sourceType: "timing_rpt", sourceArtifactId: "sta.max.rpt", stage: "signoff" } });
  assert.equal(reversed.run.metrics.qor.wns, 7.79);
});

test("normalizeRun: MCMM paths keep one row per scenario in the canonical run", () => {
  const parsed = parseTimingContent(readFixture("primetime", "pt_mcmm_timing.rpt"));
  const run = normalizeRun(parsed, { id: "r1", filename: "pt_mcmm_timing.rpt" });
  const keys = run.paths.map((p) => p.stableKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(run.scenarios.length, 2);
});
