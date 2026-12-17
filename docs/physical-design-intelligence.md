# Physical-Design Intelligence (v0.10)

Evidence-based physical-design analysis and investigation inside VLSI Hub.
This is a **foundation**, not a full P&R analytics system. The product answers:

1. **What changed physically between these runs?**
2. **How does that relate to timing / QoR?**
3. **Across my implementation experiments, what engineering tradeoffs exist?**

Everything is deterministic evidence from normalized runs
(docs/run-model.md §6). There are **no opaque scores**, no fabricated metrics,
no automatic fixes, and no AI (spec §10–§31 of the phase contract).

```
         PHYSICAL DESIGN RUN
                 │
    ┌────────────┼────────────┐
    ↓            ↓            ↓
  Timing       Physical      QoR
    │            │            │
    └────────────┼────────────┘
                 ↓
        Cross-run comparison
                 ↓
           Correlation
                 ↓
         Investigation
                 ↓
        Experiments / tradeoffs
                 ↓
       Engineering decision
```

## 1. Supported metrics

The registry (`src/analysis/physical/physicalMetrics.js`) covers **only** the
`physical.*` keys already defined by the Run model. Coverage per tool is
documented in [physical-metrics.md](./physical-metrics.md) - a metric that no
adapter produces is `NOT_AVAILABLE` everywhere.

Keys: `utilizationPct`, `congestionPct`, `peakCongestion`, `densityPct`,
`wireLength` (µm), `antennaViolations`, `drcViolations`, `unconnectedPins`,
`clockSkew` (ns), `insertionDelay` (ns), `clockBuffers`, `worstHoldSlack` (ns),
`worstSetupSlack` (ns).

Rules:

- A missing/non-finite metric is **absent, never 0**.
- `0` is a real value (DRC `0 → 0` is `UNCHANGED`, `0 → 12` is `REGRESSED`).
- Negative values are valid where the model allows them (slack metrics).
- `qor.area` and other QoR metrics are **not** physical metrics and never leak
  into the physical comparison.

## 2. Stage awareness

Physical metrics mean different things per stage
(`STAGE_PHYSICAL_METRICS`, `relevantForStage(key, stage)`):

| Stage | Relevant metrics |
|---|---|
| floorplan | utilization, density |
| placement | utilization, congestion, wirelength |
| CTS | clock skew, insertion delay, clock buffers |
| routing | congestion, peak congestion, wirelength, DRC, antenna |
| signoff | DRC |

Relevance is a **label for interpretation, not a score**. Metrics outside a
stage's relevance list are still reported (evidence is never dropped) and
flagged `(not stage-relevant)` in the UI.

## 3. Comparison

`comparePhysicalMetrics(baselineRun, candidateRun, { stage })` reuses the
comparison engine (`compareMetrics`), filters to `physical.*`, and annotates:

- `delta` - absolute change in the metric's own unit (µm, ns, count, …)
- `deltaPp` - absolute change in **percentage points** for percentage metrics
  (utilization/congestion/density). A congestion rise of 7.2 % → 13.8 % is
  reported as **+6.6 pp**, and its relative change **+91.7 %** is a separate
  field - the two are never conflated.
- `relativePct` - `delta / |baseline| · 100`, only when baseline ≠ 0
- `classification` - `IMPROVED | REGRESSED | UNCHANGED | NOT_AVAILABLE`
  (direction table is the single source of truth)
- `relevant` - stage relevance annotation

Single-metric analyses: `congestionAnalysis`, `wireLengthAnalysis`,
`drcAnalysis` (with `verdict` strings like `CONGESTION_REGRESSION`) and
`mostRegressedPhysicalMetric` (largest relative change, deterministic
tie-break by key).

## 4. Classification

`physicalVerdict(changes)` derives a domain verdict from the per-metric
classes - never a number:

```
PHYSICAL_REGRESSION   ≥1 regressed, none improved
PHYSICAL_IMPROVEMENT  ≥1 improved,  none regressed
PHYSICAL_MIXED        regressed AND improved coexist
PHYSICAL_UNCHANGED    comparable metrics present, none changed
NO_PHYSICAL_EVIDENCE  no comparable metrics
```

## 5. Correlation

`correlatePhysicalTiming(baselineRun, candidateRun, { stage })` reuses the
correlation engine's timing helpers (persistent paths, clock clustering, delay
analysis):

- Physical regression **with** a timing signal (regressed wns/tns/nvp/hold
  metrics or ≥2 regressed persistent paths) → `PHYSICAL_TIMING_CORRELATION`
  evidence, with affected clocks (`clk_core: 24 regressed paths`).
- Physical regression **with** new error issues →
  `PHYSICAL_ISSUES_CORRELATION` (observation only).
- No evidence on either side → **no correlation**. The explanation always
  states: "correlation - it does not prove that one caused the other."

Clock-specific grouping uses only clock information the timing paths actually
expose; physical metrics never invent clocks.

## 6. Investigation

`physicalInvestigation({ changes, affectedClocks, netDelay, baselineRun,
candidateRun })` produces ranked, deterministic hints. Every hint has a
**reason derived from evidence** and identifies its source artifact. Examples:

1. *Investigate congestion in the affected stage* - "Congestion regressed by
   +6.6 percentage point(s) (+91.7% relative)…"
2. *Check utilization-driven placement pressure*
3. *Trace high-delay nets behind the wirelength increase*
4. *Review the new DRC violations*
5. *Inspect the regressed paths on clock "clk_core"*

There is **no generic "optimize placement"** and no automatic fix/TCL/SDC/floor
plan generation (§26).

## 7. Provenance

`physicalSourceArtifact(run, key)` + `physicalProvenance(baseline, candidate,
key)` trace every finding to its artifact. Precedence:

1. explicit `metricSources[key].artifactId` (run-model §6.1 - the Phase 5
   source-precedence model),
2. preferred source type per metric (congestion → `physical_rpt`/`qor_rpt`/`log`;
   skew → `timing_rpt`/…),
3. first available artifact, else `null`.

Findings reference artifacts - report contents are never duplicated.

## 8. Experiment integration

Persistent experiments (phase 10, Part A) analyze with `analyzeExperiments({
runs, baselineRun, metrics, groupName })` where `groupName` makes the whole
experiment one group. `experimentTradeoffs({ runs, baselineRun, objective })`
builds a deterministic tradeoff view over the **explicit objective keys**
(primary → ranked first, secondary → ranked, constraints → shown, never
ranked):

```
RUN_B  WNS: worse   Congestion: worse   Area: baseline   → TRADEOFF (no verdict)
```

The engineer decides; no run is ever declared "better overall".

## 9. UI

`src/PhysicalDesignPanel.jsx` (Run Detail in the Workspace) shows:

- physical stat grid (Utilization / Congestion / Wirelength / DRC) with units,
  per-metric classification chips, `↑ +6.6 pp (+91.7% rel)` deltas and source
  artifacts;
- `PHYSICAL REGRESSION` / `PHYSICAL IMPROVEMENT` verdict banner;
- related timing evidence (strength chip, explanation, affected clocks);
- ranked `INVESTIGATE` list.

The Experiments page gained persistent experiment cards: create, add/remove
runs, set baseline, edit objective, analyze, status (DRAFT/ACTIVE/COMPLETED/
ARCHIVED) and the tradeoff table.

## 10. Limitations

**Blocking**: none for the stated scope (foundation).

**Non-blocking**: `peakCongestion` / `densityPct` / `antennaViolations` /
`unconnectedPins` have no adapter patterns; signoff DRC is not parsed; the
"why did placement fail?" question is explicitly out of scope until more
evidence (congestion maps, region analysis) exists.

**Future**: per-region congestion analysis, routing-derived net delay models,
signoff DRC/LVS ingestion, physical metric dictionary extensions (each
requiring patterns + audit rows + tests).