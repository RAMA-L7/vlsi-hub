// Workstream I regression tests: run naming, baseline candidates, favicon,
// and clock period / elapsed time exposure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  runDisplayId,
  runDisplayName,
  baselineCandidates,
} from "../src/storage/runs.js";
import { runToUiLog, runToUiTiming, formatDurationSec } from "../src/storage/dataSource.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("naming: display name comes from hierarchy + stage + run id, never the artifact filename", () => {
  const run = {
    id: "proj_a::RUN_007",
    displayId: "RUN_007",
    stage: "sta",
    tool: "primetime",
    filename: "cmds.log",
  };
  assert.equal(runDisplayId(run), "RUN_007");
  const name = runDisplayName(run, { projectName: "Caravel", designName: "user_project_wrapper", blockName: "TOP" });
  assert.equal(name, "Caravel / user_project_wrapper / TOP - sta - RUN_007 - primetime");
  assert.ok(!name.includes("cmds.log"));

  // Without context the label is still readable and never falls back to the file.
  assert.equal(runDisplayName(run), "sta - RUN_007 - primetime");

  // Legacy ids keep working as their own display id.
  assert.equal(runDisplayId({ id: "RUN_001" }), "RUN_001");
});

test("naming: UI log/timing adapters expose display_name, clock period and elapsed time", () => {
  const run = {
    id: "proj_a::RUN_007",
    displayId: "RUN_007",
    stage: "sta",
    tool: "opensta",
    filename: "cmds.log",
    durationSec: 125,
    metrics: {},
    issues: [],
    paths: [],
    clockDomains: [{ name: "clk", period: 25, wns: -0.1, tns: -0.1, nvp: 1 }],
  };
  const log = runToUiLog(run);
  assert.equal(log.display_name, "sta - RUN_007 - opensta");
  assert.equal(log.filename, "cmds.log");
  assert.equal(log.stats.elapsed, "00:02:05");

  const timing = runToUiTiming(run);
  assert.equal(timing.display_name, "sta - RUN_007 - opensta");
  assert.equal(timing.clock_period, 25);
  assert.equal(timing.clock_period_domain, "clk");
  assert.equal(timing.elapsed, "00:02:05");
  assert.equal(formatDurationSec(3725), "01:02:05");
});

test("naming: the current run is excluded from Signoff baseline candidates", () => {
  const runs = [{ id: "RUN_001" }, { id: "RUN_002" }, { id: "RUN_003" }];
  assert.deepEqual(baselineCandidates(runs, "RUN_002").map((r) => r.id), ["RUN_001", "RUN_003"]);
  assert.equal(baselineCandidates(runs, null).length, 3);
});

test("naming: the app ships a favicon referenced by index.html", () => {
  const html = readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /rel="icon"/);
  assert.match(html, /\/favicon\.svg/);
  assert.ok(existsSync(path.join(root, "public", "favicon.svg")));
});
