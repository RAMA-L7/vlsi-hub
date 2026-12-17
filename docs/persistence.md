# Persistence (IndexedDB)

> Phase 3 (A) implementation note. VLSI Hub is browser-first and fully offline:
> no backend, no cloud, no auth. Every project, run, artifact, baseline and QoR
> target lives in the browser's IndexedDB so closing and reopening the app
> preserves your history. The comparison engine stays pure - it never knows
> IndexedDB exists.

Status: **Implemented** (Phase 3)

---

## 1. Goals

- **Persistent run history** - "close VLSI Hub today, return tomorrow, open my
  project, see every previous run, select any two runs, and immediately
  understand what changed between them."
- Browser-first, offline, deterministic. No server, no SQLite, no cloud.
- The comparison engine (`src/analysis/comparison/*`) remains a pure function
  of two normalized `Run` objects; persistence is a separate concern layered
  underneath it.
- Stable identity everywhere: IDs, SHA-256 hashes, stable keys. Nothing relies
  on array indexes, timestamps alone, random UI ids, or message ordering.

## 2. Storage layer layout

```
src/storage/
  schema.js      DB_NAME, DB_VERSION, SCHEMA (stores + indexes), STORES
  migrations.js  versioned upgrade logic (v0 → v1)
  errors.js      StorageError { code, message, operation, recoverable }
  db.js          open/close/delete DB, transaction + store helpers
  ids.js         newId(prefix), formatRunId(seq)
  hash.js        SHA-256 over actual bytes
  projects.js    Project CRUD
  designs.js     Design CRUD (indexed by projectId)
  blocks.js      Block CRUD (indexed by designId)
  flows.js       Flow / Stage records (baselineRunId, targetRunId refs)
  runs.js        Run persistence + issues/paths/clockDomains + ordering
  artifacts.js   Artifact + blob persistence (sha256-deduped)
  baselines.js   Baseline set/get/clear (id = `${blockId}:${stage}`)
  targets.js     QoR targets set/get/clear
  ingest.js      files → adapter → parse → normalize → persist
  seed.js        dev-only demo data import (clearly labeled)
  index.js       public API - UI imports ONLY this module
```

UI components import exclusively from `src/storage/index.js`. Raw IndexedDB
calls never appear in React components.

## 3. Database

| constant    | value      |
|-------------|------------|
| `DB_NAME`   | `vlsi-hub` |
| `DB_VERSION`| `1`        |

## 4. Object stores

| store             | keyPath         | indexes                                            |
|-------------------|-----------------|----------------------------------------------------|
| `projects`        | `id`            | -                                                  |
| `designs`         | `id`            | `projectId`                                        |
| `blocks`          | `id`            | `designId`                                         |
| `flows`           | `id`            | `blockId`                                          |
| `runs`            | `id`            | `projectId`, `designId`, `blockId`, `stage`, `baselineRunId` |
| `artifacts`       | `id`            | `runId`, `sha256`                                  |
| `blobs`           | `sha256`        | -                                                  |
| `issues`          | `id`            | `runId`, `stableKey`                               |
| `paths`           | `id`            | `runId`, `stableKey`                               |
| `clockDomains`    | `id`            | `runId`                                            |
| `constraintResults` | `runId`       | -                                                  |
| `baselines`       | `id` (`${blockId}:${stage}`) | `blockId`, `runId`             |
| `qorTargets`      | `id` (`${blockId}:${stage}`) | `blockId`                         |
| `meta`            | `key`           | -                                                  |

## 5. Hierarchy → persistence mapping

```text
Project  → projects store
  Design → designs store (projectId index)
    Block → blocks store (designId index)
      Flow → flows store (blockId index) - stage sequence incl. baseline/target refs
        Run → runs + issues + paths + clockDomains (+ artifacts)
```

`ProjectTree` in the Workspace page lazily loads designs/blocks per project,
and run lists load per block+stage on selection. This keeps reads small and
avoids loading the entire database up front.

## 6. Artifact storage & SHA-256

- Each artifact record references a **blob** keyed by the SHA-256 of its
  **actual bytes** (`src/storage/hash.js`).
- Hash input is the raw file content - never the filename, never a parsed
  text view, never a timestamp, never a JSON serialization.
- Identical content ⇒ identical SHA-256 ⇒ one blob (`blobs` store); the second
  artifact reuses it (`blobReused: true`). This dedupes the same report or SDC
  uploaded across runs.
- `artifacts` store keeps per-run metadata (name, type, sha256, sizeBytes,
  parsedAt) so artifact identity is per-run while content identity is global.
- Blob garbage collection is explicitly future work (a blob may be shared by
  several artifacts).

Supported hash inputs: `ArrayBuffer`, typed arrays, strings (UTF-8), `Blob`/
`File`. Hash and size are computed over the same bytes in all cases.

## 7. Run ordering

Deterministic ordering (`orderRuns`, `src/storage/runs.js`):

1. `startedAt ?? createdAt` - ISO strings compare chronologically.
2. Tiebreak: `seq` (monotonic per project, from `meta`).
3. Final tiebreak: `id`.

This makes out-of-order imports (uploading the newest run first) and identical
timestamps resolve deterministically - never by upload order.

`nextRunSequence(projectId)` returns the next `{ seq, id: "RUN_042" }` and
stores the counter in the `meta` store.

## 8. Ingestion flow

`ingestRun({ projectId, designId, blockId, stage, files: [{ name, content }] })`
(`src/storage/ingest.js`):

1. For each file: `detectAdapter` → best-guess `type` (explicit selection when
   ambiguous is handled at the UI layer), then `parseArtifact`.
2. First artifact that yields a normalized Run becomes the run's core content
   (`normalizeRun` from `src/analysis/comparison/normalizeRun.js`).
3. Assign a sequence id (`RUN_NNN`), derive stage when not given.
4. Compute prior run for this block+stage using `orderRuns` (deterministic).
5. `persistRun` writes the run + issues + paths + clockDomains atomically;
   each file is then hashed and persisted as an artifact (deduped).
6. Return `{ run, priorRun, artifacts }`.

Duplicate handling: an explicit `id` on input imports as that id; otherwise a
new sequence id is minted. Re-importing the same file content produces a new
run record whose artifacts dedupe against existing blobs.

## 9. Migration strategy

`DB_VERSION` is the single source of truth. Bumping the version adds a case in
`migrations.js`; `onupgradeneeded` runs the pending migrations in order.
Existing store/index definitions in `schema.js` are never mutated after a
version ships - new versions **add** stores/indexes only. Data migrations
(rewrites, splits) belong in future version handlers, never in current code.

## 10. Demo data vs user data

`seedDemoFixtures(fixtureRuns)` imports `tests/fixtures/runs/*.json` under the
clearly-labeled project **`Demo - AES Core`** (dev-only). User data is never
touched; the demo project can be ignored or deleted. Demo seeding is triggered
explicitly from the Workspace page ("Seed demo data"), never silently on load.

## 11. Baselines & QoR targets

- Baseline: `setBaseline({ blockId, stage, runId })`, stored as
  `baselines/${blockId}:${stage}`. The Workspace page exposes "Set as baseline"
  per run and shows **Current vs Baseline** via the comparison engine.
- QoR targets: `setTargets({ blockId, stage, targets })` - metric→target
  object, persisted only (no scoring/gating in this phase).
- Stage records in `flows` mirror these refs (`baselineRunId`, `targetRunId`)
  for future flows; the `baselines`/`qorTargets` stores are authoritative.

## 12. Failure handling

All store functions wrap IndexedDB errors into `StorageError`:

```js
{ name: "StorageError", code, message, operation, recoverable, cause }
```

Codes: `QUOTA_EXCEEDED`, `TRANSACTION_FAILED`, `NOT_FOUND`, `CORRUPTED`,
`UNSUPPORTED`, `DB_OPEN_FAILED`, `VALIDATION`, `UNKNOWN`. Raw IDB exceptions
are never shown to users - the UI renders `code + message` and offers retry
where `recoverable` is true (e.g. quota → free space; blocked → retry).

## 13. Testing

`tests/storage.test.js` runs the browser-oriented storage code under the Node
test runner via `fake-indexeddb` (`import "fake-indexeddb/auto"`), which is a
devDependency. Coverage:

- Project/design/block CRUD + validation.
- `persistRun` + `loadRun` round-trip (identity, metrics, issue/path stableKeys,
  clockDomains).
- Persisted runs are comparison-equivalent: `compareRuns(loadRun(A), loadRun(B))`
  equals `compareRuns(A, B)` on fresh objects.
- Artifact hashing over actual bytes, content dedup (`blobReused`), bytes
  round-trip, typed-array vs string equivalence.
- Run ordering: out-of-order import and identical-timestamp tiebreak.
- Monotonic `nextRunSequence`.
- Baseline set/get/clear; target persistence.
- Close/reopen (browser restart) survival.
- Demo seeding.
- `deleteRun` cascades issues/paths/clockDomains/artifacts.
- `NOT_FOUND` semantics.
- Performance: 10 runs with realistic path counts persist + reload within a
  bound.

Gates: `npm test` (all suites) and `npm run build` must pass.

## 14. What is NOT in this phase

- Root-cause / cross-domain correlation engine (future phase A).
- Live run ingestion while a run executes (future phase B).
- CI/regression gates, GitHub Actions, threshold alerts (future phase C).
- Physical-design intelligence (future phase D).
- No AI anywhere.

## 15. Run identity (v5)

Run sequences restart per project (`seq:<projectId>`), so a bare `RUN_001` is not
unique. Stored run ids are project-scoped (`<projectId>::RUN_001`); `displayId`
keeps the readable label for the UI. Every run-scoped store (artifacts, issues,
paths, clockDomains, constraintResults) and every reference (baselines, waivers,
experiments, workflow events, parentRunId/baselineRunId) uses the storage id.

Schema v5 migrates existing IndexedDB and Team Server data in place: old ids are
prefixed with their run's project id and all references are remapped. Records
that were already overwritten by an old collision cannot be recovered, but no
new cross-project mixing is possible. `loadRun(id)` remains the only access
path, so a caller can never address another project's artifacts by sequence.
