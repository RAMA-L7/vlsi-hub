# VLSI Hub - Design & Architecture

> **VLSI Hub is a unified engineering workspace for analyzing, tracking, comparing, and debugging RTL-to-GDSII design flows.**

Status: **Draft v0.1** - frozen feature list from the v0.7.0 prototype; this document defines the target.

---

## 1. Positioning

VLSI Hub answers five questions about a design process:

```text
1. What happened?
2. What changed?
3. Did the design improve or regress?
4. Why did it change?
5. Where should the engineer investigate?
```

A dashboard *presents* metrics. VLSI Hub *explains* them:

```text
WNS degraded by 210 ps
        ↓
37 new violating paths
        ↓
82% belong to clk_core
        ↓
net delay increased 29%
        ↓
congestion increased in same region
        ↓
change occurred after placement run
        ↓
INVESTIGATE PLACEMENT / ROUTABILITY
```

Related product:

> **Ṛta** answers one specialized question - *"Are my constraints healthy and meaningful?"* - and is an **independent, externally deployed product**. VLSI Hub's V1 integration is launch-only (Constraint Intelligence page → new tab). See [rta-integration.md](./rta-integration.md).

---

## 2. Architecture

```text
                         VLSI HUB
                            │
        ┌───────────────────┼────────────────────┐
        │                   │                    │
        ▼                   ▼                    ▼
   Design Manager       Run Manager          Analysis
                                                │
                              ┌─────────────────┼──────────────┐
                              │                 │              │
                              ▼                 ▼              ▼
                            QoR             Timing           Logs
                              │                 │              │
                              └─────────────────┼──────────────┘
                                                │
                                         Regression Engine
                                                │
                                         Investigation
                                                │
┌─────────────────┴────────────┐
                              │                              │
                              ▼                              ▼
              External: Ṛta (launch-only)          Future modules
```

Data layer:

```text
             EDA DATA
                │
       ┌────────┼───────────┐
       ▼        ▼           ▼
     Logs     Reports    Structured data
       │        │           │
       └────────┼───────────┘
                ▼
         Ingestion Layer  (adapters/)
                ▼
       Normalized Run Model  (core/run)
                ▼
         Analysis Engines  (analysis/)
```

### Key principle

**Run identity is the backbone.** Every analysis, comparison, regression, baseline, tag, and integration references a `Run`. Nothing else is first-class until `Run` exists. See [run-model.md](./run-model.md).

---

## 3. Module map

### V1 (current build target)

```text
                    VLSI HUB V1

        ┌──────────────────────────────┐
        │ Project / Design             │   Design Manager
        ├──────────────────────────────┤
        │ Run Management               │   Run Manager
        ├──────────────────────────────┤
        │ QoR                          │   QoR Intelligence
        ├──────────────────────────────┤
        │ Run Comparison               │   Run Comparison
        ├──────────────────────────────┤
        │ Experiments                  │   Design-Space Analysis (v0.8)
        │                              │   + Persistent Experiments (v0.10)
        ├──────────────────────────────┤
        │ Physical Design              │   Physical-Design Intelligence
        │                              │   foundation (v0.10)
        ├──────────────────────────────┤
        │ Signoff Readiness            │   Signoff Evidence Cockpit (v0.11)
        ├──────────────────────────────┤
        │ Regression                   │   Regression Engine
        ├──────────────────────────────┤
        │ Timing Explorer              │   Timing Intelligence
        ├──────────────────────────────┤
        │ Log Intelligence             │   EDA Log Intelligence
        ├──────────────────────────────┤
        │ Investigation                │   Investigation Engine
        └──────────────────────────────┘
                       +
         External launch: Ṛta (v0.9, launch-only)
```

> **Persistent Experiments + Physical-Design Intelligence shipped in v0.10.0** -
> experiments are first-class persistent entities (`src/storage/experiments.js`,
> schema v3) that reference runs by id; the physical layer
> (`src/analysis/physical/`) adds stage-aware comparison, classification,
> physical↔timing correlation, investigation hints, provenance and experiment
> tradeoffs - deterministic evidence, no scores. See
> [physical-design-intelligence.md](./physical-design-intelligence.md) and
> [physical-metrics.md](./physical-metrics.md).

> **Signoff Readiness shipped in v0.11.0** - VLSI Hub is a signoff EVIDENCE
> and READINESS cockpit, not a golden signoff engine. `src/analysis/signoff/`
> collects, normalizes, tracks, compares and explains signoff evidence
> (timing/physical/power/constraints) from EDA tools against explicit
> configuration: PASS/FAIL/INCOMPLETE/NOT_EVALUATED, per-domain coverage,
> evidence lifecycle (CURRENT/STALE/SUPERSEDED/MISSING), evidence loss ≠
> regression, scenario preservation across MCMM corners, gate + experiment
> integration. Missing evidence is never PASS and never 0. See
> [signoff-readiness.md](./signoff-readiness.md) and
> [signoff-evidence.md](./signoff-evidence.md).

### V2

Flow Timeline · Baselines · QoR Targets · Experiments (Run Tags) · Change Tracking · Artifact Explorer · Run Replay · Clock Health.

> **Experiments (Run Tags) shipped in v0.8.0** - `src/analysis/experiments/`
> groups tagged runs, ranks them per metric, computes spread/variance, and
> reuses `compareRuns` for winner + per-run baseline verdicts. See
> [experiments.md](./experiments.md).

### V3

Physical Design Intelligence **deep analysis** - congestion maps/regions, CTS
quality, routing-derived analysis, IR/EM, cross-stage correlation. (Foundation
shipped in v0.10.0; this is the deeper layer.)

### V4

Automated run monitoring · CI/CD · regression gates · historical anomaly detection · design-space exploration · optional agentic/AI layer. **AI is not part of the foundation.**

---

## 4. Prototype audit (v0.7.0)

Current reality - audited against `src/App.jsx` (2,579 lines, single file):

| Area | Reality |
|---|---|
| Structure | One file, inline styles, no `core/`, no data layer |
| Run identity | None - runs are ad-hoc `{ rid, color }` objects lost on refresh |
| Persistence | None - all state is `useState` |
| Parsers | Pure functions; real gaps in Genus / Innovus / PrimeTime formats (verified) |
| Tests / lint | None |
| Bundle | 676 KB JS (186 KB gzip), single chunk |
| Dependencies | Vite 5 (audit vulns), recharts 2.x (deprecated) |

### KEEP / REBUILD / REMOVE / DEFER

| Existing | Verdict | Becomes |
|---|---|---|
| Log Analyzer | REBUILD parsers, KEEP UX | Log Intelligence |
| Timing Viewer | REBUILD core | Timing Intelligence |
| Run Comparison | KEEP | Run Comparison |
| Experiments (v0.8) | NEW | Design-Space Analysis - tag-grouped runs, winner per group, spread/variance, baseline verdicts (`src/analysis/experiments/`) |
| QoR Trends | REBUILD metrics layer | QoR Intelligence |
| Overview Dashboard | REBUILD | Project workspace / Flow Health |
| SDC Checker + Generator | DEFER → keep as in-app convenience | External Ṛta launch (v0.9) - deep integration deferred |
| Fixes Advisor | EVOLVE | Investigation Engine (seed rules) |

---

## 5. Technology direction

- **Browser-first V1.** Preserve the zero-install promise. Normalized data layer + IndexedDB persistence in the client; `core/` designed to port to a server unchanged.
- **Adapters** isolate tool formats. A new tool = a new adapter, no core changes. See [adapters.md](./adapters.md).
- **External tools stay external.** Ṛta is launched, never embedded - no API,
  no iframe, no sync (V1). See [rta-integration.md](./rta-integration.md).
- **Real data testbeds.** Build against real OpenROAD / OpenSTA runs
  (`examples/gcd`, `examples/aes`, …) rather than fake JSON.

---

## 6. Golden example projects

Every project ships with real artifacts and expected metrics:

```text
examples/
├── gcd/
├── aes/
├── uart/
├── riscv/
└── orca/
```

Each contains RTL, SDC, Liberty, LEF, DEF, reports, and expected metrics so every release is validated against real flows.