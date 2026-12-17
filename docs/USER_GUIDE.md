# VLSI Hub User Guide

A practical, step-by-step guide to every feature, sidebar tab, workflow control, and CLI tool in **VLSI Hub (v0.12.0)**.

---

## Table of Contents

1. [Getting Started & Real Silicon Data](#1-getting-started--real-silicon-data)
2. [Project Hierarchy (Block-Level vs Top-Level)](#2-project-hierarchy-block-level-vs-top-level)
3. [Sidebar Navigation Tabs (All 14 Views)](#3-sidebar-navigation-tabs-all-14-views)
   - [Overview](#31-overview)
   - [The Story](#32-the-story)
   - [Real Silicon Lab](#33-real-silicon-lab)
   - [Workspace](#34-workspace)
   - [Experiments](#35-experiments)
   - [Signoff (Readiness Cockpit)](#36-signoff-readiness-cockpit)
   - [Live Run](#37-live-run)
   - [Log Analyzer](#38-log-analyzer)
   - [Timing Viewer](#39-timing-viewer)
   - [Run Comparison](#310-run-comparison)
   - [QoR Trends](#311-qor-trends)
   - [SDC Tools](#312-sdc-tools)
   - [Constraint Intelligence](#313-constraint-intelligence)
   - [Fixes Advisor](#314-fixes-advisor)
4. [Team Server, Remote Sync & CLI Upload](#4-team-server-remote-sync--cli-upload)
5. [Dark Mode, Connection Settings & Storage Hygiene](#5-dark-mode-connection-settings--storage-hygiene)

---

## 1. Getting Started & Real Silicon Data

1. Start the app locally with `npm run dev` and open `http://localhost:5173`.
2. On first launch, VLSI Hub automatically ingests real taped-out **Efabless Caravel Sky130 (`caravel_user_project`)** OpenLane/OpenSTA/Magic/Netgen/PDNSim artifacts from `examples/caravel/` into IndexedDB in your browser:
   - **`user_proj_example` (`BLOCK LEVEL`, `RUN_001`)**: 13 real artifacts (`WNS 7.790 ns`, `DRC 0`, `LVS Clean`, `Antenna 3`, no IR-drop report) -> **Signoff `NOT READY`**.
   - **`user_project_wrapper` (`TOP LEVEL`, `RUN_002`)**: 14 real artifacts (`WNS 7.160 ns`, `DRC 0`, `LVS Clean`, `Antenna 0`, `IR-Drop 0 V`, `Dynamic Power 0.506 mW`) -> **Signoff `READY`**.
3. Want to start with your own design instead?
   - Go to **Workspace** -> click **Clear Local Data** (safe across multiple open tabs).
   - Either create your own Project / Design / Blocks and import files, or click **Load Real Caravel (Block + Top)** at any time to restore the reference Caravel design.

---

## 2. Project Hierarchy (Block-Level vs Top-Level)

VLSI Hub mirrors real ASIC / SoC tapeout organization:

```
Project (e.g., Caravel Sky130 (Efabless), technologyNode: sky130A)
 └─ Design (e.g., caravel_user_project)
     ├─ Block [BLOCK LEVEL, isTop: false] (e.g., user_proj_example)
     │   └─ Runs across stages (synthesis, floorplan, placement, cts, routing, sta, signoff)
     └─ Block [TOP LEVEL, isTop: true] (e.g., user_project_wrapper)
         └─ Runs across stages + Baselines + QoR Targets + Waivers + Policy
```

- **Shared Run Selector (`RunContextBar`)**: Overview, Log Analyzer, Timing Viewer, Run Comparison, QoR Trends, and Fixes Advisor share the active `Project -> Design -> Block [BLOCK / TOP] -> Run` selection so switching blocks in one view carries across your debugging session.

---

## 3. Sidebar Navigation Tabs (All 14 Views)

### 3.1 Overview

Instant executive health check for the active run (or dropped file):

- **What you see**: Hierarchy breadcrumb (`Design · Block [BLOCK/TOP] · Run`), summary cards (Errors, Warnings, WNS, Violating Paths), Design Stats (Area, Cells, Nets, TNS, Elapsed Time), **Issues by Category** bar chart, **QoR WNS Trend** across runs in the current block, and **Clock Domain Health** table.
- **How to use**:
  - Switch between `BLOCK` and `TOP` blocks using the top context bar to compare block-level vs top-level health immediately.
  - Drop any `.log`, `.rpt`, `.txt`, `.csv`, or `.gz` file onto the Upload dropzone (parsed in a background Web Worker and saved into the Run Store).
  - Click **Log Analyzer** or **Timing Viewer** buttons for deep-dive inspection.

---

### 3.2 The Story

Interactive architectural walkthrough explaining *why* VLSI Hub uses deterministic adapter normalization, missing-never-means-zero rules, and gate-driven workflows rather than brittle ad-hoc scripts.

---

### 3.3 Real Silicon Lab

Dedicated side-by-side comparison showcase for **Block-Level vs Top-Level hierarchy** in a single SoC design:

- **Primary view**: Shows **Design Hierarchy** for `caravel_user_project`, placing the `BLOCK LEVEL` (`user_proj_example`) card and `TOP LEVEL` (`user_project_wrapper`) card side-by-side with live `Signoff READY` / `NOT READY` badges, WNS, Hold WNS, DRC, LVS, Antenna, Power, and IR-Drop metrics computed from IndexedDB.
- **Quick actions on each block card**: Jump directly to **Inspect Logs**, **Inspect Timing**, **Overview**, **Open Workspace**, or **Open Signoff** with that exact block and run pre-selected.
- **Secondary collapsed section (`Live Stream Replay Scenarios`)**: Expand only if you want to replay one of 10 built-in simulated multi-vendor EDA log streams into **Live Run** to test crash/abort handling or streaming diffs.

---

### 3.4 Workspace

The central engineering cockpit for managing projects, runs, baselines, gates, physical intelligence, waivers, and team sync:

1. **Left Panel (`Projects` Tree + Hierarchy)**:
   - Browse Projects (with PDK node badge such as `sky130A`), Designs, and Blocks sorted cleanly into `BLOCK LEVEL` and `TOP LEVEL`.
   - Create a new Project (`+`), Design, or Block, or click **Import** to ingest single or multi-file runs (supports recursive folder drag-and-drop and `.gz` decompression).
   - Top-bar controls: **Import Run**, **Clear Workspace**, **Waivers**, **Gate & Policy**, **Team Server**, **Load Real Caravel (Block + Top)**, and **Clear Local Data**, plus live storage stats (`Artifacts`, `Blobs`, `Size`).
2. **Middle Panel (`Runs`)**:
   - View all runs for the selected Block ordered chronologically, inspect baseline marker (`BASELINE`), delete individual runs, or select any run to view details.
3. **Right Panel (`Run Detail`)**:
   - **QoR Summary & Targets**: WNS, TNS, NVP, Area, Hold WNS vs configured targets. Click **Copy metrics as QoR targets** to snapshot a clean run as your regression floor.
   - **Tag Editor**: Add experiment tags (e.g., `exp:util75`, `sweep:cts`) directly on runs for the **Experiments** tab.
   - **Export Signoff Packet (`HTML` / `Markdown` / `JSON`)**: Download a self-contained tapeout packet with gate verdict, signoff readiness, waivers, comparison vs baseline, and audit events.
   - **`WorkflowPanel`**: Evaluates workflow eligibility (`COMPLETED`, gate status) and handles conservative **Promote to Baseline** (blocking runs require an explicit override + non-empty audit reason).
   - **`PhysicalDesignPanel`**: Displays utilization, congestion, wirelength, DRC (`REPORTED` for single runs, or `IMPROVED` / `REGRESSED` / `UNCHANGED` vs baseline with artifact provenance and physical-to-timing investigation hints).
   - **`SignoffCard` (`Open Signoff Cockpit ->`)**: Compact domain readiness chips (`TIMING`, `PHYSICAL`, `POWER`, `CONSTRAINTS`) and top blockers. Clicking **Open Signoff Cockpit** opens the full Signoff page pre-selected to this exact Run.
   - **`GatePanel` & `WaiversPanel`**: Evaluate blocking/warning gates (`metric`, `regression`, `baseline`), waive an individual issue row directly (`Waive`), or open `Waivers` / `Gate & Policy` modals to manage time-bound approvals and JSON waiver imports.
   - **`ComparisonCard` & `InvestigationCard`** *(shown when comparing non-baseline run against baseline)*: Direct delta + evidence-linked root-cause hints with clickable artifact links.
   - **`ArtifactViewer`**: Inspect raw file contents stored in IndexedDB (`blobs` deduplicated by SHA-256) and trace every extracted metric back to its exact source artifact.

---

### 3.5 Experiments

Design-space exploration across multiple runs in a block:

- **Persistent Experiments**: Create named experiments targeting a Primary metric (e.g., `qor.wns` maximize, `qor.area` minimize), optional Secondary metrics, and hard Constraints; assign candidate runs + baseline run; track lifecycle (`DRAFT -> ACTIVE -> COMPLETED -> ARCHIVED`).
- **Tag-Based Auto-Grouping**: Runs tagged with `experiment:NAME`, `exp:NAME`, or `group:NAME` are automatically grouped, ranked direction-aware on the primary metric, and summarized with min / max / mean / stdev spread and baseline deltas.
- **Stage filter**: Compare `synthesis`, `placement`, `cts`, `routing`, or `signoff` campaigns independently.

---

### 3.6 Signoff (Readiness Cockpit)

The governance view answering *"how much trustworthy signoff evidence does this run have, what is missing, what failed, and what changed?"* (VLSI Hub reports tool evidence rather than inventing a proprietary score):

- **Selectors**: Pick `Project -> Design -> Block [TOP/BLOCK] -> Run` (auto-populated when jumping from Workspace or Real Silicon Lab), plus optional **Compare vs Baseline Run**.
- **Readiness Banner & Export**: Shows categorical classification (`READY`, `NOT READY`, `INCOMPLETE`, `NOT EVALUATED`), waived count, stage policy, and **Export Signoff Report** (`HTML`, `Markdown`, `JSON`).
- **Domain Readiness Cards (`TIMING`, `PHYSICAL`, `POWER`, `CONSTRAINTS`)**:
  - Each domain shows `PASS`, `FAIL`, `INCOMPLETE`, `WAIVED`, or `EXTERNAL` (e.g., `Constraints` reports external Rta hand-off), with per-check status (`setup`, `hold`, `violatingPaths`, `scenarioCoverage`, `drc`, `antenna`, `lvs`, `irDrop`, `dynamicPower`, `leakagePower`) and exact numeric thresholds.
  - Run-level signoff evidence (such as PDNSim `22-irdrop-vccd1.rpt`) is honored cleanly without falsely penalizing single-corner STA views (`Typical Corner`).
- **MCMM Scenario x Metric Matrix**: Displays per-corner Setup WNS, Hold WNS, Dynamic Power, and Leakage Power side-by-side without collapsing corners.
- **Blockers & Provenance**: Lists exact failing or missing evidence items with `domain/check`, values, and source artifact SHA-256 provenance.

---

### 3.7 Live Run

Real-time streaming ingestion and monitoring for long-running EDA jobs:

- **Source modes**:
  - **Team Server / SSE Stream**: Connect to a live backend run stream URL.
  - **Live File / Browser Poll**: Watch an active local output stream.
  - **Simulated Tool Stream**: Replay any of 10 built-in multi-vendor logs with configurable speed to observe incremental line-by-line parsing (`IncrementalLogParser`).
- **Live telemetry**: Streams errors, warnings, metrics, and scenario detections in real time (`running`), then triggers gate evaluation and audit logging when finalized (`completed` / `failed` / `aborted`).

---

### 3.8 Log Analyzer

Deep inspection for synthesis, P&R, and STA logs (`.log`, `.txt`, `.gz`):

- **Auto tool attribution**: Recognizes Synopsys DC/ICC2/PrimeTime, Cadence Genus/Innovus/Tempus, Yosys, OpenROAD, OpenSTA, and OpenLane logs, joining multi-line indented errors/warnings cleanly.
- **Controls**:
  - **Group by Code**: Collapses repeated codes (e.g., `IMPLF-201 x120` or `OPT-110 x15`) into expandable rows.
  - **Severity tabs**: Filter by `All`, `Error`, `Warning`, or `Info`.
  - **Category filter & Full-text search**: Narrow to `timing`, `elaboration`, `netlist`, `physical`, `clock`, `optimization`, `power`, `constraint`, `routing`, or `drc`.
  - **Remediation hints & CSV export**: Expand entries for built-in fix hints (`FIX_HINTS`) or export filtered rows to CSV.

---

### 3.9 Timing Viewer

Interactive STA inspection for OpenSTA, PrimeTime, Design Compiler, Cadence Genus, and Cadence Innovus timing reports:

- **Summary KPIs**: Setup WNS (ns), TNS (ns), Violating paths / total parsed paths.
- **Dynamic Slack Distribution Histogram**: Automatically scales bucket ranges cleanly around your design's slack span (split at `0 ns` between red `Violated` and green `Met` buckets).
- **WNS per Clock Domain Chart**: Color-coded bar chart comparing all clocks in the report.
- **Virtualized Critical Paths Table + Side Inspector**:
  - Filter by `All`, `Violated`, or `Met` and search endpoints/clocks cleanly even across thousands of paths (`VirtualTable`).
  - Click any path row to inspect Startpoint, Endpoint, Clock, Path Type (`setup`/`hold`), Scenario/Analysis View, Logic Delay vs Net Delay breakdown, and `Max Transition` / `Max Capacitance` / `Max Fanout` (shown strictly when present in the report point table).
  - **Export CSV**: Download path timing data for closure reviews.

---

### 3.10 Run Comparison

Deterministic A-vs-B comparison between any two runs:

- **Select Run A (baseline) and Run B (candidate)**: View overall **Verdict Banner** (`IMPROVED`, `REGRESSED`, `MIXED`, `UNCHANGED`) and metric delta cards (`Errors`, `Warnings`, `WNS`, `TNS`, `NVP`, `Cells`, `Area`).
- **Issue Diff Tabs**:
  - **New in B**: Issues introduced since Run A (new regressions).
  - **Fixed**: Issues present in Run A that disappeared in Run B.
  - **Remaining**: Persistent issues tracked across both runs by normalized `stableKey`.
- **Per-Category Delta**: Shows exact issue shifts by EDA category.

---

### 3.11 QoR Trends

Campaign-level regression tracking across runs in a Block:

- **Metric Selector**: Plot `WNS`, `TNS`, `Errors`, `Warnings`, `Violating Paths (NVP)`, `Cells`, or `Area` over time/runs.
- **Target Threshold Line**: Set a WNS threshold to visually highlight failing runs in red on the trend chart.
- **4-Chart Mini Grid & Sortable Runs Table**: Track multi-metric trajectory together and jump into any run.

---

### 3.12 SDC Tools

Two integrated tabs for Synopsys Design Constraints (`.sdc`):

1. **SDC Checker**: Drop or paste an `.sdc` file to run 49 deterministic checks (clocks, generated clocks, source pins, virtual clocks vs `set_propagated_clock`, I/O delay bounds, multicycle paths, clock groups/CDC, operating conditions, units, transition/derate best practices) grouped by `Error`, `Warning`, and `Info`, with copy/export options.
2. **SDC Generator**: Form-driven constraint builder covering primary clocks, generated clocks (`-divide_by`, `-multiply_by`, `-duty_cycle`, `-invert`, `-combinational`), virtual clocks, clock uncertainty/latency/jitter/gating, input/output delays, driving cell/load, DRV limits (`max_fanout`, `max_transition`, `max_capacitance`), AOCV `set_timing_derate`, case analysis, false/multicycle/half-cycle paths, `group_path`, and `set_dont_use`, with live preview and `.sdc` download.

---

### 3.13 Constraint Intelligence

External launcher for **Ṛta Constraint Intelligence**, a specialized pre-STA SDC & hierarchical I/O budgeting validator (`174` deterministic checks, zero LLM):

- Configures target URL via `VITE_RTA_URL` (`src/integrations/external-tools/rta.js`).
- Preserves separation of concerns: VLSI Hub does not duplicate deep pre-STA budgeting logic internally and launches Rta in a new browser tab.

---

### 3.14 Fixes Advisor

Actionable remediation view aggregating every fixable error/warning code from the active run:

- Ranks codes by occurrence count (`CODE x N`), displays affected lines/messages, provides concrete engineering steps from `FIX_HINTS`, and summarizes general synthesis/STA timing closure checklists.

---

## 4. Team Server, Remote Sync & CLI Upload

For shared team workspaces or automated CI / compute-farm pipelines:

1. **Start the Team Server**:
   ```bash
   # Default local server on http://127.0.0.1:8787
   npm run server

   # With RBAC roles (admin / engineer / viewer) & CORS enabled
   node server/cli.js --port 8787 --host 0.0.0.0 --data ./vlsi-hub-data \
     --rbac --token dev-admin:admin:alice --token ci-bot:engineer:jenkins
   ```
2. **Connect from Browser**:
   - Open the **Connection Modal** (sidebar footer or Workspace **Team Server** button), switch from `Local Browser (IndexedDB)` to `Remote Team Server`, enter your server URL and Bearer token, and click **Test Connection** -> **Save**.
3. **Upload Runs from Compute Farm / CI (`scripts/upload-cli.mjs`)**:
   ```bash
   # Offline parse + normalize into run.json
   node scripts/upload-cli.mjs --dir ./run_artifacts --out run.json

   # Parse (.log, .rpt, .txt, .csv, .sdc, .gz) and push directly to Team Server
   node scripts/upload-cli.mjs --dir ./examples/caravel/user_project_wrapper \
     --server http://127.0.0.1:8787 --project proj_1 --design des_1 --block blk_top \
     --stage signoff --token ci-bot --tags caravel,top
   ```
4. **Gate & Experiment CLIs**:
   ```bash
   node scripts/gate-cli.mjs --run run.json --config gate-config.json
   node scripts/experiment-cli.mjs --runs runs.json --text
   ```

---

## 5. Dark Mode, Connection Settings & Storage Hygiene

- **Dark / Light Theme**: Toggle cleanly from the sidebar footer (`vlsi_hub_theme` persisted in `localStorage`).
- **Multi-Tab IndexedDB Safety**: `Workspace -> Clear Local Data` clears all object stores cleanly (`clearAllStores`) and `openDB` handles `onversionchange`, preventing multi-tab IndexedDB deadlocks.
- **Deduplicated Blobs & Pruning**: Artifact raw bytes are deduplicated by SHA-256 hash (`blobs` store), and orphaned blobs are reclaimed automatically when deleting runs or purging legacy fixtures.

## 6. Review follow-up (v0.12)

- Run labels now read hierarchy + stage + RUN_NNN, never the first artifact filename. The storage id is project-scoped, so two projects can both show RUN_001 safely.
- Timing Viewer shows a Scenario column, per-scenario WNS/TNS/NVP, clock period from the SDC and elapsed time when the run reports it.
- Log Analyzer "Group by code" uses a real code when present (including OpenROAD `[LEVEL TOOL-CODE]`), otherwise the normalized message. Fixes Advisor gets hints for known families.
- Signoff baseline dropdown excludes the run currently being inspected.
- Workspace, Experiments and Signoff read through the unified data source: switching between local and Team Server refreshes without a reload and never mixes their data.
- Large runs upload in streamed chunks. Server flags: `--max-body-bytes` / `--max-file-bytes` (env `VLSI_HUB_MAX_BODY_BYTES` / `VLSI_HUB_MAX_FILE_BYTES`); CLI: `--max-request-bytes`, `--retries`, `--no-files`.
