# Phase 8 Report - Multi-Run Experiments & Design-Space Analysis

> **VLSI Hub answers "which configuration wins?" over a tagged group of runs.**

## 1. BASELINE (what existed before this phase)

Phase 7 delivered safe gate-driven workflow automation: gates, baselines with
promotion history, overrides, append-only audit, and 230/230 passing tests.
What was **missing**:

- No way to compare **groups** of runs (tagged experiments, parameter
  sweeps) - the natural next step per the Phase 7 recommendation (§7).
- Run tags existed in the model (`Run.tags`, run-model §4) but were read-only:
  no persistence API, no editor, no consumer.
- No group-level verdict: "which configuration wins" required manual,
  per-run comparison against the baseline.

## 2. OBJECTIVE

Deliver Phase C from the Phase 7 recommendation: a **pure
`src/analysis/experiments/` engine** - group classification, best-run per tag,
spread/variance, reusing `compareRuns` - **storage-free**, then a UI. **No AI.
No Ṛta. No design mutation. No new comparison logic** - the comparison engine
remains the single source of run-vs-run truth.

## 3. IMPLEMENTATION

### 3.1 Engine - `src/analysis/experiments/` (new, pure ESM, node-testable)

- **`tags.js`** - `GROUP_PREFIXES` (`experiment:` / `exp:` / `group:`),
  `groupNameOfTag`, `experimentGroupOf` (first prefixed tag wins - a run
  belongs to exactly one group), `groupRuns` (deterministic partition, groups
  sorted by name), `orderRuns` (chronological, storage-free twin).
- **`metrics.js`** - `metricValue` (namespaced read, never fabricates 0),
  `rankRuns` (direction-aware via `metricDirections.js`, ties break by runId,
  unknown direction documented as numeric-descending), `spreadStats`
  (count/min/max/mean/stdev/range, sample stdev, 0 for n=1),
  `spreadForRuns`, `bestRunFor` (first present metric key wins), `primaryMetricOf`.
- **`index.js`** - `analyzeExperiments` (machine-readable ExperimentReport),
  `formatExperimentsText` (deterministic human form), re-exports.
  Winner verdict + per-run classification **reuse `compareRuns`**; a malformed
  run is skipped, never fatal; same inputs + same clock → byte-identical JSON.

### 3.2 Storage - no migration (schema stays v2)

`updateRunTags(id, tags)` (`src/storage/runs.js`) rewrites **only** the `runs`
record - issues/paths/clockDomains/artifacts untouched. Exported from
`src/storage/index.js`. `Run.tags` already existed in the model.

### 3.3 UI

- **`src/ExperimentsPage.jsx`** (new) - project → design → block selectors,
  stage chips, summary strip, group cards (winner banner + verdict badge,
  per-run verdict chips, best-first ranking table, spread table), ungrouped
  strip. Wired into the sidebar between Workspace and Live Run.
- **`src/WorkspacePage.jsx`** - tag editor in the run detail (add/remove
  chips, Save → `updateRunTags`), with a hint that `experiment:`-prefixed tags
  group runs on the Experiments page.

### 3.4 Demo data

The golden fixtures now carry experiment tags (`util70`, `util75`, `phys`),
so "Seed demo data" populates the Experiments page immediately.

### 3.5 CLI - `scripts/experiment-cli.mjs`

`--runs` (JSON array) + optional `--baseline` / `--metrics` / `--detail`;
`--text` renders `formatExperimentsText`, `--json` the full report. Exit 0 on
success, 3 on usage/read/engine error.

## 4. TESTS

`tests/experiments.test.js` - **24 new tests**; `tests/storage.test.js` +1
(updateRunTags round-trip + NOT_FOUND). Full suite **255/255 pass**, build
green. Coverage: prefix recognition; first-tag-wins; deterministic partition +
no input mutation; namespaced extraction + NaN/missing handling; direction
ranking (higher/lower/unknown) + tie-break + missing-run exclusion; spread
stats incl. n=1 stdev 0 and empty-null; best-run + primary-metric fallback;
empty input; full report shape (groups/ungrouped/best/ranking/spread); winner
verdict + per-run classification reusing `compareRuns` (IMPROVED/REGRESSED/
MIXED cases); no-baseline → null verdicts; malformed-run robustness;
determinism (same clock → identical JSON); no mutation; summary counts;
custom metric list; text renderer + detail mode.

## 5. EXAMPLES (verified)

```text
$ node scripts/experiment-cli.mjs --runs runs.json --text
Experiments: 7 runs in 3 group(s)
Primary metric: qor.wns

Group: util70 (3 runs)
  Winner: run-improvement · qor.wns = 0.420
  qor.wns: min -0.321 · max 0.420 · mean 0.040 · stdev 0.371 · range 0.741 (n=3)
  ...
```

Winner verdict (util70, best wns 0.420 vs baseline −0.321):

```text
vsBaseline: { runId: "run-improvement", classification: "IMPROVED", ... }
```

## 6. LIMITATIONS

- **Grouping is tag-only** - a run belongs to one group (first prefixed tag);
  there is no multi-membership or tag editor on live-session runs (live runs
  get tags from the session, not the editor).
- **Winner is per primary metric**, not a weighted score - deliberately no
  magic health score; spread/variance shows how close the race is.
- **No storage of reports** - `analyzeExperiments` is computed on demand
  (like gates); nothing is persisted, so history of "the winner at time T" is
  not recorded.
- **No experiment CRUD** - tags are free text; there is no experiment
  registry/description field.

## 7. NEXT PHASE - recommendation

With gates, baselines, workflow safety, audit, and now group-level design-space
analysis, the strongest next step is **A. Physical-design intelligence**
(congestion/CTS/routing/DRC cross-stage correlation - the V3 module map) or
**B. Ṛta constraint integration** (independent module, unblocks the SDC
Checker replacement). Both are larger; a smaller high-value increment is
**experiment persistence** (save/restore the report + winner history over
time). Recommend **B (Ṛta)** next, since constraint health gates the
meaningfulness of every QoR comparison this phase enables.

## 8. FILES

- New: `src/analysis/experiments/{index,tags,metrics}.js`,
  `src/ExperimentsPage.jsx`, `tests/experiments.test.js`,
  `scripts/experiment-cli.mjs`, `docs/experiments.md`, `docs/phase-8-report.md`.
- Modified: `src/storage/runs.js` (`updateRunTags`), `src/storage/index.js`,
  `src/WorkspacePage.jsx` (tag editor), `src/App.jsx` (nav entry,
  v0.8.0), `tests/storage.test.js`, `tests/fixtures/runs/*.json` (demo tags),
  `docs/DESIGN.md` (V1 module map),
  `README.md` (roadmap + features), `package.json` (0.7.0 → 0.8.0).