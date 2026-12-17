// Workstream C regression tests: one waiver semantics everywhere.
//
// A waived blocking failure is PASS_WITH_WARNINGS, never a clean PASS.
// Promotion stays blocked unless policy.allowPassWithWarnings is explicitly on.
// Engine, CLI helper, server gate status and the baseline policy must agree.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { evaluateGate, applyWaiversToGateReport, GATE_STATUS, GATE_VERDICT } from "../src/analysis/gates/index.js";
import { baselineEligibility } from "../src/workflow/index.js";
import { createServer } from "../server/index.js";
import { createRemoteClient } from "../src/storage/remoteClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dcLog = readFileSync(path.join(__dirname, "fixtures", "design-compiler", "dc_synth.log"), "utf8");

const run = { id: "run1", blockId: "b1", stage: "sta", status: "completed", metrics: { qor: { wns: -0.25 } } };
const config = { targets: { "qor.wns": { operator: ">=", value: -0.1, blocking: true } } };
const waivers = [{
  id: "w_wns",
  blockId: "b1",
  stage: "sta",
  kind: "metric",
  target: "qor.wns",
  reason: "Known clock-gating false path",
  owner: "sta-lead",
  status: "active",
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
}];

const servers = [];
after(async () => {
  while (servers.length) await servers.pop().close();
});

test("waiver semantics: engine and CLI helper both return PASS_WITH_WARNINGS", () => {
  const engine = evaluateGate({ run, config, waivers });
  assert.equal(engine.status, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(engine.blockingFailures.length, 0);
  assert.equal(engine.waivedItems.length, 1);

  // CLI path: report evaluated WITHOUT waivers, waivers applied afterwards.
  const plain = evaluateGate({ run, config });
  assert.equal(plain.status, GATE_VERDICT.FAIL);
  const viaCli = applyWaiversToGateReport(plain, run, waivers);
  assert.equal(viaCli.status, GATE_VERDICT.PASS_WITH_WARNINGS);
  assert.equal(viaCli.waivedItems.length, 1);
  assert.equal(viaCli.waivedItems[0].status, GATE_STATUS.WAIVED);
  assert.equal(viaCli.waivedItems[0].waiverOwner, "sta-lead");
  assert.equal(viaCli.summary.waived, 1);

  // The verdicts agree even though one path evaluated waivers inline.
  assert.equal(viaCli.status, engine.status);
});

test("waiver semantics: PASS_WITH_WARNINGS is blocked by default and allowed only by policy", () => {
  const blocked = baselineEligibility({ executionStatus: "completed", gateStatus: "PASS_WITH_WARNINGS" });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.promotionAllowed, false);

  const allowed = baselineEligibility({
    executionStatus: "completed",
    gateStatus: "PASS_WITH_WARNINGS",
    policy: { allowPassWithWarnings: true },
  });
  assert.equal(allowed.eligible, true);
  assert.equal(allowed.promotionAllowed, true);
});

test("waiver semantics: server run gateStatus is PASS_WITH_WARNINGS and promotion follows policy", async () => {
  const srv = createServer({ dataDir: ":memory:", sseHeartbeatMs: 0 });
  servers.push(srv);
  const info = await srv.listen(0, "127.0.0.1");
  const client = createRemoteClient({ baseUrl: info.url });

  const proj = await client.createProject({ name: "Waiver Semantics" });
  const des = await client.createDesign({ projectId: proj.id, name: "top" });
  const blk = await client.createBlock({ designId: des.id, name: "TOP", isTop: true });
  await client.setGateConfig({
    blockId: blk.id,
    stage: "synthesis",
    targets: { "qor.wns": { operator: ">=", value: -0.1, blocking: true } },
  });
  await client.createWaiver({
    projectId: proj.id,
    blockId: blk.id,
    stage: "synthesis",
    kind: "metric",
    target: "qor.wns",
    metric: "qor.wns",
    reason: "Approved by STA lead",
    owner: "sta-lead",
  });

  const ingest = await client.ingestRun({
    projectId: proj.id,
    designId: des.id,
    blockId: blk.id,
    stage: "synthesis",
    files: [{ name: "dc_synth.log", content: dcLog }],
  });
  assert.equal(ingest.run.gateStatus, GATE_VERDICT.PASS_WITH_WARNINGS);

  const blocked = await client.promoteBaseline({ blockId: blk.id, stage: "synthesis", runId: ingest.id });
  assert.equal(blocked.promoted, false);

  const allowed = await client.promoteBaseline({
    blockId: blk.id,
    stage: "synthesis",
    runId: ingest.id,
    policy: { allowPassWithWarnings: true },
  });
  assert.equal(allowed.promoted, true);
});
