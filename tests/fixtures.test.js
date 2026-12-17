import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { parseLogContent } from "../src/adapters/log.js";
import { parseTimingContent } from "../src/adapters/timing.js";
import { parseQorContent } from "../src/adapters/qor.js";
import { parseSdcContent } from "../src/adapters/sdc.js";
import { detectAdapter } from "../src/adapters/index.js";

const FIXTURES = fileURLToPath(new URL("./fixtures", import.meta.url));

async function allFixtureFiles() {
  const dirs = await readdir(FIXTURES, { withFileTypes: true });
  const out = {};
  for (const d of dirs) {
    if (!d.isDirectory() || d.name === "live") continue; // live/ holds stream descriptors, not parse fixtures
    const files = await readdir(join(FIXTURES, d.name), { withFileTypes: true });
    for (const f of files) {
      if (!f.isFile()) continue;
      out[join(FIXTURES, d.name, f.name)] = { dir: d.name, file: f.name };
    }
  }
  return out;
}

test("fixtures: every fixture parses without throwing", async () => {
  const files = await allFixtureFiles();
  assert.ok(Object.keys(files).length >= 9, `expected >=9 fixtures, got ${Object.keys(files).length}`);
  for (const [path, { dir, file }] of Object.entries(files)) {
    const txt = await readFile(path, "utf8");
    if (file.includes(".rpt")) {
      const r = parseTimingContent(txt);
      assert.ok(Array.isArray(r.paths), `${file}: timing parse failed`);
    } else {
      const r = parseLogContent(txt);
      assert.ok(Array.isArray(r.issues), `${file}: log parse failed`);
    }
  }
});

test("fixtures: detectAdapter identifies the expected artifact type", async () => {
  const cases = [
    ["genus", "genus_synth.log", "log", "genus"],
    ["design-compiler", "dc_synth.log", "log", "dc"],
    ["primetime", "pt_timing.rpt", "timing_rpt", "primetime"],
    ["innovus", "innovus_place.log", "log", "innovus"],
    ["icc2", "icc2_place.log", "log", "icc2"],
    ["tempus", "tempus_signoff.log", "log", "tempus"],
    ["openroad", "openroad_place.log", "log", "openroad"],
    ["opensta", "opensta_timing.rpt", "timing_rpt", "opensta"],
    ["yosys", "yosys_synth.log", "log", "yosys"],
  ];
  for (const [dir, file, type, tool] of cases) {
    const txt = await readFile(join(FIXTURES, dir, file), "utf8");
    const det = detectAdapter(txt, file);
    assert.equal(det.type, type, `${file}: expected type ${type}, got ${det.type}`);
    assert.equal(det.tool, tool, `${file}: expected tool ${tool}, got ${det.tool}`);
  }
});

test("fixtures: DC trailing code (OPT-007) is hoisted", async () => {
  const txt = await readFile(join(FIXTURES, "design-compiler", "dc_synth.log"), "utf8");
  const r = parseLogContent(txt);
  const opt = r.issues.find((i) => i.code === "OPT-001");
  assert.ok(opt, "OPT-001 must be extracted");
  assert.match(opt.message, /OPT-007/);
  assert.doesNotMatch(opt.message, /^\(/);
});

test("fixtures: Genus Error [ELAB-405] parsed without a colon", async () => {
  const txt = await readFile(join(FIXTURES, "genus", "genus_synth.log"), "utf8");
  const r = parseLogContent(txt);
  const elab = r.issues.filter((i) => i.code === "ELAB-405");
  assert.equal(elab.length, 2);
  assert.equal(elab[0].severity, "error");
  assert.ok(elab.every((i) => i.fixHint), "ELAB-405 should carry a fixHint");
});

test("fixtures: Innovus **WARN:** and **ERROR:** with codes", async () => {
  const txt = await readFile(join(FIXTURES, "innovus", "innovus_place.log"), "utf8");
  const r = parseLogContent(txt);
  const codes = r.issues.filter((i) => i.code).map((i) => i.code);
  assert.ok(codes.includes("OPT-110"));
  assert.ok(codes.includes("TIM-104"));
  assert.ok(codes.includes("ELAB-405"));
  assert.ok(codes.includes("ROUTE-01"));
  assert.ok(codes.includes("DRC-001"));
  const noMsg = r.issues.filter((i) => !i.code);
  assert.ok(noMsg.some((i) => i.severity === "info"));
});

test("fixtures: ICC2 metrics extracted incl utilization", async () => {
  const txt = await readFile(join(FIXTURES, "icc2", "icc2_place.log"), "utf8");
  const r = parseLogContent(txt);
  assert.equal(r.metrics.qor.cells, 45231);
  assert.equal(r.metrics.qor.wns, -1.23);
  assert.equal(r.metrics.physical.utilizationPct, 72.5);
  const pref = r.issues.find((i) => i.code === "ELAB-405");
  assert.ok(pref, "ELAB-405 present");
});

test("fixtures: PT timing header + both path statuses", async () => {
  const txt = await readFile(join(FIXTURES, "primetime", "pt_timing.rpt"), "utf8");
  const r = parseTimingContent(txt);
  assert.equal(r.paths.length, 6);
  assert.equal(r.stats.headerStats.wns, -0.321);
  assert.equal(r.metrics.timing.tns, -1.432);
  assert.equal(r.metrics.timing.nvp, 3);
  const violated = r.paths.filter((p) => p.violated);
  const met = r.paths.filter((p) => !p.violated);
  assert.equal(violated.length, 3);
  assert.equal(met.length, 3);
  assert.ok(r.paths.some((p) => p.stableKey === "FF_DATA_IN/Q|FF_AES_ROUND/D|CLK_CORE"));
  assert.ok(r.paths.some((p) => p.stableKey === "FF_PCIE_BUF/Q|FF_BRIDGE/D|CLK_PCIE"));
});

test("fixtures: OpenSTA timing report parses paths + header", async () => {
  const txt = await readFile(join(FIXTURES, "opensta", "opensta_timing.rpt"), "utf8");
  const r = parseTimingContent(txt);
  assert.equal(r.paths.length, 1);
  assert.equal(r.paths[0].startpoint, "FF_AES_ROUND/Q");
  assert.equal(r.metrics.timing.wns, -0.321);
});

test("fixtures: OpenROAD [INFO]/[WARNING] levels map to severities", async () => {
  const txt = await readFile(join(FIXTURES, "openroad", "openroad_place.log"), "utf8");
  const r = parseLogContent(txt);
  const sevs = new Set(r.issues.map((i) => i.severity));
  assert.ok(sevs.has("error"));
  assert.ok(sevs.has("warning"));
  assert.ok(sevs.has("info"));
  assert.equal(r.metrics.qor.cells, 45231);
  assert.equal(r.metrics.physical.utilizationPct, 72.5);
});

test("fixtures: Yosys ERROR:/Warning: parsed", async () => {
  const txt = await readFile(join(FIXTURES, "yosys", "yosys_synth.log"), "utf8");
  const r = parseLogContent(txt);
  const errs = r.issues.filter((i) => i.severity === "error");
  const warns = r.issues.filter((i) => i.severity === "warning");
  assert.equal(errs.length, 1);
  assert.ok(warns.length >= 2);
});

test("fixtures: SDC artifact forwards to Rta", async () => {
  const sdc = await readFile(join(FIXTURES, "design-compiler", "dc_synth.log"), "utf8").catch(() => null);
  // No .sdc fixture committed; exercise the boundary directly.
  const r = parseSdcContent("create_clock -name clk -period 10 [get_ports clk]\nset_input_delay 2 -clock clk [all_inputs]");
  assert.equal(r.forwardToRta, true);
  assert.ok(r.payload.raw.includes("create_clock"));
});