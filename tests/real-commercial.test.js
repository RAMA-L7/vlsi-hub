// Regression tests against real public commercial EDA outputs
// (Synopsys Design Compiler & PrimeTime, Cadence Genus, Innovus, Tempus,
// and Siemens Calibre DRC) under tests/fixtures/commercial/.
// Strictly validates adapters & ingestion - never loaded into the UI workspace.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "fake-indexeddb/auto";
import { detectAdapter, parseArtifact } from "../src/adapters/index.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { parseQorContent } from "../src/adapters/qor.js";
import { parseSignoffContent } from "../src/adapters/signoffReports.js";
import {
  closeDB, deleteDB,
  createProject, createDesign, getOrCreateTopBlock, createBlock,
  ingestRun, loadRun, listArtifactsByRun,
} from "../src/storage/index.js";
import { evaluateReadiness, READINESS_CLASS } from "../src/analysis/signoff/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMM_DIR = path.join(__dirname, "fixtures", "commercial");

function readComm(toolDir, name) {
  return readFileSync(path.join(COMM_DIR, toolDir, name), "utf8");
}

beforeEach(async () => { await deleteDB(); });
after(async () => { await closeDB(); await deleteDB(); });

test("commercial Synopsys DC: qor.rpt, timing.rpt, power.rpt detect as dc and extract metrics", () => {
  const qorTxt = readComm("dc", "qor.rpt");
  const qorDet = detectAdapter(qorTxt, "qor.rpt");
  assert.equal(qorDet.type, "qor_rpt");
  assert.equal(qorDet.tool, "dc");
  const qorRes = parseQorContent(qorTxt, { toolHint: qorDet.tool });
  assert.equal(qorRes.metrics.qor.area, 2339.173942);
  assert.equal(qorRes.metrics.qor.cells, 524);
  assert.equal(qorRes.metrics.qor.combinationalCells, 374);
  assert.equal(qorRes.metrics.qor.sequentialCells, 150);
  assert.equal(qorRes.metrics.qor.nets, 653);
  assert.equal(qorRes.metrics.qor.wns, 0);
  assert.equal(qorRes.metrics.timing.minTransitionViolations, 7);

  const timTxt = readComm("dc", "timing.rpt");
  const timDet = detectAdapter(timTxt, "timing.rpt");
  assert.equal(timDet.type, "timing_rpt");
  assert.equal(timDet.tool, "dc");
  const timRes = parseTimingContent(timTxt, { toolHint: timDet.tool });
  assert.equal(timRes.paths.length, 1);
  assert.equal(timRes.paths[0].clock, "CLK");
  assert.equal(timRes.paths[0].pathType, "setup");
  assert.equal(timRes.paths[0].slack, 0);

  const pwrTxt = readComm("dc", "power.rpt");
  const pwrDet = detectAdapter(pwrTxt, "power.rpt");
  assert.equal(pwrDet.type, "qor_rpt");
  assert.equal(pwrDet.tool, "dc");
  const pwrRes = parseQorContent(pwrTxt, { toolHint: pwrDet.tool });
  assert.equal(pwrRes.metrics.qor.dynamicPower, 0.119533);
  assert.equal(pwrRes.metrics.qor.leakagePower, 11.1782);
});

test("commercial Synopsys PrimeTime: hold report detects as primetime and preserves 20 min paths", () => {
  const ptTxt = readComm("primetime", "caravel_min_timing.rpt");
  const ptDet = detectAdapter(ptTxt, "caravel_min_timing.rpt");
  assert.equal(ptDet.type, "timing_rpt");
  assert.equal(ptDet.tool, "primetime");

  const ptRes = parseTimingContent(ptTxt, { toolHint: ptDet.tool });
  assert.equal(ptRes.paths.length, 20);
  assert.equal(ptRes.paths[0].clock, "hkspi_clk");
  assert.equal(ptRes.paths[0].pathType, "hold");
  assert.equal(ptRes.metrics.timing.holdWns, 0.3252);
  assert.equal(ptRes.metrics.timing.holdNvp, 0);
  assert.equal(ptRes.metrics.qor, undefined, "hold-only PrimeTime dump must not fabricate setup WNS");
});

test("commercial Cadence Genus: qor.rpt, timing.rpt (ps -> ns), and power.rpt (W -> mW/uW)", () => {
  const qorTxt = readComm("genus", "qor.rpt");
  const qorDet = detectAdapter(qorTxt, "qor.rpt");
  assert.equal(qorDet.type, "qor_rpt");
  assert.equal(qorDet.tool, "genus");
  const qorRes = parseQorContent(qorTxt, { toolHint: qorDet.tool });
  assert.equal(qorRes.metrics.qor.cells, 210271);
  assert.equal(qorRes.metrics.qor.sequentialCells, 23184);
  assert.equal(qorRes.metrics.qor.combinationalCells, 187087);
  assert.equal(qorRes.metrics.qor.area, 1014509.886);
  assert.equal(qorRes.metrics.qor.wns, -37.2);
  assert.equal(qorRes.metrics.qor.nvp, 8901);

  const timTxt = readComm("genus", "timing.rpt");
  const timDet = detectAdapter(timTxt, "timing.rpt");
  assert.equal(timDet.type, "timing_rpt");
  assert.equal(timDet.tool, "genus");
  const timRes = parseTimingContent(timTxt, { toolHint: timDet.tool });
  assert.equal(timRes.paths.length, 10);
  assert.equal(timRes.paths[0].clock, "clk");
  assert.equal(timRes.paths[0].pathType, "setup");
  assert.equal(timRes.paths[0].slack, -0.037);
  assert.equal(timRes.paths[0].violated, true);
  assert.ok(timRes.paths[0].logicDelay > 0, "should extract logicDelay from Genus timing table");
  assert.equal(timRes.metrics.timing.wns, -0.037);
  assert.equal(timRes.metrics.timing.nvp, 10);

  const pwrTxt = readComm("genus", "power.rpt");
  const pwrDet = detectAdapter(pwrTxt, "power.rpt");
  assert.equal(pwrDet.type, "qor_rpt");
  assert.equal(pwrDet.tool, "genus");
  const pwrRes = parseQorContent(pwrTxt, { toolHint: pwrDet.tool });
  assert.equal(pwrRes.metrics.qor.dynamicPower, 661.179);
  assert.equal(pwrRes.metrics.qor.leakagePower, 45.9258);
});

test("commercial Cadence Innovus + Tempus + Siemens Calibre DRC: detection and normalization", () => {
  const timTxt = readComm("innovus", "timing_setup_ss.rpt");
  const timDet = detectAdapter(timTxt, "timing_setup_ss.rpt");
  assert.equal(timDet.type, "timing_rpt");
  assert.equal(timDet.tool, "innovus");
  const timRes = parseTimingContent(timTxt, { toolHint: timDet.tool });
  assert.equal(timRes.paths.length, 10);
  assert.equal(timRes.paths[0].clock, "clk");
  assert.equal(timRes.paths[0].slack, 0.028);
  assert.equal(timRes.paths[0].scenario, "ss_view");
  assert.ok(timRes.paths[0].logicDelay > 0, "should extract boxed Innovus point table logicDelay");
  assert.equal(timRes.scenarios[0].name, "ss_view");
  assert.equal(timRes.scenarioMetrics.ss_view.wns, 0.028);

  const drcTxt = readComm("innovus", "verify_drc.rpt");
  const drcDet = detectAdapter(drcTxt, "verify_drc.rpt");
  assert.equal(drcDet.type, "signoff_rpt");
  assert.equal(drcDet.tool, "innovus");
  assert.equal(parseSignoffContent(drcTxt).metrics.signoff.drcViolations, 0);

  const antTxt = readComm("innovus", "verify_antenna.rpt");
  const antDet = detectAdapter(antTxt, "verify_antenna.rpt");
  assert.equal(antDet.type, "signoff_rpt");
  assert.equal(antDet.tool, "innovus");
  assert.equal(parseSignoffContent(antTxt).metrics.physical.antennaViolations, 0);

  const pwrTxt = readComm("innovus", "power_tt.rpt");
  assert.equal(detectAdapter(pwrTxt, "power_tt.rpt").type, "qor_rpt");
  const pwrRes = parseArtifact({ type: "qor_rpt", content: pwrTxt, toolHint: "innovus" });
  assert.equal(pwrRes.metrics.qor.dynamicPower, 369.3);
  assert.equal(pwrRes.metrics.qor.leakagePower, 27.2);

  const sumTxt = readComm("innovus", "summary.rpt");
  const sumDet = detectAdapter(sumTxt, "summary.rpt");
  assert.equal(sumDet.type, "log");
  assert.equal(sumDet.tool, "innovus");
  const sumRes = parseArtifact({ type: sumDet.type, content: sumTxt, toolHint: sumDet.tool });
  assert.equal(sumRes.metrics.physical.densityPct, 56.279);
  assert.equal(sumRes.metrics.physical.wireLength, 2720505.735);

  const logTxt = readComm("innovus", "innovus.log");
  const logDet = detectAdapter(logTxt, "innovus.log");
  assert.equal(logDet.type, "log");
  assert.equal(logDet.tool, "innovus");
  const logRes = parseArtifact({ type: logDet.type, content: logTxt, toolHint: logDet.tool, artifactName: "innovus.log" });
  assert.ok(logRes.issues.length >= 200);
  assert.equal(logRes.metrics.qor.wns, -0.002);

  const tmpTxt = readComm("tempus", "signoff.summary");
  const tmpDet = detectAdapter(tmpTxt, "signoff.summary");
  assert.equal(tmpDet.type, "qor_rpt");
  assert.equal(tmpDet.tool, "tempus");
  const tmpRes = parseArtifact({ type: tmpDet.type, content: tmpTxt, toolHint: tmpDet.tool });
  assert.equal(tmpRes.metrics.qor.wns, 0.004);
  assert.equal(tmpRes.metrics.timing.holdWns, 0.009);

  const calBase = readComm("calibre", "drc_baseline.summary");
  const calBaseDet = detectAdapter(calBase, "drc_baseline.summary");
  assert.equal(calBaseDet.type, "signoff_rpt");
  assert.equal(calBaseDet.tool, "calibre");
  const calBaseRes = parseSignoffContent(calBase, { artifactName: "drc_baseline.summary" });
  assert.equal(calBaseRes.metrics.signoff.drcViolations, 646);
  assert.equal(calBaseRes.metrics.physical.antennaViolations, 704);
  assert.equal(calBaseRes.issues.length, 32);

  const calFixed = readComm("calibre", "drc_fixed.summary");
  const calFixedRes = parseSignoffContent(calFixed, { artifactName: "drc_fixed.summary" });
  assert.equal(calFixedRes.metrics.signoff.drcViolations, 352);
  assert.equal(calFixedRes.metrics.physical.antennaViolations, 352);
});

test("commercial multi-artifact ingestRun combines Innovus + Calibre signoff cleanly", async () => {
  const proj = await createProject({ name: "Commercial Test Proj" });
  const des = await createDesign({ projectId: proj.id, name: "systolic_mm" });
  const macro = await createBlock({ projectId: proj.id, designId: des.id, name: "pe_array", isTop: false });
  const top = await getOrCreateTopBlock(des.id);

  assert.equal(macro.isTop, false);
  assert.equal(top.isTop, true);

  // Macro run with violating Calibre DRC baseline -> NOT_READY
  const macroIngest = await ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: macro.id,
    stage: "signoff",
    tool: "genus",
    files: [
      { name: "timing.rpt", content: readComm("genus", "timing.rpt") },
      { name: "power.rpt", content: readComm("genus", "power.rpt") },
      { name: "drc_baseline.summary", content: readComm("calibre", "drc_baseline.summary") },
    ],
  });
  const macroRun = await loadRun(macroIngest.run.id);
  const macroArts = await listArtifactsByRun(macroRun.id);
  assert.equal(macroArts.length, 3);
  assert.equal(macroRun.metrics.qor.wns, -0.037);
  assert.equal(macroRun.metrics.signoff.drcViolations, 646);
  const macroReadiness = evaluateReadiness({ run: macroRun });
  assert.equal(macroReadiness.classification, READINESS_CLASS.NOT_READY);
  assert.equal(macroReadiness.domains.TIMING.status, "FAIL");
  assert.equal(macroReadiness.domains.PHYSICAL.status, "FAIL");

  // Top run with Innovus clean DRC/antenna + Tempus timing -> TIMING PASS, PHYSICAL PASS
  const topIngest = await ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: top.id,
    stage: "signoff",
    tool: "innovus",
    files: [
      { name: "timing_setup_ss.rpt", content: readComm("innovus", "timing_setup_ss.rpt") },
      { name: "signoff.summary", content: readComm("tempus", "signoff.summary") },
      { name: "power_tt.rpt", content: readComm("innovus", "power_tt.rpt") },
      { name: "verify_drc.rpt", content: readComm("innovus", "verify_drc.rpt") },
      { name: "verify_antenna.rpt", content: readComm("innovus", "verify_antenna.rpt") },
    ],
  });
  const topRun = await loadRun(topIngest.run.id);
  const topArts = await listArtifactsByRun(topRun.id);
  assert.equal(topArts.length, 5);
  assert.equal(topRun.metrics.signoff.drcViolations, 0);
  assert.equal(topRun.metrics.physical.antennaViolations, 0);
  const topReadiness = evaluateReadiness({
    run: topRun,
    config: { power: { required: [], optional: ["dynamicPower"], limits: { dynamicPower: 1000 } } },
  });
  const runSetup = topReadiness.domains.TIMING.checks.find((c) => c.check === "setup");
  const runHold = topReadiness.domains.TIMING.checks.find((c) => c.check === "hold");
  const ssSetup = topReadiness.domains.TIMING.scenarioChecks.find((c) => c.check === "setup" && c.scenarioName === "ss_view");
  const ssHold = topReadiness.domains.TIMING.scenarioChecks.find((c) => c.check === "hold" && c.scenarioName === "ss_view");
  assert.equal(runSetup.status, "PASS");
  assert.equal(runHold.status, "PASS");
  assert.equal(ssSetup.status, "PASS");
  assert.equal(ssHold.status, "NOT_AVAILABLE");
  assert.equal(topRun.metrics.timing.holdWns, 0.009);
  assert.equal(topReadiness.domains.TIMING.status, "INCOMPLETE");
  assert.equal(topReadiness.domains.PHYSICAL.status, "PASS");
  assert.equal(topReadiness.domains.POWER.status, "PASS");
});
