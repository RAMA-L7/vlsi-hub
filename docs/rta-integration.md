# VLSI Hub ↔ Ṛta - Product Boundary & External Launch

> **V1 integration: external application launch.** Ṛta is an **independent,
> specialized product**; VLSI Hub is the central workspace that launches it.
> Deep integration is explicitly deferred until both products mature.

Status: **v0.9.0** - launch-only integration. The programmatic contract in
§4 is a **reference for a future optional phase** - it is NOT implemented.

---

## 1. Product boundary

```text
                 VLSI HUB
                    │
        ┌───────────┴───────────┐
        │                       │
        ▼                       ▼
 VLSI Run Intelligence       Ṛta
        │                 Constraint
        │                 Intelligence
        └──────────┬────────────┘
                   │
             Engineer Workflow
```

| Capability | Owned by |
|---|---|
| Run identity, artifact storage, UI | VLSI Hub |
| Log/timing parsing, comparison, correlation, experiments, gates, live ingestion | VLSI Hub |
| SDC parsing, constraint analysis, coverage, readiness, findings | **Ṛta (external)** |
| Deployment stack | Independent (VLSI Hub = static site / Vercel; Ṛta = Streamlit) |

Rules:

- **VLSI Hub does not reimplement SDC logic.** The v0.7.0 SDC Checker/Generator
  remain available in-app, but constraint *intelligence* is Ṛta's job.
- **No API, no iframe, no authentication, no data synchronization.**
- The two products evolve and ship independently; VLSI Hub only points at Ṛta.

---

## 2. V1 integration - external application launch

### 2.1 Entry point

The **Constraint Intelligence** page (`src/ConstraintIntelligencePage.jsx`)
is the single, deliberate entry point in the VLSI Hub sidebar:

```text
┌───────────────────────────────────────────────────────────┐
│  Constraint Intelligence                                  │
│  SDC constraint analysis via Ṛta - a separate tool.       │
│                                                           │
│  ✓ Constraint coverage    ✓ Readiness analysis           │
│  ✓ Clock analysis         ✓ Constraint findings          │
│  ✓ Timing constraint checks                               │
│                                                           │
│        [ Open Ṛta Constraint Intelligence ]  ↗           │
│  Opens in a new tab - this workspace stays intact.       │
└───────────────────────────────────────────────────────────┘
```

- Launch is a plain external navigation: `target="_blank"`,
  `rel="noopener noreferrer"` (the opener never gets access to the tab).
- The user never loses the VLSI Hub workspace.
- **No contextual payload is sent** (run id, SDC text, etc.). A future phase
  may pass context only if/when Ṛta supports URL-based import - not before.

### 2.2 Configuration - one source of truth

The URL lives in exactly one place, `src/integrations/external-tools/rta.js`:

```js
DEFAULT_RTA_URL = "https://rta-constraint-intelligence-294wudzqxdnhluyqk6eskp.streamlit.app/"
```

Resolution precedence (`resolveRtaUrl`):

```text
explicit override (tests/deployment config)
        → envUrl   (VITE_RTA_URL, Vite build-time env)
        → DEFAULT_RTA_URL
```

- Blank values are ignored - an empty env var never produces a dead link.
- The UI facade (`src/integrations/external-tools/index.js`) resolves once
  into a single `RTA` object the page consumes. No component hard-codes a URL.

---

## 3. What this buys

- Zero duplicated SDC logic; Ṛta can evolve independently.
- No integration API to design, version, or maintain yet.
- No coupling between two deployment stacks (static site ↔ Streamlit).
- Lower maintenance, faster product development.
- The launch path is testable and measurable: we can observe whether users
  actually use Ṛta before investing in deep integration.
- Respects the architecture: **individual VLSI products first, unified
  platform later.**

---

## 4. Future (deferred, optional) - programmatic result exchange

The following contract is the agreed target IF deep integration is ever
justified (both products mature, usage validated, Ṛta gains an import API).
It is explicitly **not built in V1**.

### 4.1 Request / response (reference)

```ts
// VLSI Hub → Ṛta (future)
interface RtaRequest {
  project?: string
  design?: string
  runId: string
  stage: StageKind
  tool?: string                 // tool that generated the SDC
  sdc: string                   // full SDC text
  netlist?: string              // optional - enables semantic checks
  scenario?: string             // e.g. "func_worst", "scan"
  corner?: string               // e.g. "ss_0p72v_125c"
}

// Ṛta → VLSI Hub (future)
interface RtaResult {
  schemaVersion: number
  generatedAt: string
  engineVersion: string
  health: { status: "healthy" | "attention" | "critical"; score: number } // 0..100
  errors: RtaFinding[]
  warnings: RtaFinding[]
  infos: RtaFinding[]
  coverage: {
    clocks: { total: number; primary: number; generated: number; virtual: number }
    ioDelays: { input: number; output: number }
    exceptions: { falsePaths: number; multicycle: number; maxDelay: number; minDelay: number }
    designRules: { maxTrans: number; maxCap: number; maxFanout: number; maxArea: number }
    clockProps: { uncertainty: number; latency: number; transition: number; jitter: number; propagated: number }
    derating: { operCond: boolean; timingDerate: boolean; wireLoad: boolean }
    dft: { caseAnalysis: number; idealNetwork: number; disableTiming: number }
    power: { dynamic: boolean; leakage: boolean }
  }
  readiness: { ready: boolean; blockers: string[]; caveats: string[] }
  changes?: {                       // when a baseline SDC is provided
    sdcHash: string
    vsBaseline: { baselineRunId: string; added: string[]; removed: string[]; modified: string[]; healthDelta: number }
  }
}

interface RtaFinding {
  code: string                    // e.g. "SDC-008"
  severity: "error" | "warning" | "info"
  title: string
  detail: string
  sdcLine?: number
  fix?: string
}
```

### 4.2 Future storage & rendering (reference)

- Storage: one record per run in a `constraintResults` object store (keyed by
  `runId`), written only by the future connector.
- Rendering: constraint health as one more intelligence row per run
  (QoR / Timing / Physical / Logs / **Constraints**) and a run-detail block
  (health score, findings, blockers, readiness).
- Regression tie-in: `RtaResult.changes` becomes one more correlation input -
  "constraints unchanged → a timing regression is not caused by SDC".

### 4.3 Fallback & versioning (reference)

- Missing constraint results render as a neutral "Constraints -" row; nothing
  else degrades.
- `schemaVersion` lets the UI render old results safely; `engineVersion` is
  surfaced so engineers know which rule set produced a score.

---

## 5. What VLSI Hub ships today

- **External launch**: `src/ConstraintIntelligencePage.jsx` +
  `src/integrations/external-tools/{rta,index}.js`.
- The v0.7.0 `parseSDC` checker and generator remain under
  `integrations/rta/deprecated/` - kept runnable as an in-app convenience,
  NOT a claim of constraint intelligence. They are not upgraded.

---

## 6. Tests

`tests/external-tools.test.js` - URL resolution precedence (explicit > env >
default), blank-value safety, identity/capability checklist shape, new-tab
safety (`_blank` + `noopener noreferrer`), and the single-config facade.

## 7. Files

- New: `src/integrations/external-tools/{rta,index}.js`,
  `src/ConstraintIntelligencePage.jsx`, `tests/external-tools.test.js`,
  `docs/phase-9-report.md`.
- Modified: `src/App.jsx` (nav entry + v0.9.0), `package.json` (0.9.0),
  `docs/DESIGN.md` (product boundary), `README.md` (feature + related
  projects + roadmap).