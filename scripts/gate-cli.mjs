// gate-cli - evaluate Engineering Gates for a run from the command line.
// Pure Node, no browser APIs; the same engine the UI uses.
//
// Usage:
//   node scripts/gate-cli.mjs \
//       --run <run.json|runId> [--baseline <baseline.json|runId>] [--config gate-config.json] \
//       [--waivers waivers.json] [--server <url>] [--token <tok>] \
//       [--block <id>] [--stage <stage>] \
//       [--text | --json] [--workflow] [--policy policy.json]
//
// --workflow adds the safe workflow verdict (baseline eligibility) on top of
// the gate report. It is deterministic and never touches local IndexedDB.
//
// Exit codes (docs/regression-gates.md §20):
//   0  PASS / PASS_WITH_WARNINGS
//   1  FAIL
//   2  INCOMPLETE / NOT_EVALUATED
//   3  usage / config / engine error

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { evaluateGate, formatGateText, applyWaiversToGateReport } from "../src/analysis/gates/index.js";
import { evaluateWorkflow, baselineEligibility, normalizePolicy } from "../src/workflow/index.js";

// Kept as a named export for callers of this CLI module.
export { applyWaiversToGateReport };

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function resolveExistingPath(p) {
  const cwdPath = path.resolve(process.cwd(), p);
  if (existsSync(cwdPath)) return cwdPath;
  const rootPath = path.resolve(root, p);
  if (existsSync(rootPath)) return rootPath;
  return null;
}

function readJson(p) {
  try {
    const resolved = resolveExistingPath(p) || path.resolve(root, p);
    return JSON.parse(readFileSync(resolved, "utf8"));
  } catch (err) {
    console.error(`[gate-cli] cannot read ${p}: ${err.message}`);
    process.exit(3);
  }
}

async function fetchJson(serverUrl, apiPath, token) {
  const base = String(serverUrl).replace(/\/+$/, "");
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${apiPath}`, { headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json && json.error && json.error.message ? json.error.message : text || `HTTP ${res.status}`;
    throw new Error(`Server error (${res.status}) for ${apiPath}: ${msg}`);
  }
  return json;
}

const EXIT = { PASS: 0, PASS_WITH_WARNINGS: 0, FAIL: 1, INCOMPLETE: 2, NOT_EVALUATED: 2 };

const args = process.argv.slice(2);
const opt = { text: false, workflow: false };
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--run") opt.run = args[++i];
  else if (a === "--baseline") opt.baseline = args[++i];
  else if (a === "--config") opt.config = args[++i];
  else if (a === "--policy") opt.policy = args[++i];
  else if (a === "--waivers") opt.waivers = args[++i];
  else if (a === "--server") opt.server = args[++i];
  else if (a === "--token") opt.token = args[++i];
  else if (a === "--block") opt.blockId = args[++i];
  else if (a === "--stage") opt.stage = args[++i];
  else if (a === "--workflow") opt.workflow = true;
  else if (a === "--text") opt.text = true;
  else if (a === "--json") opt.text = false;
  else if (a === "--help") {
    console.log("Usage: node scripts/gate-cli.mjs --run <run.json|runId> [--baseline <baseline.json|runId>] [--config config.json] [--waivers waivers.json] [--server url] [--token tok] [--block id] [--stage stage] [--policy policy.json] [--workflow] [--text|--json]");
    process.exit(0);
  } else {
    console.error(`[gate-cli] unknown argument: ${a}`);
    process.exit(3);
  }
}

if (!opt.run) {
  console.error("[gate-cli] --run is required");
  process.exit(3);
}

function workflowLine(wf) {
  const verdict = wf.gateStatus;
  if (wf.executionStatus === "running" || wf.executionStatus === "discovered") {
    return `${verdict} -> Not eligible (run is still active)`;
  }
  if (wf.baselineEligible) {
    return `${verdict} -> Eligible for baseline`;
  }
  return `${verdict} -> Baseline promotion blocked: ${wf.reasons.join(" ")}`;
}

function formatWaivedLines(report) {
  if (!report.waivedFailures || !report.waivedFailures.length) return "";
  const lines = ["", "WAIVED FAILURES:"];
  for (const w of report.waivedFailures) {
    const by = w.waiver && w.waiver.approvedBy ? ` by ${w.waiver.approvedBy}` : "";
    const reason = w.waiver && w.waiver.reason ? w.waiver.reason : "waived";
    lines.push(`  WAIVED       ${w.metric}  actual=${w.actual}  reason="${reason}"${by}`);
  }
  return lines.join("\n");
}

async function loadInputs() {
  const token = opt.token || process.env.VLSI_HUB_TOKEN || null;

  let run;
  if (resolveExistingPath(opt.run)) {
    run = readJson(opt.run);
  } else if (opt.server) {
    const data = await fetchJson(opt.server, `/api/runs/${encodeURIComponent(opt.run)}`, token);
    run = data.run;
  } else {
    run = readJson(opt.run);
  }

  const blockId = opt.blockId || (run && run.blockId) || null;
  const stage = opt.stage || (run && run.stage) || null;

  let baselineRun = null;
  if (opt.baseline) {
    if (resolveExistingPath(opt.baseline)) {
      baselineRun = readJson(opt.baseline);
    } else if (opt.server) {
      const data = await fetchJson(opt.server, `/api/runs/${encodeURIComponent(opt.baseline)}`, token);
      baselineRun = data.run;
    } else {
      baselineRun = readJson(opt.baseline);
    }
  } else if (opt.server && blockId && stage) {
    const bData = await fetchJson(
      opt.server,
      `/api/baselines?blockId=${encodeURIComponent(blockId)}&stage=${encodeURIComponent(stage)}`,
      token
    );
    if (bData && bData.baseline && bData.baseline.runId && bData.baseline.runId !== run.id) {
      const rData = await fetchJson(opt.server, `/api/runs/${encodeURIComponent(bData.baseline.runId)}`, token);
      baselineRun = rData.run;
    }
  }

  let config = {};
  if (opt.config) {
    config = readJson(opt.config);
  } else if (opt.server && blockId && stage) {
    const tData = await fetchJson(
      opt.server,
      `/api/targets?blockId=${encodeURIComponent(blockId)}&stage=${encodeURIComponent(stage)}`,
      token
    );
    config = (tData && (tData.gateConfig || tData.target)) || {};
  }

  let waivers = null;
  if (opt.waivers) {
    waivers = readJson(opt.waivers);
  } else if (opt.server) {
    const qs = new URLSearchParams({ status: "active" });
    if (blockId) qs.set("blockId", blockId);
    if (stage) qs.set("stage", stage);
    const wData = await fetchJson(opt.server, `/api/waivers?${qs.toString()}`, token);
    waivers = wData && wData.waivers ? wData.waivers : [];
  }

  const policy = opt.policy ? readJson(opt.policy) : undefined;
  return { run, baselineRun, config, waivers, policy };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { run, baselineRun, config, waivers, policy } = await loadInputs();
    let report = evaluateGate({ run, baselineRun, config });
    if (waivers !== null) {
      report = applyWaiversToGateReport(report, run, waivers);
    }

    if (opt.workflow) {
      let wf = evaluateWorkflow({ run, baselineRun, config, policy });
      if (waivers !== null && wf.gateStatus !== report.status) {
        const p = normalizePolicy(policy);
        const decision = baselineEligibility({
          executionStatus: run && run.status,
          gateStatus: report.status,
          policy: p,
        });
        wf = {
          ...wf,
          gateStatus: report.status,
          baselineEligible: decision.eligible,
          promotionAllowed: decision.promotionAllowed,
          overrideRequired: decision.overrideRequired,
          reasons: decision.reasons,
          report,
        };
      }
      if (opt.text) {
        console.log(formatGateText(report) + formatWaivedLines(report));
        console.log("");
        console.log(workflowLine(wf));
      } else {
        console.log(JSON.stringify({
          runId: wf.runId,
          executionStatus: wf.executionStatus,
          gateStatus: wf.gateStatus,
          baselineRunId: wf.baselineRunId,
          baselineEligible: wf.baselineEligible,
          promotionAllowed: wf.promotionAllowed,
          overrideRequired: wf.overrideRequired,
          reasons: wf.reasons,
          waivedFailures: report.waivedFailures || [],
        }, null, 2));
      }
    } else if (opt.text) {
      console.log(formatGateText(report) + formatWaivedLines(report));
    } else {
      console.log(JSON.stringify(report, null, 2));
    }
    process.exit(EXIT[report.status] !== undefined ? EXIT[report.status] : 3);
  } catch (err) {
    console.error(`[gate-cli] ${err && err.stack ? err.stack : String(err)}`);
    process.exit(3);
  }
}
