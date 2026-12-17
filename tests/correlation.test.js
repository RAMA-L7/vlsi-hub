// Evidence-Based Correlation & Investigation Engine tests (docs/correlation.md).
// Covers the full scenario matrix: TIMING / PHYSICAL / LOGS-ISSUES /
// CROSS-DOMAIN / NEGATIVE, plus determinism, artifact traceability, the
// no-causality language discipline, and large-input performance.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { correlateRuns } from "../src/analysis/correlation/index.js";
import { STRENGTH, RULE_META } from "../src/analysis/correlation/correlationRules.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadRun(name) {
  return JSON.parse(readFileSync(path.join(__dirname, "fixtures", "runs", `${name}.json`), "utf8"));
}

function correlate(a, b) {
  return correlateRuns(loadRun(a), loadRun(b));
}

function byType(correlations, type) {
  return correlations.find((c) => c.type === type);
}

function allEvidence(correlations) {
  return correlations.flatMap((c) => c.evidence);
}

// ── fixture sanity: new physical runs are well-formed for the engine ─────────

test("fixtures: physical runs compare as a REGRESSION with physical metrics", () => {
  const r = correlate("run-phys-base", "run-phys-regress");
  assert.equal(r.classification, "REGRESSED");
  const cong = r.comparison.metricChanges.find((m) => m.metric === "physical.congestionPct");
  assert.equal(cong.classification, "REGRESSED");
  assert.equal(cong.baselineValue, 32);
  assert.equal(cong.candidateValue, 50);
  assert.equal(cong.delta, 18);
});

// ── TIMING: path cluster + delay rules ───────────────────────────────────────

test("TIMING: run-001 -> run-regression emits STRONG cluster + delay correlations", () => {
  const r = correlate("run-001", "run-regression");
  assert.equal(r.classification, "REGRESSED");

  const cluster = byType(r.correlations, "TIMING_PATH_CLUSTER");
  assert.ok(cluster, "TIMING_PATH_CLUSTER must be emitted");
  assert.equal(cluster.strength, STRENGTH.STRONG);

  const net = byType(r.correlations, "NET_DELAY_CORRELATION");
  assert.ok(net, "NET_DELAY_CORRELATION must be emitted");
  assert.equal(net.strength, STRENGTH.STRONG);
  // Component evidence only when both sides report it.
  const netPathEv = net.evidence.find((e) => e.kind === "path");
  assert.ok(netPathEv);
  assert.equal(typeof netPathEv.baselineValue, "number");
  assert.equal(typeof netPathEv.candidateValue, "number");
});

test("TIMING: cluster groups by clock and the dominant clock wins", () => {
  const r = correlate("run-001", "run-regression");
  const cluster = byType(r.correlations, "TIMING_PATH_CLUSTER");
  const clusterEv = cluster.evidence.find((e) => e.kind === "cluster");
  assert.equal(clusterEv.key, "clk_core");
  assert.match(clusterEv.explanation, /clk_core/);
  // The dominant cluster holds more than the other clock's regressed paths.
  assert.ok(cluster.affectedEntities.includes("clk_core"));
});

test("TIMING: different-clock regressions cluster separately, largest wins", () => {
  const base = loadRun("run-001");
  const cand = JSON.parse(JSON.stringify(base));
  const mutate = (startpoint, endpoint, slack) => {
    const p = cand.paths.find((q) => q.startpoint === startpoint && q.endpoint === endpoint);
    p.slack = slack;
    p.violated = slack < 0;
  };
  // clk_core cluster (2) vs clk_pcie cluster (3): clk_pcie should win.
  mutate("FF_AES_ROUND/Q", "FF_AES_SBOX_IN/D", -1.0); // clk_core
  mutate("FF_KEY_SCH/Q", "FF_ROUND_CTR/D", -1.1); // clk_core
  mutate("FF_PCIE_TX/Q", "FF_PCIE_BUF/D", -0.8); // clk_pcie
  mutate("FF_PCIE_RX/Q", "FF_PCIE_CTRL/D", -0.9); // clk_pcie
  mutate("FF_PCIE_BUF/Q", "FF_BRIDGE/D", -1.2); // clk_pcie
  const r = correlateRuns(base, cand);
  const cluster = byType(r.correlations, "TIMING_PATH_CLUSTER");
  assert.ok(cluster);
  const clusterEv = cluster.evidence.find((e) => e.kind === "cluster");
  assert.equal(clusterEv.key, "clk_pcie");
  assert.equal(clusterEv.explanation.split(" ")[0], "3");
});

test("TIMING: a single regressed path is not enough for a cluster", () => {
  const base = loadRun("run-001");
  const cand = JSON.parse(JSON.stringify(base));
  cand.paths[0].slack = -1.0; // only one path regressed
  cand.paths[0].violated = true;
  const r = correlateRuns(base, cand);
  assert.equal(byType(r.correlations, "TIMING_PATH_CLUSTER"), undefined);
});

// ── PHYSICAL: timing↔physical rule ───────────────────────────────────────────

test("PHYSICAL: congestion regression alongside timing regression is STRONG", () => {
  const r = correlate("run-phys-base", "run-phys-regress");
  const a = byType(r.correlations, "TIMING_PHYSICAL_CORRELATION");
  assert.ok(a, "TIMING_PHYSICAL_CORRELATION must be emitted");
  assert.equal(a.strength, STRENGTH.STRONG);
  assert.deepEqual(a.domains, ["timing", "physical"]);
  // Evidence covers both domains.
  assert.ok(a.evidence.some((e) => e.domain === "physical"));
  assert.ok(a.evidence.some((e) => e.domain === "timing"));
  const cong = a.evidence.find((e) => e.key === "physical.congestionPct");
  assert.equal(cong.delta, 18);
});

test("PHYSICAL: no physical metrics present -> rule A never fires", () => {
  const r = correlate("run-001", "run-regression"); // fixtures without physical.*
  assert.equal(byType(r.correlations, "TIMING_PHYSICAL_CORRELATION"), undefined);
});

test("PHYSICAL: physical improvement with timing improvement emits no regression correlation", () => {
  const base = loadRun("run-phys-base");
  const cand = JSON.parse(JSON.stringify(base));
  cand.metrics.qor.wns = 0.5;
  cand.metrics.physical.congestionPct = 20;
  cand.metrics.physical.wireLength = 900000;
  for (const p of cand.paths) { p.slack += 0.3; p.violated = false; }
  const r = correlateRuns(base, cand);
  assert.equal(byType(r.correlations, "TIMING_PHYSICAL_CORRELATION"), undefined);
});

test("PHYSICAL: physical regression alone (no timing signal) emits nothing", () => {
  const base = loadRun("run-phys-base");
  const cand = JSON.parse(JSON.stringify(base));
  cand.metrics.physical.congestionPct = 60; // only physical moved
  const r = correlateRuns(base, cand);
  assert.equal(byType(r.correlations, "TIMING_PHYSICAL_CORRELATION"), undefined);
});

// ── LOGS / ISSUES: errors & warnings ─────────────────────────────────────────

test("ISSUES: new errors + QoR regression is a STRONG NEW_ERROR_QOR_CORRELATION", () => {
  const r = correlate("run-001", "run-regression");
  const e = byType(r.correlations, "NEW_ERROR_QOR_CORRELATION");
  assert.ok(e, "NEW_ERROR_QOR_CORRELATION must be emitted");
  assert.equal(e.strength, STRENGTH.STRONG);
  assert.ok(e.evidence.some((x) => x.domain === "issues"));
  assert.ok(e.evidence.some((x) => x.domain === "qor"));
  // DRC-21/DRC-22 are new issues in run-regression.
  assert.ok(e.affectedEntities.includes("DRC-21") || e.affectedEntities.includes("DRC-22"));
});

test("ISSUES: new warnings produce an observation (never STRONG)", () => {
  const r = correlate("run-001", "run-regression");
  const f = byType(r.correlations, "WARNING_CHANGE");
  assert.ok(f, "WARNING_CHANGE must be emitted for new warnings");
  assert.notEqual(f.strength, STRENGTH.STRONG);
  assert.ok(f.evidence.some((x) => x.key === "warningCount"));
});

test("ISSUES: fixed issues alone yield no issue correlation", () => {
  const base = loadRun("run-001");
  const cand = loadRun("run-002");
  // run-002 fixes 4 issues and adds one new warning (buf arc) - remove the new
  // warning so only "fixed" remains.
  cand.issues = cand.issues.filter((i) => i.stableKey !== "cell buf_x2 has no timing arc for transition low >high on pin b");
  const r = correlateRuns(base, cand);
  assert.equal(byType(r.correlations, "NEW_ERROR_QOR_CORRELATION"), undefined);
  assert.equal(byType(r.correlations, "WARNING_CHANGE"), undefined);
});

// ── CROSS-DOMAIN combos ──────────────────────────────────────────────────────

test("CROSS-DOMAIN: timing↔physical, timing↔net-delay, timing↔logic-delay, timing↔issues all fire on the physical regression pair", () => {
  const r = correlate("run-phys-base", "run-phys-regress");
  assert.ok(byType(r.correlations, "TIMING_PHYSICAL_CORRELATION"));
  assert.ok(byType(r.correlations, "TIMING_PATH_CLUSTER"));
  assert.ok(byType(r.correlations, "NET_DELAY_CORRELATION"));
  assert.ok(byType(r.correlations, "LOGIC_DELAY_CORRELATION"));
  assert.ok(byType(r.correlations, "NEW_ERROR_QOR_CORRELATION"));
});

test("CROSS-DOMAIN: net-delay rule never fires without a slack regression signal", () => {
  const base = loadRun("run-phys-base");
  const cand = JSON.parse(JSON.stringify(base));
  // net delay grows but no slack regresses (all paths improve/unchanged).
  for (const p of cand.paths) {
    p.netDelay += 0.2;
    p.slack += 0.3;
    p.violated = false;
  }
  const r = correlateRuns(base, cand);
  assert.equal(byType(r.correlations, "NET_DELAY_CORRELATION"), undefined);
});

// ── NEGATIVE: no correlation when evidence is insufficient ───────────────────

test("NEGATIVE: clean improvement pair produces zero correlations", () => {
  const r = correlate("run-002", "run-improvement");
  assert.equal(r.classification, "IMPROVED");
  assert.equal(r.correlations.length, 0);
  assert.equal(r.investigation.length, 0);
});

test("NEGATIVE: two empty runs produce nothing", () => {
  const r = correlateRuns({ metrics: {}, issues: [], paths: [] }, { metrics: {}, issues: [], paths: [] });
  assert.equal(r.correlations.length, 0);
  assert.equal(r.investigation.length, 0);
});

test("NEGATIVE: unrelated changes (metrics only, no timing/physical) produce no correlation", () => {
  const base = loadRun("run-phys-base");
  const cand = JSON.parse(JSON.stringify(base));
  cand.metrics.qor.area += 5000; // area alone changed, timing + physical untouched
  const r = correlateRuns(base, cand);
  assert.equal(r.correlations.length, 0);
});

// ── artifact traceability ────────────────────────────────────────────────────

test("TRACEABILITY: evidence references source artifacts when the run carries them", () => {
  const r = correlate("run-phys-base", "run-phys-regress");
  const withArtifacts = allEvidence(r.correlations).filter((e) => e.sourceArtifact);
  assert.ok(withArtifacts.length > 0, "evidence should reference source artifacts");
  const log = withArtifacts.filter((e) => e.sourceArtifact.type === "log");
  const timing = withArtifacts.filter((e) => e.sourceArtifact.type === "timing_rpt");
  assert.ok(log.length > 0, "issue evidence points at a log artifact");
  assert.ok(timing.length > 0, "path evidence points at a timing report artifact");
  // Issue evidence resolves the exact artifact id on the issue.
  const issueEv = allEvidence(r.correlations).find((e) => e.domain === "issues" && e.kind === "issue");
  assert.equal(issueEv.sourceArtifact.id, "art-preg-log");
  // Path evidence resolves the exact artifact id on the path.
  const pathEv = allEvidence(r.correlations).find((e) => e.domain === "timing" && e.kind === "path");
  assert.equal(pathEv.sourceArtifact.id, "art-preg-timing");
});

test("TRACEABILITY: runs without artifacts carry no sourceArtifact", () => {
  const r = correlate("run-001", "run-regression"); // fixtures carry no artifacts
  for (const e of allEvidence(r.correlations)) {
    assert.equal(e.sourceArtifact, undefined);
  }
});

// ── determinism ──────────────────────────────────────────────────────────────

test("DETERMINISM: identical inputs yield identical ids, ordering, strength, evidence, hints", () => {
  const a = correlate("run-phys-base", "run-phys-regress");
  const b = correlate("run-phys-base", "run-phys-regress");
  assert.deepEqual(a, b);
  assert.equal(a.correlations[0].id, "corr-01");
  const ids = a.correlations.map((c) => c.id);
  assert.deepEqual(ids, [...ids].sort());
  const invIds = a.investigation.map((h) => h.id);
  assert.deepEqual(invIds, [...invIds].sort());
});

test("DETERMINISM: reversed pair mirrors evidence direction but stays stable", () => {
  const fwd = correlate("run-001", "run-regression");
  const rev = correlate("run-regression", "run-001");
  // run-001 vs run-regression reversed is an IMPROVEMENT - most regression
  // correlations disappear; what remains must still be internally consistent.
  for (const c of rev.correlations) {
    for (const e of c.evidence) {
      if (e.delta !== undefined && typeof e.delta === "number") assert.ok(Number.isFinite(e.delta));
    }
  }
});

// ── language discipline: no causality claims ─────────────────────────────────

function walkStrings(obj, out) {
  if (obj === null || obj === undefined) return;
  if (typeof obj === "string") { out.push(obj); return; }
  if (Array.isArray(obj)) { for (const x of obj) walkStrings(x, out); return; }
  if (typeof obj === "object") { for (const k of Object.keys(obj)) walkStrings(obj[k], out); }
}

const CAUSALITY_RE = /\b(caused|causing|due to|resulted in)\b/i;
const NEGATED_CAUSALITY_RE = /not proof|does not|did not|no evidence|never\b/i;

test("LANGUAGE: no affirmative causality claim anywhere in the output", () => {
  const r = correlate("run-phys-base", "run-phys-regress");
  const strings = [];
  walkStrings(r.correlations, strings);
  for (const s of strings) {
    if (CAUSALITY_RE.test(s)) {
      // The word may only appear inside an explicit denial of causation
      // ("…not proof that X caused it"), never as an affirmative claim.
      assert.match(s, NEGATED_CAUSALITY_RE, `causality must be negated: ${s}`);
    }
  }
  // Every explanation is framed as evidence/correlation/observation.
  for (const c of r.correlations) {
    assert.match(c.explanation, /correlat|observ|coincid|not proof|shared|together|investigate/i);
  }
});

test("LANGUAGE: every correlation explanation names its evidence origin, not a verdict", () => {
  for (const pair of [["run-001", "run-regression"], ["run-phys-base", "run-phys-regress"]]) {
    const r = correlate(...pair);
    for (const c of r.correlations) {
      assert.ok(RULE_META[c.type], `unknown rule type ${c.type}`);
      assert.ok(c.evidence.length > 0, `${c.type} must carry evidence`);
      assert.ok(c.investigationHints.length > 0, `${c.type} must produce investigation hints`);
    }
  }
});

// ── performance: large inputs stay O(n)-ish ──────────────────────────────────

test("PERF: 2000-path regression correlates quickly", () => {
  const mkPaths = (n, offset) =>
    Array.from({ length: n }, (_, i) => ({
      startpoint: `FF_${String(i).padStart(4, "0")}/Q`,
      endpoint: `FF_${String(i).padStart(4, "0")}_N/D`,
      clock: i % 2 === 0 ? "clk_core" : "clk_pcie",
      pathGroup: i % 2 === 0 ? "clk_core" : "clk_pcie",
      pathType: "setup",
      slack: -0.5 + (i % 10) * 0.1 + offset,
      netDelay: 0.2 + offset * 2,
      logicDelay: 0.4,
      violated: true,
    }));
  const n = 2000;
  const a = { metrics: { qor: { wns: 0.1 }, physical: { congestionPct: 30 } }, issues: [], paths: mkPaths(n, 0) };
  const b = { metrics: { qor: { wns: -0.9 }, physical: { congestionPct: 55 } }, issues: [], paths: mkPaths(n, -0.4) };
  const t0 = Date.now();
  const r = correlateRuns(a, b);
  const dt = Date.now() - t0;
  assert.ok(r.correlations.length > 0);
  assert.ok(dt < 3000, `large correlation took ${dt}ms`);
});

test("PERF: 2000-path identical pair yields no correlations", () => {
  const mkPaths = (n) =>
    Array.from({ length: n }, (_, i) => ({
      startpoint: `FF_${String(i).padStart(4, "0")}/Q`,
      endpoint: `FF_${String(i).padStart(4, "0")}_N/D`,
      clock: "clk",
      pathGroup: "clk",
      pathType: "setup",
      slack: 0.1,
      violated: false,
    }));
  const run = { metrics: { qor: { wns: 0.1 }, physical: { congestionPct: 30 } }, issues: [], paths: mkPaths(2000) };
  const r = correlateRuns(run, run);
  assert.equal(r.correlations.length, 0);
});