# Phase 5 - Live Run Ingestion & Incremental Analysis - Report

> VLSI Hub now **observes an EDA run while it is still running**: it discovers
> artifacts as they appear, incrementally ingests new content, updates the
> persisted Run in IndexedDB, and continuously refreshes comparison +
> correlation against a baseline - so the engineer can ask *"what is happening
> with my run right now?"* without waiting for the run to finish.

Status: **Implemented and verified.** 25 new tests + the full 163-test suite
pass; `npm run build` is green. New engine lives in `src/ingestion/live/`,
documented in [live-ingestion.md](./live-ingestion.md).

---

## 1. BASELINE (what existed before this phase)

Phases 1–4 delivered the static, storage-backed workspace:

| Area | Delivered |
|---|---|
| Adapters | `detectAdapter` + per-tool parsers for DC, Genus, PrimeTime, ICC2, Innovus, OpenROAD, OpenSTA, Yosys; `parseArtifact` dispatch (138 tests) |
| Run model | Normalized Run (identity + environment + `metrics` + `issues[]` + `paths[]` + `clockDomains[]`); stable-key identity for issues (`code`/message) and paths (`START|END|CLOCK`) |
| Persistence | IndexedDB (`src/storage/*`): projects → designs → blocks → runs → artifacts, baselines, QoR targets; `persistRun` reassembles the full Run on `loadRun` |
| Analysis | `compareRuns` (metric deltas, `RUN_CLASS`/`METRIC_CLASS`, issue/path diffs) and `correlateRuns` (evidence-based cross-domain rules, `STRENGTH`, investigation) - reused verbatim here |
| UI | Workspace page: project tree, import run, run list/detail, comparison card, investigation card, artifact viewer; QoR targets; seed demo fixtures |

**The gap this phase closes:** runs were **static**. A run had to finish and be
imported before VLSI Hub could say anything about it. There was no notion of a
`discovered`/`running` run, no incremental merge, no live comparison, and no
observation timeline. Phase 5 adds a **live session** whose persisted Run is the
source of truth and whose partial data is always labeled as partial.

---

## 2. BROWSER CAPABILITY (the honest boundary)

A browser cannot be a native daemon, and V1 deliberately ships **no backend**.
Live observation is gated on a real, standards-based capability:

| Capability | Browser | Used |
|---|---|---|
| `window.showDirectoryPicker()` - File System Access API | Chromium (Chrome ≥ 86, Edge) | **Yes - the V1 mechanism** |
| `FileSystemDirectoryHandle.getFileHandle()` + `getFile()` | Chromium | Yes |
| `FileSystemHandle.requestPermission()` (re-grant after refresh) | Chromium | Yes (documented; reconnect flow) |
| `FileSystemObserver` | Chromium (behind flag) | No - future |
| Native persistent watcher | - | No - out of scope |

**Mechanism:** the user grants read access to one directory via a **user
gesture**; the app keeps the handle, **polls** top-level files on an interval
(default 1 500 ms), reads `{ size, lastModified }` for **zero I/O** when
unchanged, and reads the **real bytes in full** for any file that changed.
Append-vs-rewrite is **detected from the bytes** (does new content start with
the old?), never assumed from size. Firefox/Safari get an **honest fallback** -
live mode unavailable, no fake file system - plus a clearly-labeled demo stream.

---

## 3. IMPLEMENTATION

### 3.1 Pure engine - `src/ingestion/live/` (new, pure ESM, node-testable)

| Module | Responsibility |
|---|---|
| `artifactTracker.js` | Per-file state; zero-I/O diff by `size`+`lastModified` (`NEW`/`UPDATED`/`DELETED`/`UNCHANGED`) |
| `incrementalParser.js` | Capability map; `resolveArtifactType`; `classifyChange` (append/rewrite/unchanged from bytes); wraps `parseArtifact` unchanged |
| `liveRun.js` | Identity-based merge: issues by `stableKey` (occurrences update in place), paths by `stableKey`, metrics namespaced merge (missing stays `undefined`), clock domains by name |
| `watcher.js` | Explicit awaitable `poll()` + timer loop over the `source` abstraction; hands errors to `session.onWatchError` |
| `session.js` | `createLiveSession`: run lifecycle (`discovered`→`running`→terminal), batching, events, persistence, resume via `initialRun`, `markComplete/Failed/Cancelled` |
| `fixtureSource.js` | Deterministic in-memory directory replaying `stream.json` (demo + tests) |
| `browserSource.js` | The **only** module touching browser APIs - File System Access handle; normalized `PERMISSION_LOST` / `SOURCE_LOST` errors |
| `index.js` | Public surface + `liveCompare` / `liveCorrelate` (thin re-exports of the unchanged engines) |

### 3.2 Storage (minimal, contract-preserving)

- `src/storage/runs.js` - added `"discovered"` to `RUN_STATUSES`; added
  `updateRunStatus(id, status)` (lightweight status-only write for terminal
  transitions); made `persistRun` **idempotent** (clear-then-insert per run so
  re-persists never accumulate stale/duplicate issue/path rows).
- `src/storage/artifacts.js` - added `updateArtifactContent(id, content, meta)`
  (same artifact `id`, new `sha256`/`sizeBytes`/`parsedAt`).
- `src/storage/index.js` - exports updated.

### 3.3 UI - `src/LiveRunPage.jsx` (+ nav entry in `App.jsx`)

Watch status + run status badges, QoR cards with `-` for not-yet-observed
metrics (explicitly "shown as -, not 0"), artifact list with change-kind badges,
observed-events timeline, live comparison + correlation vs the block+stage
baseline, and controls: **Watch directory… / Demo live stream / Pause / Resume /
Stop watching / Mark Complete / Mark Failed / Mark Cancelled / Reconnect**, plus
permission-lost and unsupported-browser states.

### 3.4 Fixtures

`tests/fixtures/live/run-stream/stream.json` - a 5-step deterministic Innovus
placement stream: log appears → log appends (new warnings + error) → QoR report
appears → timing report appears → log appends + timing report rewrites (worse
slacks).

---

## 4. TESTS

`tests/live-ingestion.test.js` (25 tests) - full matrix:

- **Tracker / parser**: diff classification; capability map keyed by type only;
  append/rewrite/unchanged detected from content; type resolution (content →
  extension → unknown).
- **Merge**: re-merge creates no duplicates; missing metrics stay missing.
- **Lifecycle**: empty dir → `discovered`; first content → `running`;
  `markComplete` stops the watcher, persists status, is final; stopping the
  watcher never changes/deletes the run.
- **Append/rewrite**: appended lines → new issues + metric updates with zero
  duplicates; full rewrite → paths update in place; unsupported/unreadable
  artifacts recorded without killing the stream; permission/source-loss states.
- **Persistence**: run + artifacts persist; artifact `id` stable across updates
  (content hash changes); `loadRun` returns exactly the merged set (no row
  churn); resume re-attaches to the SAME run via `initialRun`.
- **Honesty**: missing timing data is `NOT_AVAILABLE`, never a regression;
  no path-based timing correlation before the timing report exists - then it
  honestly appears; full-stream invariants (unique stableKeys, all metrics
  numeric-or-absent, every event timestamped, deterministic re-run).
- **Performance**: 60 growing-log polls < 1 500 ms with OPT-110 staying ONE
  issue (occurrences = 60); quiet poll over 2 000 unchanged files < 200 ms;
  2 001-path timing report < 2 000 ms.
- **Reuse**: `liveCompare`/`liveCorrelate` deep-equal `compareRuns`/`correlateRuns`.

**Suite:** `npm test` → **163 pass, 0 fail** (138 prior + 25 new).
`npm run build` → green.

---

## 5. EXAMPLES (worked, from the verified test stream)

1. **Append detection.** Step 1 appends three lines to `run_042.log`
   (`IMPCK-512`, `ELAB-405`, `ROUTE-01`). The tracker re-reads, classifies
   `append` (new content starts with old), the parser finds the 3 new issues,
   and the run grows **9 → 12** issues with no duplicate `OPT-110`. Event:
   `artifact_appended`.

2. **New artifact discovery.** Step 2 adds `qor.rpt`. It is parsed as a QoR
   report (WNS `-0.150`, TNS `-0.432`, NVP 3) and **utilization updates
   70.2 → 71.5** - the report is the later, authoritative value. The run now
   carries 3 metrics namespaces (`qor`, `physical`, and still no `timing`).

3. **NOT_AVAILABLE, never a regression.** Between step 0 and step 2, comparing
   against a baseline with `timing.holdWns` yields `classification:
   "NOT_AVAILABLE"` for hold WNS - the UI shows `- (not observed yet)`, not
   `UNCHANGED` and not `REGRESSED`.

4. **No false correlation.** Before the timing report exists (steps 0–2) there
   are **no** path-based timing correlations (`TIMING_PATH_CLUSTER`,
   `NET_DELAY_CORRELATION`, `LOGIC_DELAY_CORRELATION`) - there is no path
   evidence. At step 3 the timing report appears and path correlations honestly
   appear with it. The metric-level signal (`qor.wns`) is a legitimate timing
   signal and may drive `TIMING_PHYSICAL_CORRELATION` on its own.

5. **Rewrite updates in place.** Step 4 rewrites `timing.rpt` with worse slacks.
   The merge keeps the SAME path records (`FF_AES_ROUND/Q→FF_AES_SBOX_IN/D|CLK_CORE`
   etc.) and updates their slacks; path count grows 4 → 5 (a genuinely new
   path), timing WNS moves `-0.32 → -0.31`. Event: `artifact_rewritten`.

6. **Refresh survival (reconnect).** `markComplete` is NOT pressed; the run
   stays `running` and is persisted. A new session seeded with
   `opts.initialRun` re-attaches to the **same run id**, re-discovers the
   current directory content, and merges with zero duplicates.

7. **Determinism.** Replaying the stream from step 0 with the same injected
   clock produces identical stableKey sets and identical metrics - same content
   in, same run out, regardless of poll timing.

---

## 6. LIMITATIONS

### BLOCKING (V1)

- **Chromium-only** live directory watching (File System Access API). Firefox /
  Safari: live mode unavailable with an honest message + demo stream.
- **Top-level files only** - no recursive directory walk.
- **Full-byte reads** for every changed file; the `File.slice` delta-read
  optimization for append-safe logs is future work (V1 always reads real bytes
  and classifies honestly).

### NON-BLOCKING (V1)

- ~~**Cross-artifact metric precedence:** last-write-wins in deterministic
  artifact order meant a later log append could overwrite the QoR report's
  utilization value.~~ **Resolved in Phase 6** (docs/regression-gates.md §8):
  `mergeRun` now merges by explicit source precedence - report-type artifacts
  (qor_rpt 6, timing_rpt 5) are authoritative over log-derived (2) values, with
  provenance recorded in `run.metricSources` and pinned to the persisted
  artifact id.
- Fixed default poll interval (1 500 ms); no adaptive frequency.
- `metrics` artifacts are recorded but carry no adapter.
- Auto-complete heuristic deliberately omitted - completion is always explicit.

### FUTURE

`FileSystemObserver`; recursive walking; delta reads; `INCREMENTAL` log parsing
when a demonstrated benefit appears (never silently approximated); adaptive poll
interval; multiple simultaneous live sessions (V1 allows one active session per
workspace).

---

## 7. NEXT PHASE - recommendation

The Phase 5 engine is complete and verified. The recommended next phase, in the
spirit of "evidence before action," is:

**A. CI / regression gates (highest leverage).** The comparison engine already
classifies `IMPROVED` / `REGRESSED` / `MIXED` with thresholds and baselines; the
persisted store already holds runs, baselines and QoR targets. A CI gate is the
first consumer that turns the live/static analysis into a **decision**: "push to
main blocked - WNS regressed −150 ps vs baseline." It also exercises the engine
headlessly (the exact node-testable shape Phase 5 built for).

Alternative priorities, in order: **B. Physical-design intelligence**
(congestion/CTS/routing/DRC subsystem expansion), **C. QoR targets engine**
(goal-aware statusing in live + static runs), **D. Ṛta constraint health**
(SDC analysis surfaced in the workspace), **E. Multi-run awareness** (anomaly
detection across history).

This report recommends **A** - and deliberately does not implement it.