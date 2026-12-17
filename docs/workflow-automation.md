# Safe Gate-Driven Workflow Automation

> **VLSI Hub automates workflow decisions, not EDA design modifications.**
> This phase turns Engineering Gate verdicts ([regression-gates.md](./regression-gates.md))
> into safe, deterministic, auditable workflow actions - baseline eligibility,
> explicit promotion, reason-required overrides, and an append-only audit log.
> It never launches EDA tools, never edits RTL / SDC / UPF / floorplan /
> placement / CTS / routing or any tool configuration, and never "fixes" a run.

Status: **Implemented (Phase 7)**. Companion: [phase-7-report.md](./phase-7-report.md),
[regression-gates.md](./regression-gates.md), [run-model.md](./run-model.md §4, §10–§12).

---

## 1. Purpose & scope

A run reaches a verdict (`evaluateGate` → PASS / PASS_WITH_WARNINGS / FAIL /
INCOMPLETE / NOT_EVALUATED). This phase answers the next question:

> Given the gate verdict, **what should VLSI Hub do - safely?**

Delivered:

1. A run-level **gate status** kept **independent** of the execution status.
2. Automatic final gate evaluation when a live run reaches **completed**.
3. A conservative **baseline eligibility policy** (`src/workflow/baselinePolicy.js`).
4. Safe, explicit **baseline promotion** with full **baseline history**.
5. **Override** ("Promote Anyway") that requires a non-empty reason.
6. An **append-only audit log** (`workflowEvents`) for every workflow action.
7. Machine-readable workflow results, a CLI view, and a Workspace/Live UI.

**Non-goals** (explicitly out of scope):

- Launching, driving, or re-running EDA tools.
- Editing design inputs (RTL, constraints, physical data, tool options).
- Auto-fixing a failing gate.
- Any AI/ML/LLM/agent-based decision making - this phase is rule-based and
  deterministic. (The product-level AI layer remains explicitly **not part of
  the foundation** - see [DESIGN.md](./DESIGN.md) §3, V4.)
- Ṛta integration - untouched this phase (see [rta-integration.md](./rta-integration.md)).

---

## 2. Location & dependency rules

```
src/workflow/
├── actions.js         constants: RUN_GATE_STATUS, WORKFLOW_ACTION
├── baselinePolicy.js  DEFAULT_POLICY, normalizePolicy, baselineEligibility (pure)
├── audit.js           appendAuditEvent / listAuditEvents / countAuditEvents
└── index.js           evaluateWorkflow, gateEvidenceOf, finalizeRunGates,
                       promoteBaseline (public surface)
```

Dependency direction: `workflow → { analysis/gates, analysis/correlation,
storage/* }`. Nothing in `analysis/*` or `storage/*` imports `workflow`
(except the live session, which invokes `finalizeRunGates` at completion).
The workflow engine reuses the existing `evaluateGate` / `compareRuns` /
`correlateRuns` - no analysis logic is duplicated.

---

## 3. Execution status vs gate status - the separation that matters

`Run.status` (`discovered | running | completed | failed | aborted`) describes
**what the EDA process did**. The run-level **gate status** (`RUN_GATE_STATUS`)
describes **whether the engineering gates passed**. They are two independent
dimensions and are never merged:

| Execution status | Gate status | Meaning |
|---|---|---|
| `completed` | `PASS` | EDA finished; all gates met |
| `completed` | `PASS_WITH_WARNINGS` | EDA finished; blocking gates met, warnings present |
| `completed` | `FAIL` | EDA finished; a blocking gate missed its target/regression |
| `completed` | `NOT_EVALUATED` | EDA finished; no gates configured or not evaluable |
| `running` / `discovered` | `INCOMPLETE` (dynamic) | EDA still active; verdict may change as data arrives |
| `failed` / `aborted` | `NOT_EVALUATED` | EDA crashed/aborted; gates never reached a final evaluation |

Consequences:

- **A failed run never carries a gate PASS/FAIL.** EDA crash ⇒ gate
  `NOT_EVALUATED`.
- **A completed run can carry gate FAIL.** The run is finished; the design
  simply missed its target.
- The `gateStatus` is persisted on the run (`gateStatus`, `gateEvaluatedAt`)
  and the UI renders both dimensions side by side.

---

## 4. Run lifecycle automation - evaluate once, at completion

The live session (`src/ingestion/live/session.js` `setTerminal`) now:

1. Persists the terminal status (unchanged behaviour).
2. Records the lifecycle audit event (`RUN_MARKED_COMPLETE` / `RUN_MARKED_FAILED`
   / `RUN_MARKED_ABORTED`).
3. Calls `finalizeRunGates`, which:
   - re-evaluates gates against the current baseline + gate config (cheap,
     deterministic recomputation - never stale persisted state);
   - persists `gateStatus` and appends `RUN_GATE_EVALUATED` **only when the
     status changed** (idempotent - re-evaluating an unchanged run does not
     duplicate audit events);
   - for `failed`/`aborted` runs records `NOT_EVALUATED`.

Static runs are finalized the first time they are opened in the Workspace when
terminal and carry no `gateStatus` (idempotent, best-effort). While a run is
`running`, the UI recomputes gates live (GatePanel) but never persists a final
status and never promotes.

---

## 5. Append-only audit log

The `workflowEvents` store (schema v2, auto-increment `id`) records every
workflow action. It is append-only **by construction**: no update/delete API is
exported, and insertion order is the audit order.

Event shape:

```ts
{
  id: number                       // auto-increment, audit order
  timestamp: string                // ISO
  runId?: string
  blockId?: string
  stage?: string
  action: WorkflowAction
  previousState?: object           // what the workflow moved FROM
  newState?: object                // what it moved TO
  reason?: string                  // override reason / decision explanation
  actor?: string                   // safest local identifier ("live-session",
                                   // "workspace", "auto-policy", ...)
  baselineRunId?: string
  gateSummary?: {                  // compact gate evidence for explainability
    status: string
    completeness: string
    summary: { total, passed, failed, warnings, notEvaluated, blockingFailures }
    blockingFailures: Array<{ metric, actual, operator?, expected?,
                              baselineValue?, allowedRegression?, source? }>
    warnings: Array<...>
    correlations: Array<{ type, strength, label }>
  }
}
```

Actions (`WORKFLOW_ACTION`): `RUN_GATE_EVALUATED`, `BASELINE_PROMOTION_REQUESTED`,
`BASELINE_PROMOTED`, `BASELINE_PROMOTION_BLOCKED`, `BASELINE_OVERRIDE`,
`RUN_MARKED_COMPLETE`, `RUN_MARKED_FAILED`, `RUN_MARKED_ABORTED`.

Rules:

- Historical events are never edited or deleted.
- Events store **references + compact evidence**, never full reports.
- Blocked promotions always carry `gateSummary` so a denial is explainable
  (metric, expected, actual, baseline value, source, related correlations).

---

## 6. Baseline eligibility policy

`baselinePolicy.js` is the single source of truth. Conservative defaults:

```js
{
  autoPromotePassedRuns: false, // auto-promotion ONLY if explicitly enabled
  allowPassWithWarnings: false, // PASS_WITH_WARNINGS stays ineligible by default
  blockIncomplete: true,        // INCOMPLETE / NOT_EVALUATED never promote
  blockFailedGates: true,       // FAIL never promotes by default
  requireOverrideReason: true,  // overriding always needs a non-empty reason
}
```

`baselineEligibility({ executionStatus, gateStatus, policy })` decides:

| Execution | Gate status | Eligible? | Override possible? |
|---|---|---|---|
| `running` / `discovered` | any | **No** | **No** - a live run can never be promoted |
| `failed` / `aborted` | any | **No** | **No** |
| `completed` | `PASS` | Yes | - |
| `completed` | `PASS_WITH_WARNINGS` | Yes iff `allowPassWithWarnings` | Yes otherwise |
| `completed` | `FAIL` | Yes iff `blockFailedGates:false` | Yes otherwise |
| `completed` | `INCOMPLETE` / `NOT_EVALUATED` | Yes iff `blockIncomplete:false` | Yes otherwise |

`eligible ≠ promoted`. Eligibility only means the **safe action is available**;
promotion still requires an explicit, confirmed action. The operator's policy is
stored per stage in the gate-config record (`GateConfigRecord.policy`) and
defaults to the conservative set whenever a value is absent. `evaluateWorkflow`
returns the machine-readable decision (see §8).

---

## 7. Promotion - explicit and safe

`promoteBaseline({ blockId, stage, runId, policy?, reason?, actor?, override? })`
is the **only** mutation of the baseline. Flow:

1. Load candidate run + current baseline + gate config; recompute the workflow
   decision (deterministic).
2. Record `BASELINE_PROMOTION_REQUESTED`.
3. A non-completed run is **never** promotable (even with `override`) - blocked.
4. Eligible run → **safe promotion**: `setBaseline`, audit `BASELINE_PROMOTED`.
   The previous baseline is preserved in the record's `history`
   (`previousRunId`, `promotedAt`, `gateStatus`, `actor`, `reason`).
5. Blocked run without override → audit `BASELINE_PROMOTION_BLOCKED`, baseline
   untouched.
6. Blocked run with `override:true` → `BASELINE_OVERRIDE`, **requires a
   non-empty reason** (rejected with a `StorageError` when
   `requireOverrideReason`; the rejection is itself audited).

UI contract: the Workspace run detail shows an **Engineering Status** panel
(`src/WorkflowPanel.jsx`). The safe action is "Set as baseline" (confirm
dialog showing candidate, current baseline, gate evidence). When blocked, the
button becomes "Promote anyway (override)" with a mandatory reason field. The
override path is intentionally harder to click than the safe path. The old
un-guarded "Set as baseline" button was removed.

**Auto-promotion** (the ONLY automatic exception): when
`autoPromotePassedRuns:true` is stored and a completed run is PASS-eligible,
`finalizeRunGates` promotes it through the same eligibility + audit + history
path, with `actor: "auto-policy"`. It never fires for a FAIL/INCOMPLETE run.

---

## 8. Machine-readable workflow result

`evaluateWorkflow({ run, baselineRun, config, policy })` → (pure, deterministic):

```ts
{
  runId: string | null
  executionStatus: string | null
  gateStatus: "PASS" | "PASS_WITH_WARNINGS" | "FAIL" | "INCOMPLETE" | "NOT_EVALUATED"
  baselineRunId: string | null
  baselineEligible: boolean
  promotionAllowed: boolean       // the safe "Set as baseline" action is enabled
  overrideRequired: boolean       // promotion would need override + reason
  reasons: string[]               // human-readable explanation (non-empty)
  // plus: report (full GateReport) and policy (normalized) for consumers
}
```

`gateEvidenceOf(report)` returns the compact, JSON-serializable evidence block
used in audit events.

---

## 9. Storage model (schema v2)

- `DB_VERSION` bumped **1 → 2**; a non-destructive migration (`migrate`) adds
  the `workflowEvents` store via the standard versioned path. Existing stores
  are untouched.
- `runs` records gain `gateStatus` + `gateEvaluatedAt`.
- `baselines` records gain `history[]` (promotion history, previous baseline
  preserved).
- `qorTargets` records gain `policy`.
- `workflowEvents` (new): `keyPath: id`, `autoIncrement: true`, indexes
  `runId`, `blockId`, `action`.

---

## 10. CLI, UI, and testing

**CLI** (`scripts/gate-cli.mjs`): `--workflow` adds the workflow decision to the
gate report. Text mode prints e.g. `PASS → Eligible for baseline` or
`FAIL → Baseline promotion blocked: ...`. JSON mode prints the exact §8 shape.
It is deterministic and **never touches local IndexedDB**; exit codes are
unchanged (`0` pass, `1` fail, `2` incomplete/not-evaluated, `3` usage/error).

**UI**: `src/WorkflowPanel.jsx` (Workspace run detail) renders execution + gate
status badges, baseline + eligibility + reasons, the guarded promotion /
override actions, and the append-only audit timeline for the run.
`src/LiveRunPage.jsx` shows a read-only baseline-eligibility hint (a live run
can never be promoted there).

**Tests** (`tests/workflow.test.js`, 31 tests, full suite green at 230):

- eligibility matrix (all statuses × policy toggles),
- the exact §8 shape + determinism (same inputs → same decision),
- safe promotion, history chain RUN_041 → RUN_042 → RUN_044 preserved,
- blocked promotion never silently promotes (baseline untouched),
- override with/without reason (empty reason rejected),
- live run immutability (cannot promote while running),
- execution-vs-gate separation (completed+FAIL, failed+NOT_EVALUATED),
- auto-promotion policy (fires for PASS, never for FAIL),
- audit append-only + idempotent re-evaluation + gate evidence,
- session integration (`markComplete` audits + finalizes gate status),
- schema v2 + policy persistence.

**Invariants (tested)**: a failed blocking gate can never silently promote; a
promotion always creates an audit event; an override always records a non-empty
reason (when required); same inputs → same decision; unchanged gate status never
re-audits.
## Waived runs and promotion (v0.12)

A waived blocking failure yields gate status `PASS_WITH_WARNINGS`. The default
policy still blocks promotion; enable `allowPassWithWarnings` (or use an
override with a non-empty reason) when waived runs are intentionally
promotable. This is the same decision in the UI, the Team Server and
`scripts/gate-cli.mjs`.
