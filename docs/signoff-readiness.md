# Signoff Readiness Cockpit

> **VLSI Hub is a signoff evidence and readiness cockpit, not a golden signoff engine.**
> It collects, normalizes, tracks, compares and explains signoff evidence that
> EDA tools (PrimeTime, Tempus, Innovus, ICC2, Calibre, Voltus, ...) produced.
> It never performs signoff: no DRC geometry checking, no LVS, no extraction,
> no IR/EM solving, no formal analysis, no foundry rule checking.

Engine: `src/analysis/signoff/` (pure ESM, deterministic, browser-compatible).
UI: `src/SignoffCockpitPage.jsx` (Signoff page) + `src/SignoffCard.jsx`
(Workspace Run Detail).

## 1. Purpose

Answers, per run:

- How much trustworthy signoff evidence do I have?
- What is missing? What failed?
- What changed from the previous run (including evidence loss)?
- Where is the evidence (tool, artifact, sha)?

It does NOT answer "is this chip signoff-clean?" - that is the EDA tool's job.

## 2. Evidence model

`SignoffEvidence` (per check): `domain`, `check`, `status`, `metric`, `value`,
`scenario(s)`, `required`, `sourceTool`, `sourceArtifact`, `artifactId`,
`sha256`, `lifecycle`, `message`.

Statuses are exactly four, plus the constraints special case:

| Status | Meaning |
|---|---|
| `PASS` | evidence present and passes its explicit rule |
| `FAIL` | evidence present and violates its explicit rule |
| `NOT_AVAILABLE` | required evidence missing (never becomes PASS, never 0) |
| `NOT_EVALUATED` | value exists but no configured policy (threshold/limit), or informational check |
| `EXTERNAL` | (constraints) evidence lives in an external tool - not imported |

## 3. Domains

`TIMING`, `PHYSICAL`, `POWER`, `CONSTRAINTS` - the only domains with evidence
in the current run model (`docs/run-model.md` §6: `qor.*`, `timing.*`,
`physical.*`, `signoff.*`). A domain is only evaluated when its checks have
adapter evidence; see [signoff-evidence.md](./signoff-evidence.md) for the
per-tool audit.

## 4. Required / optional checks

Explicit configuration only - never inferred from the metric name
(`src/analysis/signoff/domains.js`).

Default config:

```js
{
  policy: { onMissingRequired: "INCOMPLETE" },
  timing:   { required: ["setup", "hold"], optional: ["violatingPaths"], requiredScenarios: [] },
  physical: { required: ["drc", "antenna"], optional: ["congestion", "utilization", "wireLength", "area"], thresholds: {} },
  power:    { required: ["irDrop"], optional: ["dynamicPower", "leakagePower"], limits: {} },
  constraints: { required: [], optional: [], externalTool: "Ṛta", status: "EXTERNAL" },
}
```

- Count checks (DRC, antenna, violating paths): PASS iff 0 - no policy needed.
- Slack checks (setup/hold): PASS iff ≥ 0.
- Threshold/limit checks (congestion %, utilization %, wirelength, area,
  power, IR drop): PASS iff ≤ the configured bound. **No bound is invented** -
  an unconfigured bound reports the value as `NOT_EVALUATED`.
- Unknown check names and required∩optional overlaps are reported as config
  errors, never silently ignored.

`normalizeConfig(userConfig)` deep-merges over the defaults.

## 5. Scenario handling

- Adapters preserve `Scenario :` banners from PT/Tempus reports; normalized
  via `normalizeScenario` (mode/voltage/temperature heuristics, name always
  kept) and carried as `run.scenarios` (ingest merges multi-artifact runs).
- Multiple scenarios are NEVER collapsed: evidence items carry `scenarios`
  (list) and `scenario` (single value only when exactly one exists).
- `requiredScenarios` (config) turns the `scenarioCoverage` check into a
  required check: every required name must be reported, otherwise
  `NOT_AVAILABLE` with the missing names listed.
- A run without scenario banners reports "no scenario information in evidence"
  - absence stays visible.

## 6. Provenance

Every evaluated item carries `sourceTool`, `sourceArtifact`, `artifactId`,
`sha256` when the run has them. Precedence: explicit `metricSources[metric]`
→ first artifact matching the metric namespace → first artifact → run tool
only. When there is nothing, provenance is `null` - the message still explains
the check.

## 7. Lifecycle

`lifecycleOf(evidence, currentArtifacts)`:

| Verdict | Rule |
|---|---|
| `CURRENT` | run-derived (no artifact) or artifact present with same sha256 |
| `SUPERSEDED` | artifact present with a different sha256 |
| `MISSING` | referenced artifact is gone |
| `INVALID` | evidence references a sha256 the artifact set cannot confirm |

`STALE` is a comparison verdict: previous evidence whose source artifact
changed since it was captured (the new artifact must be re-analyzed).

## 8. Readiness classification

Rules (fixed, deterministic):

```
any required check FAIL         → NOT_READY
required evidence missing       → INCOMPLETE
  (NOT_AVAILABLE, or a required check that cannot be evaluated - NOT_EVALUATED)
all required checks PASS        → READY
no checks configured/evaluated  → NOT_EVALUATED
```

Missing evidence is never converted to PASS or FAIL at readiness level; the
`policy.onMissingRequired` option (`INCOMPLETE` default, or `FAIL`) only
affects gate mapping (§10).

## 9. Coverage

Coverage ≠ readiness. Per domain, `evaluated/total checks` (+ transparent
ratio) - how much of the check space has evidence. There is deliberately no
single global percentage. `coverageForAll(report)` returns one row per domain.

## 10. Gates

`signoffGateContribution(readiness, policy?)` maps required checks onto gate
vocabulary (PASS / FAIL / NOT_EVALUATED). Missing required evidence is
`NOT_EVALUATED` by default and `FAIL` only when the policy explicitly says so.
To use inside `evaluateGate`, list the signoff checks as `targets` in the gate
config with the desired operators - the mapping is pure and documented here;
the GatePanel itself is unchanged.

## 11. Comparison

`compareReadiness(prev, curr)` - per-check transitions:

| Transition | Meaning |
|---|---|
| `UNCHANGED` | same status |
| `REGRESSED` | PASS → FAIL |
| `RESOLVED` | FAIL → PASS |
| `EVIDENCE_LOST` | available → NOT_AVAILABLE (≠ regression) |
| `EVIDENCE_GAINED` | NOT_AVAILABLE → available |
| `STALE` | previous evidence's source artifact changed |
| `CHANGED` | other status moves |

Overall transitions map READY/NOT_READY/INCOMPLETE pairs onto the same
vocabulary. **Evidence loss is never classified as regression.**

## 12. Live behavior

Readiness is a pure function of the current normalized run - new reports
arriving during a live run update readiness on the next evaluation (the
LiveRun ingestion already refreshes the run object). When an artifact is
replaced (new sha256), comparison marks the previous evidence `STALE` and the
current evidence `SUPERSEDED` until re-analysis. The cockpit never claims
`READY` before all required evidence exists.

## 13. Limitations

- No signoff engine of any kind (see header). VLSI Hub cannot confirm a
  design is signoff-clean.
- Antenna and IR-drop evidence are `UNAVAILABLE` today (no adapters) - the
  default config therefore reports `INCOMPLETE` for runs without them.
- Scenario coverage requires scenarios in the reports; runs without banners
  report scenario information as absent, not as a pass.
- Constraints are external (Ṛta, launch-only) - constraint readiness is never
  fabricated.
- Thresholds/limits are design-specific policy; the defaults invent none.
## OpenLane evidence coverage (v0.12)

Antenna counts now come from OpenLane `metrics.csv` (and the antenna report),
and IR drop from PDNSim CSVs or explicit IR-drop lines. A check with real
evidence is evaluated (PASS/FAIL) instead of `NOT_AVAILABLE`; `NOT_AVAILABLE`
remains reserved for genuinely missing evidence. Clock period from the final
SDC is shown with the timing viewer, not invented as a slack value.
