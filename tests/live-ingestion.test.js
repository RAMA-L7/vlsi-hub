// Live Run Ingestion tests (docs/live-ingestion.md).
// Coverage: discovery, change detection, incremental parse + identity merge,
// dedup (no duplicate issues/paths across repeated polls), partial-data
// semantics (NOT_AVAILABLE ≠ UNCHANGED; missing metrics stay missing), run
// lifecycle, persistence (survives reload, artifact ids stable), live
// comparison/correlation reuse, performance, and invariants.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";

import "fake-indexeddb/auto";
import {
  closeDB,
  deleteDB,
  createProject,
  createDesign,
  getOrCreateTopBlock,
  persistRun,
  loadRun,
  nextRunSequence,
  listArtifactsByRun,
  loadArtifactBytes,
} from "../src/storage/index.js";
import { compareRuns } from "../src/analysis/comparison/index.js";
import { correlateRuns } from "../src/analysis/correlation/index.js";

import {
  createArtifactTracker,
  CHANGE,
  createFixtureSource,
  createBrowserSource,
  getDirectoryPickerSupport,
  pickWatchedDirectory,
  createLiveSession,
  resolveArtifactType,
  classifyChange,
  capabilityFor,
  parseArtifactChange,
  parseArtifactChangeAsync,
  decompressText,
  isGzipBytes,
  mergeRun,
  liveCompare,
  liveCorrelate,
  EVENT,
} from "../src/ingestion/live/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readFixture(name) {
  return JSON.parse(readFileSync(path.join(__dirname, "fixtures", "runs", `${name}.json`), "utf8"));
}

const stream = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures", "live", "run-stream", "stream.json"), "utf8")
);

// ── Setup / teardown: fresh database per test ────────────────────────────────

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

// ── Shared fixtures ──────────────────────────────────────────────────────────

function makeClock() {
  let t = 1_700_000_000_000;
  return {
    now() { return t; },
    advance(ms) { t += ms; return t; },
  };
}

async function makeContext() {
  const project = await createProject({ name: `Live ${Math.random().toString(36).slice(2, 8)}`, technologyNode: "7nm" });
  const design = await createDesign({ projectId: project.id, name: "aes_core", technologyNode: "7nm" });
  const block = await getOrCreateTopBlock(design.id, "TOP");
  return { project, design, block };
}

function makeBaseline({ project, design, block }) {
  const fx = readFixture("run-phys-base");
  return persistRun({
    ...fx,
    projectId: project.id,
    designId: design.id,
    blockId: block.id,
    stage: "placement",
    status: "completed",
    seq: 1,
  }).then((r) => loadRun(r.id));
}

function makeSession({ context, source, clock, opts = {} }) {
  return createLiveSession({
    projectId: context.project.id,
    designId: context.design.id,
    blockId: context.block.id,
    stage: "placement",
    tool: "innovus",
    source,
    opts: { clock: clock ? clock.now : undefined, ...opts },
  });
}

async function stepThrough(session, source, clock, upTo) {
  const results = [];
  const end = upTo === undefined ? source.stepCount - 1 : upTo;
  for (let i = source.step; i <= end; i++) {
    source.setStep(i);
    clock.advance(2_000);
    results.push(await session.processSnapshot(source.list(), clock.now()));
  }
  return results;
}

// ── Leaf: artifact tracker ───────────────────────────────────────────────────

test("tracker: diff classifies new/updated/unchanged/deleted from size+lastModified", () => {
  const tracker = createArtifactTracker(() => 1000);
  const snap1 = [
    { key: "a.log", name: "a.log", size: 100, lastModified: 10 },
    { key: "b.rpt", name: "b.rpt", size: 50, lastModified: 11 },
  ];
  let d = tracker.diff(snap1);
  assert.deepEqual(d.map((x) => x.kind), [CHANGE.NEW, CHANGE.NEW]);

  tracker.add({ key: "a.log", name: "a.log", type: "log", size: 100, lastModified: 10 });
  tracker.add({ key: "b.rpt", name: "b.rpt", type: "timing_rpt", size: 50, lastModified: 11 });

  d = tracker.diff(snap1);
  assert.deepEqual(d.map((x) => x.kind), [CHANGE.UNCHANGED, CHANGE.UNCHANGED]);

  d = tracker.diff([
    { key: "a.log", name: "a.log", size: 140, lastModified: 12 },
    { key: "b.rpt", name: "b.rpt", size: 50, lastModified: 11 },
  ]);
  assert.deepEqual(d.map((x) => x.kind), [CHANGE.UPDATED, CHANGE.UNCHANGED]);

  d = tracker.diff([{ key: "a.log", name: "a.log", size: 140, lastModified: 12 }]);
  assert.equal(d[1].kind, CHANGE.DELETED);
  assert.equal(d[1].key, "b.rpt");
});

// ── Leaf: parser classification + capability ─────────────────────────────────

test("parser: capability map is keyed by artifact type only", () => {
  assert.equal(capabilityFor("log"), "APPEND_SAFE");
  assert.equal(capabilityFor("timing_rpt"), "FULL_REPARSE");
  assert.equal(capabilityFor("qor_rpt"), "FULL_REPARSE");
  assert.equal(capabilityFor("sdc"), "FULL_REPARSE");
  assert.equal(capabilityFor("def"), "FULL_REPARSE");
  assert.equal(capabilityFor("unknown"), "FULL_REPARSE");
});

test("parser: append/rewrite/unchanged is DETECTED from content, never assumed", () => {
  const log = "**WARN: (OPT-110): High fanout\n";
  const appended = log + "**ERROR: (ELAB-405): Cannot find cell\n";
  const rewritten = "**WARN: (TIM-104): Hold violation on path\n**ERROR: (DRC-001): 23 DRC violations\n";

  assert.equal(classifyChange({ prevText: log, newText: appended }).kind, "append");
  assert.equal(classifyChange({ prevText: log, newText: rewritten }).kind, "rewrite");
  assert.equal(classifyChange({ prevText: log, newText: log }).kind, "unchanged");
});

test("parser: resolveArtifactType uses content detection, falls back to extension, then unknown", () => {
  const logText = "Innovus 21.14\n**WARN: (OPT-110): High fanout on net\n";
  assert.equal(resolveArtifactType({ name: "run.log", content: logText }), "log");
  assert.equal(
    resolveArtifactType({
      name: "x.rpt",
      content: "Startpoint: A/Q\nEndpoint: B/D\nslack (VIOLATED) -0.1\n",
    }),
    "timing_rpt"
  );
  assert.equal(
    resolveArtifactType({ name: "y.rpt", content: "WNS = -0.1\nDesign area: 100\n" }),
    "qor_rpt"
  );
  // extension fallback
  assert.equal(resolveArtifactType({ name: "run.log", content: "junk line\n" }), "log");
  assert.equal(resolveArtifactType({ name: "notes.md", content: "some prose\n" }), "unknown");
});

// ── Leaf: identity-based merge ───────────────────────────────────────────────

test("mergeRun: re-merging the same parse creates NO duplicate issues/paths", () => {
  const parse1 = {
    metrics: { qor: { wns: -0.1, tns: -0.2, nvp: 2 } },
    issues: [
      { stableKey: "OPT-110", code: "OPT-110", severity: "warning", occurrences: 2 },
      { stableKey: "ELAB-405", code: "ELAB-405", severity: "error", occurrences: 1 },
    ],
    paths: [
      { stableKey: "A/Q|B/D|CLK_CORE", startpoint: "A/Q", endpoint: "B/D", clock: "clk_core", slack: -0.1, violated: true },
    ],
    clockDomains: [{ name: "clk_core", wns: -0.1 }],
  };

  const m1 = mergeRun({ metrics: {}, issues: [], paths: [], clockDomains: [] }, parse1);
  assert.equal(m1.run.issues.length, 2);
  assert.equal(m1.run.paths.length, 1);
  const firstId = m1.run.issues[0].id;
  const firstPathId = m1.run.paths[0].id;

  const parse2 = {
    metrics: { qor: { wns: -0.15, tns: -0.3, nvp: 3 } },
    issues: [
      { stableKey: "OPT-110", code: "OPT-110", severity: "warning", occurrences: 5 },
      { stableKey: "ELAB-405", code: "ELAB-405", severity: "error", occurrences: 1 },
    ],
    paths: [
      { stableKey: "A/Q|B/D|CLK_CORE", startpoint: "A/Q", endpoint: "B/D", clock: "clk_core", slack: -0.15, violated: true },
    ],
    clockDomains: [{ name: "clk_core", wns: -0.15 }],
  };

  const m2 = mergeRun(m1.run, parse2);
  assert.equal(m2.run.issues.length, 2, "issue count must not grow on update");
  assert.equal(m2.run.paths.length, 1, "path count must not grow on update");
  assert.equal(m2.run.issues[0].id, firstId, "issue id preserved across updates");
  assert.equal(m2.run.paths[0].id, firstPathId, "path id preserved across updates");
  assert.equal(m2.run.issues[0].occurrences, 5, "occurrences updated from latest parse");
  assert.equal(m2.run.paths[0].slack, -0.15, "path slack updated in place");
  assert.equal(m2.run.metrics.qor.wns, -0.15);
  assert.deepEqual(m2.changed.newIssues, [], "no new-issue event for a known issue");
  assert.deepEqual(m2.changed.newPaths, [], "no new-path event for a known path");
  assert.deepEqual(m2.changed.metrics, ["qor.wns", "qor.tns", "qor.nvp"]);
});

test("mergeRun: missing metrics stay MISSING (never fabricated as 0)", () => {
  const m = mergeRun({ metrics: { qor: { wns: -0.1 } }, issues: [], paths: [], clockDomains: [] }, {
    metrics: { physical: { congestionPct: 30 } },
    issues: [],
    paths: [],
    clockDomains: [],
  });
  assert.equal(m.run.metrics.qor.wns, -0.1, "existing namespace preserved");
  assert.equal(m.run.metrics.physical.congestionPct, 30);
  assert.equal(m.run.metrics.qor.tns, undefined, "missing metric stays undefined");
  assert.equal(m.run.metrics.timing, undefined, "unseen namespace stays undefined");
});

// ── Session: discovery + run lifecycle ───────────────────────────────────────

test("live: empty directory leaves the run DISCOVERED; first content → RUNNING", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource({ steps: [{ files: {} }, ...stream.steps] });

  const session = makeSession({ context, source, clock });
  assert.equal(session.status, "discovered");

  await session.processSnapshot(source.list(), clock.now());
  assert.equal(session.status, "discovered", "no output observed → still discovered");
  assert.equal(session.runId, null, "nothing persisted yet");

  source.setStep(1);
  clock.advance(2_000);
  const res = await session.processSnapshot(source.list(), clock.now());
  assert.equal(session.status, "running");
  assert.ok(session.runId, "run persisted with an id");
  const statusEvent = res.events.find((e) => e.kind === EVENT.STATUS);
  assert.equal(statusEvent && statusEvent.status, "running");
});

test("live: discovery parses a log into issues and metrics (step 0)", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await session.processSnapshot(source.list(), clock.now());

  const run = session.run;
  assert.equal(session.status, "running");
  assert.equal(run.tool, "innovus");
  assert.equal(run.metrics.qor.area, 129500);
  assert.equal(run.metrics.physical.utilizationPct, 70.2);
  assert.equal(run.metrics.physical.wireLength, 1210400);
  assert.ok(run.issues.some((i) => i.stableKey === "OPT-110"), "OPT-110 parsed");
  assert.ok(run.issues.some((i) => i.stableKey === "TIM-104"), "TIM-104 parsed");
  assert.ok(!run.metrics.timing, "no timing metric fabricated before a timing report exists");
  assert.equal(run.metrics.qor.wns, undefined, "no WNS until a qor report exists");
});

const nonInfo = (run) => run.issues.filter((i) => i.severity !== "info");

test("live: appends produce new issues, update metrics, and never duplicate", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  const r0 = await session.processSnapshot(source.list(), clock.now());
  assert.equal(nonInfo(session.run).length, 2);

  source.setStep(1);
  clock.advance(2_000);
  const r1 = await session.processSnapshot(source.list(), clock.now());
  assert.equal(nonInfo(session.run).length, 5, "OPT-110, TIM-104 + IMPCK-512, ELAB-405, ROUTE-01");
  assert.equal(session.run.issues.find((i) => i.stableKey === "OPT-110").occurrences, 1);
  const newIssueKinds = r1.events.filter((e) => e.kind === EVENT.NEW_ISSUE).map((e) => e.stableKey).sort();
  assert.deepEqual(newIssueKinds, ["ELAB-405", "IMPCK-512", "ROUTE-01"]);
  assert.equal(r1.events.filter((e) => e.kind === EVENT.ARTIFACT_APPENDED).length, 1);

  // The log's first "Core utilization" line stays first-match; the QoR report
  // (step 2) is the authoritative later value and updates the metric.
  source.setStep(2);
  clock.advance(2_000);
  await session.processSnapshot(source.list(), clock.now());
  assert.equal(session.run.metrics.physical.utilizationPct, 71.5, "metric updated from the qor report");
  assert.equal(session.run.metrics.qor.wns, -0.15);
});

test("live: re-polling identical content changes NOTHING (zero dup, zero persist)", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await session.processSnapshot(source.list(), clock.now());
  const before = session.run.issues.length;
  const eventCount = session.events.length;

  // Same snapshot again: size+lastModified unchanged → zero reads.
  const r = await session.processSnapshot(source.list(), clock.now());
  assert.equal(r.changes.filter((c) => c.kind !== "unchanged").length, 0);
  assert.equal(session.run.issues.length, before);
  assert.equal(session.events.length, eventCount, "no new events on a quiet poll");
});

test("live: a full rewrite is detected and paths update in place", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await stepThrough(session, source, clock, 3); // through timing report appears
  assert.ok(session.run.paths.length >= 4, "timing report contributed paths");
  const aes = session.run.paths.find((p) => p.stableKey === "FF_AES_ROUND/Q|FF_AES_SBOX_IN/D|CLK_CORE");
  assert.ok(aes, "path present");
  assert.equal(aes.slack, -0.15);

  source.setStep(4); // timing report REWRITTEN (worse) + log appended
  clock.advance(2_000);
  const res = await session.processSnapshot(source.list(), clock.now());
  const aes2 = session.run.paths.find((p) => p.stableKey === "FF_AES_ROUND/Q|FF_AES_SBOX_IN/D|CLK_CORE");
  assert.equal(aes2.slack, -0.18, "rewrite updated the path slack in place");
  assert.equal(aes2.id, aes.id, "path id stable across rewrite");
  assert.equal(session.run.paths.length, 5, "one NEW path (FF_CLK_GEN) added");
  assert.ok(res.events.some((e) => e.kind === EVENT.ARTIFACT_REWRITTEN));
  assert.ok(session.run.paths.some((p) => p.stableKey === "FF_CLK_GEN/Q|FF_DIV2/D|CLK_CORE"));
});

test("live: unsupported artifacts are recorded but never parsed", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource({
    steps: [{ files: { "notes.md": "some prose that is not EDA output\n" } }],
  });
  const session = makeSession({ context, source, clock });
  const res = await session.processSnapshot(source.list(), clock.now());
  assert.equal(session.run.issues.length, 0);
  assert.ok(res.events.some((e) => e.kind === EVENT.ARTIFACT_UNSUPPORTED));
  assert.equal(session.artifacts[0].type, "unknown");
});

test("live: unreadable artifact → error event, other artifacts keep updating", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const stream1 = stream.steps[0].files;
  const source = {
    list: () => Promise.resolve(Object.entries(stream1).map(([k, v]) => {
      const bytes = new TextEncoder().encode(v);
      return { key: k, name: k, size: bytes.byteLength, lastModified: 1 };
    })),
    read(key) {
      if (key === "run_042.log") return Promise.reject(new Error("disk read failed"));
      return Promise.resolve(new TextEncoder().encode(stream1[key]));
    },
  };
  const session = makeSession({ context, source, clock });
  const res = await session.processSnapshot(await source.list(), clock.now());
  assert.ok(res.events.some((e) => e.kind === EVENT.ARTIFACT_UNREADABLE));
  assert.ok(res.changes.some((c) => c.key === "run_042.log" && c.kind === "error"));
  assert.equal(session.run.issues.length, 0, "log not parsed (unreadable)");
  assert.equal(session.status, "discovered", "no content actually observed yet");
});

test("live: watch errors map to permission_lost / source_lost states", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  const perm = new Error("denied");
  perm.code = "PERMISSION_LOST";
  session.onWatchError(perm);
  assert.equal(session.watchStatus, "permission_lost");
  assert.ok(session.events.some((e) => e.kind === EVENT.ERROR));

  const lost = new Error("gone");
  lost.code = "SOURCE_LOST";
  session.onWatchError(lost);
  assert.equal(session.watchStatus, "source_lost");
});

test("live: markComplete stops watching, persists status, and is final", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await session.processSnapshot(source.list(), clock.now());
  const { runId } = await session.markComplete();
  assert.equal(session.status, "completed");
  assert.equal(session.watchStatus, "stopped");

  const reloaded = await loadRun(runId);
  assert.equal(reloaded.status, "completed");
  assert.ok(session.events.some((e) => e.kind === EVENT.STATUS && e.status === "completed"));

  // Nothing may happen after a terminal state.
  source.setStep(1);
  const r = await session.processSnapshot(source.list(), clock.now());
  assert.equal(session.status, "completed");
  assert.equal(r.changes.filter((c) => c.kind !== "unchanged").length, 0);
});

test("live: stopping the watcher does NOT change or delete the run", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await session.processSnapshot(source.list(), clock.now());
  session.stopWatching();
  assert.equal(session.watchStatus, "stopped");
  assert.equal(session.status, "running", "run stays running; completion is explicit");
  const reloaded = await loadRun(session.runId);
  assert.equal(reloaded.status, "running");
});

// ── Persistence ──────────────────────────────────────────────────────────────

test("live: run and artifacts persist; artifact id is stable across updates", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await session.processSnapshot(source.list(), clock.now());
  const runId = session.runId;
  const arts1 = await listArtifactsByRun(runId);
  assert.ok(arts1.length >= 1, "log artifact persisted");
  const logArt = arts1.find((a) => a.name === "run_042.log");
  assert.equal(logArt.type, "log");

  source.setStep(1);
  clock.advance(2_000);
  await session.processSnapshot(source.list(), clock.now());
  const arts2 = await listArtifactsByRun(runId);
  assert.equal(arts2.length, arts1.length, "no artifact rows churned");
  const logArt2 = arts2.find((a) => a.name === "run_042.log");
  assert.equal(logArt2.id, logArt.id, "artifact id stable across content update");
  assert.ok(logArt2.sha256 !== logArt.sha256, "content hash changed with the append");

  const { bytes } = await loadArtifactBytes(logArt2.id);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes("**ERROR: (ELAB-405)"), "appended bytes retrievable");

  // QoR report is the authoritative later value → persisted run reflects it.
  source.setStep(2);
  clock.advance(2_000);
  await session.processSnapshot(source.list(), clock.now());
  const reloaded = await loadRun(runId);
  assert.equal(reloaded.issues.length, session.run.issues.length);
  assert.equal(reloaded.metrics.physical.utilizationPct, 71.5);
});

test("live: resume re-attaches to the SAME run via initialRun (refresh survival)", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  await stepThrough(session, source, clock, 2); // log + qor
  const runId = session.runId;
  const persisted = await loadRun(runId);
  assert.equal(nonInfo(persisted).length, 5);

  // Browser refresh: new session, same source, seeded from the persisted run.
  const clock2 = makeClock();
  const source2 = createFixtureSource(stream);
  const session2 = makeSession({
    context,
    source: source2,
    clock: clock2,
    opts: { initialRun: persisted },
  });
  assert.equal(session2.runId, runId);
  assert.equal(nonInfo(session2.run).length, 5, "re-attached with prior content");

  // Re-discovery of current directory content merges - no duplicates.
  source2.setStep(2); // current state of the watched directory
  const res = await session2.processSnapshot(await source2.list(), clock2.now());
  assert.equal(res.changes.length, 2, "log + qor re-discovered as new artifacts");
  assert.equal(nonInfo(session2.run).length, 5, "re-discovery dedups against restored content");
  assert.equal(session2.run.paths.length, 0, "no timing report in the current directory yet");
});

// ── Partial-data semantics + live comparison / correlation ──────────────────

const TIMING_DOMAIN_RULES = [
  "TIMING_PHYSICAL_CORRELATION",
  "TIMING_PATH_CLUSTER",
  "NET_DELAY_CORRELATION",
  "LOGIC_DELAY_CORRELATION",
];
// Path-based rules need the timing report itself; they must never fire on
// metrics-only evidence (qor.wns is a legitimate metric signal, paths are not).
const TIMING_PATH_RULES = [
  "TIMING_PATH_CLUSTER",
  "NET_DELAY_CORRELATION",
  "LOGIC_DELAY_CORRELATION",
];

test("live: missing timing data is NOT_AVAILABLE, never a regression", async () => {
  const context = await makeContext();
  const baseline = await makeBaseline({ ...context });

  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  // Only the log has appeared - no timing report yet.
  await session.processSnapshot(source.list(), clock.now());

  const cmp = liveCompare(baseline, session.run);
  const timingDiff = cmp.metricChanges.find((m) => m.metric === "timing.holdWns");
  assert.ok(timingDiff, "comparison sees the timing.holdWns metric slot");
  assert.equal(timingDiff.baselineValue, 0.05);
  assert.equal(timingDiff.candidateValue, undefined);
  assert.equal(timingDiff.classification, "NOT_AVAILABLE", "missing → NOT_AVAILABLE, not UNCHANGED/REGRESSED");
  assert.notEqual(timingDiff.classification, "UNCHANGED");
  assert.notEqual(timingDiff.classification, "REGRESSED");

  const paths = cmp.timingPathChanges ? cmp.timingPathChanges.persistent : [];
  assert.equal(paths.length, 0, "no path comparison until a timing report exists");
  assert.equal((cmp.regressions && cmp.regressions.paths.length) || 0, 0, "no timing-path regression without a timing report");
});

test("live: no TIMING-domain correlation until timing evidence exists", async () => {
  const context = await makeContext();
  const baseline = await makeBaseline({ ...context });

  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  // Step 0: log only. No timing, no qor - no timing correlation.
  await session.processSnapshot(source.list(), clock.now());
  let corr = liveCorrelate(baseline, session.run);
  for (const c of corr.correlations) {
    assert.ok(!TIMING_DOMAIN_RULES.includes(c.type), `no timing correlation before timing evidence (got ${c.type})`);
  }
  assert.equal(session.run.metrics.timing, undefined, "no timing metrics observed yet");

  // Step 2: qor report appears → qor + physical evidence, still no timing
  // report. qor.wns IS a timing metric, so metric-level timing signal is
  // honest; PATH-based rules must stay silent without the timing report.
  source.setStep(2);
  clock.advance(2_000);
  await session.processSnapshot(source.list(), clock.now());
  corr = liveCorrelate(baseline, session.run);
  assert.equal(session.run.metrics.qor.wns, -0.15);
  assert.equal(session.run.metrics.timing, undefined, "timing report has not appeared");
  assert.equal(session.run.paths.length, 0, "no timing paths observed yet");
  for (const c of corr.correlations) {
    assert.ok(!TIMING_PATH_RULES.includes(c.type), `no path-based timing correlation without the timing report (got ${c.type})`);
  }

  // Step 3: timing report appears → timing correlations honestly appear.
  source.setStep(3);
  clock.advance(2_000);
  await session.processSnapshot(source.list(), clock.now());
  corr = liveCorrelate(baseline, session.run);
  const types = corr.correlations.map((c) => c.type);
  assert.ok(types.includes("TIMING_PATH_CLUSTER"), "timing path cluster appears once timing evidence exists");
  assert.ok(corr.correlations.some((c) => TIMING_DOMAIN_RULES.includes(c.type)), "a timing-domain correlation appeared");
});

test("live: comparison + correlation against the FINAL run are deterministic", async () => {
  const context = await makeContext();
  const baseline = await makeBaseline({ ...context });

  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });
  await stepThrough(session, source, clock);

  const cmp1 = liveCompare(baseline, session.run);
  const corr1 = liveCorrelate(baseline, session.run);
  const cmp2 = liveCompare(baseline, session.run);
  const corr2 = liveCorrelate(baseline, session.run);
  assert.deepEqual(cmp1, cmp2, "comparison deterministic");
  assert.deepEqual(corr1, corr2, "correlation deterministic");
});

// ── Invariants across the whole stream ───────────────────────────────────────

test("live: full-stream invariants - dedup, stable keys, no fabrication", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  const results = await stepThrough(session, source, clock);

  const run = session.run;
  // Identity: same content → same stableKey sets; no duplicates.
  const issueKeys = run.issues.map((i) => i.stableKey);
  assert.equal(new Set(issueKeys).size, issueKeys.length, "no duplicate issues by stableKey");
  const pathKeys = run.paths.map((p) => p.stableKey);
  assert.equal(new Set(pathKeys).size, pathKeys.length, "no duplicate paths by stableKey");
  assert.ok(run.issues.some((i) => i.code === "ELAB-405"));
  assert.equal(run.issues.find((i) => i.code === "OPT-110").occurrences, 1);

  // No metric is ever fabricated: every present metric is a number.
  for (const [ns, values] of Object.entries(run.metrics)) {
    for (const [k, v] of Object.entries(values)) {
      assert.equal(typeof v, "number", `${ns}.${k} must be numeric or absent`);
    }
  }
  assert.equal(run.metrics.timing.wns, -0.31, "final timing report header WNS ingested");

  // Determinism: identical re-run from step 0 yields the identical merge.
  const sourceB = createFixtureSource(stream);
  const sessionB = makeSession({ context, source: sourceB, clock: makeClock() });
  await stepThrough(sessionB, sourceB, makeClock());
  assert.deepEqual(sessionB.run.issues.map((i) => i.stableKey), issueKeys);
  assert.deepEqual(sessionB.run.paths.map((p) => p.stableKey), pathKeys);
  assert.deepEqual(sessionB.run.metrics, run.metrics);

  // Every observed event has a real observed time (deterministic clock).
  for (const ev of session.events) {
    assert.ok(typeof ev.t === "number");
    assert.ok(ev.time, "iso timestamp present");
  }

  // Artifacts: each has a hash and the run carries refs for correlation.
  assert.ok(session.artifacts.length >= 3, "log + qor + timing observed");
  for (const ref of session.artifacts) {
    assert.ok(ref.id, "artifact persisted with id");
  }
  assert.ok(run.artifacts.length >= 3, "run carries artifact refs for live correlation");
});

test("live: source precedence - a later log-derived value cannot overwrite a QoR-report metric (Phase 5 caveat fixed)", async () => {
  const context = await makeContext();
  const clock = makeClock();
  const source = createFixtureSource(stream);
  const session = makeSession({ context, source, clock });

  // Steps 0–1: log-derived utilization (70.2) is established first.
  await stepThrough(session, source, clock, 1);
  assert.equal(session.run.metrics.physical.utilizationPct, 70.2);
  assert.equal(session.run.metricSources.physical.utilizationPct.sourceType, "log");

  // Step 2: the QoR report arrives and wins (higher-precedence source).
  await stepThrough(session, source, clock, 2);
  assert.equal(session.run.metrics.physical.utilizationPct, 71.5, "qor.rpt establishes utilization");
  assert.equal(session.run.metricSources.physical.utilizationPct.sourceType, "qor_rpt");
  assert.ok(session.run.metricSources.physical.utilizationPct.sourceArtifactId, "source provenance pinned to persisted artifact id");

  // Steps 3–4: the log is re-parsed with 70.2 again - must NOT overwrite 71.5.
  await stepThrough(session, source, clock, 4);
  assert.equal(session.run.metrics.physical.utilizationPct, 71.5, "later log-derived 70.2 must not overwrite the qor report 71.5");
  assert.equal(session.run.metricSources.physical.utilizationPct.sourceType, "qor_rpt", "source provenance stays at the qor report");
});

// ── Performance ──────────────────────────────────────────────────────────────

test("live: performance - many unchanged files are free, growing log stays proportional", async () => {
  const context = await makeContext();
  const clock = makeClock();

  // A growing log: start small, append 200 blocks; plus 2000 unchanged "junk" files.
  let log = "Innovus 21.14\n";
  const junk = {};
  for (let i = 0; i < 2000; i++) junk[`unused_${i}.txt`] = "not EDA output\n";
  const source = {
    list: () => {
      const entries = [{ key: "run.log", name: "run.log", size: log.length, lastModified: 1 }];
      for (const [k, v] of Object.entries(junk)) {
        entries.push({ key: k, name: k, size: v.length, lastModified: 1 });
      }
      return Promise.resolve(entries);
    },
    read: (key) => Promise.resolve(new TextEncoder().encode(key === "run.log" ? log : junk[key])),
  };
  const session = makeSession({ context, source, clock, opts: { persist: false } });
  await session.processSnapshot(await source.list(), clock.now());

  const t0 = Date.now();
  for (let i = 0; i < 60; i++) {
    log += `**WARN: (OPT-110): High fanout on net 'x[${i}]' (fanout=${i})\n`;
    await session.processSnapshot(await source.list(), clock.now());
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1500, `60 growing-log polls within budget (${elapsed}ms)`);
  assert.equal(session.run.issues.length, 1, "OPT-110 stays ONE issue however many lines repeat");
  assert.equal(session.run.issues[0].occurrences, 60, "occurrences track the latest parse");

  // Quiet poll over 2000 unchanged files: still one issue, no churn.
  const t1 = Date.now();
  await session.processSnapshot(await source.list(), clock.now());
  assert.ok(Date.now() - t1 < 200, "quiet poll over 2000 unchanged files is cheap");
  assert.equal(session.run.issues.length, 1);
});

test("live: large timing report parses within budget", async () => {
  const context = await makeContext();
  const clock = makeClock();
  let report = "Startpoint: A0/Q\nEndpoint: B0/D\nPath Group: clk_core\nPath Type: max\nslack (VIOLATED) -0.1\n\n";
  for (let i = 1; i <= 2000; i++) {
    report += `Startpoint: A${i}/Q\nEndpoint: B${i}/D\nPath Group: clk_core\nPath Type: max\nslack (VIOLATED) -0.2\n\n`;
  }
  const source = {
    list: () => Promise.resolve([{ key: "t.rpt", name: "t.rpt", size: report.length, lastModified: 1 }]),
    read: () => Promise.resolve(new TextEncoder().encode(report)),
  };
  const session = makeSession({ context, source, clock, opts: { persist: false } });
  const t0 = Date.now();
  await session.processSnapshot(await source.list(), clock.now());
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `2000-path timing report within budget (${elapsed}ms)`);
  assert.equal(session.run.paths.length, 2001, "each distinct path merged without duplication");
});

// ── compareRuns/correlateRuns are reused, not reimplemented ──────────────────

test("live: liveCompare/liveCorrelate ARE the shared engines (same objects)", () => {
  const context = { project: null, design: null, block: null };
  void context;
  const a = { metrics: { qor: { wns: 0.1 } }, issues: [], paths: [], clockDomains: [] };
  const b = { metrics: { qor: { wns: -0.2 } }, issues: [], paths: [], clockDomains: [] };
  assert.deepEqual(liveCompare(a, b), compareRuns(a, b));
  assert.deepEqual(liveCorrelate(a, b), correlateRuns(a, b));
  assert.deepEqual(liveCompare(a, b).metricChanges.find((m) => m.metric === "qor.wns").classification, "REGRESSED");
});

// ── Incremental append equivalence, .gz live ingestion, nested browser source ──

test("live: incremental append matches full parse identically and uses delta byte reads", async () => {
  const context = await makeContext();
  const clock1 = makeClock();
  const clock2 = makeClock();

  const chunks = [
    "Innovus 21.14\n**WARN: (OPT-110): High fanout on net 'n0'\n**INFO: Core utilization: 68.4%\n",
    "**WARN: (OPT-110): High fanout on net 'n1'\n**ERROR: (ELAB-405): Missing cell 'u0'\n",
    "**WARN: (OPT-110): High fanout on net 'n2'\n**WARN: (TIM-104): Hold violation\n**INFO: Design area: 95000 um^2\n",
  ];

  // Incremental session with byte-range read tracking
  let currentBytes = new TextEncoder().encode(chunks[0]);
  let mtime = 100;
  const readStarts = [];
  const incSource = {
    list: () => Promise.resolve([{
      key: "run.log",
      name: "run.log",
      size: currentBytes.byteLength,
      lastModified: mtime,
    }]),
    read: (_key, { start = 0, end } = {}) => {
      readStarts.push(start);
      const s = Math.max(0, start);
      const e = end === undefined ? currentBytes.byteLength : Math.min(end, currentBytes.byteLength);
      return Promise.resolve(s >= e ? new Uint8Array(0) : currentBytes.slice(s, e));
    },
  };

  const incSession = makeSession({ context, source: incSource, clock: clock1, opts: { persist: false } });
  await incSession.processSnapshot(await incSource.list(), clock1.now());

  for (let i = 1; i < chunks.length; i++) {
    const nextText = chunks.slice(0, i + 1).join("");
    currentBytes = new TextEncoder().encode(nextText);
    mtime += 1000;
    clock1.advance(2_000);
    await incSession.processSnapshot(await incSource.list(), clock1.now());
  }

  // Verify delta reads did NOT re-read from byte 0 on append polls (for files <= 256B tail overlap starts at 0;
  // verify with a >512B log below too, and check full parse equivalence here)
  const fullText = chunks.join("");
  const fullBytes = new TextEncoder().encode(fullText);
  const fullSource = {
    list: () => Promise.resolve([{ key: "run.log", name: "run.log", size: fullBytes.byteLength, lastModified: 100 }]),
    read: () => Promise.resolve(fullBytes),
  };
  const fullSession = makeSession({ context, source: fullSource, clock: clock2, opts: { persist: false } });
  await fullSession.processSnapshot(await fullSource.list(), clock2.now());

  const normalizeIssues = (list) => list.map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(normalizeIssues(incSession.run.issues), normalizeIssues(fullSession.run.issues));
  assert.deepEqual(incSession.run.metrics, fullSession.run.metrics);
  assert.equal(incSession.run.issues.find((i) => i.code === "OPT-110").occurrences, 3);
  assert.equal(incSession.run.metrics.qor.area, 95000);
  assert.equal(incSession.run.metrics.physical.utilizationPct, 68.4);

  // Verify large (>1KB) log appends read from overlapStart > 0 instead of byte 0
  const padding = "**INFO: padding line for overlap offset verification\n".repeat(20);
  let bigText = "Innovus 21.14\n" + padding + "**WARN: (OPT-110): net a\n";
  let bigBytes = new TextEncoder().encode(bigText);
  let bigMtime = 1;
  const bigReadStarts = [];
  const bigSource = {
    list: () => Promise.resolve([{ key: "big.log", name: "big.log", size: bigBytes.byteLength, lastModified: bigMtime }]),
    read: (_key, { start = 0, end } = {}) => {
      bigReadStarts.push(start);
      const e = end === undefined ? bigBytes.byteLength : Math.min(end, bigBytes.byteLength);
      return Promise.resolve(bigBytes.slice(start, e));
    },
  };
  const bigSession = makeSession({ context, source: bigSource, clock: makeClock(), opts: { persist: false } });
  await bigSession.processSnapshot(await bigSource.list(), 1000);
  assert.equal(bigReadStarts[0], 0);

  bigText += "**WARN: (OPT-110): net b\n**ERROR: (ELAB-405): missing module\n";
  bigBytes = new TextEncoder().encode(bigText);
  bigMtime = 2;
  await bigSession.processSnapshot(await bigSource.list(), 2000);
  assert.ok(bigReadStarts[1] > 0, `expected incremental byte read from overlapStart > 0, got ${bigReadStarts[1]}`);
  assert.equal(bigSession.run.issues.find((i) => i.code === "OPT-110").occurrences, 2);
  assert.equal(bigSession.run.issues.find((i) => i.code === "ELAB-405").occurrences, 1);

  // Rewrite to a larger size at byte 0 must be detected by tail check and re-parsed
  bigText = "Innovus 21.14\n" + padding + "**ERROR: (DRC-001): Rewritten content\n" + "**INFO: extra\n".repeat(5);
  bigBytes = new TextEncoder().encode(bigText);
  bigMtime = 3;
  const rewriteRes = await bigSession.processSnapshot(await bigSource.list(), 3000);
  assert.equal(rewriteRes.changes[0].kind, "rewrite");
  assert.ok(bigSession.run.issues.some((i) => i.code === "DRC-001"));
});

test("parser: incremental parseArtifactChange handles partial line split across polls", () => {
  const part1 = "Innovus 21.14\n**WARN: (OPT-";
  const part2 = "110): High fanout\n**ERROR: (ELAB-405): Bad cell\n";

  const r1 = parseArtifactChange({
    name: "run.log",
    type: "log",
    content: part1,
    isNew: true,
  });
  assert.equal(r1.parse.issues.length, 1);

  const r2 = parseArtifactChange({
    name: "run.log",
    type: "log",
    content: part1 + part2,
    prevText: part1,
    prevState: r1.state,
    isNew: false,
  });
  assert.equal(r2.change, "append");
  assert.equal(r2.parse.issues.length, 2);
  assert.equal(r2.parse.issues[0].code, "OPT-110");
  assert.equal(r2.parse.issues[0].lineNumber, 2);
  assert.equal(r2.parse.issues[1].code, "ELAB-405");
  assert.equal(r2.parse.issues[1].lineNumber, 3);
});

test("live: .gz artifacts and gzip magic bytes decompress transparently", async () => {
  const logText = "Innovus 21.14\n**WARN: (OPT-110): High fanout\n**INFO: Design area: 42000 um^2\n";
  const qorText = "WNS = -0.12\nTNS = -0.35\nNVP = 2\nCore utilization: 74.0%\n";
  const logGz = new Uint8Array(gzipSync(Buffer.from(logText, "utf8")));
  const qorGzNoExt = new Uint8Array(gzipSync(Buffer.from(qorText, "utf8")));

  assert.equal(isGzipBytes(logGz), true);
  assert.equal(isGzipBytes(new TextEncoder().encode(logText)), false);
  assert.equal(await decompressText(logGz, "run.log.gz"), logText);
  assert.equal(await decompressText(qorGzNoExt, "qor_payload"), qorText);
  assert.equal(resolveArtifactType({ name: "run.log.gz", content: logGz }), "log");

  const asyncParsed = await parseArtifactChangeAsync({
    name: "run.log.gz",
    type: "log",
    content: logGz,
    isNew: true,
  });
  assert.equal(asyncParsed.parse.issues[0].code, "OPT-110");
  assert.equal(asyncParsed.parse.metrics.qor.area, 42000);

  const context = await makeContext();
  const clock = makeClock();
  const files = {
    "logs/run.log.gz": logGz,
    "qor/summary.rpt": qorGzNoExt,
  };
  const source = {
    list: () => Promise.resolve(Object.entries(files).map(([k, bytes]) => ({
      key: k,
      name: path.basename(k),
      size: bytes.byteLength,
      lastModified: 1,
    }))),
    read: (key) => Promise.resolve(files[key]),
  };
  const session = makeSession({ context, source, clock, opts: { persist: true } });
  await session.processSnapshot(await source.list(), clock.now());

  assert.equal(session.status, "running");
  assert.equal(session.run.issues[0].code, "OPT-110");
  assert.equal(session.run.metrics.qor.area, 42000);
  assert.equal(session.run.metrics.qor.wns, -0.12);
  assert.equal(session.run.metrics.physical.utilizationPct, 74.0);
});

test("browserSource: recursive subdirectory walking, depth limit, and feature detection", async () => {
  function makeMockDir(tree) {
    return {
      kind: "directory",
      async *entries() {
        for (const [name, val] of Object.entries(tree)) {
          if (typeof val === "string" || val instanceof Uint8Array) {
            const bytes = typeof val === "string" ? new TextEncoder().encode(val) : val;
            yield [name, {
              kind: "file",
              async getFile() {
                return {
                  size: bytes.byteLength,
                  lastModified: 1234,
                  async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
                  slice(s, e) {
                    const sub = bytes.slice(s, e);
                    return { async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); } };
                  },
                };
              },
            }];
          } else {
            yield [name, makeMockDir(val)];
          }
        }
      },
      async getDirectoryHandle(name) {
        if (!tree[name] || typeof tree[name] === "string" || tree[name] instanceof Uint8Array) {
          const err = new Error(`Not found: ${name}`);
          err.name = "NotFoundError";
          throw err;
        }
        return makeMockDir(tree[name]);
      },
      async getFileHandle(name) {
        const val = tree[name];
        if (val === undefined || (typeof val === "object" && !(val instanceof Uint8Array))) {
          const err = new Error(`Not found: ${name}`);
          err.name = "NotFoundError";
          throw err;
        }
        const bytes = typeof val === "string" ? new TextEncoder().encode(val) : val;
        return {
          kind: "file",
          async getFile() {
            return {
              size: bytes.byteLength,
              lastModified: 1234,
              async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
              slice(s, e) {
                const sub = bytes.slice(s, e);
                return { async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); } };
              },
            };
          },
        };
      },
    };
  }

  const root = makeMockDir({
    "top.log": "Innovus 21.14\n",
    logs: {
      "synth.log.gz": new Uint8Array(gzipSync(Buffer.from("**WARN: (OPT-110): nested gz\n", "utf8"))),
    },
    reports: {
      "timing.rpt": "Startpoint: A/Q\nEndpoint: B/D\nslack (MET) 0.25\n",
      deep: {
        d3: {
          "within3.rpt": "ok3",
          d4: {
            "tooDeep.rpt": "skip4",
          },
        },
      },
    },
  });

  const recSource = createBrowserSource(root, { recursive: true, maxDepth: 3 });
  const list = await recSource.list();
  assert.deepEqual(list.map((e) => e.key), [
    "logs/synth.log.gz",
    "reports/deep/d3/within3.rpt",
    "reports/timing.rpt",
    "top.log",
  ]);
  const timingBytes = await recSource.read("reports/timing.rpt");
  assert.ok(new TextDecoder().decode(timingBytes).includes("Startpoint: A/Q"));
  const synthText = await recSource.readText("logs/synth.log.gz");
  assert.ok(synthText.includes("OPT-110"));

  const flatSource = createBrowserSource(root, { recursive: false });
  assert.deepEqual((await flatSource.list()).map((e) => e.key), ["top.log"]);

  // Graceful feature detection when showDirectoryPicker is unavailable (Firefox/Safari)
  const unsupported = getDirectoryPickerSupport({});
  assert.equal(unsupported.supported, false);
  assert.match(unsupported.fallbackHint, /Firefox|Safari/i);
  await assert.rejects(
    () => pickWatchedDirectory({ win: {} }),
    (err) => err.code === "FS_ACCESS_UNSUPPORTED" && /Firefox|Safari/i.test(err.fallbackHint)
  );
});
