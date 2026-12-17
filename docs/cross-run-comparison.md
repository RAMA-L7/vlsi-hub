# Cross-Run Comparison & Regression Intelligence

> Answers **"What changed between these two EDA runs?"** with deterministic evidence. Pure, tool-agnostic, and independent of React, any EDA vendor, and AI. It reports *what* changed - it never claims to know *why*.

Status: **Implemented (Phase 2)**

---

## 1. Scope & non-goals

**In scope**

- Compare two normalized `Run`s: metrics, issues, timing paths.
- Deterministic run-level classification: `IMPROVED | REGRESSED | MIXED | UNCHANGED | INSUFFICIENT_DATA`.
- Lightweight multi-run transition history (previous → current).
- Answer "what changed" with per-item evidence (values, deltas, classes).

**Explicitly out of scope (this phase)**

- "Why did it change?" - root-cause analysis.
- A health score or mystery percentage. Classification is an enum, always derived from evidence.
- Persistent storage (IndexedDB/server). `buildHistory` returns the transitions as plain data ready for a future store.
- SDC / Ṛta integration. SDC is preserved as run metadata only.
- Confirming "the new error caused the regression". A NEW warning is evidence of a new warning, not a proven design regression.

## 2. Location & dependency rules

```
src/analysis/comparison/
  ├── index.js               - public API
  ├── compareRuns.js         - orchestrator (RunComparison)
  ├── compareMetrics.js      - per-metric deltas + classification
  ├── compareIssues.js       - NEW / FIXED / PERSISTENT by stableKey
  ├── compareTimingPaths.js  - NEW / NO_LONGER_REPORTED / persistent +- slack
  ├── classifyRegression.js  - run-level classification + classifySignals
  ├── summarize.js           - buildSummary + formatSummary (deterministic text)
  ├── normalizeRun.js        - the ONLY adapter-to-Run bridge
  ├── history.js             - buildHistory / lastTransition
  └── metricDirections.js    - single source of truth for "better" direction
```

- **Pure ESM**, no React, no IndexedDB, no vendor code, no network.
- The engine consumes only the normalized `Run` model (`docs/run-model.md`):
  `{ id, filename, tool, metrics, issues, paths, clockDomains }`.
- **Adapter independence**: the engine never touches tool-specific text. Only
  `normalizeRun.js` maps adapter output (core `parseLogContent`/`parseTimingContent`
  or the legacy `compat` shapes) onto the Run model.
- Browser-compatible: runs under the Node test runner and in Vite unchanged.

## 3. The RunComparison contract

```ts
interface RunComparison {
  baseline:  RunRef | null        // { id, filename, tool }
  candidate: RunRef | null
  metricChanges:      MetricChange[]
  issueChanges:       IssueChanges
  timingPathChanges:  TimingPathChanges
  regressions:  { metrics: MetricChange[], paths: TimingPathDelta[], issues: Issue[] }
  improvements: { metrics: MetricChange[], paths: TimingPathDelta[], issues: Issue[] }
  unchanged:    { metrics: MetricChange[], paths: TimingPathDelta[] }
  summary: {
    classification: RunClass,
    metricCounts: { IMPROVED, REGRESSED, UNCHANGED, NOT_AVAILABLE },
    issueCounts:  { new, fixed, persistent },
    issueBySeverity: { new, fixed, persistent } -> { error, warning, info, note },
    pathCounts:   { new, noLongerReported, persistent, improved, regressed, unchanged },
    names: { baseline, candidate }
  }
  classification: RunClass
}
```

`RunClass = "IMPROVED" | "REGRESSED" | "MIXED" | "UNCHANGED" | "INSUFFICIENT_DATA"`.

## 4. Metric comparison

Per-metric:

```ts
interface MetricChange {
  metric: string                 // namespaced key, e.g. "qor.wns", "physical.area"
  label: string
  baselineValue: number | undefined
  candidateValue: number | undefined
  delta: number | undefined            // candidate - baseline
  relativeDelta: number | undefined    // delta / |baseline|, undefined when baseline is 0
  direction: "higher" | "lower" | null // from metricDirections.js
  classification: "IMPROVED" | "REGRESSED" | "UNCHANGED" | "NOT_AVAILABLE"
  reason?: string                      // present only for NOT_AVAILABLE
}
```

### 4.1 Metric direction - single source of truth

All "is a bigger value better?" decisions live in **`metricDirections.js`**. Nothing else in the engine hard-codes a direction.

- Higher is better: `qor.wns`, `qor.tns`, `physical.worstHoldSlack`, `physical.worstSetupSlack`, `timing.holdWns`, `timing.holdTns`.
- Lower is better: `qor.nvp`, `qor.area`, `qor.cells`, `qor.nets`, `qor.dynamicPower`, `qor.leakagePower`, `qor.maxFanout`, `physical.utilizationPct`, `physical.congestionPct`, `physical.drcViolations`, `physical.wireLength`, `physical.clockSkew`, `physical.insertionDelay`, `physical.clockBuffers`, `timing.holdNvp`, `timing.minTransitionViolations`, `timing.minCapViolations`.

A metric with **no defined direction** is reported with `direction: null` and
`classification: UNCHANGED` when the delta is zero, otherwise it stays
directional but never asserts a verdict. The engine never guesses a direction
for an unknown metric.

### 4.2 Missing values - never fabricated

| Case | baselineValue | candidateValue | delta | classification |
| --- | --- | --- | --- | --- |
| both present | n | m | m - n | by direction |
| baseline only | n | `undefined` | `undefined` | `NOT_AVAILABLE` |
| candidate only | `undefined` | n | `undefined` | `NOT_AVAILABLE` |
| both missing | `undefined` | `undefined` | - | not reported at all |
| NaN on either side | treated as missing | | | `NOT_AVAILABLE` |

A metric present in neither run is **not invented** into the change list. A
metric present in exactly one run is reported as `NOT_AVAILABLE` with a
`reason` - never coerced to `0`.

### 4.3 Raw delta vs significant change

`delta`/`relativeDelta` are always the raw numbers. Classification is a
separate concept: it uses the direction plus a tiny absolute epsilon
(`1e-9`) for floating-point "unchanged" detection. No magic percentages are
applied - a small-but-real delta is still classified by sign.

## 5. Issue comparison

Identity is **`Issue.stableKey`** (`docs/run-model.md` §7.1): the tool code when
present, otherwise the normalized message. Line numbers, array indexes,
ordering, and timestamps are never part of identity.

```ts
interface IssueChanges {
  new:        Issue[]  // in candidate only     (class: NEW)
  fixed:      Issue[]  // in baseline only      (class: FIXED)
  persistent: PersistentIssue[]                // in both     (class: PERSISTENT)
  counts: { new: number, fixed: number, persistent: number }
  bySeverity: {
    new:        { error, warning, info, note, other }
    fixed:      { error, warning, info, note, other }
    persistent: { error, warning, info, note, other }
  }
}

interface PersistentIssue {
  stableKey: string
  class: "PERSISTENT"
  severity: string
  code?: string
  category?: string
  message: string
  baselineOccurrences: number
  candidateOccurrences: number
  occurrencesDelta: number
  baselineEvidence: {...}
  candidateEvidence: {...}
}
```

Rules:

- Matching is purely `stableKey`-based, `O(n)` with `Map`/`Set`.
- Severity and category are preserved from the source issue.
- A persistent issue carries occurrence counts from **both** runs, so "the same
  warning now appears 15 times instead of 3" is visible evidence.
- The engine reports evidence, it does not conclude "a new warning means a
  design regression".

## 6. Timing path comparison

Identity is **`TimingPath.stableKey`** (`docs/run-model.md` §8):
`"startpoint|endpoint|clock"`, uppercased. Only slack and component evidence
change; the logical path is the identity.

```ts
interface TimingPathChanges {
  new:        Path[]  // candidate only (class: NEW)
  noLongerReported: Path[] // baseline only (class: NO_LONGER_REPORTED)
  persistent: PersistentPath[]
  counts: { new, noLongerReported, persistent, improved, regressed, unchanged }
}

interface PersistentPath {
  stableKey: string
  class: "PERSISTENT"
  baselineSlack: number | undefined
  candidateSlack: number | undefined
  deltaSlack: number | undefined
  slackClass: "IMPROVED" | "REGRESSED" | "UNCHANGED" | null
  // component evidence, only when BOTH runs report it:
  baselineLogicDelay / candidateLogicDelay
  baselineNetDelay    / candidateNetDelay
  baselineArrival     / candidateArrival
  baselineRequired    / candidateRequired
  pathGroup, clock, startpoint, endpoint
}
```

### 6.1 Terminology discipline

| Term | Meaning |
| --- | --- |
| `NEW` | path present in candidate only |
| `NO_LONGER_REPORTED` | path present in baseline only - **NOT** "fixed" |
| `PERSISTENT` + `IMPROVED` | same logical path, slack got better |
| `PERSISTENT` + `REGRESSED` | same logical path, slack got worse |
| `PERSISTENT` + `UNCHANGED` | same logical path, slack the same |

A path disappearing from a report does **not** prove the timing was repaired
(report pruning, different path counts, hold-vs-setup scope, multi-corner
differences). That is why the class is `NO_LONGER_REPORTED`, never `FIXED`.

Component delay (`logicDelay`, `netDelay`, `arrival`, `required`) is only
attached when **both** runs provide it. A missing component on one side yields
`undefined`, never a fabricated number.

## 7. Regression classification

```ts
type RunClass = "IMPROVED" | "REGRESSED" | "MIXED" | "UNCHANGED" | "INSUFFICIENT_DATA"
```

`classifySignals(signals)` reduces a list of `+1 / -1 / 0` directional signals:

- all `+1` (or +1s only) → `IMPROVED`
- all `-1` (or -1s only) → `REGRESSED`
- both signs → `MIXED`
- only `0`s → `UNCHANGED`
- empty → `INSUFFICIENT_DATA`

`classifyRegression(comp)` builds the signal list from `metricChanges`
(classifications) plus persistent path `slackClass`es. Signals can be
explicitly overridden by callers who want to exclude certain metric groups.

**No health score. No percentage.** The classification is an enum derived
entirely from comparison data. It answers "what direction did the evidence
point" - nothing more.

## 8. Multi-run support

Two supported views today:

- `baseline vs current` - pass the two runs to `compareRuns`.
- `previous vs current` - `buildHistory([...runs])` returns one transition per
  adjacent pair:

```ts
interface Transition {
  baseline:   Run
  candidate:  Run
  comparison: RunComparison
  from: string   // id || filename
  to:   string
}
```

`lastTransition(runs)` returns the final transition, or `null`. The API is
designed so a future history store (IndexedDB/server) can persist the same
`Transition` shape without re-shaping.

## 9. Normalization bridge

`normalizeRun(artifact, meta)` converts adapter output into the Run model. It
handles both current adapter output and legacy `compat` shapes:

- core: `{ tool, metrics, issues, paths, clockDomains }`
- legacy log: `{ run_id, filename, tool, stats, summary, entries }`
- legacy timing: `{ run_id, filename, tool, wns, tns, nvp, paths, clock_domains }`

`compareRuns` normalizes both inputs internally, so callers can pass either
adapter output or already-normalized runs.

## 10. Summary & text rendering

`buildSummary(comp)` derives a fully-deterministic summary object:

```ts
{
  classification, metricCounts, issueCounts, issueBySeverity, pathCounts
}
```

`formatSummary(comp, { detail })` renders the same data as stable text - used
for tests, console output, and future export. Two identical comparisons always
produce byte-identical text.

## 11. UI integration (Run Comparison page)

The existing `RunComparisonPage` (`src/App.jsx`) is wired to the engine:

- Issue tabs ("New in B" / "Fixed" / "Remaining") now use `compareIssues` with
  `stableKey` identity instead of the legacy `keyOf = code || message.slice(60)`
  heuristic.
- The verdict banner and "What changed - metrics" / "timing paths" cards are
  driven by `comp.classification` and `comp.summary`, not hard-coded
  `errDelta <= 0 && wnsDelta >= 0` booleans.
- A "Transition history" card shows `buildHistory(runs)` chips
  (previous → current, classification), giving the previous-vs-current view.

The comparison engine itself lives in `src/analysis/comparison/`; UI code only
imports the public API.

## 12. Examples (from golden fixtures)

`tests/fixtures/runs/` - `run-001` is derived from the real
`design-compiler/dc_synth.log` + `primetime/pt_timing.rpt` parser fixtures;
`run-002`, `run-regression`, `run-improvement`, `run-mixed` are hand-built
candidates in the same shape.

| baseline | candidate | classification | evidence |
| --- | --- | --- | --- |
| run-001 | run-002 | IMPROVED | WNS -0.321→-0.05, 4 issues fixed, 6 paths improved |
| run-001 | run-regression | REGRESSED | WNS -0.321→-1.85, 2 new errors (DRC-21/22), 5+ paths regressed |
| run-001 | run-mixed | MIXED | WNS improved (timing met) but area regressed 12450→12600 |
| run-001 | run-001 | UNCHANGED | every metric UNCHANGED, every issue PERSISTENT |

### 12.1 Example text output

```
Comparison: dc_synth.log -> dc_synth_r2.log
Classification: IMPROVED

Metrics:
  qor.area  12450 -> 12432 (-18) IMPROVED
  qor.cells 45231 -> 45102 (-129) IMPROVED
  qor.nvp   3 -> 1 (-2) IMPROVED
  qor.tns   -1.432 -> -0.12 (+1.312) IMPROVED
  qor.wns   -0.321 -> -0.05 (+0.271) IMPROVED

Issues:
  1 new, 4 fixed, 2 persistent

Timing paths:
  0 new, 0 no longer reported, 6 persistent (6 improved, 0 regressed, 0 unchanged)
```

## 13. Testing

`tests/comparison.test.js` (46 tests) covers:

- **Metrics**: improvement/regression by direction, unchanged, missing on one
  side, NaN, negative values, union keys, deterministic ordering.
- **Issues**: persistent/all-new/all-fixed/mixed, line-number change survival,
  message-timestamp survival, severity/category preservation, occurrence
  deltas, reordering.
- **Timing paths**: improved/regressed/unchanged/new/disappeared, multiple,
  reordering, same-slack-different-path, case-insensitive stableKey, component
  evidence presence rules, missing-slack never fabricated.
- **Classification**: all five run classes + `classifySignals`.
- **End-to-end**: golden fixtures (run-001→run-002 IMPROVED, →regression
  REGRESSED, →mixed MIXED, →itself UNCHANGED), opposite-direction property
  (`compare(A,B)` vs `compare(B,A)`), summary determinism, legacy-shape
  normalization, large-input scaling (2000 paths, O(n)).
- **No-fabrication**: values are never invented; a both-missing metric is
  absent from the change list.

Invariants guaranteed:

1. `compare(A, A)` → every metric `UNCHANGED`, no new/fixed issues, every path
   `UNCHANGED`, classification `UNCHANGED`.
2. `compare(A, B)` vs `compare(B, A)`: metric deltas flip sign, classifications
   swap IMPROVED/REGRESSED, issue new/fixed counts swap.
3. `stableKey` identity is invariant under line number, ordering, and timestamp
   changes; path stableKey is invariant under slack changes.
4. Matching is `O(n)` via `Map`/`Set` - no nested scans over large timing
   reports.

Run with: `npm test` (requires the 50 existing adapter tests to keep passing).

## 14. Limitations

- **Reporting boundary**: a report lists only a limited set of paths per
  group/clock; "no longer reported" may be report scope, not a true fix.
- **Unknown-direction metrics** (not in `METRIC_DIRECTIONS`) are reported
  without a directional verdict.
- **Cross-tool comparisons**: metrics and stableKeys are comparable across
  tools, but mixing different report scopes (e.g. only 5 paths vs 50) skews
  path-count evidence - always surface the counts alongside the verdict.
- **No persistence yet**: history is recomputed on demand from the in-memory
  run list.
- **No "why"**: the comparison engine reports *what* changed. Cross-domain
  *correlation* (never root-cause) is the separate Evidence-Based Correlation &
  Investigation Engine - see `docs/correlation.md`.

## 15. Future work

- **A: Run Model + IndexedDB + persistent history** - store normalized runs and
  transitions; make history/time-series first-class. *(done in Phase 3)*
- **B: Evidence-based cross-domain correlation** - see `docs/correlation.md`
  (Phase 4): timing/QoR/physical/logs/issue correlations with investigation
  guidance. Never root-cause.
- Smarter path matching when report scopes differ (top-N merge).
- Threshold configuration for "significant" deltas.
