# Live Run Ingestion - Observing an Active EDA Run

> VLSI Hub observes an EDA run that is still running: it discovers artifacts as
> they appear, incrementally ingests new content, updates the persisted Run in
> IndexedDB, and continuously refreshes comparison + correlation against a
> baseline so the engineer can ask *"what is happening with my run right now?"*
> without waiting for the run to finish.

Status: **Implemented - Phase 5 (V1).** Engine lives in `src/ingestion/live/`
(pure ESM, no React, runs under `node --test`). Browser capability (File System
Access API) is isolated in `src/ingestion/live/browserSource.js`.

---

## 1. Browser mechanism - the honest boundary

A browser cannot act as a native daemon that watches arbitrary directories, and
V1 deliberately ships **no backend**. Live observation is therefore gated on a
real, standards-based browser capability:

| Capability | Browser | Status |
|---|---|---|
| `window.showDirectoryPicker()` - File System Access API | Chromium (Chrome ≥ 86, Edge) | **Supported - the V1 mechanism** |
| `FileSystemDirectoryHandle.getFileHandle()` + `getFile()` | Chromium | Supported |
| `FileSystemHandle.requestPermission()` - re-grant after refresh | Chromium | Supported |
| Persistent file watcher (native daemon) | - | **Not used - out of scope for browser-first V1** |
| `FileSystemObserver` | Chromium (behind flag) | Future - not relied on |

### How watching actually works

1. The user clicks **Watch a directory** and picks a folder via
   `showDirectoryPicker()`. This is a **user gesture**: no directory is ever
   observable without the user granting read access.
2. VLSI Hub keeps the returned `FileSystemDirectoryHandle` and lists its
   top-level files.
3. A watcher **polls** the handles (default interval 1 500 ms). For each file it
   reads `getFile()` → `{ size, lastModified }`. **Nothing is read when both are
   unchanged.**
4. When a file changed, its **actual bytes** are read in full and the artifact
   is re-parsed. (A `File.slice` delta-read optimization for append-safe logs is
   deliberately **not** used yet - a file that only grew is not proof of an
   append, so V1 always reads real bytes and classifies honestly.)
5. On page refresh the directory handle is re-acquired from IndexedDB and
   re-validated with `requestPermission()`. Permission is never assumed - if it
   was revoked the UI shows *"File access permission lost."* with **Reconnect**.

This is real observation of real bytes, not a simulated watcher, and not a
fake polling of pre-baked data. Polling is the mechanism the API permits; the
change detection and dedup below keep its cost proportional to actual changes.

### Honest fallback

Firefox and Safari do not expose `showDirectoryPicker()` to websites. Live mode
is simply **unavailable** there: the UI says so and keeps the existing
import flow. There is no silent degradation, no fake file system, and no hidden
backend. For demonstrations, a clearly-labeled **Demo live stream** replays a
deterministic fixture directory instead of a real one.

---

## 2. Architecture

```text
                    Live Run page (src/LiveRunPage.jsx)
                                   │
                         live/index.js (session facade)
            ┌──────────────────────┼───────────────────────┐
            │                      │                       │
     live/session.js        live/watcher.js        live/browserSource.js
    (run lifecycle,        (poll loop over a          (File System Access API
     persist, events)        source abstraction)        directory handle)
            │                      │                       │
            │          live/artifactTracker.js     live/fixtureSource.js
            │            (NEW/UPDATED/DELETED,      (deterministic demo/test
            │              size/lastModified)        directory)
            │                      │
            ▼                      ▼
     live/incrementalParser.js   (reuses src/adapters parseArtifact - unchanged)
            │
            ▼
     live/liveRun.js (identity-based merge into the normalized Run)
            │
            ▼
     src/storage - persistRun / persistArtifact (unchanged contracts)
     src/analysis/comparison - compareRuns (reused, never duplicated)
     src/analysis/correlation - correlateRuns (reused, never duplicated)
```

**Invariant: the watcher never touches browser APIs.** `watcher.js` drives a
`source` abstraction with `list()` and `read(key)`; `browserSource.js` and
`fixtureSource.js` are two interchangeable implementations (plus in-memory
sources used by tests). The pure engine (`session`, `watcher`, `tracker`,
`parser`, `liveRun`) is therefore fully testable under `node --test`.

---

## 3. Capability model

Every artifact type is assigned a parse capability. V1 implements
`FULL_REPARSE` and `APPEND_SAFE`; `INCREMENTAL` is explicitly future work and is
**not** silently approximated.

| Capability | Meaning | Implemented |
|---|---|---|
| `FULL_REPARSE` | Re-read the whole file, re-parse, identity-merge. Correct for any write pattern. | ✅ default |
| `APPEND_SAFE` | Content only grows; the **full accumulated text** is re-parsed. A `File.slice` delta read is the future I/O optimization. | ✅ logs |
| `INCREMENTAL` | Parse only the appended lines and merge per-issue. | ⛔ future - not approximated |

The map lives in `live/incrementalParser.js`, keyed by artifact type, so
adapters and their 138 tests never change:

| Type | Capability |
|---|---|
| `log` | `APPEND_SAFE` |
| `timing_rpt`, `qor_rpt`, `sdc`, `def`, `netlist`, `metrics` | `FULL_REPARSE` |
| unknown | `FULL_REPARSE` (recorded, never parsed) |

### Append vs rewrite is *detected*, never assumed

When a file's `size`/`lastModified` changed, the tracker reads the current bytes
and compares them to the previously observed content:

- new content **starts with** previous content → `APPEND` (tail is the delta).
- new content **does not** start with previous content → `REWRITE` (full replace).
- identical → `UNCHANGED` (skipped, no parse, no persist).

"Larger file" alone never means "appended". The classification result is
recorded on the tracker entry and surfaced in the live timeline.

---

## 4. Artifact tracker

`live/artifactTracker.js` keeps per-file state:

```ts
{ key, name, type, size, lastModified, sha256, lastParsedOffset, change, firstSeenAt, lastChangedAt }
```

- `key` - stable identity (relative path within the watched directory).
- `type` - locked at discovery from `detectAdapter` → `inferType` fallback.
- `sha256` - computed from the real bytes when the file is read.
- `lastParsedOffset` - for `APPEND_SAFE`: the byte offset fully consumed (equals
  `size` after every V1 parse); reserved for the future `INCREMENTAL` parser.
- `change` - last detected classification (`new`/`append`/`rewrite`/`deleted`).

The diff step is **zero-I/O** for unchanged files (size + lastModified compare).
Deleted files are marked `deleted`; their Run content is retained (a live run
must not silently lose evidence - the UI shows the DELETE event).

---

## 5. Incremental parsing

`live/incrementalParser.js`:

1. Resolves the artifact type (lock at discovery).
2. Selects capability from the map.
3. Reads the full current content (a delta read is future work, see §3).
4. Classifies `append` vs `rewrite` vs `unchanged`.
5. Delegates to `parseArtifact` (`src/adapters/index.js`) - **unchanged** - to
   produce `{ metrics, issues, paths, clockDomains }`.
6. Returns a `parseResult` the merger consumes.

Parsing is always over the full accumulated text, so the adapters' own
per-stableKey occurrence grouping stays correct. No adapter logic is duplicated
or modified.

---

## 6. Identity-based Run merge

`live/liveRun.js` merges a parse result into the session's in-memory Run. All
merging is **by stableKey** (the same identity the comparison engine uses), so
re-parsing never creates duplicates:

- **Issues** - union by `Issue.stableKey` (code, or normalized message).
  Existing records keep their `id`; `occurrences`, `firstSeenRunId`,
  `lastSeenRunId` are updated from the parse. Duplicate lines of the same issue
  stay one record with `occurrences: N`.
- **Paths** - union by `TimingPath.stableKey` (`START|END|CLOCK`, uppercased).
  A changed slack updates the same record - no duplicate path rows.
- **Metrics** - namespaced object merge (`qor`, `physical`, `timing`, …); a
  metric that the source no longer provides stays **undefined**, never 0.
  Since Phase 6 the metrics merge is **source-precedence aware**: each accepted
  value records its provenance (`run.metricSources`), and a later parse from a
  lower-precedence source cannot overwrite a value established by a higher-
  precedence source. Precedence order and rules are documented in
  [regression-gates.md §8](./regression-gates.md) and implemented in
  `live/sourcePrecedence.js`. `mergeRun(run, parse, { source })` - the session
  always passes `{ sourceType, sourceArtifactId }`; direct callers may omit it
  (last-write-wins).
- **Clock domains** - merged by name.

The merge returns a NEW Run object (immutable update), preserving `id`, `seq`,
identity fields, and all existing issue/path ids. Deterministic: same content →
same result, regardless of poll timing.

---

## 7. Run lifecycle

A live session owns one new Run (e.g. `RUN_042`) in the block+stage. Its status
transitions:

| Run status | Set when |
|---|---|
| `discovered` | session created - watching but no output observed yet |
| `running` | first artifact content observed |
| `completed` | **[Mark Run Complete]** pressed |
| `failed` | **[Mark Run Failed]** pressed |
| `aborted` | **[Mark Run Cancelled]** pressed |

`"discovered"` was added to `RUN_STATUSES` (`src/storage/runs.js`) so the
persisted record is honest about the partially-seen run.

**Watch state is separate from Run state.** `watchStatus` (`active` / `paused` /
`stopped`) reflects the watcher; stopping the watcher **does not** complete or
delete the run - the run stays `running` (or whatever status it had) and the
documentation in the UI says so. A run that stops changing is **not** assumed
complete: completion is always an explicit user action. (A documented, optional
"auto-complete after N quiet polls" heuristic is deliberately not implemented;
explicitness beats convenience here.)

### Refresh / reconnect

On page refresh the persisted Run survives. The watcher does not - browsers
cannot keep a poll loop alive across navigation. The UI offers **Resume
Watching**: the directory handle is restored from IndexedDB, permission is
re-requested via `requestPermission()` and, if granted, the session re-attaches
to the same Run id and continues merging. If permission was revoked, the UI
shows the lost-permission state with **Reconnect**.

### Failure handling

| Failure | Behavior |
|---|---|
| Unreadable file / parse error | artifact status `error`; other artifacts keep updating |
| Permission lost | watch state `permission_lost`; **Reconnect** flow |
| IndexedDB write failure | surfaced as a structured `StorageError`, never a raw exception |
| Source directory disappeared | watch state `source_lost`; evidence retained |

---

## 8. Partial-data semantics (the honesty contract)

A live run is, by definition, incomplete. The engine must never let partial
evidence masquerade as a final conclusion:

- A metric that has not been observed is `undefined` → the comparison engine
  reports `NOT_AVAILABLE`, **not** `UNCHANGED` and **not** `REGRESSED`.
- A timing report that has not appeared yet produces **no** timing regression
  and **no** timing correlation. When it appears, evidence flows in and
  correlation may then appear - that is a real observation, not a false alert.
- **`NOT_AVAILABLE ≠ UNCHANGED`.** Missing data is missing, and the UI renders
  it as a PARTIAL/CURRENT badge, never as an improvement or a flat line.
- Every UI statement about a live metric carries its evidence state:
  `OBSERVED` / `CURRENT` / `PARTIAL` / `FINAL`.
- `FINAL` conclusions exist only after the run is `completed`.

### No false correlation

Correlation reuses `correlateRuns`, which fires only on evidence present in
*both* runs. A missing timing report therefore cannot correlate; when the report
appears, correlation honestly appears with it. The live layer never invents
`0` values, empty arrays, or "no paths" for data it has not seen.

---

## 9. Persistence

- **Batched, not per-line.** The watcher polls on an interval (default 1 500 ms);
  a poll that finds changes triggers exactly **one** `persistRun` + per-changed
  artifact `updateArtifactContent`. A quiet poll triggers **zero** writes and
  zero hashes.
- **No continuous hashing of unchanged files.** Change detection is
  size/lastModified first; hashing happens only for files that actually changed.
- **No thousands of IndexedDB transactions.** Worst case is one persist per poll
  cycle, and typically far fewer.
- `persistRun` writes the merged Run in one multi-store transaction; issue/path
  ids are preserved across updates (identity merge), so rows do not churn.
- `updateArtifactContent` updates an existing artifact record **in place**
  (same `id`, new `sha256`/`sizeBytes`/`parsedAt`) so cross-run artifact
  traceability stays stable while the run grows.
- `LiveRunSession` is runtime state only. The persisted **Run** remains the
  source of truth; `compareRuns`/`correlateRuns` run live on demand and are
  never persisted, so stale correlation snapshots cannot appear.

---

## 10. Live comparison & correlation

- **Comparison** - `compareRuns(baselineRun, currentLiveRun)` from
  `src/analysis/comparison` (unchanged). Baseline is the block+stage baseline;
  the live run is the session's current in-memory Run. Metrics missing from the
  live run surface as `NOT_AVAILABLE`; genuinely changed metrics surface as
  `IMPROVED`/`REGRESSED` with the PARTIAL badge.
- **Correlation** - `correlateRuns(baselineRun, currentLiveRun)` from
  `src/analysis/correlation` (unchanged). Cross-domain evidence
  (timing ↔ physical, issues ↔ QoR, …) appears only when both domains have real
  observations.
- Neither result is persisted; both recompute on each UI refresh, so the panel
  always reflects the current live evidence.

---

## 11. Live UI

A focused **Live Run** page (`src/LiveRunPage.jsx`, reachable from the nav) -
deliberately **not** a redesign of the Workspace. It shows:

- **Status** - Run status + watch state badge (`discovered` / `running` /
  `completed` / `failed` / `aborted`; `active` / `paused` / `stopped` /
  `permission_lost` / `source_lost`).
- **Artifacts** - discovered files, type, size, last change kind
  (`new` / `append` / `rewrite` / `deleted`), parse status, error states.
- **QoR cards** - current values with `PARTIAL` / `CURRENT` badges; a
  `NOT_AVAILABLE` state when a metric has not been observed yet.
- **NEW EVENTS** - the observed-change timeline (real observation timestamps;
  nothing invented): file appeared, appended, rewrote, new issue, changed
  metric, QoR report appeared, timing report appeared.
- **Timeline** - every event above with its observed time.
- **Live comparison vs baseline** - reuse the comparison engine; PARTIAL/CURRENT
  badges on every change row.
- **Live correlation** - reuse `correlateRuns`; investigation hints that are
  `LIVE`/`INCOMPLETE` are labeled as such.
- **Controls** - Watch directory / Demo live stream, Pause, Resume, Stop
  Watching, Mark Run Complete / Failed / Cancelled, Reconnect.
- **Unsupported browser** - honest message + pointer to the import flow and the
  demo stream.

---

## 12. Demo live stream & fixtures

`tests/fixtures/live/run-stream/stream.json` is a deterministic sequence of
steps, each a map of file name → content. `fixtureSource.js` replays it as an
in-memory directory with synthetic `size`/`lastModified` values, so the same
pipeline (tracker → parser → merge → persist → compare → correlate) runs with
**zero network and zero fake timers**. Steps are written to look like a real
`innovus` placement run: the log grows, a warning appears, an error appears, the
QoR report appears, and finally the timing report appears.

The Demo live stream in the UI advances the fixture on a timer (and it is
clearly labeled a demo, never mistaken for real observation).

---

## 13. Security & limitations

- **Minimal permissions.** Only read access to exactly the directory the user
  picks; nothing is uploaded or sent anywhere (V1 is fully local).
- **No proprietary EDA data leaves the browser.** Live observation is purely
  client-side.
- The directory handle (which is the capability to read that folder) is stored
  in IndexedDB to support Resume Watching; it can be revoked by the user at any
  time via the browser UI and is re-validated with `requestPermission()` before
  every reconnect.
- **BLOCKING limitations (V1):**
  - Chromium-only (File System Access API). Firefox/Safari: live mode
    unavailable - honest fallback.
  - Top-level files only (no recursive directory walk).
  - `INCREMENTAL` parsing not implemented; logs re-parse full accumulated text
    (full-byte reads; a delta-read I/O optimization is future work).
- **NON-BLOCKING limitations (V1):**
  - Fixed default poll interval; no adaptive frequency yet.
  - `metrics` artifacts are recorded but carry no adapter.
  - Auto-complete heuristic deliberately omitted.
  - ~~Last-write-wins artifact ordering for metrics~~ **resolved in Phase 6** -
    metrics now merge by explicit source precedence
    ([§6](#6-identity-based-run-merge), [regression-gates.md §8](./regression-gates.md)),
    so a later log line cannot overwrite a QoR-report value.
- **Future:** FileSystemObserver; recursive walking; delta reads; `INCREMENTAL`
  log parsing when a demonstrated benefit appears; adaptive poll interval;
  multiple simultaneous live sessions (V1 allows one active session per
  workspace).

---

## 14. Out of scope for this phase

No AI/LLM/RAG/anomaly detection. CI/regression gates are implemented in
`src/analysis/gates` ([regression-gates.md](./regression-gates.md)) and consume
this live pipeline's normalized Runs + provenance; automated gate-driven actions
(auto-mark-fail/revert) are out of scope. No expansion of the physical-design
subsystem. Ṛta integration is unchanged - SDC artifacts are recorded as they
change, but SDC analysis stays inside Ṛta and never inside the live engine.

## Run identity and MCMM merge (v0.12)

Timing path identity is `startpoint|endpoint|clock`, extended with the scenario
when the report names one (and with `HOLD` for min paths). Single-corner data
keeps its old key. Per-scenario WNS/TNS/NVP aggregate the path table and keep
the more pessimistic header evidence (min for WNS/TNS, max for NVP), so a
truncated table never hides a worse header and a header never hides worse
paths. Top-level MCMM rollup is WNS = min across scenarios, TNS = sum.

Metric precedence is stage-aware: a final-stage structured summary may correct
an earlier summary report, but never replaces same-stage path-derived timing or
a dedicated power report. Every metric keeps its source type, kind, level,
artifact and stage in `metricSources`.
