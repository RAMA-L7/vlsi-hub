// experiment-cli - multi-run experiment / design-space analysis from the
// command line. Pure Node, no browser APIs; the same engine the UI uses.
//
// Usage:
//   node scripts/experiment-cli.mjs \
//       [--runs runs.json | --run run1.json --run run2.json | --dir runs-dir] \
//       [--baseline baseline.json] [--metrics qor.wns,qor.area] \
//       [--text | --json] [--detail]
//
// runs.json is an ARRAY of normalized Run objects (docs/run-model.md §4).
// Grouping is driven by run tags: experiment:NAME | exp:NAME | group:NAME.
//
// Exit codes:
//   0  report produced (even with 0 runs)
//   3  usage / read / engine error

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { analyzeExperiments, formatExperimentsText, DEFAULT_METRICS } from "../src/analysis/experiments/index.js";
import { buildRunFromDir } from "./upload-cli.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function resolveInputPath(p) {
  const cwdPath = path.resolve(process.cwd(), p);
  if (existsSync(cwdPath)) return cwdPath;
  return path.resolve(root, p);
}

function readJson(p) {
  try {
    return JSON.parse(readFileSync(resolveInputPath(p), "utf8"));
  } catch (err) {
    console.error(`[experiment-cli] cannot read ${p}: ${err.message}`);
    process.exit(3);
  }
}

function loadRunsFromDir(dirPath, excludePath) {
  const resolved = resolveInputPath(dirPath);
  const stat = statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${dirPath}`);
  }
  const entries = readdirSync(resolved, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const runs = [];
  const excluded = excludePath ? path.resolve(excludePath) : null;

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(resolved, entry.name);
    if (excluded && path.resolve(full) === excluded) continue;

    if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) {
      const parsed = JSON.parse(readFileSync(full, "utf8"));
      if (Array.isArray(parsed)) {
        runs.push(...parsed);
      } else if (parsed && typeof parsed === "object" && (parsed.metrics || parsed.id)) {
        runs.push(parsed);
      }
    } else if (entry.isDirectory()) {
      const subJson = path.join(full, "run.json");
      if (existsSync(subJson)) {
        const parsed = JSON.parse(readFileSync(subJson, "utf8"));
        if (parsed && typeof parsed === "object") runs.push(parsed);
      } else {
        try {
          const { run } = buildRunFromDir(full, { id: entry.name });
          if (!Array.isArray(run.tags) || !run.tags.some((t) => /^(?:experiment|exp|group):/i.test(t))) {
            run.tags = [...(run.tags || []), `experiment:${entry.name}`];
          }
          runs.push(run);
        } catch {
          // ignore empty or non-run subdirectories
        }
      }
    }
  }
  return runs;
}

const args = process.argv.slice(2);
const opt = { text: false, detail: false, runFiles: [], dirs: [] };
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--runs") opt.runs = args[++i];
  else if (a === "--run") opt.runFiles.push(args[++i]);
  else if (a === "--dir") opt.dirs.push(args[++i]);
  else if (a === "--baseline") opt.baseline = args[++i];
  else if (a === "--metrics") opt.metrics = args[++i];
  else if (a === "--text") opt.text = true;
  else if (a === "--json") opt.text = false;
  else if (a === "--detail") opt.detail = true;
  else if (a === "--help") {
    console.log("Usage: node scripts/experiment-cli.mjs [--runs runs.json | --run r1.json --run r2.json | --dir runs-dir] [--baseline baseline.json] [--metrics a,b] [--text|--json] [--detail]");
    process.exit(0);
  } else {
    console.error(`[experiment-cli] unknown argument: ${a}`);
    process.exit(3);
  }
}

if (!opt.runs && opt.runFiles.length === 0 && opt.dirs.length === 0) {
  console.error("[experiment-cli] --runs, --run, or --dir is required");
  process.exit(3);
}

try {
  const runs = [];
  if (opt.runs) {
    const arr = readJson(opt.runs);
    if (!Array.isArray(arr)) {
      console.error("[experiment-cli] --runs must be a JSON array of runs");
      process.exit(3);
    }
    runs.push(...arr);
  }
  for (const rf of opt.runFiles) {
    const item = readJson(rf);
    if (Array.isArray(item)) runs.push(...item);
    else if (item && typeof item === "object") runs.push(item);
    else {
      console.error(`[experiment-cli] --run file must contain a run object: ${rf}`);
      process.exit(3);
    }
  }
  const baselinePath = opt.baseline ? resolveInputPath(opt.baseline) : null;
  for (const d of opt.dirs) {
    runs.push(...loadRunsFromDir(d, baselinePath));
  }

  const baselineRun = opt.baseline ? readJson(opt.baseline) : null;
  const metrics = opt.metrics
    ? opt.metrics.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_METRICS;

  const report = analyzeExperiments({ runs, baselineRun, metrics });
  if (opt.text) {
    console.log(formatExperimentsText(report, { detail: opt.detail }));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
  process.exit(0);
} catch (err) {
  console.error(`[experiment-cli] ${err && err.stack ? err.stack : String(err)}`);
  process.exit(3);
}
