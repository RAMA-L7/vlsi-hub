# Phase 6 - CI / Regression Gates & QoR Quality Enforcement - Report

> VLSI Hub now answers the decision question - **"is this run acceptable?"** -
> deterministically: a pure gate engine turns each run into a categorical
> verdict (PASS / PASS_WITH_WARNINGS / FAIL / INCOMPLETE / NOT_EVALUATED) from
> declared QoR targets, explicit baseline-regression tolerances, and the run's
> own metrics - with every number traceable to a source artifact. No AI, no
> magic scores, no percentages, no fabricated metrics.

Status: **Implemented and verified.** 36 new tests (35 in `tests/gates.test.js`
+ 1 precedence regression in `tests/live-ingestion.test.js`) and the full
199-test suite pass; `npm run build` is green. Engine lives in
`src/analysis/gates/`, documented in [regression-gates.md](./regression-gates.md).

---

## 1. BASELINE (what existed before this phase)

Phases 1–5 delivered the static + live analysis workspace:

| Area | Delivered |
|---|---|
| Comparison | `compareRuns` → `metricChanges` with `IMPROVED/REGRESSED/UNCHANGED/NOT_AVAILABLE`, `RUN_CLASS`, `METRIC_CLASS`, direction from `metricDirections.js` (single source of truth) |
| Correlation | `correlateRuns` → evidence-based cross-domain rules with `STRENGTH` + investigation |
| Targets | `setTargets`/`getTargets` persisted flat `metric → number` in `qorTargets` |
| Baselines | per block+stage baseline run persisted and loaded by both pages |
| Live engine | `mergeRun` identity merge; a persisted NON-BLOCKING caveat: last-write-wins artifact ordering let a later log line overwrite a QoR-report value |

**The gap this phase closes:** analysis said *what changed* and *what appears
related*, but never **whether the run is acceptable**. No verdict, no CI story,
no machine-readable report, no exit codes, no enforcement of declared targets,
and the live-merge caveat was explicitly carried forward unresolved.

---

## 2. OBJECTIVE

A gate engine with:

- **Categorical verdicts** - PASS, PASS_WITH_WARNINGS, FAIL, INCOMPLETE,
  NOT_EVALUATED (with REGRESSED / IMPROVED / MIXED reported at the gate level).
- **Two gate kinds** - TARGET (`metric OP value`) and BASELINE (regression vs
  the stage baseline with an explicit `allowedRegression`).
- **Determinism & traceability** - every gate carries its value, bound,
  outcome, explanation, and source provenance.
- **Missing data is never zero** - a metric that never arrived is
  NOT_EVALUATED; a live run is INCOMPLETE until terminal.
- **No magic numbers** - direction comes only from `metricDirections.js`;
  tolerance only from explicit config.
- **Machine + human output** - JSON report and text report, plus a Node CLI
  with CI exit codes.
- **UI** - an Engineering Gates panel (Workspace run detail + Live Run page)
  with a simple config table. No UI redesign.

---

## 3. IMPLEMENTATION

### 3.1 Metric source precedence (resolves the Phase 5 caveat)

`src/ingestion/live/sourcePrecedence.js` defines an explicit precedence table:

| Level | Source | Kind |
|---|---|---|
| 6 | `qor_rpt` | QoR report |
| 5 | `timing_rpt` | timing report |
| 4 | `physical_rpt` | reserved |
| 3 | `metrics` | structured output |
| 2 | `log` | log-derived |
| 1 | `unknown` | - |

`mergeRun(run, parse, { source })` now accepts a metric only when the new
source's level is >= the existing value's level (equal = last-write-wins) and
only stores finite numbers. Provenance is recorded in `run.metricSources =
{ ns: { metric: { sourceType, sourceKind, sourceLevel, sourceArtifactId } } }`
and persisted with the run record; the session pins `sourceArtifactId` to the
persisted artifact id on first persist. Static runs fall back to a
deterministic best-effort attribution from `run.artifacts`.

Also fixed: `detectAdapter` was classifying the QoR report fixture as `log`
(both at 0.8 confidence). The `qor_rpt` detector now treats assignment-form
report headers (`WNS = …`, `Design area: …`) as strong (0.92) so a real QoR
report is attributed to `qor_rpt` - never hijacking timing reports (`WNS (ns):`
is not a match).

### 3.2 Gate engine - `src/analysis/gates/` (new, pure ESM, node-testable)

- `gateResults.js` - `GATE_STATUS`, `metricValue` (missing/NaN → `undefined`),
  `resolveMetricSource` (provenance or deterministic fallback).
- `gateRules.js` - `OPERATORS`, `defaultOperator` (derived from metric
  direction; no direction ⇒ no default ⇒ structured error), `normalizeTargets`,
  `normalizeBaselineRules`, `GateConfigError`.
- `evaluateTargets.js` - per-target PASS/FAIL/NOT_EVALUATED; exact boundary is a
  PASS.
- `evaluateBaseline.js` - regression in absolute units vs the baseline via the
  shared `compareRuns`; `allowedRegression` boundary is a PASS; no baseline →
  NOT_EVALUATED.
- `evaluateCompleteness.js` - terminal ⇒ COMPLETE, else INCOMPLETE.
- `classifyGate.js` - strict verdict precedence (§11 of the doc): no config →
  NOT_EVALUATED; blocking FAIL → FAIL; any NOT_EVALUATED → INCOMPLETE (live) /
  NOT_EVALUATED (terminal); non-blocking FAIL → PASS_WITH_WARNINGS; else PASS.
- `index.js` - `evaluateGate({ run, baselineRun, config, now })` composes all
  of the above, attaches correlation evidence for failed gates, and emits the
  machine-readable GateReport.
- `reportText.js` - `formatGateText(report)` human-readable output.

### 3.3 Storage - no new architecture

The existing `qorTargets` record now holds `targets` (number **or**
`{ operator, value, blocking }` entries) **and** `baselineRules`
(`{ metric, allowedRegression, blocking }`). `setGateConfig` /
`getGateConfig` / `setBaselineRules` added; `setTargets` / `getTargets` stay
backward compatible (`setTargets` preserves baseline rules, and vice versa).
`runs` records persist `metricSources`.

### 3.4 CLI - `scripts/gate-cli.mjs`

`node scripts/gate-cli.mjs --run run.json [--baseline baseline.json] [--config config.json] [--text|--json]`

| Exit | Meaning |
|---|---|
| 0 | PASS / PASS_WITH_WARNINGS |
| 1 | FAIL |
| 2 | INCOMPLETE / NOT_EVALUATED |
| 3 | usage / config / engine error |

Verified live: FAIL=1, PASS=0, NOT_EVALUATED=2, bad usage=3, missing file=3.

### 3.5 UI - `src/GatePanel.jsx` (shared)

- Verdict badge, counts, "live run - verdict may change" hint, per-gate rows
  with source kind, related correlation evidence, structured config errors.
- **Configure gates** modal: target rows (`metric | operator | value |
  blocking`) and baseline-rule rows (`metric | allowed Δ | blocking`) with
  add/remove and client-side validation; saves via `setGateConfig`.
- Wired into the Workspace run detail and the Live Run page (re-evaluates on
  every UI poll, so a running run shows INCOMPLETE until its required data
  arrives).

---

## 4. VERIFICATION

- **`node --test "tests/*.test.js"`** - **199/199 pass** (163 prior + 36 new).
- **`npm run build`** - green.
- New `tests/gates.test.js` matrix: target defaults/objects/boundaries/missing
  data/structured errors; baseline allowed-regression/improvement/boundary/
  missing-both-sides/no-baseline/direction-less-rule; verdicts (no config,
  FAIL-priority, live INCOMPLETE vs terminal NOT_EVALUATED, warnings, pass);
  correlation evidence on failure; source precedence (higher wins, later lower
  rejected, equal = last-write-wins, missing/NaN never writes, legacy no-source
  last-write-wins); invariants (summary consistency, deterministic ids and
  reports, `metricValue` safety, text report); gate-config persistence
  (round-trip + cross-preservation); performance (120 gates < 500 ms, ~1 ms
  observed).
- New regression test in `tests/live-ingestion.test.js`: after the QoR report
  establishes `physical.utilizationPct = 71.5`, a later log line of 70.2 must
  **not** overwrite it and provenance stays `qor_rpt` - the Phase 5 caveat,
  closed end-to-end.

---

## 5. CAVEATS (V1)

- **BLOCKING:** none for the gate engine itself. Browser live-watching remains
  Chromium-only (unchanged from Phase 5).
- **NON-BLOCKING:**
  - `physical_rpt` is a reserved precedence level but has no adapter yet.
  - Static-run provenance is a best-effort artifact attribution (live runs
    record exact provenance).
  - The config table validates locally and surfaces engine errors, but there is
    no per-target quick-add from the metric grid yet.
  - Gate config is per `blockId:stage`; no project-wide "policy" templates yet.

---

## 6. FILES

| Path | Role |
|---|---|
| `src/analysis/gates/*` | engine (results, rules, evaluators, classifier, text, index) |
| `src/ingestion/live/sourcePrecedence.js` | precedence table + kinds |
| `src/ingestion/live/liveRun.js` | precedence-aware merge, `metricSources` |
| `src/ingestion/live/session.js` | source passing + provenance pinning |
| `src/adapters/index.js` | strengthened QoR-report detection |
| `src/storage/targets.js` | gate config persistence (targets + baselineRules) |
| `src/storage/runs.js` | persists `metricSources` |
| `src/GatePanel.jsx` | gates UI + config modal |
| `src/WorkspacePage.jsx`, `src/LiveRunPage.jsx` | panel wiring |
| `scripts/gate-cli.mjs` | CI CLI with exit codes |
| `tests/gates.test.js` | 35 tests, full matrix |
| `tests/live-ingestion.test.js` | precedence regression test |
| `docs/regression-gates.md` | full spec (new) |
| `docs/run-model.md`, `docs/live-ingestion.md`, `docs/phase-5-report.md` | updated |

---

## 7. NEXT PHASE - recommendation

The gate engine is complete and verified; this phase **deliberately does not**
implement what comes next. Recommended priorities, in order:

**A. Automated gate-driven actions.** Wire verdicts to actions in the live
session: auto-mark-fail on a blocking FAIL, auto-set-baseline on a clean PASS,
and a guard that refuses to set a regressing run as baseline. This is the first
consumer that lets the gates *do* something, and it is small - the verdicts and
storage hooks already exist.

**B. Physical-design intelligence.** Add a `physical_rpt` adapter (congestion,
DRC, CTS, routing metrics) - it slots into the reserved precedence level 4 and
opens physical regression gates that the fixtures only simulate today.

**C. CI integration docs & golden configs.** Example `.github/workflows` /
pipeline snippets running `gate-cli.mjs`, plus a versioned sample gate config
per stage to copy into projects.

**D. Policy templates.** Project-wide gate-config templates applied to all
stages/blocks, with per-block overrides.

This report recommends **A** - and deliberately does not implement it.
