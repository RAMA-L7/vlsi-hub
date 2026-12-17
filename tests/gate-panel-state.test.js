// Workstream F regression tests: GatePanel row state.
//
// A newly added target row used to be silently dropped on "Save gates" unless
// its metric input was edited, and "Copy metrics as QoR targets" could persist
// an empty map. The row reducer is now pure and unit-tested: every row the
// user started filling is either persisted or reported as an explicit error.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  toTargetRows,
  addTargetRow,
  updateTargetRow,
  removeTargetRow,
  rowsToTargets,
  toRuleRows,
  addRuleRow,
  updateRuleRow,
  rowsToBaselineRules,
} from "../src/analysis/gates/index.js";

test("gate rows: a newly added target persists without touching the metric input first", () => {
  let rows = addTargetRow(toTargetRows({}));
  const id = rows[0].id;
  // Only the value input is edited here - the old UI dropped this row.
  rows = updateTargetRow(rows, id, { value: "-0.1" });
  rows = updateTargetRow(rows, id, { metric: "qor.wns" });
  const { targets, errors } = rowsToTargets(rows);
  assert.deepEqual(errors, []);
  assert.deepEqual(targets["qor.wns"], { operator: ">=", value: -0.1, blocking: true });
});

test("gate rows: a partially filled row is an explicit error, never silently dropped", () => {
  let rows = addTargetRow(toTargetRows({}));
  rows = updateTargetRow(rows, rows[0].id, { metric: "qor.tns" });
  const metricOnly = rowsToTargets(rows);
  assert.equal(metricOnly.errors.length, 1);
  assert.match(metricOnly.errors[0].message, /qor\.tns.*numeric value/);

  let valueOnly = addTargetRow(toTargetRows({}));
  valueOnly = updateTargetRow(valueOnly, valueOnly[0].id, { value: "3" });
  const noMetric = rowsToTargets(valueOnly);
  assert.equal(noMetric.errors.length, 1);
  assert.match(noMetric.errors[0].message, /value but no metric/);

  // Untouched blank rows are intentionally ignored.
  const blank = rowsToTargets(addTargetRow(toTargetRows({})));
  assert.deepEqual(blank, { targets: {}, errors: [] });
});

test("gate rows: zero is a real target value, not an empty input", () => {
  let rows = addTargetRow(toTargetRows({}), { metric: "physical.drcViolations", operator: "==", value: 0 });
  const { targets, errors } = rowsToTargets(rows);
  assert.deepEqual(errors, []);
  assert.equal(targets["physical.drcViolations"].value, 0);
});

test("gate rows: adding two rows in the same millisecond keeps distinct ids", () => {
  const realNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    let rows = addTargetRow(toTargetRows({}));
    rows = addTargetRow(rows);
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].id, rows[1].id);
    rows = updateTargetRow(rows, rows[1].id, { metric: "qor.area", value: "12000" });
    assert.equal(rows[0].metric, "");
    assert.equal(rows[1].metric, "qor.area");
  } finally {
    Date.now = realNow;
  }
});

test("gate rows: duplicate presets are ignored and legacy numeric targets round-trip", () => {
  const legacy = toTargetRows({ "qor.wns": -0.25, "qor.area": { operator: "<=", value: 12000, blocking: false } });
  assert.equal(legacy.length, 2);
  const roundTrip = rowsToTargets(legacy);
  assert.deepEqual(roundTrip.errors, []);
  assert.deepEqual(roundTrip.targets["qor.wns"], { operator: ">=", value: -0.25, blocking: true });
  assert.deepEqual(roundTrip.targets["qor.area"], { operator: "<=", value: 12000, blocking: false });

  let rows = addTargetRow(toTargetRows({ "qor.wns": { operator: ">=", value: 0 } }), { metric: "qor.wns", value: -1 });
  assert.equal(rows.length, 1, "preset for an existing metric is a no-op");
  rows = removeTargetRow(rows, rows[0].id);
  assert.equal(rows.length, 0);
});

test("gate rows: baseline rule rows use the same safe reducer", () => {
  let rows = addRuleRow(toRuleRows([{ metric: "qor.wns", allowedRegression: 0.05, blocking: true }]));
  assert.equal(rows.length, 2);
  rows = updateRuleRow(rows, rows[1].id, { metric: "qor.tns", allowed: "0.2" });
  const { rules, errors } = rowsToBaselineRules(rows);
  assert.deepEqual(errors, []);
  assert.deepEqual(rules.map((r) => r.metric), ["qor.wns", "qor.tns"]);

  const bad = rowsToBaselineRules(addRuleRow([], { metric: "qor.wns", allowed: "-1" }));
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0].message, /non-negative/);
});
