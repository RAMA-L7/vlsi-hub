# Multi-Run Experiments & Design-Space Analysis

> **VLSI Hub answers "which configuration wins?" over a tagged group of runs.**

Status: **v0.8.0** - Phase 8. Pure engine `src/analysis/experiments/` (no React,
no IndexedDB, no AI) + storage tag support + Experiments UI page + CLI.

---

## 1. Motivation

After Phase 7, VLSI Hub could gate, baseline, and audit individual runs. The
natural next question for a synthesis engineer running a campaign is group
level:

```text
I swept util 70/75 and fanout 128/256.
  → Which configuration wins?
  → How much spread is there inside a configuration?
  → Did the winner beat the accepted baseline?
  → Which of my runs are regressions vs the baseline?
```

Experiments answers all four with the **already-trusted** comparison engine -
no new comparison logic is invented.

---

## 2. Concepts

| Term | Meaning |
|------|---------|
| **Experiment** | a named group of runs sharing a configuration intent |
| **Group** | runs carrying the same experiment tag (`experiment:NAME`) |
| **Winner** | the best run of a group on the primary metric (direction-aware) |
| **Primary metric** | the first requested metric any run of the group carries |
| **Spread** | min / max / mean / stdev / range of a metric across a group |
| **Verdict** | classification of the winner (and of every run) vs the stage baseline |

---

## 3. Grouping - tags

A run joins a group through a tag carrying one of the known prefixes
(`src/analysis/experiments/tags.js`):

```text
experiment:util70   → group "util70"
exp:fanout-128      → group "fanout-128"
group:phys-ct       → group "phys-ct"
baseline / sweep    → NOT a group (no prefix)
```

Rules:

- The **first** prefixed tag in tag order wins - a run belongs to **exactly
  one** group, so counts never double.
- Runs with no prefixed tag are **ungrouped** and reported separately.
- Tags are plain strings; the engine never writes them. In the UI, tag a run
  from the Workspace run detail (Tags editor); `updateRunTags` persists them.

---

## 4. Engine - `analyzeExperiments`

Public surface (`src/analysis/experiments/index.js`):

```js
analyzeExperiments({ runs, baselineRun?, metrics?, now? }) → ExperimentReport
```

Pipeline:

```text
runs (normalized Run objects)
   │
   ▼ 1. partition by tag          groupRuns → groups + ungrouped
   ▼ 2. rank per metric           rankRuns (direction-aware, tie → runId)
   ▼ 3. spread/variance           spreadForRuns (n, min, max, mean, stdev, range)
   ▼ 4. classify vs baseline      compareRuns (REUSED, never re-implemented)
   ▼
ExperimentReport (machine-readable JSON)
```

### 4.1 Report shape

```ts
interface ExperimentReport {
  engine: "experiments-engine"
  version: 1
  timestamp: string                 // ISO, injectable via now?
  runCount: number
  groupCount: number
  ungroupedCount: number
  metrics: string[]                 // requested metric keys (default DEFAULT_METRICS)
  primaryMetric: string | null
  groups: Array<{
    name: string
    runs: string[]                  // run ids, chronological (startedAt ?? createdAt, tie → id)
    count: number
    best: { runId, metric, value } | null
    ranking: { [metric]: Array<{ runId, value }> }   // best-first per metric
    spread: Array<{ metric, count, min, max, mean, stdev, range }>
    perRun: Array<{ runId, classification }> | null  // null without baseline
    vsBaseline: {
      runId, metric, value,
      classification,               // RUN_CLASS - compareRuns verdict of the winner
      summary,                      // buildSummary of the winner-vs-baseline comparison
    } | null
  }>
  ungrouped: string[]
  summary: {
    primaryMetric: string | null
    rankedGroupCount: number        // groups with a rankable winner
    verdictGroupCount: number       // groups with a winner-vs-baseline verdict
    ungroupedCount: number
  }
}
```

### 4.2 Rules

- **Never fabricate a value.** A run missing a metric is absent from that
  metric's ranking and spread - never 0.
- **Direction** comes solely from `metricDirections.js` (single source of
  truth, shared with the comparison engine). Unknown-direction metrics rank
  numerically descending and are documented as such.
- **Ties** break by runId (stable across calls).
- **Determinism** - same inputs + same `now` → byte-identical JSON. Groups
  sorted by name; runs chronological; metrics in request order.
- **Baseline comparisons** reuse `compareRuns(baselineRun, run)`. The winner
  verdict compares the group's best run against the stage baseline; `perRun`
  classifies every run for the "which of mine regressed" view.
- **Best-effort robustness** - a malformed run (null, missing id) is skipped,
  never fatal.

---

## 5. Text rendering - `formatExperimentsText`

Mirrors `formatGateText`: a deterministic human-readable form used by the CLI.

```text
Experiments: 7 runs in 3 group(s)
Primary metric: qor.wns

Group: util70 (3 runs)
  Winner: run-improvement · qor.wns = 0.420
  vs baseline: IMPROVED (run-improvement)
  qor.wns: min -0.321 · max 0.420 · mean 0.040 · stdev 0.371 · range 0.741 (n=3)
  ...
```

`--detail` adds per-run classifications (`run-improvement: IMPROVED`).

---

## 6. Storage

- `runs.tags: string[]` already existed (run-model §4). New:
  `updateRunTags(id, tags)` (`src/storage/runs.js`) - rewrites **only** the
  `runs` record; issues/paths/artifacts are untouched. No schema migration
  needed for tags (Phase 8 keeps tag-based grouping).
- **Phase 10 - persistent experiments** (`src/storage/experiments.js`, schema
  v3): an Experiment is a first-class entity referencing Runs **by id only** -
  runs stay the source of truth and no Run is ever copied into an experiment.
  - `createExperiment({ projectId, name, designId?, blockId?, stage?, objective?, runIds? })`
  - `updateExperiment(id, patch)` - whitelisted fields; `baselineRunId` must
    reference a member run (auto-cleared otherwise); duplicates removed in
    insertion order.
  - `addExperimentRuns` / `removeExperimentRun` / `setExperimentBaseline` /
    `setExperimentObjective` / `setExperimentStatus` (DRAFT → ACTIVE →
    COMPLETED → ARCHIVED) / `deleteExperiment`.
  - `loadExperimentRuns(id)` → `{ experiment, runs, missingRunIds }` - the
    pipeline `IndexedDB → Experiment → run refs → loadRun`. Missing members
    are reported, never fabricated.
  - Listings: `listExperimentsByProject / ByBlock / ByStage`.
- The engine is storage-free by design: it accepts plain run objects, so the
  same code runs in the browser, the CLI, and any future server. `groupName`
  (added in phase 10) makes a persistent experiment's members one group
  regardless of their tags.

---

## 7. CLI - `scripts/experiment-cli.mjs`

```bash
node scripts/experiment-cli.mjs --runs runs.json \
    [--baseline baseline.json] [--metrics qor.wns,qor.area] \
    [--text|--json] [--detail]
```

- `--runs` is a JSON **array** of normalized runs; grouping comes from their
  tags.
- `--text` (default) prints `formatExperimentsText`; `--json` prints the full
  report. Exit code 0 on success, 3 on usage/read/engine error.

---

## 8. UI - Experiments page

`src/ExperimentsPage.jsx`, wired into the sidebar (between Workspace and Live
Run). Reads projects → designs → blocks from IndexedDB, filters runs by stage,
and renders the report:

- **Selector row** - project / design / block + stage chips.
- **Persistent experiments** (phase 10) - create a DRAFT experiment, manage
  membership (add/remove runs), set the baseline and explicit objective
  (primary / secondary / constraints), analyze (runs the pure engine over the
  experiment as one named group) and archive. The tradeoff table classifies
  each member run per objective key vs the baseline - an engineer-facing
  summary, never a hidden score.
- **Summary strip** - runs · groups · ungrouped · primary metric.
- **Group cards** - winner banner (with verdict badge vs baseline), per-run
  verdict chips, best-first ranking table (primary metric starred, winner row
  highlighted), spread table (min/max/mean/stdev/range).
- **Ungrouped strip** - run ids + a hint to tag runs in the Workspace.

Demo seed data carries `experiment:util70` / `experiment:util75` /
`experiment:phys` tags on the golden fixtures, so the page is populated after
one click of "Seed demo data".

---

## 9. Determinism & safety invariants

1. Missing metrics are absent, never 0.
2. Same inputs + same clock → identical JSON.
3. Analysis never mutates input runs.
4. Group membership is unambiguous (first prefixed tag wins).
5. Baseline verdicts always reuse `compareRuns` - no parallel classification
   logic that could drift.
6. A malformed run never sinks the report.

---

## 10. Files

- New: `src/analysis/experiments/{index,tags,metrics}.js`,
  `tests/experiments.test.js`, `src/ExperimentsPage.jsx`,
  `scripts/experiment-cli.mjs`, `docs/experiments.md`, `docs/phase-8-report.md`.
- Modified: `src/storage/runs.js` (`updateRunTags`), `src/storage/index.js`
  (export), `src/WorkspacePage.jsx` (tag editor in run detail),
  `src/App.jsx` (nav + version), `tests/storage.test.js` (updateRunTags),
  `tests/fixtures/runs/*.json` (demo tags), `package.json` (0.8.0),
  `README.md`, `docs/DESIGN.md`.