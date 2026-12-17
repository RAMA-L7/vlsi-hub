<div align="center">

<img src="https://img.shields.io/badge/version-0.12.0-0f172a?style=for-the-badge" alt="version"/>
<img src="https://img.shields.io/badge/license-MIT-639922?style=for-the-badge" alt="license"/>
<img src="https://img.shields.io/badge/React-18-378ADD?style=for-the-badge&logo=react&logoColor=white" alt="react"/>
<img src="https://img.shields.io/badge/Vite-5-EF9F27?style=for-the-badge&logo=vite&logoColor=white" alt="vite"/>
<img src="https://img.shields.io/badge/Tests-409%20Passing-27500A?style=for-the-badge" alt="tests"/>
<img src="https://img.shields.io/badge/Real%20Silicon-Caravel%20Sky130-0F766E?style=for-the-badge" alt="caravel"/>

<br/><br/>

<h1>VLSI Hub</h1>

<p><strong>Open-source EDA intelligence, QoR governance, and signoff readiness platform for ASIC synthesis, P&amp;R, and STA engineers.</strong></p>

<p>
Ingest multi-vendor logs &amp; reports · Separate Block-Level vs Top-Level hierarchy · Compare runs · Evaluate regression gates &amp; signoff readiness · Validate SDC constraints<br/>
Runs offline in your browser (IndexedDB + Web Workers) or scales with an optional Node.js Team Server &amp; Compute-Farm CLI.
</p>

### Live App: [vlsi-hub.vercel.app](https://vlsi-hub.vercel.app) · Website: [rama-l7.github.io/vlsi-hub](https://rama-l7.github.io/vlsi-hub/) · Full Manual: [docs/USER_GUIDE.md](docs/USER_GUIDE.md)

</div>

---

## Table of Contents

- [Overview](#overview)
- [System Architecture Diagrams](#system-architecture-diagrams)
- [Real Silicon Workspace (Caravel Sky130 Block + Top)](#real-silicon-workspace-caravel-sky130-block--top)
- [All 14 Pages & Key Capabilities](#all-14-pages--key-capabilities)
- [Supported EDA Tools & Verification Status](#supported-eda-tools--verification-status)
- [Quick Start (Browser, Team Server & CLI)](#quick-start-browser-team-server--cli)
- [Project Structure](#project-structure)
- [Testing & Quality Gates](#testing--quality-gates)
- [Deployment & Related Projects](#deployment--related-projects)
- [License](#license)

---

## Overview

**VLSI Hub** is a deterministic intelligence and governance layer sitting above heterogeneous RTL-to-GDSII EDA tools. Instead of fragile one-off grep/Tcl scripts, VLSI Hub normalizes logs, timing reports, QoR summaries, physical metrics, DRC/LVS/antenna/IR-drop reports, and `.sdc` constraints into a single **Run Model** (`Project -> Design -> Block [BLOCK LEVEL / TOP LEVEL] -> Run`) with:

- **Zero synthetic preloaded fixtures** in the workspace: ships with real taped-out **Efabless Caravel Sky130 (`caravel_user_project`)** OpenLane/OpenSTA/Magic/Netgen/PDNSim artifacts (`user_proj_example` Block-Level vs `user_project_wrapper` Top-Level).
- **Evidence-first normalization**: Missing metrics always stay `NOT_AVAILABLE` / `NOT_EVALUATED` - never fabricated and never coerced to `0`.
- **Dual execution modes**:
  - **100% Local Browser Mode**: React + Vite + Web Worker parser + IndexedDB v4 (`SHA-256` deduplicated artifact blobs, multi-tab safe storage). No data leaves your machine.
  - **Optional Team & CI Mode**: Zero-dependency Node.js HTTP server (`server/`) with RBAC, SSE live streams, webhooks, and compute-farm upload/gate/experiment CLIs (`scripts/`).

---

## System Architecture Diagrams

### 1. Platform & Data Flow Architecture

```mermaid
flowchart TB
    subgraph INPUTS ["EDA Artifacts & Streams"]
        direction LR
        F1["Logs & QoR\n.log · .qor · metrics.csv"]
        F2["STA Reports\n.rpt · .mtarpt · .summary"]
        F3["Signoff Reports\nDRC · LVS · Antenna · IR-Drop"]
        F4["Constraints & Compressed\n.sdc · .gz archives"]
    end

    subgraph INGEST ["Parallel Ingestion Pipeline"]
        WK["Web Worker\nsrc/workers/parseWorker.js\n(Gzip + Chunked Streaming)"]
        CLI["Compute-Farm CLI\nscripts/upload-cli.mjs"]
        DET["Auto-Detect & Precedence\nsrc/adapters/index.js\nsourcePrecedence.js"]
        MRG["Multi-Artifact Run Merger\nsrc/storage/ingest.js"]
    end

    subgraph STORE ["Dual Persistence Layer (dataSource.js)"]
        IDB[("Browser IndexedDB v4\nProjects · Designs · Blocks\nRuns · Baselines · Waivers\nSHA-256 Blobs · Audit")]
        SRV[("Optional Team Server\nserver/index.js + store.js\nRBAC · SSE · Webhooks")]
    end

    subgraph ENGINES ["Deterministic Analysis Engines (src/analysis/)"]
        CMP["Cross-Run Comparison\nnormalizeRun · compareRuns"]
        PHY["Physical Intelligence\nstage relevance · timing correlation"]
        GAT["Regression Gates & Workflow\nevaluateGate · autoPromote"]
        SIG["Signoff Readiness Cockpit\nevaluateReadiness · MCMM Matrix"]
        EXP["Experiments Engine\nTag sweep & persistent objectives"]
        EXP_OUT["Export Packet Builder\nHTML · Markdown · JSON"]
    end

    subgraph UI ["React 18 UI (14 Lazy-Loaded Views + Recharts)"]
        U1["Workspace · Overview · Real Silicon Lab"]
        U2["Signoff Cockpit · Experiments · Live Run"]
        U3["Log Analyzer · Timing Viewer · Run Comparison"]
        U4["QoR Trends · SDC Tools · Fixes Advisor · Rta"]
    end

    F1 & F2 & F3 & F4 --> WK & CLI
    WK --> DET
    CLI --> DET
    DET --> MRG
    MRG --> IDB & SRV
    IDB & SRV --> CMP & PHY & GAT & SIG & EXP
    CMP & PHY & GAT & SIG --> EXP_OUT
    ENGINES --> UI
```

### 2. Hierarchical Design & Signoff Gate Pipeline

```mermaid
flowchart TD
    PROJ["Project (e.g. Caravel Sky130 · sky130A)"] --> DES["Single Design (caravel_user_project)"]
    DES --> BLK["BLOCK LEVEL (isTop: false)\nuser_proj_example · RUN_001"]
    DES --> TOP["TOP LEVEL (isTop: true)\nuser_project_wrapper · RUN_002"]

    BLK & TOP --> CHK["Domain Evidence Checks\nTIMING · PHYSICAL · POWER · CONSTRAINTS"]
    CHK --> WV{"Matching Active Waiver?\n(scoped by block/stage/expiry)"}
    WV -->|Yes| WVD["Mark WAIVED with owner & reason"]
    WV -->|No| EVL{"Evaluate Limits & Required Checks"}

    EVL -->|Missing Required Evidence| INC["INCOMPLETE\n(never coerced to PASS or 0)"]
    EVL -->|Limit or Rule Violated| NR["NOT READY\n(e.g. 3 antenna violations)"]
    EVL -->|All Required Pass / Waived| RDY["READY\n(e.g. user_project_wrapper)"]

    WVD --> GATE["Regression Gate & Workflow Decision\nsrc/workflow/"]
    INC & NR & RDY --> GATE
    GATE -->|PASS + Completed| PRM["Baseline Promotion + Audit Event"]
    GATE -->|BLOCKED| OVR["Blocked (override requires reason + audit)"]
```

### 3. SDC Tools & External Rta Flow

```mermaid
flowchart LR
    subgraph GEN ["SDC Generator (UI Form)"]
        G1["Clocks · Generated Clocks · Virtual Clocks"] --> G2["I/O Delays · DRV · Exceptions · AOCV"]
        G2 --> G3["Live Preview & Download .sdc"]
    end

    subgraph CHK ["SDC Checker (49 Deterministic Checks)"]
        C1["Parse Uploaded .sdc"] --> C2["11 Error Checks"]
        C1 --> C3["15 Warning Checks"]
        C1 --> C4["23+ Info Checks"]
    end

    G3 -->|Feed Synthesis / STA| EDA["DC · Genus · PrimeTime · OpenSTA"]
    EDA -->|Export .sdc| CHK
    CHK -->|Deep I/O Budgeting & 174 Pre-STA Checks| RTA["Launch External Rta\n(VITE_RTA_URL)"]
```

---

## Real Silicon Workspace (Caravel Sky130 Block + Top)

Instead of synthetic toy fixtures, first-run bootstrap (`src/realData/caravelBootstrap.js`) seeds two real taped-out runs from `examples/caravel/` under one Design (`caravel_user_project`):

| Hierarchy Tier | Block Name | Run ID | Key Real Metrics Parsed | Signoff Status |
|---|---|---|---|---|
| `BLOCK LEVEL` (`isTop: false`) | `user_proj_example` | `RUN_001` | Setup WNS `7.790 ns`, Hold WNS `0.500 ns`, DRC `0`, LVS `Clean`, **Antenna `3`**, Wirelength `109324`, Dyn Power `0.491 mW`, no IR-drop report | **`NOT READY`** (`PHYSICAL/antenna`, `POWER/irDrop`) |
| `TOP LEVEL` (`isTop: true`) | `user_project_wrapper` | `RUN_002` | Setup WNS `7.160 ns`, Hold WNS `0.100 ns`, DRC `0`, LVS `Clean`, **Antenna `0`**, **IR-Drop `0 V`** (`<= 0.05 V`), Dyn Power `0.506 mW`, Wirelength `37542` | **`READY`** (`TIMING PASS`, `PHYSICAL PASS`, `POWER PASS`) |

---

## All 14 Pages & Key Capabilities

> For complete click-by-click instructions on every control, panel, and workflow modal, read **[docs/USER_GUIDE.md](docs/USER_GUIDE.md)**.

| Tab | Purpose |
|---|---|
| **Overview** | Active run KPIs, issue breakdown by category, clock domain health, block WNS trend, Web Worker drag-and-drop upload |
| **The Story** | Architectural overview of deterministic EDA intelligence and invariant design rules |
| **Real Silicon Lab** | Dedicated `BLOCK LEVEL` vs `TOP LEVEL` side-by-side comparison for Caravel Sky130 + collapsible replay stream scenarios |
| **Workspace** | Project/Design/Block hierarchy tree, multi-file folder & `.gz` import, `WorkflowPanel`, `PhysicalDesignPanel`, `SignoffCard`, `GatePanel`, `WaiversPanel`, `ArtifactViewer`, HTML/MD/JSON packet export |
| **Experiments** | Tag-based design-space sweeps + persistent experiment entities with primary/secondary objectives and spread statistics |
| **Signoff** | Full Signoff Readiness Cockpit: domain readiness, MCMM scenario x metric matrix, run-vs-baseline lifecycle comparison, blockers & provenance |
| **Live Run** | Streaming incremental log/metric ingestion (`SSE`, file watch, or simulated tool replay) with live gate evaluation |
| **Log Analyzer** | Auto tool detection, multi-line issue joining, code grouping (`CODE x N`), severity/category filtering, fix hints, CSV export |
| **Timing Viewer** | Dynamic slack distribution histogram, clock domain WNS chart, virtualized critical paths table, delay & DRV breakdown, CSV export |
| **Run Comparison** | Side-by-side Run A vs Run B metric deltas, category deltas, and New / Fixed / Remaining issue diffs |
| **QoR Trends** | Multi-run WNS/TNS/Errors/Area/Cells plots with regression threshold lines and sortable run table |
| **SDC Tools** | 49-rule SDC Checker + full-featured SDC Constraint Generator with `.sdc` download |
| **Constraint Intelligence** | Launch-only integration to external Rta pre-STA SDC & I/O budgeting tool (`VITE_RTA_URL`) |
| **Fixes Advisor** | Aggregated actionable remediation guide ranked by occurrence count across logs |

---

## Supported EDA Tools & Verification Status

| Tool / Format | Vendor / Ecosystem | Detected Types | Verification Evidence in Repo |
|---|---|---|---|
| **OpenLane / OpenROAD / OpenSTA** | Open-Source Silicon | `log`, `timing_rpt`, `qor_rpt`, `signoff_rpt`, `metrics.csv` | Real Caravel Sky130 taped-out artifacts ([tests/real-caravel.test.js](tests/real-caravel.test.js)) + live browser QA |
| **Magic DRC / Netgen LVS / PDNSim** | Open-Source Silicon | `signoff_rpt` (`drc`, `lvs`, `irDropMax`) | Real Caravel Sky130 signoff dumps ([tests/real-caravel.test.js](tests/real-caravel.test.js)) |
| **Synopsys Design Compiler & PrimeTime** | Synopsys | `log`, `qor_rpt`, `timing_rpt` | Real public SAED32 / Caravel academic reports ([tests/real-commercial.test.js](tests/real-commercial.test.js)) |
| **Cadence Genus, Innovus & Tempus** | Cadence | `log`, `qor_rpt`, `timing_rpt`, `signoff_rpt` (`verify_drc`, `verifyProcessAntenna`) | Real public GPDK045 / FreePDK45 reports ([tests/real-commercial.test.js](tests/real-commercial.test.js)) |
| **Siemens Calibre DRC** | Siemens | `signoff_rpt` (`RULECHECK`, DRC & antenna rules) | Real public FreePDK45 Calibre summaries ([tests/real-commercial.test.js](tests/real-commercial.test.js)) |
| **ICC2 / Pegasus / Voltus / RedHawk / PT-PX / Calibre LVS** | Commercial Signoff | `log`, `qor_rpt`, `signoff_rpt` | Unit-tested format patterns ([tests/adapters.test.js](tests/adapters.test.js), [tests/integration-e2e.test.js](tests/integration-e2e.test.js)); live proprietary dumps vary by foundry/wrapper |

---

## Quick Start (Browser, Team Server & CLI)

### Prerequisites
- [Node.js](https://nodejs.org) v18+ (verified on v20 CI and Windows Node v26)
- npm v9+

### 1. Run Locally (Browser-Only Mode)

```bash
git clone https://github.com/RAMA-L7/vlsi-hub.git
cd vlsi-hub
npm install
npm run dev
```

Open **`http://localhost:5173`** - zero backend setup required; real Caravel Sky130 runs load automatically in IndexedDB.

### 2. Optional: Team Server + Upload CLI

```bash
# Terminal 1: start the team server with RBAC enabled
node server/cli.js --port 8787 --host 127.0.0.1 --data ./vlsi-hub-data --rbac \
  --token dev-admin:admin:alice --token ci-bot:engineer:jenkins

# Terminal 2: parse & upload a multi-artifact EDA run directory (supports .gz)
node scripts/upload-cli.mjs --dir ./examples/caravel/user_project_wrapper \
  --server http://127.0.0.1:8787 --project proj_1 --design des_1 --block blk_top \
  --stage signoff --token ci-bot --tags caravel,top
```

---

### Large runs (hundreds of MB)

Uploads are streamed and chunked instead of one base64 JSON POST:

```bash
node scripts/upload-cli.mjs --dir ./my_run --server http://localhost:8787 \
  --project <projectId> --design <designId> --block <blockId> --stage signoff \
  --max-request-bytes 8388608 --retries 3
```

- `--no-files` still keeps every artifact provenance record (metadata only).
- Server limits: `--max-body-bytes` / `--max-file-bytes` (or
  `VLSI_HUB_MAX_BODY_BYTES` / `VLSI_HUB_MAX_FILE_BYTES`).
- Progress and retries are printed to stderr; the final JSON summary stays on
  stdout.

## Project Structure

```text
vlsi-hub/
├── src/
│   ├── App.jsx                        # Lazy-loaded 14-page shell, navigation & context state
│   ├── pages/                         # Overview, LogAnalyzer, TimingViewer, RunComparison, QoRTrend, SDCTools, FixesAdvisor
│   ├── WorkspacePage.jsx              # Hierarchical Project/Design/Block workspace & run management
│   ├── SignoffCockpitPage.jsx         # Full readiness cockpit, MCMM matrix & report exports
│   ├── ExperimentsPage.jsx            # Persistent experiments & tag-based sweeps
│   ├── LiveRunPage.jsx                # Live streaming ingestion & incremental parsing
│   ├── DemoLabPage.jsx                # Real Silicon Lab (Block vs Top Caravel) + replay scenarios
│   ├── PhysicalDesignPanel.jsx        # Physical metrics & timing correlation UI
│   ├── SignoffCard.jsx                # Compact run readiness summary + cockpit handoff
│   ├── GatePanel.jsx / WorkflowPanel.jsx / WaiversPanel.jsx / PolicySettingsModal.jsx
│   ├── adapters/                      # Multi-vendor EDA parsers (index, log, timing, qor, metrics, signoffReports, sdc, contract)
│   ├── analysis/                      # comparison, correlation, gates, experiments, physical, signoff, export
│   ├── ingestion/                     # Recursive browser file/folder discovery, gzip & incremental log stream
│   ├── realData/                      # Real Caravel Sky130 lazy loader & IndexedDB bootstrap
│   ├── storage/                       # IndexedDB v4, remote HTTP client, dataSource router & SHA-256 blobs
│   ├── workers/                       # Off-main-thread Web Worker parser + client bridge
│   └── workflow/                      # Baseline promotion, policy rules, waivers & immutable audit log
├── server/                            # Zero-dep Node HTTP team backend (auth/RBAC, SSE, store, webhooks)
├── scripts/                           # upload-cli.mjs, gate-cli.mjs, experiment-cli.mjs, lint-check.mjs
├── examples/caravel/                  # Real Efabless Caravel Sky130 Block & Top artifacts (27 files)
├── tests/
│   ├── fixtures/commercial/           # Public academic-PDK commercial reports (DC, PT, Genus, Innovus, Tempus, Calibre)
│   └── *.test.js                      # 409 automated Node test cases across adapters, storage, workflow, signoff & CLIs
├── docs/                              # USER_GUIDE.md + architecture & phase specifications
└── .github/workflows/ci.yml           # CI gate: lint + 409 tests + Vite build + bundle <= 500 kB + CLI smoke
```

---

## Testing & Quality Gates

```bash
npm run lint     # Syntax check, unresolved relative imports & project rules across 162 files
npm test         # Runs 409 automated tests across adapters, real Caravel, commercial corpus, storage, gates, signoff & CLIs
npm run build    # Production Vite build (code-split chunks verified <= 500 kB)
```

---

## Deployment & Related Projects

### Static Hosting (Vercel / Netlify / GitHub Pages)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/RAMA-L7/vlsi-hub)

Every push to `main` runs `.github/workflows/ci.yml` and builds `dist/` cleanly with zero backend requirement for browser-only mode.

### Related Ecosystem Tools

| Project | Description | Links |
|---|---|---|
| **Ṛta Constraint Intelligence** | Deterministic pre-STA SDC & hierarchical I/O budgeting engine (`174` checks) | [GitHub](https://github.com/RAMA-L7/rta-constraint-intelligence) · [Live App](https://rta-constraint-intelligence-294wudzqxdnhluyqk6eskp.streamlit.app/) |
| **VLSI Multi-Agent** | Evidence-first multi-agent orchestration across synthesis, STA, P&R & signoff | [GitHub](https://github.com/RAMA-L7/vlsi-multi-agent) |

---

## License

MIT - [RAMA-L7](https://github.com/RAMA-L7)
