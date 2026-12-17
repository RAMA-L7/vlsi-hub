// Workstream G regression tests: real OpenLane evidence mapping.
//
// Fixtures are real OpenLane outputs (metrics.csv from the Caravel run plus a
// realistic final SDC, per-step .errors/.warnings and a PDNSim IR-drop CSV).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { parseMetricsCsvContent, extractMetrics } from "../src/adapters/metrics.js";
import { parseSdcContent } from "../src/adapters/sdc.js";
import { parseSignoffContent } from "../src/adapters/signoffReports.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { inferType } from "../src/adapters/index.js";
import { mergeRun, emptyRun } from "../src/ingestion/live/liveRun.js";
import { evaluateReadiness, EVIDENCE_STATUS } from "../src/analysis/signoff/index.js";
import { buildRunFromDir } from "../scripts/upload-cli.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(__dirname, "fixtures", "openlane");
const read = (name) => readFileSync(path.join(dir, name), "utf8");

test("OpenLane metrics.csv: antenna, LVS/CVC/KLayout, routing, power corners and runtime", () => {
  const parsed = parseMetricsCsvContent(read("metrics.csv"));

  // Antenna evidence is present (net scope preferred over pin scope).
  assert.equal(parsed.metrics.physical.antennaViolations, 3);
  // LVS clean is boolean evidence, with the raw error count preserved.
  assert.equal(parsed.metrics.signoff.lvsClean, true);
  assert.equal(parsed.metrics.signoff.lvsErrors, 0);
  // Routing violation families are kept distinct, zero included.
  assert.equal(parsed.metrics.physical.tritonRouteViolations, 0);
  assert.equal(parsed.metrics.physical.shortViolations, 0);
  assert.equal(parsed.metrics.physical.metSpcViolations, 0);
  assert.equal(parsed.metrics.physical.offGridViolations, 0);
  assert.equal(parsed.metrics.physical.minHoleViolations, 0);
  assert.equal(parsed.metrics.physical.otherViolations, 0);
  // -1 means "not reported" and is never coerced to a violation count.
  assert.equal(parsed.metrics.physical.klayoutViolations, undefined);
  assert.equal(parsed.metrics.signoff.cvcViolations, undefined);

  // Power corners: W in the CSV -> mW dynamic / uW leakage.
  assert.equal(parsed.metrics.qor.powerTypicalInternalMw, 0.14);
  assert.equal(parsed.metrics.qor.powerTypicalSwitchingMw, 0.351);
  assert.equal(parsed.metrics.qor.dynamicPower, 0.491);
  assert.equal(parsed.metrics.qor.leakagePower, 0.232);
  // Unreported corners (-1) stay undefined - never zero-filled.
  assert.equal(parsed.metrics.qor.powerSlowestDynamicMw, undefined);
  assert.equal(parsed.metrics.qor.powerFastestLeakageUw, undefined);

  // total_runtime "0h22m55s0ms" -> durationSec.
  assert.equal(parsed.metrics.qor.totalRuntimeSec, 1375);
  assert.equal(parsed.durationSec, 1375);
});

test("final metrics summary never replaces a same-stage dedicated power report", () => {
  let res = mergeRun(
    emptyRun(),
    { metrics: { qor: { dynamicPower: 0.506, leakagePower: 0.232 } } },
    { source: { sourceType: "qor_rpt", sourceArtifactId: "power.rpt", stage: "signoff" } }
  );
  res = mergeRun(
    res.run,
    { metrics: { qor: { dynamicPower: 0.503, leakagePower: 0.232 } } },
    { source: { sourceType: "metrics", sourceArtifactId: "metrics.csv", stage: "signoff" } }
  );
  assert.equal(res.run.metrics.qor.dynamicPower, 0.506);
});

test("OpenLane final SDC: clock names and periods feed clock domains", () => {
  const sdc = parseSdcContent(read("final.sdc"), { artifactName: "final.sdc" });
  assert.equal(sdc.clockDomains.length, 2, "generated clock without -period is not invented");
  assert.deepEqual(sdc.clockDomains.map((c) => c.name).sort(), ["clk", "clk_dco"]);
  assert.equal(sdc.clockDomains.find((c) => c.name === "clk").period, 25);
  assert.equal(sdc.metrics.physical.clockPeriod, 10);

  // Merging a timing report keeps the SDC period on the same clock domain.
  const timing = parseTimingContent(
    "Startpoint: a/Q\nEndpoint: b/D\nPath Group: clk\nPath Type: max\nslack (MET) 1.5"
  );
  const withSdc = mergeRun(emptyRun(), sdc);
  const merged = mergeRun(withSdc.run, timing);
  const clk = merged.run.clockDomains.find((c) => c.name === "clk");
  assert.equal(clk.period, 25);
  assert.equal(clk.wns, 1.5);
});

test("PDNSim IR-drop CSV yields signoff.irDropMax and a POWER check with a value", () => {
  const art = parseSignoffContent(read("irdrop.csv"), { artifactName: "irdrop.csv" });
  assert.equal(art.metrics.signoff.irDropMax, 0.06);

  const run = {
    id: "r1", status: "completed", stage: "signoff", blockId: "b1",
    metrics: art.metrics, issues: [], paths: [], clockDomains: [],
  };
  const report = evaluateReadiness({
    run,
    config: { power: { required: ["irDrop"], limits: { irDropMax: 0.1 } } },
  });
  const irCheck = report.domains.POWER.checks.find((c) => c.check === "irDrop");
  assert.equal(irCheck.status, EVIDENCE_STATUS.PASS);
  assert.equal(irCheck.value, 0.06);
});

test("antenna evidence from metrics.csv is evaluated, not NOT_AVAILABLE", () => {
  const parsed = parseMetricsCsvContent(read("metrics.csv"));
  const run = {
    id: "r1", status: "completed", stage: "signoff", blockId: "b1",
    metrics: parsed.metrics, issues: [], paths: [], clockDomains: [],
  };
  const report = evaluateReadiness({ run, config: { physical: { required: ["antenna"] } } });
  const antenna = report.domains.PHYSICAL.checks.find((c) => c.check === "antenna");
  assert.notEqual(antenna.status, EVIDENCE_STATUS.NOT_AVAILABLE);
  assert.equal(antenna.value, 3);
  assert.equal(antenna.status, EVIDENCE_STATUS.FAIL);
});

test("OpenLane .errors / .warnings files are supported and parsed as logs", () => {
  assert.equal(inferType("33-rcx_sta.errors"), "log");
  assert.equal(inferType("33-rcx_sta.warnings"), "log");

  const built = buildRunFromDir(dir);
  const names = built.run.artifacts.map((a) => a.name);
  assert.ok(names.includes("33-rcx_sta.errors"));
  assert.ok(names.includes("33-rcx_sta.warnings"));
  const messages = built.run.issues.map((i) => i.message).join("\n");
  assert.match(messages, /No clock defined for path group clk_dco/);
  assert.match(messages, /8 warnings found by linter/);
  // Error severity survives the .errors extension.
  assert.ok(built.run.issues.some((i) => i.severity === "error" && /Setup check failed/.test(i.message)));
});
