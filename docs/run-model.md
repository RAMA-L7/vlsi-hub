# Normalized Run Model

> The backbone of VLSI Hub. Every feature references a `Run`. This document is the source of truth for the data model; all adapters normalize into it.

Status: **Draft v0.1**

---

## 1. Hierarchy

```text
Project
  └── Design
        └── Block
              └── Flow  (sequence of stages)
                    └── Run  (one execution of a stage)
```

Example:

```text
ORCA_TOP                      (project)
└── ORCA_TOP                  (design)
    └── TOP                   (block)
        ├── Synthesis
        │   ├── RUN_001
        │   ├── RUN_002
        │   └── RUN_003
        ├── Floorplan
        │   └── RUN_001
        ├── Placement
        │   └── RUN_001
        ├── CTS
        ├── Routing
        └── STA
```

`Run` objects carry `parent` and `baseline` references so comparisons and regressions always have context.

---

## 2. Stage enum

```text
rtl | synthesis | floorplan | placement | cts | routing | sta | signoff
```

Flows are ordered arrays of stages. A run belongs to exactly one stage.

---

## 3. Core entities

```ts
// Project - top-level workspace
interface Project {
  id: string
  name: string
  description?: string
  createdAt: string            // ISO 8601
  updatedAt: string
}

// Design - the RTL-to-GDSII object being built
interface Design {
  id: string
  projectId: string
  name: string
  technologyNode?: string      // e.g. "28nm"
  library?: string             // e.g. "SAED28"
  createdAt: string
  updatedAt: string
}

// Block - a hierarchical unit within a design
interface Block {
  id: string
  designId: string
  name: string                  // "TOP" | "CORE" | ...
  isTop: boolean
}

// Flow - ordered stage sequence for a block
interface Flow {
  id: string
  blockId: string
  stages: Stage[]               // ordered
  createdAt: string
}

// Stage - one slot in a flow, may reference a baseline/target run
interface Stage {
  id: string
  flowId: string
  kind: StageKind               // "synthesis" | "placement" | ...
  order: number
  baselineRunId?: string
  targetRunId?: string          // last known-good
}
```

---

## 4. The Run entity

```ts
type RunStatus = "running" | "completed" | "failed" | "aborted"

interface Run {
  id: string                    // stable identity, e.g. "RUN_042"
  projectId: string
  designId: string
  blockId: string
  stage: StageKind

  tool: string                  // canonical id: "yosys" | "openroad" | "opensta" | "genus" | "innovus" | "icc2" | "primetime" | "tempus" | "dc"
  toolVersion?: string

  startedAt?: string            // ISO 8601
  durationSec?: number
  status: RunStatus

  tags: string[]                // "baseline", "experiment:util72", ...
  notes?: string

  // What changed for this run (used by Change Tracking + Regression Engine)
  changes?: {
    rtlCommit?: string
    sdcHash?: string            // content hash of the SDC
    library?: string
    toolVersion?: string
    toolOptions?: string        // canonicalized option string
    floorplan?: string          // config hash
    placement?: string          // config hash
    cts?: string
    routing?: string
  }

  // Files that make up the run
  artifacts: Artifact[]

  // Normalized metrics, namespaced by stage kind
  metrics: RunMetrics

  // Parsed issues (errors/warnings) from all artifacts
  issues: Issue[]

  // Timing paths (from timing reports)
  paths: TimingPath[]

  // Clock domain health
  clockDomains: ClockDomain[]

  // Constraint intelligence results (from Ṛta) - nullable until Ṛta runs
  constraints?: ConstraintResult

  baselineRunId?: string
  parentRunId?: string          // run that produced this run's inputs

  // Run-level engineering gate status (workflow-automation.md §3). Deliberately
  // INDEPENDENT of `status`: a completed run can hold gateStatus FAIL; a
  // failed/aborted run always holds NOT_EVALUATED. Persisted by the workflow
  // engine on completion; recomputable at any time via evaluateGate.
  gateStatus?: "PASS" | "PASS_WITH_WARNINGS" | "FAIL" | "INCOMPLETE" | "NOT_EVALUATED"
  gateEvaluatedAt?: string      // ISO timestamp of the last persisted evaluation

  createdAt: string
}
```

---

## 5. Artifacts

```ts
type ArtifactType =
  | "log"        // tool console / log file
  | "timing_rpt" // STA report (.rpt)
  | "qor_rpt"    // QoR summary report
  | "sdc"        // constraints
  | "def"        // physical data exchange format
  | "netlist"    // .v / .sv / .db
  | "metrics"    // structured metric dump (JSON/CSV)

interface Artifact {
  id: string
  runId: string
  name: string                  // "synthesis.log"
  type: ArtifactType
  sizeBytes?: number
  sha256?: string               // for change detection
  url?: string                  // object URL / server path
  parsedAt?: string
}
```

`sha256` on artifacts is the foundation of Change Tracking and of the "did anything actually change?" check in the Regression Engine.

---

## 6. Normalized metrics

Metrics are **namespaced by stage** so a synthesis run and a routing run can live side by side without key collisions. Keys are canonical and tool-agnostic; adapters translate tool-specific names into them (see [adapters.md](./adapters.md) for the mapping table).

```ts
interface RunMetrics {
  qor: {                         // synthesis + any stage
    area?: number                // µm²
    cells?: number
    combinationalCells?: number
    sequentialCells?: number
    nets?: number
    wns?: number                 // ns
    tns?: number                 // ns
    nvp?: number
    dynamicPower?: number        // mW
    leakagePower?: number        // µW
    utilizationPct?: number
    wireLength?: number          // µm
    maxFanout?: number
  }
  physical?: {                   // floorplan | placement | cts | routing
    utilizationPct?: number
    congestionPct?: number
    peakCongestion?: number      // overflow measure (0..n)
    densityPct?: number
    wireLength?: number          // µm
    antennaViolations?: number
    drcViolations?: number
    unconnectedPins?: number
    clockSkew?: number           // ns
    insertionDelay?: number      // ns
    clockBuffers?: number
    worstHoldSlack?: number      // ns
    worstSetupSlack?: number     // ns
  }
  timing: {                      // sta | signoff
    wns?: number
    tns?: number
    nvp?: number
    holdWns?: number
    holdTns?: number
    holdNvp?: number
    minTransitionViolations?: number
    minCapViolations?: number
  }
  signoff?: {                    // signoff
    drcViolations?: number
    lvsClean?: boolean
    irDropMax?: number           // mV or %
    emViolations?: number
    setupMet?: boolean
    holdMet?: boolean
  }
}
```

All numeric metrics are optional. A run never fabricates `0` for an unknown metric; missing = `undefined`.

### 6.1 Metric source provenance

Every normalized metric a **live run** observes carries source provenance so a
later lower-quality artifact cannot overwrite an authoritative value
([regression-gates.md §8](./regression-gates.md)):

```ts
interface MetricSourceMeta {
  sourceType: "qor_rpt" | "timing_rpt" | "physical_rpt" | "metrics" | "log" | "unknown"
  sourceKind: string        // human kind, e.g. "qor-report" | "log-derived"
  sourceLevel: number       // precedence 6..1, see sourcePrecedence.js
  sourceArtifactId: string | null
}

interface RunMetricSources {
  qor?:      { [metric: string]: MetricSourceMeta }
  physical?: { [metric: string]: MetricSourceMeta }
  timing?:   { [metric: string]: MetricSourceMeta }
  signoff?:  { [metric: string]: MetricSourceMeta }
}
```

`mergeRun` accepts a parsed metric only when its source precedence is >= the
value already stored (equal → last-write-wins) and only stores finite numbers.
The gate engine reads `run.metricSources` for every explanation; static runs
fall back to a deterministic best-effort attribution from `run.artifacts`.

---

## 7. Issues

```ts
type Severity = "error" | "warning" | "info" | "note"

interface Issue {
  id: string
  runId: string
  artifactId: string
  severity: Severity
  code?: string                 // canonical code, e.g. "ELAB-302"
  toolCode?: string             // original tool code
  category?: string             // "timing" | "elaboration" | "netlist" | "physical" | "optimization" | "clock" | ...
  message: string
  lineNumber?: number
  fixHint?: string
  firstSeenRunId?: string       // set by Log Intelligence
  lastSeenRunId?: string
  occurrences: number           // count in this run
  stableKey: string             // used to match issues across runs (see §7.1)
}
```

### 7.1 Stable issue identity

Cross-run "new / fixed / remaining / persistent / increasing" analysis requires issues to be matched between runs. `stableKey` normalizes noise:

```
key = code              (when a code exists)
    | normalizedMessage (else: lowercase, strip pin/cell instance suffixes, collapse numbers)
```

A key like `OPT-110:High fanout on net` is deliberately per-code + message-shape, not per-net, so `OPT-110 ×15` collapses to one tracked issue.

---

## 8. Timing paths

```ts
interface TimingPath {
  id: string
  runId: string
  pathIndex: number
  startpoint: string            // "FF_A/Q"
  endpoint: string              // "FF_B/D"
  clock: string                 // "clk_core"
  pathGroup?: string
  pathType: "setup" | "hold" | "max" | "min"
  slack: number                 // ns
  violated: boolean
  logicDelay?: number           // ns - enables net-vs-logic split
  netDelay?: number             // ns
  logicDepth?: number
  fanout?: number
  stableKey: string             // "startpoint|endpoint|clock" for cross-run tracking
}
```

`stableKey` powers Cross-Run Path Tracking: the same physical path observed across runs is matched by `startpoint|endpoint|clock`, letting the Regression Engine see whether logic delay or net delay is degrading.

---

## 9. Clock domains

```ts
interface ClockDomain {
  id: string
  runId: string
  name: string
  period?: number               // ns
  wns?: number
  tns?: number
  nvp?: number
  skew?: number                 // ns (post-CTS)
  insertionDelay?: number       // ns
  sinks?: number
  source?: string               // port or pin
  isVirtual: boolean
}
```

---

## 10. Storage (browser-first)

IndexedDB database `vlsi-hub`:

| Object store | Key | Notes |
|---|---|---|
| `projects` | id | |
| `designs` | id | index: projectId |
| `blocks` | id | index: designId |
| `flows` | id | index: blockId |
| `runs` | id | index: designId, blockId, stage, baselineRunId |
| `artifacts` | id | index: runId, sha256 |
| `issues` | id | index: runId, stableKey |
| `paths` | id | index: runId, stableKey |
| `clockDomains` | id | index: runId |
| `constraintResults` | runId | Ṛta output, one per run |
| `baselines` | `${blockId}:${stage}` | baseline + promotion history (workflow-automation.md §8) |
| `qorTargets` | `${blockId}:${stage}` | gate config + workflow policy (§12) |
| `workflowEvents` | id (auto-increment) | append-only audit log; index: runId, blockId, action |
| `meta` | key | sequences, bookkeeping |

Large artifact bodies (logs, DEFs) live in IndexedDB blobs or the Cache API, keyed by `sha256`, never duplicated.

The data layer is a thin store API (`get/save/query`) so the same `core/` module can be re-hosted against a server (FastAPI) without UI changes.

---

## 11. Baseline & targets

- `Stage.baselineRunId` - the accepted "known-good" run for that stage.
- `Stage.targetRunId` - a targets/budget object (see §12).
- Every run whose stage has a baseline can render a Baseline Check: per-metric pass/fail vs the baseline, with an overall status.
- Since Phase 7 the `baselines` record is written **only** by the safe workflow
  engine (`promoteBaseline`): eligibility is gate-driven, promotion is explicit,
  and every transition is audited. The record keeps a full **promotion history**
  - the previous baseline is never deleted (RUN_041 → RUN_042 → RUN_044 is
  preserved). See [workflow-automation.md](./workflow-automation.md).

---

## 12. QoR targets & gate configuration

QoR targets are persisted in the `qorTargets` store, one record per `blockId:stage`.
Since Phase 6 the record also carries **baseline regression rules**, and target
entries may be explicit `{ operator, value, blocking }` objects - this is the
config consumed by the Engineering Gates engine
([regression-gates.md §12–§14](./regression-gates.md)).

```ts
interface GateConfigRecord {
  id: string                 // `${blockId}:${stage}`
  blockId: string
  stage: StageKind
  targets: {
    // legacy: number = default operator (>= or <= from metric direction) + blocking
    wns?: number
    area?: number
    // explicit:
    [metric: string]: number | {
      operator: ">=" | ">" | "<=" | "<" | "==" | "!="
      value: number
      blocking?: boolean     // default true
    }
  }
  baselineRules: Array<{    // regression gates vs the stage baseline
    metric: string
    allowedRegression: number   // absolute units, in the metric's own scale
    blocking?: boolean          // default true
  }>
  policy?: {                // conservative workflow policy (workflow-automation.md §6)
    autoPromotePassedRuns?: boolean   // default false
    allowPassWithWarnings?: boolean   // default false
    blockIncomplete?: boolean         // default true
    blockFailedGates?: boolean        // default true
    requireOverrideReason?: boolean   // default true
  }
  updatedAt: string
}
```

API: `setGateConfig({ blockId, stage, targets, baselineRules, policy })`,
`getGateConfig(blockId, stage)`, `setTargets` (legacy; preserves baselineRules),
`setBaselineRules` (preserves targets), `clearTargets`. Evaluation is computed on
demand (`evaluateGate`) - GateResults are never stored. The `policy` field
(normalized against the conservative defaults) drives baseline eligibility.