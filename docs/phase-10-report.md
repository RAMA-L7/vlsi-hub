# Phase 10 - Persistent Experiments + Physical-Design Intelligence Foundation

Status: **COMPLETE** · version **0.10.0**

## BASELINE

| | |
|---|---|
| Tests (before) | 264/264 pass |
| Build (before) | green (v0.9.0) |

## PART A - Experiment Persistence

| | |
|---|---|
| Schema | `DB_VERSION` 2 → 3: new `experiments` store (indexes: projectId, designId, blockId, stage, status); migration v2→v3 in `src/storage/migrations.js` |
| Storage | `src/storage/experiments.js` - `createExperiment`, `getExperiment`, `updateExperiment` (whitelisted fields), `addExperimentRuns` / `removeExperimentRun` (dedupe, insertion order), `setExperimentBaseline` (must be a member - auto-cleared otherwise), `setExperimentObjective` (primary/secondary/constraints, shape-validated), `setExperimentStatus` (DRAFT/ACTIVE/COMPLETED/ARCHIVED), `deleteExperiment`, `listExperimentsByProject/Design/Block/Stage`, `loadExperimentRuns` (full runs via `loadRun`; missing members reported in `missingRunIds`, never fabricated). Exported from `src/storage/index.js` |
| Engine | `analyzeExperiments` gained `groupName` - a persistent experiment's members form one group regardless of tags; analysis logic untouched (still runs → refs → `loadRun` → `analyzeExperiments` → report) |
| UI | `src/ExperimentsPage.jsx` - Persistent Experiments panel: create DRAFT experiment, add/remove runs, set/clear baseline, edit objective, status buttons, archive/delete, Analyze (report via `GroupCard`) + tradeoff table |
| Tests | `tests/experiment-storage.test.js` - 13 tests: create/load, validation, statuses, membership (out-of-order import, duplicates), baseline invariant, objective shape, reload persistence, project isolation, missing run, delete-without-touching-runs, archive |

## PART B - Physical-Design Intelligence

| | |
|---|---|
| Metrics | `src/analysis/physical/physicalMetrics.js` - registry of run-model `physical.*` keys only; units; percentage-metric set; `STAGE_PHYSICAL_METRICS` + `relevantForStage` (floorplan/placement/CTS/routing/signoff). Adapter coverage audit: `docs/physical-metrics.md` (SUPPORTED/PARTIAL/UNAVAILABLE per tool, evidence-based) |
| Stage awareness | Relevance is a label, never a score; non-relevant metrics still reported and flagged |
| Comparison | `comparePhysicalMetrics` (reuses `compareMetrics`; adds stage, unit, `deltaPp`, `relativePct`), `physicalMetricAnalysis`, `congestionAnalysis`/`wireLengthAnalysis`/`drcAnalysis` (absolute pp delta vs relative % are separate fields; missing DRC ≠ 0), `mostRegressedPhysicalMetric` |
| Classification | `physicalVerdict` → REGRESSION / IMPROVEMENT / MIXED / UNCHANGED / NO_EVIDENCE; per-metric via `classifyPhysicalMetric` (direction table = single source of truth) |
| Correlation | `correlatePhysicalTiming` (PHYSICAL_TIMING_CORRELATION with affected clocks + net-delay analysis) and `correlatePhysicalIssues` (PHYSICAL_ISSUES_CORRELATION) - no evidence → no correlation; never claims causality |
| Investigation | `physicalInvestigation` - ranked hints, every one reason-backed and artifact-traceable; no generic "optimize placement", no automatic fixes |
| Provenance | `physicalSourceArtifact` / `physicalProvenance` - explicit `metricSources` precedence, then per-metric preferred source type |
| Experiment integration | `experimentTradeoffs` / `objectiveKeys` - explicit objectives (primary/secondary/constraints), per-run classification vs baseline, TRADEOFF summary without a winner |
| UI | `src/PhysicalDesignPanel.jsx` in Workspace Run Detail - stat grid (Util/Conj/WL/DRC) with deltas + classification chips, verdict banner, related timing, INVESTIGATE list, artifact provenance |

## TESTS

| | |
|---|---|
| Existing | 264 |
| New (experiment storage) | +13 |
| New (physical) | +15 |
| **Total** | **292 - all pass** |
| Build | green |
| Performance | Map/Set-based lookups (metrics by key, path clusters, membership dedupe); no O(n²) path analysis; deterministic ordering everywhere |

## EXAMPLES

1. **Physical regression** - `run-phys-base → run-phys-regress`: congestion
   32 % → 50 % → `CONGESTION_REGRESSION`, `+18 pp` (deltaPp) vs `+56.2 %`
   (relative) reported separately; DRC 12 → 27 `REGRESSED`; verdict
   `PHYSICAL_REGRESSION`; hints: congestion → wirelength → DRC.
2. **Physical improvement** - congestion down, wirelength down → `PHYSICAL_IMPROVEMENT`
   with a "confirm the improvement is expected" hint.
3. **Timing + physical correlation** - WNS −0.10 → −0.62 with congestion +6.6 pp
   and wirelength +270K → `PHYSICAL_TIMING_CORRELATION` evidence including
   affected clocks (clk_core cluster) and net-delay growth.
4. **Utilization experiment tradeoff** - RUN_B: WNS worse · congestion worse
   · area better → `TRADEOFF` row, no run declared best.
5. **Missing physical data** - run without a DRC metric → `NOT_AVAILABLE`
   (never 0); physicalVerdict → `NO_PHYSICAL_EVIDENCE`; no correlation emitted.

## LIMITATIONS

**BLOCKING** - none for the stated scope.

**NON-BLOCKING** - `peakCongestion`/`densityPct`/`antennaViolations`/
`unconnectedPins` have no adapter patterns; signoff DRC not parsed; metric
provenance falls back to best-effort when runs lack `metricSources`.

**FUTURE** - per-region congestion analysis, routing-derived net-delay models,
signoff DRC/LVS ingestion, physical dictionary extensions (each needs patterns
+ audit row + tests).

## NEXT PHASE (recommended)

Based on evidence from this phase:

**A. Physical-design deep analysis** - congestion maps/regions, per-clock
physical grouping, cross-stage correlation (V3 target; the foundation is in
place). Runner-up: **B. Signoff cockpit** (DRC/LVS/IR/EM ingestion closes the
biggest `UNAVAILABLE` cells in the audit). C/D (CI/remote execution, advanced
experiment optimization) remain valuable but depend on deployment context.

Nothing is implemented beyond this phase without explicit direction.
