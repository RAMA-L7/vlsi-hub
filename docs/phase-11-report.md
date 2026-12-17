# Phase 11 - Signoff Readiness Cockpit

Status: **COMPLETE** · version **0.11.0**

> VLSI Hub is a signoff **evidence and readiness cockpit**, not a golden
> signoff engine. It collects, normalizes, tracks, compares and explains
> signoff evidence produced by EDA tools (PrimeTime, Tempus, Innovus, ICC2,
> Calibre, Voltus, ...). No DRC/LVS/extraction/IR/EM/formal/foundry checking is
> implemented or attempted.

## BASELINE

| | |
|---|---|
| Tests (before) | 330/330 pass |
| Build (before) | green (v0.10.0) |

## IMPLEMENTATION

| Area | Detail |
|---|---|
| Evidence model | `src/analysis/signoff/evidence.js` - `SignoffEvidence` shape (domain, check, status, metric, value, scenario(s), required, sourceTool/Artifact, artifactId, sha256, lifecycle, message); statuses PASS / FAIL / NOT_AVAILABLE / NOT_EVALUATED; `evidenceProvenance` (metricSources → artifact-type match → run tool → null); `lifecycleOf` → CURRENT / SUPERSEDED / MISSING / INVALID |
| Domains | `src/analysis/signoff/domains.js` - TIMING, PHYSICAL, POWER, CONSTRAINTS with canonical check definitions (count/slack/threshold/limit/scenario/external kinds); `DEFAULT_SIGNOFF_CONFIG` (setup/hold required, DRC/antenna required, IR-drop required, thresholds/limits = none invented); `normalizeConfig` validates names + required∩optional; scenarioCoverage auto-included (informational, required when `requiredScenarios` configured) |
| Readiness | `src/analysis/signoff/readiness.js` - `evaluateReadiness({run, config})` → per-domain status + checks + blockers; classification READY / NOT_READY / INCOMPLETE / NOT_EVALUATED with explicit rules; required-but-unverifiable (NOT_AVAILABLE or NOT_EVALUATED) → INCOMPLETE; missing evidence never PASS, never 0; reuses `metricValue` accessor |
| Scenario handling | `normalizeScenario` in adapter contract (mode/voltage/temperature heuristics, e.g. `ss_0p72V_125C`); `Scenario :` banners extracted in timing + qor adapters; multi-artifact ingest merges into `run.scenarios` (deduped, order-preserved, never collapsed); persisted via `persistRun` and served by `loadRun` |
| Coverage | `src/analysis/signoff/coverage.js` - per-domain evaluated/total + transparent ratio; deliberately no global percentage |
| Comparison | `src/analysis/signoff/compare.js` - `compareReadiness(prev, curr)` per-check transitions: UNCHANGED / REGRESSED / RESOLVED / EVIDENCE_LOST / EVIDENCE_GAINED / STALE / CHANGED; evidence loss ≠ regression; overall transition from classification pairs |
| Gates | `src/analysis/signoff/gates.js` - `signoffGateContribution` maps required checks to gate vocabulary; `onMissingRequired: INCOMPLETE` (default) → NOT_EVALUATED, `FAIL` only when explicitly configured; GatePanel unchanged |
| Experiments | `src/analysis/signoff/experiments.js` - `readinessByExperiment`: categorical per-run readiness, no numeric ranking |
| Live behavior | readiness is a pure function of current normalized data - re-evaluation on report arrival updates status; artifact replacement → STALE/SUPERSEDED via lifecycle; no READY claim before all required evidence exists |
| UI | `src/SignoffCockpitPage.jsx` (Signoff page - run selector, readiness header, per-domain evidence cards with coverage, scenario chips, provenance lines, blockers, compare-vs-baseline with transition counts, Ṛta launch card, no fake scores) + `src/SignoffCard.jsx` (compact card in Workspace Run Detail with [Open Signoff Cockpit]) |
| Docs | `docs/signoff-readiness.md` (13 sections, explicit "not a golden signoff engine"), `docs/signoff-evidence.md` (per-tool audit: PT/Tempus/OpenSTA SUPPORTED, DC/Innovus/ICC2/OpenROAD PARTIAL, Calibre/Pegasus/Voltus/RedHawk UNAVAILABLE, Ṛta EXTERNAL), `docs/phase-11-report.md` |

## TESTS

| | |
|---|---|
| Existing | 330 |
| New (signoff) | 38 |
| New (adapter scenario) | +4 |
| New (storage ingest scenario) | +2 |
| **Total** | **374 - all pass** |
| Build | green |
| Performance | readiness is a pure O(checks) pass over normalized data (asserted: 1 MB payload ignored, evaluation < 50 ms); no report parsing inside the readiness engine |

## EXAMPLES

1. **Fully ready run** - setup/hold met, DRC 0, antenna 0, IR-drop policy
   configured → READY, no blockers.
2. **Missing evidence** - no DRC metric → PHYSICAL check `NOT_AVAILABLE`
   (value `null`, never 0), domain INCOMPLETE, blocker listed with the
   artifact gap.
3. **Signoff regression** - WNS 0.12 → −0.50 → TIMING FAIL, overall
   READY → NOT_READY (REGRESSED).
4. **Evidence loss** - a passing DRC check vanishes from the next run →
   EVIDENCE_LOST, never REGRESSED.
5. **Multiple timing scenarios** - `ss_0p72V_125C`, `ff_0p88V_-40C`,
   `tt_0p80V_25C` preserved as a list (never collapsed); with
   `requiredScenarios` configured, a missing corner keeps TIMING INCOMPLETE
   and names the missing scenario.
6. **Live report arrival** - run starts with only WNS → PHYSICAL INCOMPLETE;
   DRC/antenna reports arrive → PHYSICAL PASS → READY (EVIDENCE_GAINED).
7. **Experiment readiness comparison** - RUN_1 READY, RUN_2 NOT_READY,
   RUN_3 INCOMPLETE - categorical rows, no scores, no ranking.

## LIMITATIONS

**BLOCKING** - none for the stated scope.

**NON-BLOCKING** - antenna and IR-drop evidence are UNAVAILABLE (no
adapters/patterns), so the default config honestly keeps such runs INCOMPLETE;
scenario info only exists when reports carry scenario banners; thresholds and
power limits are design-specific policy (none invented by default);
constraint evidence remains external (Ṛta launch-only).

**FUTURE** - power adapters (Voltus/RedHawk IR-drop reports, PrimeTime PX),
signoff DRC/LVS ingestion (Calibre/Pegasus), per-scenario timing reports as
first-class evidence items, config UI for thresholds/limits/requiredScenarios
(currently configuration is code-level via `normalizeConfig`).

## NEXT PHASE (recommended)

**A. Physical-region / congestion intelligence** - per-region congestion
maps, per-clock physical grouping, cross-stage correlation, on top of the
v0.10 foundation; closes the gap between "congestion regression" and "where
exactly is the design congested".

Honorable mention: **E. Power/IR-drop intelligence** - first adapter that
fills a `UNAVAILABLE` cell in the signoff audit (Voltus/RedHawk-style IR-drop
reports) and converts today's honest INCOMPLETE into real readiness signal.

B (multi-corner timing), C (CI/remote execution), D (experiment optimization)
remain valuable but depend on deployment context or on A/E evidence.

Nothing is implemented beyond this phase without explicit direction.
