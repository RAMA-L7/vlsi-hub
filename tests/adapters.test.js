import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ARTIFACT_TYPES,
  CODE_RE,
  toNumber,
  normalizeMessage,
  issueStableKey,
  timingPathStableKey,
  inferCategory,
  hoistCode,
} from "../src/adapters/contract.js";
import { parseMessageLine, detectLog, parseLogContent } from "../src/adapters/log.js";
import { extractMetrics } from "../src/adapters/metrics.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { parseQorContent } from "../src/adapters/qor.js";
import { detectSdc, parseSdcContent } from "../src/adapters/sdc.js";
import { detectSignoffReport, parseSignoffContent } from "../src/adapters/signoffReports.js";
import { detectAdapter, parseArtifact, inferType } from "../src/adapters/index.js";
import { parseLogText, parseTimingRpt } from "../src/adapters/compat.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";

const FIXTURES_DIR = fileURLToPath(new URL("./fixtures", import.meta.url));
const readFixture = (...parts) => readFileSync(join(FIXTURES_DIR, ...parts), "utf8");

// ── contract.js ────────────────────────────────────────────────────────────────
test("CODE_RE matches EDA codes, not prose", () => {
  for (const good of ["ELAB-302", "DZ-HDL-134", "IMPSP-1045", "OPT-110", "TFCHK-018"]) {
    assert.match(good, CODE_RE, `${good} should match`);
  }
  assert.doesNotMatch("Cannot", CODE_RE);
  assert.doesNotMatch("Error", CODE_RE);
  assert.doesNotMatch("not found", CODE_RE);
});

test("toNumber handles commas, units and junk", () => {
  assert.equal(toNumber("45,231"), 45231);
  assert.equal(toNumber("-1.234"), -1.234);
  assert.equal(toNumber("  0.5 ns  "), 0.5);
  assert.equal(toNumber("abc"), undefined);
  assert.equal(toNumber(null), undefined);
  assert.equal(toNumber(undefined), undefined);
  assert.equal(toNumber(3), 3);
});

test("normalizeMessage strips pins, collapses numbers, is case-insensitive", () => {
  assert.equal(
    normalizeMessage("Hold violation on path FF_A/Q to FF_B/D (-0.234 ns)"),
    normalizeMessage("hold violation on path FF_A2/q TO ff_b/d -0.234 ns")
  );
});

test("issueStableKey prefers code; falls back to normalized message", () => {
  assert.equal(issueStableKey({ code: "OPT-110" }), "OPT-110");
  assert.equal(
    issueStableKey({ message: "High fanout on net 'key[7]' (342 loads)" }),
    issueStableKey({ message: "High fanout on net 'key[9]' (512 loads)" })
  );
  assert.notEqual(
    issueStableKey({ message: "Setup violation on path A" }),
    issueStableKey({ message: "Hold violation on path A" })
  );
});

test("timingPathStableKey is uppercase and clock-aware", () => {
  assert.equal(
    timingPathStableKey({ startpoint: "ff_a/q", endpoint: "ff_b/d", clock: "clk_core" }),
    "FF_A/Q|FF_B/D|CLK_CORE"
  );
  assert.equal(
    timingPathStableKey({ startpoint: "FF_A/Q", endpoint: "FF_B/D", clock: "CLK_CORE" }),
    "FF_A/Q|FF_B/D|CLK_CORE"
  );
  assert.notEqual(
    timingPathStableKey({ startpoint: "A", endpoint: "B", clock: "clk1" }),
    timingPathStableKey({ startpoint: "A", endpoint: "B", clock: "clk2" })
  );
});

test("inferCategory: code map wins over message keywords", () => {
  assert.equal(inferCategory("ELAB-302", "anything"), "elaboration");
  assert.equal(inferCategory("TIM-104", "anything"), "timing");
  assert.equal(inferCategory("OPT-001", "anything"), "timing");
  assert.equal(inferCategory(null, "hold violation on path X"), "timing");
  assert.equal(inferCategory(null, "modular nonsense"), null);
});

test("hoistCode handles leading (CODE), [CODE], bare CODE and trailing (CODE)", () => {
  assert.deepEqual(hoistCode("(ELAB-302): Cannot find design."), { code: "ELAB-302", message: "Cannot find design." });
  assert.deepEqual(hoistCode("(ELAB-302) Cannot find design."), { code: "ELAB-302", message: "Cannot find design." });
  assert.deepEqual(hoistCode("[PREF-231] Unmatched signal name"), { code: "PREF-231", message: "Unmatched signal name" });
  assert.deepEqual(hoistCode("ELAB-405: Design not found"), { code: "ELAB-405", message: "Design not found" });
  assert.deepEqual(hoistCode("Can't read file. (OPT-007)"), { code: "OPT-007", message: "Can't read file." });
  assert.deepEqual(hoistCode("No code here"), { code: null, message: "No code here" });
});

// ── log.js ────────────────────────────────────────────────────────────────────
test("parseMessageLine: DC paren form with code", () => {
  const r = parseMessageLine("Warning (OPT-110): High fanout on net 'key_schedule[7]' (fanout=342).");
  assert.deepEqual({ s: r.severity, c: r.code }, { s: "warning", c: "OPT-110" });
  assert.match(r.message, /High fanout/);
});

test("parseMessageLine: Genus error without colon after code", () => {
  const r = parseMessageLine("Error   [ELAB-405]  Design 'fifo' not found.");
  assert.equal(r.severity, "error");
  assert.equal(r.code, "ELAB-405");
  assert.match(r.message, /Design 'fifo'/);
});

test("parseMessageLine: Innovus **WARN: prefix", () => {
  const r = parseMessageLine("**WARN: (IMPCK-512) : Unplaced cells exist in the design");
  assert.equal(r.severity, "warning");
  assert.equal(r.code, "IMPCK-512");
});

test("parseMessageLine: Innovus **ERROR: prefix without parens", () => {
  const r = parseMessageLine("**ERROR: Design has no timing constraints");
  assert.equal(r.severity, "error");
  assert.equal(r.code, null);
});

test("parseMessageLine: DC trailing (CODE) is hoisted", () => {
  const r = parseMessageLine("Error: Can't read file. (OPT-007)");
  assert.equal(r.code, "OPT-007");
  assert.equal(r.severity, "error");
});

test("parseMessageLine: ICC2 [CODE] at start", () => {
  const r = parseMessageLine("Warning: [PREF-231] Unmatched signal name in the design");
  assert.equal(r.code, "PREF-231");
  assert.equal(r.severity, "warning");
});

test("parseMessageLine: OpenROAD [LEVEL] prefix", () => {
  const r = parseMessageLine("[ERROR] Unable to find cell 'x' in the design");
  assert.equal(r.severity, "error");
  assert.equal(r.code, null);
});

test("parseMessageLine: [WARNING] with hoisted code", () => {
  const r = parseMessageLine("[WARN] (OPT-110): High fanout on net");
  assert.equal(r.severity, "warning");
  assert.equal(r.code, "OPT-110");
});

test("parseMessageLine: Yosys bare ERROR:", () => {
  const r = parseMessageLine("ERROR: Module `aes_sbox_internal' not found!");
  assert.equal(r.severity, "error");
  assert.equal(r.code, null);
});

test("parseMessageLine: ignores non-message lines", () => {
  assert.equal(parseMessageLine("  Point    Incr    Path"), null);
  assert.equal(parseMessageLine("design: AES_CORE"), null);
  assert.equal(parseMessageLine(""), null);
});

test("detectLog: identifies each tool banner", () => {
  assert.equal(detectLog("Design Compiler Version R-2020.09").tool, "dc");
  assert.equal(detectLog("Genus Synthesis Version 20.10").tool, "genus");
  assert.equal(detectLog("PrimeTime 2020.09").tool, "primetime");
  assert.equal(detectLog("IC Compiler II 2020.09").tool, "icc2");
  assert.equal(detectLog("Innovus 20.12-p002").tool, "innovus");
  assert.equal(detectLog("Tempus Timing Signoff Solution Version 2020.10").tool, "tempus");
  assert.equal(detectLog("Yosys 0.33 (git sha1 0000000)").tool, "yosys");
  assert.equal(detectLog("[INFO] OpenROAD 2.0").tool, "openroad");
  assert.equal(detectLog("OpenSTA 2.4.0").tool, "opensta");
  assert.equal(detectLog("random text").tool, null);
});

test("parseLogContent: issues carry stableKeys, occurrences, source, fixHint", () => {
  const txt = [
    "Design Compiler Version R-2020.09",
    "Error (ELAB-302): Cannot find design 'AES_SBOX'. [aes_core.v:45]",
    "Warning (OPT-110): High fanout on net 'a'.",
    "Warning (OPT-110): High fanout on net 'b'.",
  ].join("\n");
  const r = parseLogContent(txt);
  assert.equal(r.tool, "dc");
  assert.equal(r.issues.length, 3);
  const elab = r.issues.find((i) => i.code === "ELAB-302");
  assert.equal(elab.stableKey, "ELAB-302");
  assert.equal(elab.severity, "error");
  assert.equal(elab.occurrences, 1);
  assert.equal(elab.source.line, 2);
  assert.equal(elab.source.artifact, null);
  assert.match(elab.fixHint, /set_link_library/);

  const optIssues = r.issues.filter((i) => i.code === "OPT-110");
  assert.equal(optIssues[0].occurrences, 2);
  assert.equal(optIssues[0].stableKey, "OPT-110");
});

test("parseLogContent: never throws on junk, empty, binary-ish input", () => {
  for (const input of ["", "  \n  ", "random bytes \x00\x01\x02", "Error", "Warning:", "**ERROR", "[ERROR] x"]) {
    const r = parseLogContent(input);
    assert.ok(Array.isArray(r.issues));
    assert.ok(Array.isArray(r.warnings));
    assert.ok(r.metrics);
  }
});

// ── metrics.js ────────────────────────────────────────────────────────────────
test("extractMetrics: qor + physical + raw evidence", () => {
  const txt = [
    "Information: Total cell count: 45,231",
    "Information: Design area: 12450 um^2",
    "Information: Net count: 48920",
    "Information: WNS = -1.23 ns",
    "Information: TNS = -8.45 ns",
    "Information: NVP = 6",
    "Information: Core utilization: 72.5%",
    "Information: Clock skew: 0.023 ns",
    "Information: Elapsed time: 00:12:43",
  ].join("\n");
  const { metrics, raw } = extractMetrics(txt);
  assert.equal(metrics.qor.cells, 45231);
  assert.equal(metrics.qor.area, 12450);
  assert.equal(metrics.qor.nets, 48920);
  assert.equal(metrics.qor.wns, -1.23);
  assert.equal(metrics.qor.tns, -8.45);
  assert.equal(metrics.qor.nvp, 6);
  assert.equal(metrics.physical.utilizationPct, 72.5);
  assert.equal(metrics.physical.clockSkew, 0.023);
  assert.equal(raw["qor.cells"], "45,231");
  assert.equal(raw.elapsed, "00:12:43");
});

test("extractMetrics: never fabricates - empty input gives empty metrics", () => {
  assert.deepEqual(extractMetrics("").metrics, {});
  assert.deepEqual(extractMetrics("nothing relevant here").metrics, {});
});

test("extractMetrics: power unit conversion", () => {
  const { metrics } = extractMetrics("total dynamic power = 45.6 mW\nleakage power = 120.0 uW");
  assert.equal(metrics.qor.dynamicPower, 45.6);
  assert.equal(metrics.qor.leakagePower, 120.0);
});

// ── timing.js ─────────────────────────────────────────────────────────────────
const PT = `Startpoint: FF_A/Q
  Endpoint: FF_B/D
  Path Group: clk_core
  Path Type: max
  slack (VIOLATED)                -1.234

Path 2: MET
  Startpoint: FF_E/Q
  Endpoint: FF_F/D
  Path Group: clk_core
  Path Type: max
  slack (MET)                       0.123
`;

test("parseTimingContent: splits Path N: VIOLATED/MET and normalizes pathType", () => {
  const r = parseTimingContent(PT);
  assert.equal(r.paths.length, 2);
  assert.equal(r.paths[0].slack, -1.234);
  assert.equal(r.paths[0].violated, true);
  assert.equal(r.paths[0].pathType, "setup");
  assert.equal(r.paths[1].violated, false);
  assert.equal(r.paths[1].pathType, "setup");
});

test("parseTimingContent: header WNS (VIOLATED) parsed, not lost", () => {
  const r = parseTimingContent(`${PT}\nWNS (VIOLATED) -0.321\nTNS (VIOLATED) -1.432\nNVP (VIOLATED) 3\n`);
  assert.equal(r.stats.headerStats.wns, -0.321);
  assert.equal(r.metrics.timing.wns, -0.321);
  assert.equal(r.metrics.timing.tns, -1.432);
  assert.equal(r.metrics.timing.nvp, 3);
});

test("parseTimingContent: derived stats when no header", () => {
  const r = parseTimingContent(PT);
  assert.equal(r.metrics.timing.wns, -1.234);
  assert.equal(r.metrics.timing.tns, -1.234);
  assert.equal(r.metrics.timing.nvp, 1);
});

test("parseTimingContent: paths get stableKeys", () => {
  const r = parseTimingContent(PT);
  assert.equal(r.paths[0].stableKey, "FF_A/Q|FF_B/D|CLK_CORE");
  assert.equal(r.paths[1].stableKey, "FF_E/Q|FF_F/D|CLK_CORE");
});

test("parseTimingContent: never throws on junk / empty", () => {
  for (const input of ["", "no paths here", "Path 1\nno startpoint", "\x00\x01"]) {
    const r = parseTimingContent(input);
    assert.ok(Array.isArray(r.paths));
    assert.ok(r.metrics);
  }
});

test("parseTimingContent: min path type maps to hold", () => {
  const r = parseTimingContent("Startpoint: A\nEndpoint: B\nPath Group: clk\nPath Type: min\nslack (VIOLATED) -0.5");
  assert.equal(r.paths[0].pathType, "hold");
});

test("parseTimingContent: delay split never fabricated when no point table", () => {
  const r = parseTimingContent("Startpoint: A\nEndpoint: B\nPath Group: clk\nPath Type: max\nslack (MET) 0.5");
  assert.equal(r.paths[0].logicDelay, undefined);
  assert.equal(r.paths[0].netDelay, undefined);
});

test("parseTimingContent: scenario banner preserved and normalized", () => {
  const r = parseTimingContent("  Scenario : ss_0p72V_125C\nStartpoint: A\nEndpoint: B\nPath Group: clk\nPath Type: max\nslack (MET) 0.5");
  assert.deepEqual(r.scenario, { name: "ss_0p72V_125C", mode: "ss", corner: null, voltageC: 0.72, temperatureC: 125 });
});

test("parseTimingContent: no scenario banner → scenario null, never fabricated", () => {
  const r = parseTimingContent("Startpoint: A\nEndpoint: B\nPath Group: clk\nPath Type: max\nslack (MET) 0.5");
  assert.equal(r.scenario, null);
});

// ── qor.js ────────────────────────────────────────────────────────────────────
test("parseQorContent: metrics + issue extraction", () => {
  const r = parseQorContent("WNS = -1.23 ns\nTNS = -8.45 ns\nError (ELAB-302): Cannot find design.");
  assert.equal(r.metrics.qor.wns, -1.23);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].code, "ELAB-302");
});

test("parseQorContent: scenario banner preserved and normalized", () => {
  const r = parseQorContent("  Scenario : ff_0p88V_-40C\nWNS = 0.10 ns\n");
  assert.deepEqual(r.scenario, { name: "ff_0p88V_-40C", mode: "ff", corner: null, voltageC: 0.88, temperatureC: -40 });
});

test("parseQorContent: no scenario banner → scenario null", () => {
  const r = parseQorContent("WNS = 0.10 ns\n");
  assert.equal(r.scenario, null);
});

// ── sdc.js ────────────────────────────────────────────────────────────────────
test("detectSdc: extension and content", () => {
  assert.equal(detectSdc("", "top.sdc").matched, true);
  assert.equal(detectSdc("create_clock -name clk -period 10 [get_ports clk]").matched, true);
  assert.equal(detectSdc("random text").matched, false);
});

test("parseSdcContent: forward-to-Rta envelope, no constraint logic", () => {
  const r = parseSdcContent("create_clock -name clk -period 10 [get_ports clk]", {});
  assert.equal(r.forwardToRta, true);
  assert.equal(r.payload.source, "sdc");
  assert.deepEqual(r.issues, []);
  // The clock period is evidence for the Timing Viewer / clock-domain merge;
  // no constraint analysis is performed here.
  assert.deepEqual(r.metrics, { physical: { clockPeriod: 10 } });
  assert.deepEqual(r.clockDomains, [{ name: "clk", period: 10, source: "sdc" }]);
});

test("parseSdcContent: flags non-SDC content as a warning, still forwards", () => {
  const r = parseSdcContent("hello world");
  assert.equal(r.forwardToRta, true);
  assert.equal(r.warnings.length, 1);
});

// ── index.js ──────────────────────────────────────────────────────────────────
test("detectAdapter: auto-dispatch", () => {
  assert.equal(detectAdapter("Design Compiler\nError (ELAB-302): x", "run.log").type, "log");
  assert.equal(detectAdapter("Startpoint: A\nEndpoint: B\nslack (MET) 1", "pt.rpt").type, "timing_rpt");
  assert.equal(detectAdapter("WNS = -1.2\nTNS = -5", "qor.rpt").type, "qor_rpt");
  assert.equal(detectAdapter("create_clock -name clk -period 10", "top.sdc").type, "sdc");
});

test("parseArtifact: dispatch by type", () => {
  const r = parseArtifact({ type: "log", content: "Error (ELAB-302): x" });
  assert.equal(r.issues.length, 1);
});

test("inferType: by extension", () => {
  assert.equal(inferType("x.sdc"), "sdc");
  assert.equal(inferType("x.rpt"), "timing_rpt");
  assert.equal(inferType("x.log"), "log");
  assert.equal(inferType("x.txt"), "log");
  assert.equal(inferType("x.def"), null);
});

// ── compat.js ─────────────────────────────────────────────────────────────────
test("compat.parseLogText: legacy UI shape preserved", () => {
  const r = parseLogText("Design Compiler\nError (ELAB-302): Cannot find design 'A'.", "aes.log");
  assert.equal(r.filename, "aes.log");
  assert.equal(r.tool, "design_compiler");
  assert.equal(r.summary.errors, 1);
  assert.equal(r.entries[0].code, "ELAB-302");
  assert.equal(r.entries[0].line_number, 2);
  assert.ok(r.entries[0].fix_hint);
  assert.ok(Array.isArray(r.entries));
});

test("compat.parseTimingRpt: legacy UI shape preserved", () => {
  const r = parseTimingRpt(PT, "aes.rpt");
  assert.equal(r.filename, "aes.rpt");
  assert.equal(r.paths.length, 2);
  assert.equal(r.paths[0].path_id, 0);
  assert.equal(r.paths[0].clock, "clk_core");
  assert.equal(r.clock_domains.length, 1);
  assert.equal(r.clock_domains[0].name, "clk_core");
  assert.equal(r.wns, -1.234);
  assert.equal(r.nvp, 1);
});


// ── Hardened log.js: multi-line messages ──────────────────────────────────────
test("parseLogContent: multi-line indented continuations join onto error/warning with stableKey", () => {
  const txt = readFixture("innovus", "innovus_multiline.log");
  const r = parseLogContent(txt);
  assert.equal(r.tool, "innovus");
  const warn = r.issues.find((i) => i.code === "IMPSP-1045");
  assert.ok(warn);
  assert.equal(warn.lineNumber, 5);
  assert.match(warn.message, /Unplaced macros block legal standard cell placement/);
  const err = r.issues.find((i) => i.code === "IMPOPT-6021");
  assert.ok(err);
  assert.equal(err.lineNumber, 8);
  assert.match(err.message, /Slack = -0\.450 ns/);
  assert.equal(r.metrics.physical.densityPct, 71.2);
  assert.equal(r.metrics.physical.peakCongestion, 4);
  assert.equal(r.metrics.physical.unconnectedPins, 0);
  assert.equal(r.metrics.physical.antennaViolations, 1);

  // Determinism of stableKey when continuation numbers change
  const r2 = parseLogContent([
    "Warning: Timing failed on path FF_A/Q",
    "  Slack = -0.111 ns on pin FF_B/D",
  ].join("\n"));
  const r3 = parseLogContent([
    "Warning: Timing failed on path FF_C/Q",
    "  Slack = -0.999 ns on pin FF_D/D",
  ].join("\n"));
  assert.equal(r2.issues[0].stableKey, r3.issues[0].stableKey);
});

// ── Hardened timing.js: tool attribution, delay split, trans/cap/fanout ───────
test("parseTimingContent: detects tempus, opensta, dc instead of defaulting to primetime", () => {
  const mk = (hdr) => `${hdr}\nStartpoint: A\nEndpoint: B\nPath Group: clk\nPath Type: max\nslack (MET) 0.1`;
  assert.equal(parseTimingContent(mk("Tempus Timing Signoff Solution 20.10")).tool, "tempus");
  assert.equal(parseTimingContent(mk("OpenSTA 2.4.0")).tool, "opensta");
  assert.equal(parseTimingContent(mk("Design Compiler Version R-2020.09")).tool, "dc");
  assert.equal(parseTimingContent(mk("No tool banner")).tool, "primetime");
});

test("parseTimingContent: hierarchical nets with / are not miscounted as cell logic; extracts trans/cap/fanout", () => {
  const rpt = `PrimeTime 2020.09
Startpoint: u_core/FF_A/Q
Endpoint: u_core/FF_B/D
Path Group: clk_core
Path Type: max

  Point                        Fanout    Cap    Trans    Incr     Path
  ---------------------------------------------------------------------
  clock clk_core (rise edge)                            0.000    0.000
  clock network delay                                   0.100    0.100
  u_core/FF_A/Q (DFFR_1)                        0.082   0.150    0.250 f
  u_core/u_sub/n_1 (net)          4     0.018           0.060    0.310 f
  u_core/u_sub/U1/Z (NAND2_1)                   0.095   0.200    0.510 r
  net (u_core/u_sub/n_2)          2     0.012           0.040    0.550 r
  u_core/FF_B/D (DFFR_1)                        0.070   0.050    0.600 r
  data arrival time                                              0.600
  slack (VIOLATED)                                              -0.120
`;
  const r = parseTimingContent(rpt);
  assert.equal(r.paths.length, 1);
  const p = r.paths[0];
  assert.equal(p.logicDelay, 0.4); // 0.150 + 0.200 + 0.050
  assert.equal(p.netDelay, 0.2);   // 0.100 + 0.060 + 0.040
  assert.equal(p.maxFanout, 4);
  assert.equal(p.maxCapacitance, 0.018);
  assert.equal(p.maxTransition, 0.095);
});

test("parseTimingContent: does not fabricate trans/cap/fanout when absent from point table", () => {
  const rpt = `Startpoint: u_core/FF_A/Q
Endpoint: u_core/FF_B/D
Path Group: clk_core
Path Type: max

  Point                             Incr     Path
  ------------------------------------------------
  u_core/FF_A/Q (DFFR_1)           0.150    0.150
  u_core/n_1 (net)                 0.050    0.200
  u_core/FF_B/D (DFFR_1)           0.050    0.250
  data arrival time                         0.250
  slack (MET)                               0.100
`;
  const r = parseTimingContent(rpt);
  assert.equal(r.paths[0].logicDelay, 0.2);
  assert.equal(r.paths[0].netDelay, 0.05);
  assert.equal(r.paths[0].maxTransition, undefined);
  assert.equal(r.paths[0].maxCapacitance, undefined);
  assert.equal(r.paths[0].maxFanout, undefined);
});

// ── Tabular report_qor, report_power, and physical metrics ────────────────────
test("extractMetrics + parseQorContent: Synopsys report_qor blocks and missing physical metrics", () => {
  const txt = readFixture("design-compiler", "dc_qor_tabular.rpt");
  const det = detectAdapter(txt, "dc_qor_tabular.rpt");
  assert.equal(det.type, "qor_rpt");

  const r = parseQorContent(txt);
  assert.equal(r.metrics.qor.wns, -0.32);
  assert.equal(r.metrics.qor.tns, -4.52);
  assert.equal(r.metrics.qor.nvp, 12);
  assert.equal(r.metrics.timing.holdWns, -0.08);
  assert.equal(r.metrics.timing.holdTns, -0.24);
  assert.equal(r.metrics.timing.holdNvp, 5);
  assert.equal(r.metrics.qor.cells, 45231);
  assert.equal(r.metrics.qor.combinationalCells, 38100);
  assert.equal(r.metrics.qor.sequentialCells, 7131);
  assert.equal(r.metrics.qor.nets, 48920);
  assert.equal(r.metrics.qor.area, 12450);
  assert.equal(r.metrics.physical.wireLength, 1230450);
  assert.equal(r.metrics.physical.clockBuffers, 412);
  assert.equal(r.metrics.physical.densityPct, 68.4);
  assert.equal(r.metrics.physical.peakCongestion, 3.25);
  assert.equal(r.metrics.physical.antennaViolations, 2);
  assert.equal(r.metrics.physical.unconnectedPins, 4);
  assert.equal(r.metrics.timing.minTransitionViolations, 3);
  assert.equal(r.metrics.timing.minCapViolations, 2);
});

test("extractMetrics: Cadence columnar report_qor (ps -> ns) and Innovus timeDesign box table", () => {
  const cadenceTab = `
Timing Path Group   Setup WNS (ps)   Setup TNS (ps)   Setup Violating Paths   Hold WNS (ps)   Hold TNS (ps)   Hold Violating Paths
----------------------------------------------------------------------------------------------------------------------------------
clk_core                    -320.0          -4520.0                        12           -80.0          -240.0                      5
clk_pcie                     150.0              0.0                         0            40.0             0.0                      0
`;
  const m1 = extractMetrics(cadenceTab).metrics;
  assert.equal(m1.qor.wns, -0.32);
  assert.equal(m1.qor.tns, -4.52);
  assert.equal(m1.qor.nvp, 12);
  assert.equal(m1.timing.holdWns, -0.08);
  assert.equal(m1.timing.holdTns, -0.24);
  assert.equal(m1.timing.holdNvp, 5);

  const innovusBox = `
+--------------------+---------+---------+
|     Setup mode     |   all   | reg2reg |
+--------------------+---------+---------+
|           WNS (ns):|  -0.250 |  -0.250 |
|           TNS (ns):|  -3.100 |  -3.100 |
|    Violating Paths:|       9 |       9 |
+--------------------+---------+---------+
`;
  const m2 = extractMetrics(innovusBox).metrics;
  assert.equal(m2.qor.wns, -0.25);
  assert.equal(m2.qor.tns, -3.1);
  assert.equal(m2.qor.nvp, 9);
});

test("extractMetrics: report_power internal + switching decomposition and Hold WNS does not pollute qor.wns", () => {
  const pwr = `
  Cell Internal Power  = 24.50 mW
  Net Switching Power  = 21.10 mW
  Cell Leakage Power   = 0.120 mW
  `;
  const { metrics } = extractMetrics(pwr);
  assert.equal(metrics.qor.dynamicPower, 45.6);
  assert.equal(metrics.qor.leakagePower, 120);

  const holdOnly = extractMetrics("Hold WNS = -0.05\nHold TNS = -0.15\nHold NVP = 3").metrics;
  assert.equal(holdOnly.timing.holdWns, -0.05);
  assert.equal(holdOnly.qor?.wns, undefined);
  assert.equal(holdOnly.qor?.tns, undefined);
  assert.equal(holdOnly.qor?.nvp, undefined);
});

// ── New Signoff & Physical EDA Adapters ───────────────────────────────────────
test("ARTIFACT_TYPES includes signoff_rpt and keeps existing types intact", () => {
  for (const t of ["log", "timing_rpt", "qor_rpt", "sdc", "def", "netlist", "metrics", "signoff_rpt"]) {
    assert.ok(ARTIFACT_TYPES.includes(t));
  }
});

test("signoffReports: Calibre DRC with antenna rulechecks", () => {
  const txt = readFixture("calibre", "calibre_drc.rpt");
  const det = detectAdapter(txt, "calibre_drc.rpt");
  assert.equal(det.type, "signoff_rpt");
  assert.equal(det.tool, "calibre");

  const r = parseArtifact({ type: det.type, content: txt, artifactName: "calibre_drc.rpt" });
  assert.equal(r.tool, "calibre");
  assert.equal(r.metrics.signoff.drcViolations, 27);
  assert.equal(r.metrics.physical.drcViolations, 27);
  assert.equal(r.metrics.physical.antennaViolations, 5);
  assert.equal(r.issues.length, 3); // M1.S.1, ANT.M3.1, VIA2.E.1 (M2.W.1 has 0)
  assert.ok(r.issues.every((i) => i.stableKey && i.source.artifact === "calibre_drc.rpt"));
});

test("signoffReports: Pegasus DRC and never fabricates missing antenna violations", () => {
  const txt = readFixture("pegasus", "pegasus_drc.rpt");
  const det = detectAdapter(txt, "pegasus_drc.rpt");
  assert.equal(det.type, "signoff_rpt");
  assert.equal(det.tool, "pegasus");
  const r = parseSignoffContent(txt);
  assert.equal(r.metrics.signoff.drcViolations, 6);
  assert.equal(r.metrics.physical.drcViolations, 6);
  assert.equal(r.metrics.physical.antennaViolations, 2);

  // Report without antenna rules -> antennaViolations stays undefined (never 0)
  const noAnt = parseSignoffContent("CALIBRE DRC\nRULECHECK M1.S.1 ... Total Result = 3");
  assert.equal(noAnt.metrics.signoff.drcViolations, 3);
  assert.equal(noAnt.metrics.physical.antennaViolations, undefined);
});

test("signoffReports: Calibre LVS CORRECT and INCORRECT", () => {
  const cleanTxt = readFixture("calibre", "calibre_lvs.rpt");
  const det = detectAdapter(cleanTxt, "calibre_lvs.rpt");
  assert.equal(det.type, "signoff_rpt");
  assert.equal(det.tool, "calibre");
  const clean = parseSignoffContent(cleanTxt);
  assert.equal(clean.metrics.signoff.lvsClean, true);
  assert.equal(clean.issues.length, 0);

  const bad = parseSignoffContent("CALIBRE LVS\nLVS Comparison Result: INCORRECT\n");
  assert.equal(bad.metrics.signoff.lvsClean, false);
  assert.equal(bad.issues.length, 1);
  assert.equal(bad.issues[0].severity, "error");
});

test("signoffReports: Voltus and RedHawk IR-Drop & EM reports", () => {
  const vTxt = readFixture("voltus", "voltus_irdrop.rpt");
  const vDet = detectAdapter(vTxt, "voltus_irdrop.rpt");
  assert.equal(vDet.type, "signoff_rpt");
  assert.equal(vDet.tool, "voltus");
  const v = parseSignoffContent(vTxt);
  assert.equal(v.metrics.signoff.irDropMax, 0.0345);
  assert.equal(v.metrics.signoff.effectiveResistance, 4.82);
  assert.equal(v.metrics.signoff.emViolations, 2);
  assert.equal(v.scenario.name, "func_ss_0p72V_125C");

  const rTxt = readFixture("redhawk", "redhawk_em_ir.rpt");
  const rDet = detectAdapter(rTxt, "redhawk_em_ir.rpt");
  assert.equal(rDet.type, "signoff_rpt");
  assert.equal(rDet.tool, "redhawk");
  const r = parseSignoffContent(rTxt);
  assert.equal(r.metrics.signoff.irDropMax, 0.042);
  assert.equal(r.metrics.signoff.effectiveResistance, 3.15);
  assert.equal(r.metrics.signoff.emViolations, 3);
  assert.equal(r.scenario.name, "func_tt_0p80V_25C");
});

// ── Per-Scenario (MCMM) Metrics & Path Breakdown ──────────────────────────────
test("parseTimingContent: MCMM report preserves scenarioMetrics and tags paths with path.scenario", () => {
  const txt = readFixture("primetime", "pt_mcmm_timing.rpt");
  const det = detectAdapter(txt, "pt_mcmm_timing.rpt");
  assert.equal(det.type, "timing_rpt");
  assert.equal(det.tool, "primetime");

  const r = parseTimingContent(txt);
  assert.equal(r.scenario, null); // multiple scenarios -> never collapsed
  assert.equal(r.scenarios.length, 2);
  assert.deepEqual(r.scenarios.map((s) => s.name), ["func_ss_0p72V_125C", "func_ff_0p88V_-40C"]);

  assert.equal(r.paths.length, 2);
  assert.equal(r.paths[0].scenario, "func_ss_0p72V_125C");
  assert.equal(r.paths[0].logicDelay, 0.4);
  assert.equal(r.paths[0].netDelay, 0.2);
  assert.equal(r.paths[0].maxFanout, 4);
  assert.equal(r.paths[0].maxCapacitance, 0.018);
  assert.equal(r.paths[0].maxTransition, 0.095);
  assert.equal(r.paths[1].scenario, "func_ff_0p88V_-40C");
  assert.equal(r.paths[1].pathType, "hold");

  const ss = r.scenarioMetrics["func_ss_0p72V_125C"];
  // Path aggregation reconciled with the header: never lose the worse value.
  assert.equal(ss.wns, -0.321);
  assert.equal(ss.tns, -1.432);
  assert.equal(ss.nvp, 3);
  assert.equal(ss.scenario.voltageC, 0.72);
  assert.equal(ss.scenario.temperatureC, 125);

  const ff = r.scenarioMetrics["func_ff_0p88V_-40C"];
  assert.equal(ff.holdWns, 0.045);
  assert.equal(ff.holdTns, 0);
  assert.equal(ff.holdNvp, 0);
  assert.equal(ff.scenario.voltageC, 0.88);
  assert.equal(ff.scenario.temperatureC, -40);

  assert.equal(r.metrics.timing.wns, -0.321);
  assert.equal(r.metrics.timing.holdWns, 0.045);
});

test("parseQorContent: PrimeTime PX multi-scenario power report preserves scenarioMetrics", () => {
  const txt = readFixture("primetime", "pt_px_power.rpt");
  const det = detectAdapter(txt, "pt_px_power.rpt");
  assert.equal(det.type, "qor_rpt");
  assert.equal(det.tool, "primetime");

  const r = parseQorContent(txt);
  assert.equal(r.scenario, null);
  assert.equal(r.scenarios.length, 2);
  assert.equal(r.scenarioMetrics["func_ss_0p72V_125C"].dynamicPower, 45.6);
  assert.equal(r.scenarioMetrics["func_ss_0p72V_125C"].leakagePower, 120);
  assert.equal(r.scenarioMetrics["func_ff_0p88V_-40C"].dynamicPower, 58.2);
  assert.equal(r.scenarioMetrics["func_ff_0p88V_-40C"].leakagePower, 210);
  assert.equal(r.metrics.qor.dynamicPower, 58.2);
  assert.equal(r.metrics.qor.leakagePower, 210);
});

test("parseQorContent: tabular MCMM report picks worst WNS across scenarios even if fast corner is first", () => {
  const mcmmQor = `
Scenario                 WNS       TNS     NVP    Hold WNS   Hold TNS   Hold NVP
--------------------------------------------------------------------------------
func_ff_0p88V_-40C      0.200     0.000      0     -0.040     -0.120          3
func_ss_0p72V_125C     -0.410    -2.500      8      0.080      0.000          0
`;
  const r = parseQorContent(mcmmQor);
  assert.equal(r.scenarios.length, 2);
  assert.equal(r.scenarioMetrics["func_ff_0p88V_-40C"].wns, 0.2);
  assert.equal(r.scenarioMetrics["func_ff_0p88V_-40C"].holdWns, -0.04);
  assert.equal(r.scenarioMetrics["func_ss_0p72V_125C"].wns, -0.41);
  assert.equal(r.scenarioMetrics["func_ss_0p72V_125C"].nvp, 8);
  assert.equal(r.metrics.qor.wns, -0.41);
  assert.equal(r.metrics.qor.nvp, 8);
  assert.equal(r.metrics.timing.holdWns, -0.04);
});

test("normalizeRun: preserves scenarioMetrics, scenarios, and per-path scenario; never fabricates when absent", () => {
  const mcmm = parseTimingContent(readFixture("primetime", "pt_mcmm_timing.rpt"));
  const run = normalizeRun(mcmm, { id: "RUN_MCMM", filename: "pt_mcmm_timing.rpt" });
  assert.equal(run.scenarios.length, 2);
  assert.ok(run.scenarioMetrics["func_ss_0p72V_125C"]);
  assert.equal(run.paths[0].scenario, "func_ss_0p72V_125C");
  assert.equal(run.paths[1].scenario, "func_ff_0p88V_-40C");

  const plain = parseTimingContent(PT);
  const plainRun = normalizeRun(plain, { id: "RUN_PLAIN" });
  assert.equal(plainRun.scenarios, undefined);
  assert.equal(plainRun.scenarioMetrics, undefined);
  assert.equal(plainRun.paths[0].scenario, undefined);
});
