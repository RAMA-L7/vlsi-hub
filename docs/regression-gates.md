# Engineering Gates - CI / Regression Gates & QoR Quality Enforcement

> VLSI Hub answers one question per run: **"Is this run acceptable?"** - not a
> magic score, not a vibes-based sentiment, but a deterministic, stage-aware,
> evidence-backed verdict computed from the normalized Run, the stage baseline,
> and an explicit gate configuration. No AI. No percentages. No fabricated
> metrics. Categorical verdicts only.

Status: **Implemented - Phase 6 (V1).** Engine lives in `src/analysis/gates/`
(pure ESM, no React, runs under `node --test` and from the CLI). UI lives in
`src/GatePanel.jsx`. Configuration is persisted in the existing `qorTargets`
store - **no new DB architecture**.

---

## 1. Objective & scope

- Determine whether a run **meets declared quality targets** and does **not
  regress** beyond a declared tolerance against the stage baseline.
- Produce a **categorical verdict**: `PASS`, `FAIL`, `REGRESSED` (a blocking
  baseline regression is a FAIL), `IMPROVED` (a blocking-improvement scenario is
  still PASS), `MIXED` (PASS / PASS_WITH_WARNINGS semantics), `INCOMPLETE`
  (live run, required data still missing), `NOT_EVALUATED` (no config, or a
  completed run whose required data never arrived).
- Be **machine-readable** (JSON report + CI exit codes) and **human-readable**
  (text report).
- Never fabricate: a missing metric is **never** treated as zero; an unknown
  metric direction is **never** guessed.

Out of scope for V1: automated fixing, LLM judgement, magic health scores,
backend services, new storage architecture.

## 2. Definitions

| Term | Meaning |
|---|---|
| Gate | One declarative quality/regression check against the run |
| GateResult | The outcome of evaluating one gate (see §10) |
| GateReport | The machine-readable document for one evaluation (§19) |
| Verdict | The overall run classification (§5) |
| Target | A QoR bound, e.g. `qor.wns >= -0.1`, with `blocking` flag |
| Baseline rule | A regression bound vs the stage baseline, e.g. `qor.wns` may regress ≤ 0.1 ns |
| Blocking | A gate whose FAIL forces the run to FAIL |
| allowedRegression | The largest acceptable regression in the metric's **absolute units** |
| Stage scope | Gates are configured and evaluated **per stage** (synthesis, placement, …) |

## 3. What a gate is

A gate is the smallest unit of "acceptable". Two kinds:

1. **Target gate** - the run's metric must satisfy `metric OP value` (e.g.
   `qor.wns >= -0.1`).
2. **Baseline gate** - the run's metric must not regress beyond
   `allowedRegression` in the metric's own units against the stage baseline
   (direction from the comparison engine's `metricDirections`, the single
   source of truth).

Both produce identical `GateResult` shapes so the classifier is uniform.

## 4. Gate types

| Type | Config | Verdict sources | Blocking default |
|---|---|---|---|
| `TARGET` | `{ metric, operator, value, blocking }` | run metrics | `true` |
| `BASELINE` | `{ metric, allowedRegression, blocking }` | run vs baseline (`compareRuns`) | `true` |

## 5. Verdicts

| Verdict | Meaning |
|---|---|
| `PASS` | All gates met |
| `PASS_WITH_WARNINGS` | All **blocking** gates met; ≥ 1 non-blocking gate failed |
| `FAIL` | ≥ 1 **blocking** gate failed |
| `INCOMPLETE` | Run not terminal and required data still missing (NOT_EVALUATED present) |
| `NOT_EVALUATED` | No gates configured, **or** run is terminal but a required metric never arrived |

A regression on a baseline rule is a FAIL (`REGRESSED` is reported on the
GateResult, the verdict is FAIL). A blocking gate that improves is a PASS
(`IMPROVED` reported on the GateResult).

## 6. Stage scope

Config is stored per `blockId:stage` in the existing `qorTargets` store.
Evaluating a placement run uses placement targets and the placement baseline -
never synthesis gates. `getGateConfig(blockId, stage)` / `setGateConfig` keep
this explicit.

## 7. Missing required data is not failure - it's INCOMPLETE/NOT_EVALUATED

Example: a gate requires `physical.drcViolations <= 0`, but the run produced no
physical/DRC report.

- The run is still running → that gate is `NOT_EVALUATED` and the verdict is
  **`INCOMPLETE`** (live gates, §18).
- The run is terminal and the metric never arrived → that gate is
  `NOT_EVALUATED` and the verdict is **`NOT_EVALUATED`**.
- Never does the missing metric become `0` and evaluate as a PASS.

## 8. Metric source precedence

A normalized metric can be observed from several artifacts. When a lower-quality
source is re-parsed later it **must not overwrite** the value already
established by a higher-quality source. Precedence is explicit
(`src/ingestion/live/sourcePrecedence.js`), by adapter/report contract:

| Level | Source type | Kind |
|---|---|---|
| 6 | `qor_rpt` | dedicated QoR report |
| 5 | `timing_rpt` | dedicated timing report |
| 4 | `physical_rpt` | dedicated physical report (reserved; no adapter yet) |
| 3 | `metrics` | structured tool output |
| 2 | `log` | log-derived metric |
| 1 | `unknown` | no contract |

Rules:

- A metric is stored with its source provenance (`run.metricSources`):
  `{ sourceType, sourceKind, sourceLevel, sourceArtifactId }`.
- A new parse is accepted only if `newLevel >= existing.sourceLevel`
  (equal precedence = last-write-wins).
- A lower-precedence value that is rejected fires **no** `metric_changed`
  event and never changes the stored value.
- Live runs record provenance; static runs fall back to a deterministic
  best-effort attribution from the run's artifacts (first artifact of the
  highest-precedence type that could supply the metric). The gate explanation
  always shows the source kind.

## 9. Completeness

`evaluateCompleteness(run)` → `{ complete, status }`. Terminal statuses
(`completed`, `failed`, `aborted`) are COMPLETE; `running`/`discovered`/missing
are INCOMPLETE. Completeness only decides whether a NOT_EVALUATED gate yields
`INCOMPLETE` vs `NOT_EVALUATED` (§5). A fully-evaluated live run with all gates
met is PASS even while still running.

## 10. GateResult schema

```js
{
  id: "target:qor.wns" | "baseline:qor.wns",  // deterministic
  type: "TARGET" | "BASELINE",
  metric: "qor.wns",
  // TARGET:
  operator: ">=", expected: -0.1,
  // BASELINE:
  baselineValue: -0.08, delta: -0.34, allowedRegression: 0.1,
  classification: "IMPROVED" | "ALLOWED_REGRESSION" | "REGRESSED" | "UNCHANGED",
  actual: -0.42,
  status: "PASS" | "FAIL" | "NOT_EVALUATED",
  blocking: true, severity: "blocking" | "warning",
  reason: "metric \"qor.wns\" not observed in this run",  // NOT_EVALUATED only
  explanation: "qor.wns = -0.42, target >= -0.1 → violated",
  source: { sourceType, sourceKind, sourceLevel, sourceArtifactId },
}
```

## 11. Verdict precedence

`classifyGate` decides strictly in this order:

1. **No gates configured** → `NOT_EVALUATED` (`hasConfig: false`).
2. **Any blocking FAIL** → `FAIL` (a real failure beats missing data).
3. **Any NOT_EVALUATED** → `INCOMPLETE` (live) or `NOT_EVALUATED` (terminal).
4. **Any non-blocking FAIL** → `PASS_WITH_WARNINGS`.
5. Otherwise → `PASS`.

## 12. Target config model

Persisted record (same store, extended shape):

```js
{
  id: "blockId:stage", blockId, stage,
  targets: {
    "qor.wns": -0.1,                                // legacy → default operator + blocking
    "qor.area": { operator: "<=", value: 12000, blocking: true },
  },
  baselineRules: [
    { metric: "qor.wns", allowedRegression: 0.1, blocking: true },
  ],
  updatedAt,
}
```

- A **number** value means "default operator + blocking".
- An **object** value is `{ operator, value, blocking }` (blocking defaults true).
- Operators: `>= > <= < == !=`.
- The **default operator** is derived from the metric's documented direction
  (`metricDirections.js` - single source of truth): higher-is-better → `>=`,
  lower-is-better → `<=`. A metric without a defined direction has **no** default
  operator and must be configured explicitly, else a structured error.
- `setTargets` / `getTargets` remain backward compatible; `setTargets` preserves
  existing baseline rules and `setBaselineRules` preserves existing targets.

## 13. Target evaluation

`evaluateTargets({ run, targets })`:

- `actual = metricValue(run.metrics, metric)` - missing/NaN → `undefined`.
- `actual === undefined` → `NOT_EVALUATED` (reason: metric not observed).
- else `applyOperator(actual, operator, expected)` → PASS/FAIL.
- Exact boundary is a PASS for `>=` / `<=` (no epsilon games).

## 14. Baseline evaluation

`evaluateBaseline({ run, baselineRun, baselineRules })`:

- No baseline run selected → every rule is `NOT_EVALUATED` (reason: no baseline).
- Direction from `metricDirection(metric)`; an undefined direction is a
  structured error (never guessed).
- `delta = current − baseline` (rounded to 1e-3).
- Regression magnitude `|delta|`; PASS iff not regressed or `|delta| <=
  allowedRegression`. **allowedRegression is explicit, in the metric's absolute
  units** (ns, count, percent, …) - no magic percentages.
- Boundary: `|delta| == allowedRegression` is a PASS.
- Missing on either side → `NOT_EVALUATED`.

## 15. No magic numbers

- Direction: only `metricDirections.js`.
- Regression tolerance: only the explicit `allowedRegression`.
- Target bounds: only the explicit `value`.
- Classification epsilon: only the comparison engine's fixed `EPSILON = 1e-9`.
- There is no "10% rule", no "default margin", no hidden constant anywhere.

## 16. UI - Engineering Gates panel

`src/GatePanel.jsx`, shown in the Workspace run detail and on the Live Run page:

- Verdict badge (PASS green / PASS_WITH_WARNINGS amber / FAIL red /
  INCOMPLETE blue / NOT_EVALUATED grey).
- Counts summary + a "Live run - verdict may change as data arrives" hint when
  the run is not terminal.
- Per-gate rows: status chip, metric, target/baseline bounds, actual, blocking
  tag, explanation, source kind.
- Configuration errors rendered as structured error lines.
- **Related evidence**: for failed gates, the correlation engine's findings
  touching the failed metrics are listed as investigation leads.

## 17. UI - gate configuration table

The **Configure gates** modal is deliberately simple:

- **Targets**: rows of `metric | operator | value | blocking` with add/remove.
- **Baseline rules**: rows of `metric | allowed Δ | blocking`.
- Client-side validation (numeric value, non-negative allowed regression) plus
  the engine's structured errors surfaced after save.
- Saving calls `setGateConfig({ blockId, stage, targets, baselineRules })`.

## 18. Live gates

On the Live Run page the panel re-evaluates every UI poll against the current
in-memory run, the persisted baseline, and the persisted config. A live run with
missing required metrics shows **INCOMPLETE** and the explicit note that the
verdict may change as data arrives. No final PASS/FAIL is issued for data that
hasn't arrived (§7).

## 19. GateReport schema

```js
{
  engine: "gate-engine", version: 1,
  runId, baselineRunId, stage, timestamp,
  status, completeness, hasConfig, reason,
  summary: { total, passed, failed, warnings, notEvaluated, blockingFailures },
  blockingFailures: [GateResult], warnings: [GateResult], notEvaluated: [GateResult],
  targetResults: [GateResult], baselineResults: [GateResult],
  errors: [{ code, metric, operator, value, message }],
  correlations: [{ type, strength, label, explanation, evidence }],
  durationMs,
}
```

## 20. Exit codes (CI)

`node scripts/gate-cli.mjs --run run.json [--baseline baseline.json] [--config config.json] [--text|--json]`

| Exit code | Meaning |
|---|---|
| `0` | PASS / PASS_WITH_WARNINGS |
| `1` | FAIL |
| `2` | INCOMPLETE / NOT_EVALUATED |
| `3` | usage / config / engine error |

## 21. Human-readable report

```
ENGINEERING GATES - FAIL
  run          r1
  baseline     r0
  stage        synthesis
  completeness COMPLETE
  summary      4 gates - 1 passed, 3 failed, 0 warned, 0 not evaluated, 3 blocking failure(s)

TARGET GATES:
  PASS         physical.utilizationPct  <= 72  actual=70.2  met (from qor-report a1)
  FAIL         qor.area                 <= 12000  actual=12300  violated (from qor-report a1)
  FAIL         qor.wns                  >= -0.1  actual=-0.42  violated (from qor-report a1)

BASELINE GATES:
  FAIL         qor.wns                  base=-0.08 actual=-0.42 delta=-0.34 allowed=0.1 regressed (from qor-report a1)

VERDICT: FAIL - 3 blocking gate(s) failed
```

## 22. Traceability

Every GateResult carries:

- the metric and its observed value,
- the exact operator / bound / allowed regression that was tested,
- the PASS/FAIL outcome and a one-line explanation,
- the **source provenance** (`source.kind` + `source.artifactId`) of the value
  the gate evaluated.

A CI verdict can be traced to the exact metric line in the exact artifact that
produced it.

## 23. Correlations are evidence, not judgement

Failed gates surface the correlation engine's findings that touch the failed
metrics (evidence `metric` match or domain match). Correlations are
best-effort: a correlation failure never changes a verdict and never throws.

## 24. Structured errors

`GateConfigError` (code ∈ `GATE_BAD_OPERATOR`, `GATE_BAD_VALUE`,
`GATE_BAD_ENTRY`, `GATE_BAD_RULE`, `GATE_BAD_REGRESSION`, `GATE_NO_OPERATOR`,
`GATE_NO_DIRECTION`). Errors carry `{ metric, operator, value, message }` and
appear in `report.errors` and in the UI. An invalid entry is skipped, never
guessed, never defaulted silently.

## 25. Idempotence & determinism

- Same `(run, baselineRun, config)` → identical report (modulo `timestamp` /
  `durationMs`).
- Gate ids are deterministic (`target:<metric>`, `baseline:<metric>`).
- Evaluation has no side effects; `GateResults` are computed, never stored
  (the run and config remain the single sources of truth).

## 26–27. Source precedence & provenance traceability

See §8. `run.metricSources = { ns: { metric: { sourceType, sourceKind,
sourceLevel, sourceArtifactId } } }` is merged in `mergeRun`, persisted with the
run record, and read by the gate engine for every explanation. The session pins
`sourceArtifactId` to the persisted artifact id immediately after first persist,
so live provenance is exact.

## 28. Test matrix (tests/gates.test.js)

Targets: defaults, explicit object config, pass/fail/boundary, missing metric →
NOT_EVALUATED, bad operator/value/NaN entries, direction-less metric without
explicit operator → error. Baseline: allowed regression pass/fail/boundary,
improvement, missing metric both sides, no baseline run, direction-less rule →
error, negative allowed → error. Verdicts: no config, blocking-FAIL priority,
live INCOMPLETE vs terminal NOT_EVALUATED, PASS_WITH_WARNINGS, PASS.
Correlations: related evidence on failure, none without baseline, none when
passing. Precedence: higher source wins, later lower source rejected, equal
precedence last-write-wins, missing/NaN never writes, legacy no-source
last-write-wins. Invariants: summary consistency, verdict set membership,
determinism, metricValue safety, text report. Storage: config round-trip and
`setTargets`/`setBaselineRules` preservation. Performance: 120 gates < 500 ms.

Plus `tests/live-ingestion.test.js`: the Phase 5 caveat regression - after the
QoR report establishes `physical.utilizationPct = 71.5`, a later log line of
70.2 must not overwrite it, and provenance stays `qor_rpt`.

## 29. Invariants

1. `summary.total == passed + failed + notEvaluated`.
2. `status ∈ {PASS, PASS_WITH_WARNINGS, FAIL, INCOMPLETE, NOT_EVALUATED}`.
3. Every non-`NOT_EVALUATED` GateResult has numeric `actual`.
4. Missing data never produces a numeric value, never a 0, never a PASS by
   accident.
5. `blockingFailures.length == summary.blockingFailures`.
6. Gate ids unique across target + baseline results.

## 30. Performance

Gate evaluation is linear in the number of gates; correlation evidence only runs
when there are failures **and** a baseline exists. 120 gates evaluate in ~1 ms in
tests. The live panel re-evaluates on each poll with no measurable cost.

## 31. Determinism

The engine takes no implicit global state (clock is injectable via `now`).
Timestamp and `durationMs` are the only volatile fields.

## 32. Missing data → never zero

`metricValue` returns `undefined` for missing/NaN. Every evaluator branches on
that to NOT_EVALUATED. The merge layer (`mergeRun`) refuses to store `undefined`
/ `NaN` and never fabricates a value for a metric that was not observed.

## 33. Storage schema

No new stores, no new architecture. The existing `qorTargets` record is extended:

| Field | Type | Notes |
|---|---|---|
| `targets` | object | metric → number (legacy) or `{operator, value, blocking}` |
| `baselineRules` | array | `{metric, allowedRegression, blocking}` |

`runs` records additionally persist `metricSources` (source provenance, §8).

## 34. CLI

`scripts/gate-cli.mjs` - pure Node, imports the shared engine. Reads run /
baseline / config JSON (relative to the repo root), prints text or JSON, exits
with the CI code (§20). Run a failing gate to see exit code 1, a live-missing
one to see 2, a passing one to see 0.

## 35. Files

| Path | Role |
|---|---|
| `src/analysis/gates/index.js` | public engine: `evaluateGate`, re-exports |
| `src/analysis/gates/gateResults.js` | statuses, `metricValue`, `resolveMetricSource`, formatting |
| `src/analysis/gates/gateRules.js` | operators, defaults, `normalizeTargets`/`normalizeBaselineRules`, errors |
| `src/analysis/gates/evaluateTargets.js` | target gate evaluation |
| `src/analysis/gates/evaluateBaseline.js` | baseline regression evaluation |
| `src/analysis/gates/evaluateCompleteness.js` | run completeness |
| `src/analysis/gates/classifyGate.js` | verdict precedence |
| `src/analysis/gates/reportText.js` | human-readable report |
| `src/ingestion/live/sourcePrecedence.js` | SOURCE_PRECEDENCE table |
| `src/ingestion/live/liveRun.js` | precedence-aware merge + `metricSources` |
| `src/ingestion/live/session.js` | source passing + provenance pinning |
| `src/adapters/index.js` | strengthened QoR-report detection (assignment-form headers) |
| `src/storage/targets.js` | gate config persistence |
| `src/GatePanel.jsx` | shared gates UI + config modal |
| `scripts/gate-cli.mjs` | CI CLI |
| `tests/gates.test.js` | full matrix |
| `tests/live-ingestion.test.js` | precedence regression test |

## 36. Status & next steps

Implemented: verdicts, target + baseline gates, source precedence, UI, CLI,
tests (199 total, all green), build green. **Not implemented (recommended next
phase, not built here):** automated gate-driven actions (auto-mark-fail/auto-
revert), a physical report adapter (which would occupy the reserved
`physical_rpt` precedence level 4), and CI integration docs wiring the CLI into
real pipeline runners.
## 37. Waiver semantics (one verdict everywhere)

A waived blocking failure is `PASS_WITH_WARNINGS`, never a clean `PASS`.
`classifyGate` (engine), `applyWaiversToGateReport` (CLI), the Team Server gate
status and the UI all use that one verdict. Promotion is a separate policy
decision: `baselineEligibility` blocks `PASS_WITH_WARNINGS` unless
`allowPassWithWarnings` is explicitly enabled. Waived results keep their waiver
owner, reason and expiry; they are never counted as passed gates.
