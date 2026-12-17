# Phase 7 Report - Safe Gate-Driven Workflow Automation

> **VLSI Hub automates workflow decisions, not EDA design modifications.**

## 1. BASELINE (what existed before this phase)

Phase 6 delivered the Engineering Gates engine (`evaluateGate`), metric-source
precedence, a shared `GatePanel` UI, `scripts/gate-cli.mjs`, gate config
persistence, and 199/199 passing tests. What was **missing**:

- No notion of "what should VLSI Hub do with the verdict". Baseline promotion
  was an un-guarded `setBaseline` button - any run could be pinned as baseline,
  including a failed or still-running one.
- No separation between **execution status** and **gate status**: `Run.status`
  was the only status dimension, so a completed-but-failing run was
  indistinguishable from a passing run in history.
- No eligibility policy, no promotion history (the previous baseline was
  silently overwritten), no override with reason, no audit trail, and no
  machine-readable workflow result.

## 2. OBJECTIVE

Turn gate verdicts into safe, deterministic, auditable workflow actions, with
NO autonomous EDA design modification: baseline eligibility + explicit
promotion + reason-required override + append-only audit, while keeping
`Run.status` and `gateStatus` independent. **No AI. No Ṛta. No design mutation.**

## 3. IMPLEMENTATION

### 3.1 Workflow engine - `src/workflow/` (new, pure ESM, node-testable)

- **`actions.js`** - `RUN_GATE_STATUS` (PASS / PASS_WITH_WARNINGS / FAIL /
  INCOMPLETE / NOT_EVALUATED), `WORKFLOW_ACTION`, `gateStatusOf`.
- **`baselinePolicy.js`** - `DEFAULT_POLICY` (all conservative), `normalizePolicy`,
  `baselineEligibility`. Eligible ≠ promoted; a live run is never promotable.
- **`audit.js`** - append-only `workflowEvents` log (no update/delete exported).
- **`index.js`** - `evaluateWorkflow` (exact §21 machine shape), `gateEvidenceOf`,
  `finalizeRunGates` (idempotent, auto-promotion when explicitly enabled),
  `promoteBaseline` (the only baseline mutation; override + reason contract).

### 3.2 Storage - schema v2 (non-destructive migration)

- `DB_VERSION` 1 → 2; `migrate` adds the `workflowEvents` store
  (auto-increment id; indexes runId / blockId / action); existing stores untouched.
- `runs` gain `gateStatus` + `gateEvaluatedAt`; `persistRun` carries them,
  `updateRunGateStatus` persists them.
- `baselines` gain `history[]` - the previous baseline is preserved, never deleted.
- `qorTargets` gain `policy` (the operator's workflow policy per stage).

### 3.3 Live session integration

`setTerminal` now audits `RUN_MARKED_*` and calls `finalizeRunGates` for
completed/failed runs (isolated so workflow never breaks the terminal
transition). Static terminal runs are finalized lazily when opened in Workspace.

### 3.4 CLI - `scripts/gate-cli.mjs`

`--workflow` (deterministic, no IndexedDB): text `PASS → Eligible for baseline`
/ `FAIL → Baseline promotion blocked: ...`; JSON emits the exact §21 shape.
Exit codes unchanged (0/1/2/3).

### 3.5 UI

- **`src/WorkflowPanel.jsx`** (new) - Engineering Status panel: exec + gate
  status badges, baseline + eligibility + reasons, guarded "Set as baseline"
  (confirm modal with gate evidence), "Promote anyway (override)" (mandatory
  reason), and the append-only audit timeline. The un-guarded Workspace
  "Set as baseline" button was removed - promotion only through this panel.
- **`src/LiveRunPage.jsx`** - read-only baseline-eligibility hint (live runs
  are never eligible/promotable there).

## 4. TESTS

`tests/workflow.test.js` - **31 new tests** (full suite **230/230 pass**, build
green). Coverage: policy matrix; exact §21 shape + determinism; safe promotion;
history chain RUN_041 → RUN_042 → RUN_044; blocked-never-silently-promotes;
override with/without reason (empty → rejected + audited); live-run immutability;
execution-vs-gate separation (completed+FAIL, failed+NOT_EVALUATED);
auto-promotion (fires for PASS, never FAIL); append-only audit + idempotent
re-evaluation + gate evidence; session `markComplete` integration; schema v2.

## 5. EXAMPLES (verified)

PASS run (WNS −0.05 ≥ target −0.1), safe path:

```text
BASELINE_PROMOTION_REQUESTED  RUN_042  previous baseline RUN_041
BASELINE_PROMOTED             RUN_042  new baseline RUN_042 (history: RUN_041 → RUN_042)
```

FAIL run (WNS −0.9 < target −0.1), safe path (denied):

```text
BASELINE_PROMOTION_REQUESTED  RUN_042
BASELINE_PROMOTION_BLOCKED    RUN_042  gateSummary.status=FAIL  baseline untouched
```

FAIL run, override path:

```text
BASELINE_OVERRIDE  RUN_042  reason="exploratory run - accepted temporary WNS regression"
                           promotionType=override  gateStatus=FAIL
```

CLI:

```text
$ node scripts/gate-cli.mjs --run run.json --config gate-config.json --workflow --text
VERDICT: FAIL - 1 blocking gate(s) failed
FAIL → Baseline promotion blocked: Blocking gate(s) failed - baseline promotion is blocked.
$ echo $?   # 1
```

## 6. LIMITATIONS

- **Actor identity** is the safest *local* identifier ("live-session",
  "workspace", "auto-policy"); there is no user auth in a browser-only app.
- `gateStatus` is recomputed deterministically from stored data; if a run's
  artifacts are later replaced the status may change on re-finalize (audited).
- Override reasons are free text - no enforcement of meaning, only presence.
- Auto-promotion is opt-in per stage and still only ever fires for a
  PASS-eligible completed run.
- The `flows` stage `baselineRunId` mirror is not updated by `promoteBaseline`
  (existing drift from Phase 6; the `baselines` store is the authoritative one).

## 7. NEXT PHASE - recommendation

**C. Multi-run experiment / design-space analysis.** VLSI Hub now has gates,
baselines, workflow safety, and audit - the natural next step is comparing
groups of runs (tagged experiments, parameter sweeps) so engineers can ask
"which configuration wins" against the now-trusted baseline. Candidates
considered: A (physical-design intelligence - valuable but premature before
more run breadth), B (Ṛta integration - independent module, fine later),
D (CI/remote execution - needs a server layer), E (advanced report
visualization - cosmetic). Recommend **C**, implemented as a pure
`src/analysis/experiments/` engine (group classification, best-run per tag,
spread/variance, reuse of `compareRuns`), storage-free, then UI.

## 8. FILES

- New: `src/workflow/{actions,baselinePolicy,audit,index}.js`, `src/WorkflowPanel.jsx`,
  `tests/workflow.test.js`, `docs/workflow-automation.md`, `docs/phase-7-report.md`.
- Modified: `src/storage/{schema,migrations,baselines,runs,targets,index}.js`,
  `src/ingestion/live/session.js`, `src/WorkspacePage.jsx`, `src/LiveRunPage.jsx`,
  `scripts/gate-cli.mjs`, `docs/run-model.md` (§4, §10–§12).