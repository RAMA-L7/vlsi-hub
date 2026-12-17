# Changelog

All notable changes to VLSI Hub. Format follows Keep a Changelog, versions use
SemVer.

## [0.12.0] - 2026-12-17

Fixes from a real-project review (public OpenLane run KASIRGA-KIZIL/tekno-kizil,
123k cells, sky130, MCMM STA + DRC/LVS/antenna/IR-drop). One workstream per
commit, each with regression tests. Core invariant preserved: missing evidence
stays NOT_AVAILABLE / NOT_EVALUATED and is never fabricated, coerced to 0, or
marked PASS.

### A. Run identity integrity (critical)

- Stored run ids are project-scoped (`<projectId>::RUN_001`) so per-project
  sequences can never collide. `displayId` keeps the readable RUN_NNN label.
- IndexedDB schema v5 and Team Server data migrate in place: run ids and every
  run-scoped reference (artifacts, issues, paths, clockDomains,
  constraintResults, baselines, waivers, experiments, workflow events,
  parent/baseline run ids) are remapped.
- Regression: two projects each ingest sequence 1; loading one never returns
  the other's artifacts, issues or paths.

### B. Multi-scenario timing merge (critical)

- Timing path identity includes the scenario/corner (and HOLD for min paths);
  single-corner keys are unchanged. Paths from different scenarios no longer
  collapse under last-write-wins.
- Per-scenario WNS/TNS/NVP aggregate the path table and keep the more
  pessimistic header evidence (min for WNS/TNS, max for NVP). Top-level MCMM
  rollup is WNS = min across scenarios, TNS = sum.
- Stage-aware source precedence: a final-stage metrics.csv can correct earlier
  reports, but never replaces same-stage path-derived timing or a dedicated
  power report. `metricSources` records stage and kind.
- Timing Viewer shows the scenario column, per-scenario stats, clock period and
  elapsed time.

### C. Waiver semantics (high)

- One verdict everywhere: a waived blocking failure is PASS_WITH_WARNINGS,
  never PASS. Engine, CLI helper, Team Server, UI, docs and tests agree.
- Promotion stays blocked by default; `allowPassWithWarnings` must be enabled
  explicitly (or an override with a reason used).
- Shared `applyWaiversToGateReport` replaces the duplicated CLI logic.

### D. Unified data source (high)

- Workspace, Experiments and Signoff Cockpit read through
  `src/storage/dataSource.js` (local IndexedDB or Team Server), not the
  local-only storage module.
- Pages subscribe to connection changes and reload without a browser refresh.
  Local and remote data are never silently mixed.
- Added remote artifact listing/content, tag update, waiver revoke and
  experiment membership operations to the remote client, plus an artifact
  content route on the server.

### E. Large-run upload (high)

- Configurable limits: server `--max-body-bytes` / `--max-file-bytes` (env
  `VLSI_HUB_MAX_BODY_BYTES` / `VLSI_HUB_MAX_FILE_BYTES`), CLI
  `--max-request-bytes` / `--retries`.
- New streamed artifact endpoint: raw bytes (no base64 JSON), chunked with
  offset checks, per-file limit, blob dedup by SHA-256 and temp-file cleanup.
- `upload-cli` sends metadata first (provenance survives `--no-files`), then
  payload chunks with retry/backoff, progress on stderr and resume after a
  lost response.
- Regression: a 200 MB run uploads in chunks, survives an injected network
  failure, and matches SHA-256; oversized JSON bodies and files are rejected.

### F. Gate panel state (medium)

- Target/rule rows use a pure reducer with monotonic ids (two rows added in the
  same millisecond stay distinct).
- Partially filled rows produce an explicit validation error instead of being
  silently dropped on "Save gates".
- "Copy metrics as QoR targets" merges into existing targets and never persists
  an empty map (which used to wipe configuration).

### G. OpenLane metric mapping (medium)

- metrics.csv now maps antenna_violations (net/pin breakdown), lvs_total_errors
  (clean + count), cvc_total_errors, klayout_violations, tritonRoute/short/
  metspc/offgrid/minhole/other violations, slowest/typical/fastest internal/
  switching/leakage power (W to mW/uW), and total_runtime to durationSec. `-1`
  stays undefined.
- Per-step `.errors` / `.warnings` files are ingested as logs (file pickers,
  upload CLI and adapter type inference updated).
- Final SDC `create_clock -period` populates clock domains and the clock period
  shown in the Timing Viewer.
- PDNSim IR-drop CSVs and explicit IR-drop lines feed `signoff.irDropMax`, so
  Signoff readiness evaluates antenna and IR-drop evidence instead of
  NOT_AVAILABLE.
- Fixtures: real Caravel OpenLane metrics.csv, final SDC, `.errors`/`.warnings`,
  PDNSim CSV.

### H. Log intelligence on real logs (medium)

- OpenROAD `[LEVEL TOOL-CODE]` lines hoist the tool code.
- Known OpenLane/OpenROAD message families derive stable family codes,
  categories and fix hints; unknown messages never get a fabricated code.
- Grouping falls back to the normalized message, and the UI exposes
  `group_key`, so "Group by code" and Fixes Advisor work on real logs.

### I. Naming and small UX (minor)

- Run display names come from project/design/block + stage + RUN_NNN, never the
  first artifact filename.
- Signoff baseline dropdown excludes the current run.
- Added the missing favicon.
- Clock period and elapsed time are shown when the run provides them.

### Verification

- `npm run lint`: 174 files checked, 0 violations.
- `npm test`: all suites pass (449 tests, including new workstream regression
  suites).
- `npm run build`: production build succeeds.
