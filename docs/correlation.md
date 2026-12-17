# Evidence-Based Cross-Domain Correlation & Investigation Engine

> Given two EDA runs, answers **"What changed?"**, **"What appears related?"**, **"What evidence supports that?"**, and **"Where should the engineer investigate?"** - with deterministic, traceable evidence and **never a claim of causation**.

Status: **Implemented (Phase 4)**

---

## 1. Purpose

The comparison engine (Phase 2) reports *what* changed between two runs - metrics, issues, timing paths. This engine goes one step further *without crossing into root-cause analysis*: it connects changes **across domains** (timing, QoR, physical, logs, issues) into **correlations**, and turns those correlations into a **ranked investigation list** an engineer can act on.

```
EDA Runs → Persistent Run Model → Cross-Run Comparison → Evidence-Based
Correlation → Investigation Guidance → Engineer
```

Explicitly **not** built:

- A root-cause engine. The engine never says "X caused Y".
- A health score or confidence percentage. Strength is an enum (`STRONG | MEDIUM | WEAK`) justified by explicit evidence thresholds.
- A giant rule system. The engine ships **6 high-value rules** proven against real fixtures, chosen deliberately (see §6).
- AI, model inference, or vendor-specific text analysis. Everything is derived from the normalized run model.

---

## 2. Terminology

> **Correlation is not proof of causation.**

| Term | Meaning |
| --- | --- |
| **Correlation** | Two or more changes that occurred in the same transition and appear related. |
| **Affected entity** | A metric key, timing path stableKey, clock, endpoint, or issue code touched by a correlation. |
| **Evidence** | The concrete values/deltas/artifacts that support a correlation. |
| **Investigation area** | A deterministic, explainable suggestion of where to look next. |
| **Strength** | `STRONG / MEDIUM / WEAK` - how much evidence supports the correlation, per the rules in §7. |
| **Source artifact** | The stored file (log / timing report / QoR report) a piece of evidence came from. |

Every rule output is phrased in correlation language: *"correlates with"*, *"coincides with"*, *"possible investigation area"*, *"evidence suggests investigating X"*. The word *cause* appears only inside explicit denials.

---

## 3. Location & dependency rules

```
src/analysis/correlation/
  ├── index.js              - public API
  ├── correlateRuns.js      - orchestrator (CorrelationResult)
  ├── correlationRules.js   - the 6 rules + strength/severity + thresholds
  ├── correlateMetrics.js   - metric evidence helpers
  ├── correlateIssues.js    - issue evidence + severity totals
  ├── correlateTiming.js    - persistent-path helpers + clustering + delay analysis
  ├── correlatePhysical.js  - physical.* metric helpers
  └── investigation.js      - ranks correlation hints into an investigation list
```

- **Pure ESM**, no React, no IndexedDB, no vendor code, no network, no AI - runs under the Node test runner and in Vite unchanged.
- The engine consumes **only** the normalized `Run` model (docs/run-model.md) plus the comparison engine's `RunComparison` (docs/cross-run-comparison.md). It **never re-implements comparison** - `correlateRuns` reuses `compareRuns`.
- **Deterministic**: identical inputs ⇒ identical correlation ids, ordering, strength, evidence, and hints. No random ids, no timestamps in the output.

---

## 4. The CorrelationResult contract

```ts
interface CorrelationResult {
  baseline:       RunRef | null
  candidate:      RunRef | null
  comparison:     RunComparison        // the underlying "what changed"
  classification: RunClass
  correlations:   Correlation[]
  investigation:  InvestigationHint[]  // ranked, priority 1..n
}

interface Correlation {
  id: string                 // "corr-01", deterministic
  type: string               // one of RULE_ORDER (§6)
  label: string
  domains: string[]          // e.g. ["timing","physical"]
  severity: "high" | "medium" | "low"
  strength: "STRONG" | "MEDIUM" | "WEAK"
  evidence: Evidence[]
  affectedEntities: string[]
  sourceRuns: [{ id, filename, tool, role: "baseline" | "candidate" }]
  explanation: string        // correlation language, never causality
  investigationHints: InvestigationHint[]
}

interface Evidence {
  domain: string            // "timing" | "qor" | "physical" | "logs" | "issues"
  kind: "metric" | "path" | "issue" | "cluster" | "count" | "summary"
  key: string               // metric key, stableKey, issue code, cluster key, ...
  label?: string
  baselineValue?: number    // present only when the source run reports it
  candidateValue?: number
  delta?: number
  stableKey?: string        // for path / issue evidence
  sourceArtifact?: { id, name, type, runId }   // when the run carries artifacts
  explanation?: string
}

interface InvestigationHint {
  id: string                // "inv-01", deterministic
  priority: number          // 1-based, evidence-ranked
  title: string
  reason: string            // the concrete evidence behind the suggestion
  evidence: string[]
  sourceArtifact?: {...}
  correlationId: string
  correlationType: string
  strength: "STRONG" | "MEDIUM" | "WEAK"
}
```

`correlateRuns(baseline, candidate, opts?)`:

- `baseline` / `candidate` may be normalized Runs (e.g. from `loadRun`) or raw adapter shapes (`compareRuns` normalizes internally).
- `opts.comparison` - an already-computed `RunComparison`, when the caller wants to reuse one.
- Runs may carry `artifacts` (as `loadRun` returns) for artifact traceability; artifacts are read from the raw input, not from `normalizeRun`.

---

## 5. Domains

| Domain | Source in the run model |
| --- | --- |
| `timing` | `metrics.qor.wns/tns/nvp`, `metrics.timing.*`, `paths[]` (slack + logic/net delay) |
| `qor` | `metrics.qor.*` (area, cells, nets, …) |
| `physical` | `metrics.physical.*` (congestion, wire length, DRC, utilization, clock skew, insertion delay, clock buffers, …) |
| `logs` | `issues[]` extracted from log artifacts |
| `issues` | `issues[]` classified NEW / FIXED / PERSISTENT by stableKey |

Signoff and SDC analysis are **out of scope**; SDC stays with Ṛta (this engine is designed so a future `RtaResult` can join as an additional evidence domain without modifying the rules).

---

## 6. Rules

The engine ships **6 high-value rules** - deliberately not dozens. Each consumes only comparison evidence and returns a `Correlation` or `null`.

| Id | Rule | Domains | Fires when |
| --- | --- | --- | --- |
| A | `TIMING_PHYSICAL_CORRELATION` | timing · physical | a timing regression signal **and** ≥1 `physical.*` metric regressed in the same transition |
| B | `TIMING_PATH_CLUSTER` | timing | ≥2 persistent paths regress and share a clock (fallback: path group) |
| C | `NET_DELAY_CORRELATION` | timing | net delay grew on persistent paths with slack regression (component reported by both runs) |
| D | `LOGIC_DELAY_CORRELATION` | timing | logic delay grew on persistent paths with slack regression |
| E | `NEW_ERROR_QOR_CORRELATION` | issues · qor | ≥1 NEW error issue **and** a QoR regression (or path-level regression) in the same transition |
| F | `WARNING_CHANGE` | issues · logs | warning count changed or ≥1 NEW warning - observation only |

### 6.1 Timing path clustering

Regressed persistent paths are clustered by **clock**, falling back to **path group** for paths without a clock. The largest cluster wins (ties broken by key). Physical regions are **never invented** - region-based clustering would require actual coordinates, which the run model does not carry today. Cluster evidence includes the cluster key, member count, affected clocks, endpoints, path groups, and per-path slack deltas.

### 6.2 Issue correlation

Issues are matched by `Issue.stableKey` (docs/run-model.md §7.1). NEW / FIXED / PERSISTENT classification comes from `compareIssues`; persistent occurrences carry both runs' counts so "the same warning now appears 15× instead of 3×" is visible evidence.

---

## 7. Strength methodology

Strength is an **enum derived from explicit evidence thresholds** - never a guessed percentage.

| Rule | STRONG | MEDIUM | WEAK |
| --- | --- | --- | --- |
| A | ≥2 physical metrics regressed **and** a timing metric regressed **and** run classified `REGRESSED` | ≥2 physical metrics regressed, or a timing metric regressed | 1 physical metric + path-level regression only (no timing metric) |
| B | cluster ≥3 paths **and** run classified `REGRESSED` | cluster ≥2 paths (anything not STRONG) | - (never emitted) |
| C / D | ≥2 regressed paths with increased component delay | exactly 1 regressed path with increased component delay | component grew but slack did **not** confirm a regression (observation) |
| E | ≥1 new error **and** `qor.wns` regressed **and** run `REGRESSED` | ≥1 new error and any `qor.*` metric regressed | ≥1 new error with path-level regression only |
| F | - (never - observation only) | ≥3 new warnings or warning count ≥ +5 | anything that fires |

`severity` maps directly: `STRONG→high`, `MEDIUM→medium`, `WEAK→low`. Thresholds are module constants (`REGRESSED_PATH_FLOOR`, evidence caps) and documented here so strength is auditable.

---

## 8. Evidence model

- Evidence is **derived only from comparison output** (`metricChanges`, `issueChanges`, `timingPathChanges`) - never fabricated, never from the difference of unrelated numbers.
- A value present on only one side stays `undefined` (following the comparison engine's no-fabrication rules).
- Component evidence (net delay, logic delay) is attached **only when both runs report it**.
- Evidence is capped deterministically (e.g. first 5 per kind, sorted by key) so a 2,000-path report yields compact, stable output while the counts remain visible in the explanation.
- `delta` is always `candidate − baseline`, rounded to 3 decimals.

---

## 9. Investigation hints

`buildInvestigation(correlations)` flattens each correlation's hints into one ranked list:

1. Sort by correlation `strength` (STRONG → MEDIUM → WEAK), then by correlation `type`, then hint index - deterministic.
2. Assign `inv-NN` ids and 1-based `priority`.
3. Attach each correlation's hints as `correlation.investigationHints`.

Every hint carries the concrete `reason` (with the numbers behind it) and the `sourceArtifact` when the run has one. Hints are grounded - **no generic advice** like "optimize your design".

---

## 10. Artifact traceability

- Correlations reference source artifacts by **reference** (`{ id, name, type, runId }`), never by duplicating content.
- Resolution order per evidence kind:
  - path evidence → the artifact referenced by `path.artifactId`, else the first `timing_rpt` artifact (sorted by name);
  - issue evidence → `issue.artifactId`, else the first `log` artifact;
  - metric evidence → the first `qor_rpt` / `metrics` / `log` artifact.
- Runs imported through `ingestRun` persist artifacts (SHA-256 deduped); `loadRun` returns them, so the UI can click an evidence item and open the exact source file in the artifact viewer.
- Runs without artifacts (e.g. some test fixtures) simply carry no `sourceArtifact` - traceability is best-effort and never blocks the correlation.

---

## 11. Causality discipline

This is a hard rule of the engine, enforced by tests:

- Output may say **"correlates with"**, **"coincides with"**, **"appears related to"**, **"evidence suggests investigating X"**.
- Output **never** says "X caused Y", "X is due to Y", "the errors caused the regression".
- The only time the word "cause" appears is inside an explicit denial (*"not proof that … caused it"*).

Every `explanation` names its evidence origin and frames the finding as evidence/correlation/observation - never a verdict. The UI repeats the disclaimer: *"Correlations are evidence, not proof of causation - verify in the artifacts before acting."*

---

## 12. Performance & determinism guarantees

- All matching and clustering is `Map`/`Set`-based, `O(n)` - no nested path scans. The 2,000-path case runs in tens of milliseconds (test-enforced).
- Identical inputs produce **byte-identical output** (deep-equality tested, ids `corr-NN` / `inv-NN` stable).
- `compare(A,B)` and `compare(B,A)` mirror evidence direction; regression correlations disappear when the pair becomes an improvement - the engine does not invent correlations out of an improving run.

---

## 13. UI integration (Workspace)

The `InvestigationCard` renders inside the run detail (Workspace page) whenever a baseline comparison exists:

```
REGRESSION                      → classification banner (existing)
CORRELATED EVIDENCE             → strength badge + label + explanation + evidence bullets
INVESTIGATE - ranked by evidence → numbered hints with reason
SOURCE EVIDENCE                 → "src: <artifact>" buttons that open the artifact viewer
```

The `InvestigationCard` only appears when at least one correlation fires; a clean improvement shows no investigation section (nothing to investigate).

---

## 14. Examples (from golden fixtures)

`tests/fixtures/runs/` - `run-001..run-mixed` plus two new physical fixtures (`run-phys-base`, `run-phys-regress`) that model a placement-stage regression with congestion/wire-length/DRC metrics, and carry artifacts for traceability.

| baseline → candidate | classification | correlations |
| --- | --- | --- |
| run-001 → run-regression | REGRESSED | STRONG cluster (clk_core), STRONG net-delay, STRONG logic-delay, STRONG new-errors↔QoR, WEAK warning change |
| run-phys-base → run-phys-regress | REGRESSED | STRONG timing↔physical (congestion 32→50), STRONG cluster, STRONG delay rules, STRONG errors↔QoR, WEAK warnings - all with source artifacts |
| run-001 → run-mixed | MIXED | delay rules on the regressed subset (net delay grew where slack regressed) |
| run-002 → run-improvement | IMPROVED | **none** - a clean improvement yields zero correlations |
| run-001 → run-001 | UNCHANGED | none |

### 14.1 Example output shape (timing ↔ physical)

```
Correlation corr-05: TIMING_PHYSICAL_CORRELATION  STRONG  severity high
  explanation: Timing regression and physical-metric regression (7 metrics)
    occurred in the same transition. This is a correlation - it does not
    prove that one caused the other.
  evidence:
    · physical.congestionPct  32 → 50  (+18)   src: innovus_qor.rpt
    · physical.wireLength     1200000 → 1470000 (+270000)  src: innovus_qor.rpt
    · timing qor.wns          0.1 → -0.85               src: innovus_qor.rpt
    · path FF_AES_ROUND/Q→FF_AES_SBOX_IN/D 0.25 → -0.45 (-0.7) src: innovus_timing.rpt
  affected: [physical.congestionPct, physical.wireLength, …, FF_AES_ROUND/Q|…|CLK_CORE, …]
```

---

## 15. Testing

`tests/correlation.test.js` (25 tests) covers the full contract matrix:

- **TIMING**: regression pair emits STRONG cluster + delay rules; clock clustering (dominant clock wins); different-clock clusters; a single regressed path is not a cluster.
- **PHYSICAL**: timing↔physical STRONG on the physical pair; rule A never fires without `physical.*` metrics; physical improvement + timing improvement emits nothing; physical regression alone emits nothing.
- **LOGS/ISSUES**: new errors + QoR regression → STRONG; new warnings → observation (never STRONG); fixed issues alone → no issue correlation.
- **CROSS-DOMAIN**: all combos fire on the physical pair; net-delay rule never fires without a slack-regression signal.
- **NEGATIVE**: clean improvement → zero correlations; empty runs → zero; unrelated metric-only change → zero.
- **TRACEABILITY**: evidence resolves the exact artifact ids when the run carries artifacts; no `sourceArtifact` otherwise.
- **DETERMINISM**: identical inputs deep-equal (ids, ordering, strength, evidence, hints).
- **LANGUAGE**: no affirmative causality claim anywhere; every explanation framed as evidence/correlation/observation.
- **PERF**: 2,000-path regression correlates in <3s; identical 2,000-path pair yields zero correlations.

Run: `npm test` (all 138 tests - 113 prior + 25 correlation).

---

## 16. Limitations

**BLOCKING (this phase)**

- No live run ingestion, CI gates, or Ṛta integration - correlation runs on already-persisted runs only.
- Physical region clustering is not possible: the run model has no coordinates; clusters are clock/path-group based by design.

**NON-BLOCKING**

- Demo seed does not persist artifacts (fixtures carry metadata only); traceability is fully exercised on user-imported runs and in tests.
- Per-item artifact attribution is best-effort: after `persistRun`/`loadRun`, paths do not carry `artifactId`, so path evidence falls back to the first `timing_rpt` artifact (deterministic).
- Strength thresholds are fixed constants; making them configurable is future work.

**FUTURE WORK**

- A: Live run ingestion (make correlations run as soon as a run lands).
- B: CI/regression gates driven by correlation strength.
- C: Physical-design intelligence (coordinates → region clustering).
- D: QoR target enforcement tied to correlation evidence.
- E: Ṛta integration (SDC findings as an additional evidence domain).

The engine is designed so new domains and rules can be added without changing its contract.