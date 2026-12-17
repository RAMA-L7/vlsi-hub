// Workstream H regression tests: log intelligence on real EDA logs.
//
// A real OpenLane run produced 1,655 issues with no codes, so "Group by code"
// did nothing and the Fixes Advisor showed zero fixable groups. Codes are now
// hoisted from [LEVEL TOOL-CODE] lines or derived from known message families,
// and grouping falls back to the normalized message.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { parseLogContent, parseMessageLine } from "../src/adapters/log.js";
import { normalizeMessage } from "../src/adapters/contract.js";
import { deriveMessageFamily, deriveFixHint } from "../src/adapters/messageFamilies.js";
import { runToUiLog } from "../src/storage/dataSource.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const caravelLog = readFileSync(path.join(__dirname, "..", "examples", "caravel", "user_proj_example", "openlane.log"), "utf8");

test("log: OpenROAD [LEVEL TOOL-CODE] lines hoist the code instead of treating it as prose", () => {
  const sta = parseMessageLine("[WARNING STA-0366] port 'wb_rst_i' not found.");
  assert.equal(sta.severity, "warning");
  assert.equal(sta.code, "STA-0366");
  assert.equal(sta.message, "port 'wb_rst_i' not found.");

  const drt = parseMessageLine("[INFO DRT-0199] Number of violations = 0.");
  assert.equal(drt.severity, "info");
  assert.equal(drt.code, "DRT-0199");
  assert.equal(drt.message, "Number of violations = 0.");

  // Plain [LEVEL]: lines keep working exactly as before.
  const plain = parseMessageLine("[WARNING]: 8 warnings found by linter");
  assert.equal(plain.code, null);
  assert.equal(plain.message, "8 warnings found by linter");
});

test("log: known OpenLane/OpenROAD families derive a code, category and fix hint", () => {
  const cases = [
    ["VSRC_LOC_FILES is not defined. The IR drop analysis will run.", "IRDROP-VSRC", "power"],
    ["Module sky130_fd_sc_hd__tapvpwrvgnd_1 blackboxed during sta", "STA-BLACKBOX", "timing"],
    ["There are max fanout violations in the design at the typical corner.", "STA-MAX-FANOUT", "timing"],
    ["8 warnings found by linter", "LINT-WARNINGS", "lint"],
    ["Detailed routing failed with 12 violations", "ROUTING-DRC", "physical"],
  ];
  for (const [message, code, category] of cases) {
    const fam = deriveMessageFamily(message, "openlane");
    assert.ok(fam, `no family for: ${message}`);
    assert.equal(fam.code, code);
    expectCategory(fam, category);
    assert.ok(deriveFixHint(fam.code, message, "openlane"), `no hint for ${code}`);
  }
  // Unknown message: never a fabricated code.
  assert.equal(deriveMessageFamily("a totally generic note", "openlane"), null);
});

function expectCategory(fam, category) {
  assert.equal(fam.category, category);
}

test("log: real OpenLane warnings all get a code and a hint", () => {
  const parsed = parseLogContent(caravelLog);
  const warnings = parsed.issues.filter((i) => i.severity === "warning");
  assert.equal(warnings.length, 7);
  for (const w of warnings) {
    assert.ok(w.code, `warning without a code: ${w.message}`);
    assert.ok(w.fixHint, `warning without a hint: ${w.code}`);
  }
  const codes = warnings.map((w) => w.code);
  assert.ok(codes.includes("IRDROP-VSRC"));
  assert.ok(codes.includes("STA-BLACKBOX"));
  assert.ok(codes.includes("STA-MAX-FANOUT"));
  assert.ok(codes.includes("LINT-WARNINGS"));
});

test("log: grouping identity uses the code, else the normalized message", () => {
  const a = parseLogContent("[WARNING] Setup check failed on u_core/reg_1/D (slack -0.42)\n").issues[0];
  const b = parseLogContent("[WARNING] Setup check failed on u_core/reg_2/D (slack -0.51)\n").issues[0];
  assert.equal(a.code, "TIMING-VIOLATION");
  assert.equal(a.stableKey, b.stableKey);

  const m1 = "Cannot resolve reference at line 123";
  const m2 = "Cannot resolve reference at line 456";
  assert.equal(normalizeMessage(m1), normalizeMessage(m2));
  const unknown = parseLogContent(`[WARNING] ${m1}\n`).issues[0];
  assert.equal(unknown.code, undefined);
  assert.equal(unknown.stableKey, normalizeMessage(m1));
});

test("log: runToUiLog exposes group_key and fix_hint for the advisor", () => {
  const parsed = parseLogContent(caravelLog);
  const ui = runToUiLog({
    id: "RUN_H",
    tool: "openlane",
    stage: "signoff",
    issues: parsed.issues.map((i, idx) => ({ ...i, id: `iss_${idx}` })),
  });
  const warnings = ui.entries.filter((e) => e.severity === "warning");
  assert.ok(warnings.every((e) => e.group_key));
  assert.ok(warnings.every((e) => e.fix_hint));
  const groups = new Set(warnings.map((e) => e.group_key));
  assert.ok(groups.size < warnings.length, "blackbox warnings group together");
});
