// Real Caravel OpenLane / OpenSTA / Magic / Netgen / PDNSim integration tests.
// Exercises every real artifact in examples/caravel/user_proj_example (block)
// and examples/caravel/user_project_wrapper (top-level), plus full ingestRun
// into IndexedDB and signoff readiness evaluation.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "fake-indexeddb/auto";
import {
  closeDB,
  deleteDB,
  createProject,
  createDesign,
  createBlock,
  listBlocksByDesign,
  ingestRun,
  loadRun,
  listArtifactsByRun,
} from "../src/storage/index.js";
import { detectAdapter, parseArtifact, inferType } from "../src/adapters/index.js";
import { parseLogContent, parseMessageLine } from "../src/adapters/log.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { parseQorContent } from "../src/adapters/qor.js";
import { parseSignoffContent } from "../src/adapters/signoffReports.js";
import { extractMetrics, parseMetricsCsvContent } from "../src/adapters/metrics.js";
import { evaluateReadiness, READINESS_CLASS } from "../src/analysis/signoff/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CARAVEL_DIR = path.resolve(__dirname, "..", "examples", "caravel");

function readCaravel(blockDir, filename) {
  return readFileSync(path.join(CARAVEL_DIR, blockDir, filename), "utf8");
}

function loadCaravelDirFiles(blockDir) {
  const dir = path.join(CARAVEL_DIR, blockDir);
  return readdirSync(dir)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, content: readFileSync(path.join(dir, name), "utf8") }));
}

before(async () => {
  await closeDB();
  await deleteDB();
});

beforeEach(async () => {
  await closeDB();
  await deleteDB();
});

after(async () => {
  await closeDB();
  await deleteDB();
});

// ── Individual adapter detection & parsing ───────────────────────────────────

test("caravel: OpenLane openlane.log and warnings.log parse with colon-prefixed levels", () => {
  const logTxt = readCaravel("user_proj_example", "openlane.log");
  const det = detectAdapter(logTxt, "openlane.log");
  assert.equal(det.type, "log");
  assert.equal(det.tool, "openlane");

  const parsed = parseLogContent(logTxt);
  assert.equal(parsed.tool, "openlane");
  assert.ok(parsed.issues.length >= 60);
  const warns = parsed.issues.filter((i) => i.severity === "warning");
  assert.equal(warns.length, 7);
  assert.ok(warns.some((w) => w.message === "8 warnings found by linter"));

  const warnLine = parseMessageLine("[WARNING]: 8 warnings found by linter");
  assert.equal(warnLine.severity, "warning");
  assert.equal(warnLine.message, "8 warnings found by linter");

  const warnTxt = readCaravel("user_proj_example", "warnings.log");
  const warnParsed = parseLogContent(warnTxt);
  assert.equal(warnParsed.issues.filter((i) => i.severity === "warning").length, 7);
});

test("caravel: OpenSTA max/min timing reports extract paths, clocks, 5-column delay split, and Typical Corner", () => {
  const maxTxt = readCaravel("user_proj_example", "33-rcx_sta.max.rpt");
  const maxDet = detectAdapter(maxTxt, "33-rcx_sta.max.rpt");
  assert.equal(maxDet.type, "timing_rpt");
  assert.equal(maxDet.tool, "opensta");

  const maxRes = parseTimingContent(maxTxt);
  assert.equal(maxRes.tool, "opensta");
  assert.equal(maxRes.scenario.name, "Typical Corner");
  assert.equal(maxRes.scenario.mode, "typical");
  assert.equal(maxRes.paths.length, 66);

  const p0 = maxRes.paths[0];
  assert.equal(p0.startpoint, "wb_rst_i");
  assert.equal(p0.endpoint, "_279_");
  assert.equal(p0.clock, "clk");
  assert.equal(p0.pathType, "setup");
  assert.equal(p0.slack, 7.79);
  assert.equal(p0.violated, false);
  assert.equal(p0.scenario, "Typical Corner");
  assert.ok(p0.logicDelay > 4.5 && p0.logicDelay < 5.5, `expected logicDelay ~4.96, got ${p0.logicDelay}`);
  assert.ok(p0.netDelay > 18 && p0.netDelay < 19, `expected netDelay ~18.07, got ${p0.netDelay}`);
  assert.equal(p0.maxFanout, 35);
  assert.equal(p0.maxCapacitance, 0.17);
  assert.equal(p0.maxTransition, 0.23);

  assert.equal(maxRes.metrics.timing.wns, 7.79);
  assert.equal(maxRes.metrics.timing.tns, 0);
  assert.equal(maxRes.metrics.timing.nvp, 0);
  assert.equal(maxRes.metrics.qor.wns, 7.79);

  const minTxt = readCaravel("user_proj_example", "33-rcx_sta.min.rpt");
  const minRes = parseTimingContent(minTxt);
  assert.equal(minRes.paths.length, 66);
  assert.equal(minRes.paths[0].pathType, "hold");
  assert.equal(minRes.paths[0].clock, "clk");
  assert.equal(minRes.paths[0].slack, 0.5);
  assert.equal(minRes.metrics.timing.holdWns, 0.5);
  assert.equal(minRes.metrics.timing.wns, undefined, "hold-only report must not fabricate setup WNS");
});

test("caravel: OpenSTA summary, power, and skew reports parse accurately", () => {
  const sumTxt = readCaravel("user_proj_example", "33-rcx_sta.summary.rpt");
  const sumDet = detectAdapter(sumTxt, "33-rcx_sta.summary.rpt");
  assert.equal(sumDet.type, "qor_rpt");
  assert.equal(sumDet.tool, "opensta");
  const sumRes = parseArtifact({ type: sumDet.type, content: sumTxt, toolHint: sumDet.tool });
  assert.equal(sumRes.metrics.qor.wns, 7.79);
  assert.equal(sumRes.metrics.qor.tns, 0);
  assert.equal(sumRes.metrics.timing.holdWns, 0.5);
  assert.equal(sumRes.metrics.physical.worstSetupSlack, 7.79);
  assert.equal(sumRes.metrics.physical.worstHoldSlack, 0.5);
  assert.equal(sumRes.scenario, null);

  const sumTiming = parseTimingContent(sumTxt);
  assert.equal(sumTiming.metrics.timing.wns, 7.79);
  assert.equal(sumTiming.metrics.qor.wns, 7.79);
  assert.equal(sumTiming.metrics.timing.holdWns, 0.5);

  const pwrTxt = readCaravel("user_proj_example", "33-rcx_sta.power.rpt");
  const pwrDet = detectAdapter(pwrTxt, "33-rcx_sta.power.rpt");
  assert.equal(pwrDet.type, "qor_rpt");
  assert.equal(pwrDet.tool, "opensta");
  const pwrRes = parseQorContent(pwrTxt);
  assert.equal(pwrRes.scenario.name, "Typical Corner");
  assert.equal(pwrRes.metrics.qor.dynamicPower, 0.491);
  assert.equal(pwrRes.metrics.qor.leakagePower, 0.232);
  assert.equal(pwrRes.scenarioMetrics["Typical Corner"].dynamicPower, 0.491);
  assert.equal(pwrRes.scenarioMetrics["Typical Corner"].leakagePower, 0.232);

  const skewTxt = readCaravel("user_proj_example", "33-rcx_sta.skew.rpt");
  const skewDet = detectAdapter(skewTxt, "33-rcx_sta.skew.rpt");
  assert.equal(skewDet.type, "timing_rpt");
  assert.equal(skewDet.tool, "opensta");
  const skewRes = parseTimingContent(skewTxt);
  assert.equal(skewRes.metrics.physical.clockSkew, 3.45);
});

test("caravel: Magic DRC, Netgen LVS, manufacturability, antenna, and PDNSim IR-drop reports", () => {
  const drcTxt = readCaravel("user_proj_example", "drc.rpt");
  const drcDet = detectAdapter(drcTxt, "drc.rpt");
  assert.equal(drcDet.type, "signoff_rpt");
  assert.equal(drcDet.tool, "magic");
  const drcRes = parseSignoffContent(drcTxt);
  assert.equal(drcRes.metrics.signoff.drcViolations, 0);
  assert.equal(drcRes.metrics.physical.drcViolations, 0);

  const lvsTxt = readCaravel("user_proj_example", "41-user_proj_example.lvs.rpt");
  const lvsDet = detectAdapter(lvsTxt, "41-user_proj_example.lvs.rpt");
  assert.equal(lvsDet.type, "signoff_rpt");
  assert.equal(lvsDet.tool, "netgen");
  const lvsRes = parseSignoffContent(lvsTxt);
  assert.equal(lvsRes.metrics.signoff.lvsClean, true);

  const mfgTxt = readCaravel("user_proj_example", "manufacturability.rpt");
  const mfgDet = detectAdapter(mfgTxt, "manufacturability.rpt");
  assert.equal(mfgDet.type, "signoff_rpt");
  assert.equal(mfgDet.tool, "openlane");
  const mfgRes = parseSignoffContent(mfgTxt);
  assert.equal(mfgRes.metrics.signoff.drcViolations, 0);
  assert.equal(mfgRes.metrics.physical.drcViolations, 0);
  assert.equal(mfgRes.metrics.signoff.lvsClean, true);
  assert.equal(mfgRes.metrics.physical.antennaViolations, 3);

  const antTxt = readCaravel("user_proj_example", "43-antenna_violators.rpt");
  const antDet = detectAdapter(antTxt, "43-antenna_violators.rpt");
  assert.equal(antDet.type, "signoff_rpt");
  assert.equal(antDet.tool, "openroad");
  const antRes = parseSignoffContent(antTxt, { artifactName: "43-antenna_violators.rpt" });
  assert.equal(antRes.metrics.physical.antennaViolations, 4);
  assert.equal(antRes.issues.length, 4);

  const irTxt = readCaravel("user_project_wrapper", "22-irdrop-vccd1.rpt");
  const irDet = detectAdapter(irTxt, "22-irdrop-vccd1.rpt");
  assert.equal(irDet.type, "signoff_rpt");
  assert.equal(irDet.tool, "openroad");
  const irRes = parseSignoffContent(irTxt);
  assert.equal(irRes.metrics.signoff.irDropMax, 0);

  // Verify non-zero PDNSim IR drop calculation (1.8V rail with 1.79998V min)
  const dropSample = [
    "Instance name,  X location,  Y location,  Voltage ",
    "mprj, 100.0, 200.0, 1.8",
    "mprj, 100.0, 300.0, 1.79998",
  ].join("\n");
  assert.equal(extractMetrics(dropSample).metrics.signoff.irDropMax, 0.00002);
});

test("caravel: OpenLane metrics.csv parsing ignores -1 sentinels", () => {
  assert.equal(inferType("metrics.csv"), "metrics");

  const exCsv = readCaravel("user_proj_example", "metrics.csv");
  const exDet = detectAdapter(exCsv, "metrics.csv");
  assert.equal(exDet.type, "metrics");
  assert.equal(exDet.tool, "openlane");

  const exRes = parseMetricsCsvContent(exCsv);
  assert.equal(exRes.metrics.qor.area, 4846670.8416);
  assert.equal(exRes.metrics.qor.cells, 334);
  assert.equal(exRes.metrics.physical.wireLength, 109324);
  assert.equal(exRes.metrics.physical.utilizationPct, 0.05);
  assert.equal(exRes.metrics.physical.drcViolations, 0);
  assert.equal(exRes.metrics.physical.antennaViolations, 3);
  assert.equal(exRes.metrics.signoff.lvsClean, true);
  assert.equal(exRes.metrics.qor.wns, 0);
  assert.equal(exRes.metrics.qor.tns, 0);

  const wrapCsv = readCaravel("user_project_wrapper", "metrics.csv");
  const wrapRes = parseMetricsCsvContent(wrapCsv);
  assert.equal(wrapRes.metrics.qor.area, 10173980.1536);
  assert.equal(wrapRes.metrics.qor.cells, 1);
  assert.equal(wrapRes.metrics.physical.wireLength, 37542);
  assert.equal(wrapRes.metrics.physical.utilizationPct, undefined, "-1 sentinel values must stay undefined");
  assert.equal(wrapRes.metrics.physical.drcViolations, 0);
  assert.equal(wrapRes.metrics.physical.antennaViolations, 0);
  assert.equal(wrapRes.metrics.signoff.lvsClean, true);
});

// ── Full IndexedDB ingestRun + signoff readiness ─────────────────────────────

test("caravel: full ingestRun for caravel_user_project (user_proj_example + user_project_wrapper) and readiness", async () => {
  const project = await createProject({ name: "Caravel Sky130", technologyNode: "sky130hd" });
  const design = await createDesign({ projectId: project.id, name: "caravel_user_project", technologyNode: "sky130hd" });
  const blockEx = await createBlock({ designId: design.id, name: "user_proj_example", isTop: false });
  const blockWrap = await createBlock({ designId: design.id, name: "user_project_wrapper", isTop: true });

  const blocks = await listBlocksByDesign(design.id);
  assert.equal(blocks.length, 2);

  const exFiles = loadCaravelDirFiles("user_proj_example");
  const wrapFiles = loadCaravelDirFiles("user_project_wrapper");

  const exIngest = await ingestRun({
    projectId: project.id,
    designId: design.id,
    blockId: blockEx.id,
    stage: "signoff",
    files: exFiles,
  });

  const wrapIngest = await ingestRun({
    projectId: project.id,
    designId: design.id,
    blockId: blockWrap.id,
    stage: "signoff",
    files: wrapFiles,
  });

  const exRun = await loadRun(exIngest.run.id);
  const exArts = await listArtifactsByRun(exRun.id);
  assert.equal(exArts.length, exFiles.length);
  // The final OpenLane metrics.csv is the end-of-flow authority (workstream B):
  // its WNS is 0.0 (worst NEGATIVE slack, no violating paths). The reported
  // worst slack 7.79 stays preserved in scenarioMetrics below.
  assert.equal(exRun.metrics.qor.wns, 0);
  assert.equal(exRun.metrics.qor.tns, 0);
  assert.equal(exRun.metrics.qor.nvp, 0);
  assert.equal(exRun.metrics.timing.holdWns, 0.5);
  assert.equal(exRun.metrics.physical.clockSkew, 3.45);
  assert.equal(exRun.metrics.qor.dynamicPower, 0.491);
  assert.equal(exRun.metrics.qor.leakagePower, 0.232);
  assert.equal(exRun.metrics.qor.area, 4846670.8416);
  assert.equal(exRun.metrics.qor.cells, 334);
  assert.equal(exRun.metrics.physical.wireLength, 109324);
  assert.equal(exRun.metrics.physical.utilizationPct, 0.05);
  assert.equal(exRun.metrics.physical.drcViolations, 0);
  assert.equal(exRun.metrics.signoff.drcViolations, 0);
  assert.equal(exRun.metrics.signoff.lvsClean, true);
  assert.equal(exRun.metrics.physical.antennaViolations, 3);
  assert.equal(exRun.metrics.signoff.irDropMax, undefined);
  assert.equal(exRun.scenarios.length, 1);
  assert.equal(exRun.scenarios[0].name, "Typical Corner");
  assert.equal(exRun.scenarioMetrics["Typical Corner"].wns, 7.79);
  assert.equal(exRun.scenarioMetrics["Typical Corner"].dynamicPower, 0.491);
  assert.ok(exRun.paths.length >= 66);
  assert.equal(exRun.clockDomains.length, 1);
  assert.equal(exRun.clockDomains[0].name, "clk");

  const exReadiness = evaluateReadiness({ run: exRun });
  assert.equal(exReadiness.classification, READINESS_CLASS.NOT_READY);
  assert.equal(exReadiness.domains.TIMING.status, "PASS");
  assert.equal(exReadiness.domains.PHYSICAL.status, "FAIL");
  assert.equal(exReadiness.domains.POWER.status, "INCOMPLETE");

  const wrapRun = await loadRun(wrapIngest.run.id);
  const wrapArts = await listArtifactsByRun(wrapRun.id);
  assert.equal(wrapArts.length, wrapFiles.length);
  // Same rule for the wrapper: final metrics.csv WNS wins, worst slack stays
  // in scenarioMetrics (7.16).
  assert.equal(wrapRun.metrics.qor.wns, 0);
  assert.equal(wrapRun.metrics.qor.tns, 0);
  assert.equal(wrapRun.metrics.qor.nvp, 0);
  assert.equal(wrapRun.metrics.timing.holdWns, 0.1);
  assert.equal(wrapRun.metrics.physical.clockSkew, 3.5);
  assert.equal(wrapRun.metrics.qor.dynamicPower, 0.506);
  assert.equal(wrapRun.metrics.qor.leakagePower, 0.232);
  assert.equal(wrapRun.metrics.qor.area, 10173980.1536);
  assert.equal(wrapRun.metrics.qor.cells, 1);
  assert.equal(wrapRun.metrics.physical.wireLength, 37542);
  assert.equal(wrapRun.metrics.physical.utilizationPct, undefined);
  assert.equal(wrapRun.metrics.physical.drcViolations, 0);
  assert.equal(wrapRun.metrics.signoff.drcViolations, 0);
  assert.equal(wrapRun.metrics.signoff.lvsClean, true);
  assert.equal(wrapRun.metrics.physical.antennaViolations, 0);
  assert.equal(wrapRun.metrics.signoff.irDropMax, 0);
  assert.equal(wrapRun.scenarios.length, 1);
  assert.equal(wrapRun.scenarios[0].name, "Typical Corner");
  assert.equal(wrapRun.scenarioMetrics["Typical Corner"].wns, 7.16);
  assert.equal(wrapRun.scenarioMetrics["Typical Corner"].dynamicPower, 0.506);
  assert.ok(wrapRun.paths.length >= 66);
  assert.equal(wrapRun.clockDomains[0].name, "clk");

  const wrapReadiness = evaluateReadiness({
    run: wrapRun,
    config: { power: { limits: { irDropMax: 0.05 } } },
  });
  assert.equal(wrapReadiness.domains.TIMING.status, "PASS");
  assert.equal(wrapReadiness.domains.PHYSICAL.status, "PASS");
  assert.equal(wrapReadiness.domains.POWER.checks.find((c) => c.check === "irDrop").status, "PASS");
  assert.equal(wrapReadiness.domains.POWER.status, "PASS");
  assert.equal(wrapReadiness.classification, READINESS_CLASS.READY);
});
