# Physical metric normalization audit (v0.10)

Part of Phase 10 (Physical-Design Intelligence). This document records **which
physical metrics the adapters actually produce today** for each supported tool -
before any new intelligence was added. Nothing is fabricated: coverage below is
derived from the adapter code (`src/adapters/metrics.js` physical patterns, log
tool detection in `src/adapters/log.js`) and the verified fixtures.

Status legend:

| Status | Meaning |
|---|---|
| `SUPPORTED` | normalized physical metrics are produced from realistic tool output; patterns match documented report/log text |
| `PARTIAL` | only some physical metrics surface for this tool (tool-specific naming or subset of patterns) |
| `UNAVAILABLE` | no pattern path exists (or the tool does not emit that class of data) |

## 1. Tools and detection

`log.js` detects these tools (signature match on log/report text):

Design Compiler (`dc`), Genus (`genus`), PrimeTime (`primetime`), ICC2 (`icc2`),
Innovus (`innovus`), Tempus (`tempus`), Yosys (`yosys`), OpenROAD (`openroad`),
OpenSTA (`opensta`).

## 2. Physical metric dictionary (tool-agnostic)

All physical metrics come from the shared metric dictionary
(`src/adapters/metrics.js`, `physical.*` patterns) which runs on the log/QoR
text after the domain adapter. Patterns match text such as:

- `core utilization = 74.0`
- `utilization = 70.0`
- `RUDY congestion = 13.8`
- `congestion = 7.2`
- `total wire length = 3.2e+06` / `wirelength = ...`
- `DRC violations = 12`
- `clock skew = 0.08`
- `insertion delay = 0.42`
- `clock buffers = 120`
- `worst hold slack = 0.05` / `worst setup slack = ...`

Canonical keys (run-model.md §6 `physical` namespace): `utilizationPct`,
`congestionPct`, `peakCongestion`, `densityPct`, `wireLength`,
`antennaViolations`, `drcViolations`, `unconnectedPins`, `clockSkew`,
`insertionDelay`, `clockBuffers`, `worstHoldSlack`, `worstSetupSlack`.

## 3. Per-tool coverage matrix

| Metric | Genus | DC | Innovus | ICC2 | PrimeTime | Tempus | OpenROAD | OpenSTA | Yosys |
|---|---|---|---|---|---|---|---|---|---|
| `utilizationPct` | PARTIAL | PARTIAL | SUPPORTED | PARTIAL | UNAVAILABLE | UNAVAILABLE | SUPPORTED | UNAVAILABLE | PARTIAL |
| `congestionPct` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | PARTIAL | UNAVAILABLE | UNAVAILABLE | SUPPORTED | UNAVAILABLE | UNAVAILABLE |
| `peakCongestion` | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE |
| `densityPct` | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE |
| `wireLength` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | PARTIAL | UNAVAILABLE | UNAVAILABLE | SUPPORTED | UNAVAILABLE | UNAVAILABLE |
| `antennaViolations` | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE |
| `drcViolations` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | PARTIAL | UNAVAILABLE | UNAVAILABLE | SUPPORTED | UNAVAILABLE | UNAVAILABLE |
| `unconnectedPins` | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE |
| `clockSkew` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | PARTIAL | PARTIAL | PARTIAL | SUPPORTED | PARTIAL | UNAVAILABLE |
| `insertionDelay` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | PARTIAL | PARTIAL | PARTIAL | PARTIAL | PARTIAL | UNAVAILABLE |
| `clockBuffers` | UNAVAILABLE | UNAVAILABLE | SUPPORTED | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE | UNAVAILABLE |
| `worstHoldSlack` | PARTIAL | PARTIAL | SUPPORTED | PARTIAL | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | UNAVAILABLE |
| `worstSetupSlack` | PARTIAL | PARTIAL | SUPPORTED | PARTIAL | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | UNAVAILABLE |

## 4. Rationale (evidence-based, no fabrication)

- **SUPPORTED** - patterns directly match documented report/log lines:
  - **Innovus**: placement logs/reports emit utilization, RUDY congestion, total
    wire length, DRC violations, clock skew, insertion delay, clock buffers,
    hold/setup slack (verified via `tests/fixtures/runs/run-phys-base.json` and
    `run-phys-regress.json` normalized fixture shape).
  - **OpenROAD**: report text uses `core utilization`, `RUDY congestion`, `total
    wire length`, `DRC violations`, `clock skew`, `worst slack` - all matched by
    the shared dictionary.
  - **PrimeTime/Tempus/OpenSTA**: `worst hold slack` / `worst setup slack` /
    skew lines in timing reports match; clock-skew coverage is PARTIAL where the
    report uses a different wording than the current pattern.
- **PARTIAL** - realistic tool output carries only a subset:
  - **Genus / DC**: QoR summaries include utilization and slack values, but not
    congestion/wirelength/DRC (synthesis has no placement data).
  - **ICC2**: logs contain utilization/congestion/skew lines with tool-specific
    wording; not all patterns match today.
  - **Yosys**: synthesis only - utilization can surface from summary text; all
    P&R metrics are UNAVAILABLE.
- **UNAVAILABLE** - no pattern exists and/or the tool does not emit the data:
  `peakCongestion`, `densityPct`, `antennaViolations`, `unconnectedPins` (no
  pattern in the dictionary), signoff DRC across all tools.

## 5. Implications for the physical engine

- The physical layer (`src/analysis/physical/`) never assumes a metric exists:
  missing = `NOT_AVAILABLE` (never 0).
- `NOT_AVAILABLE` propagates through comparison, correlation, investigation and
  tradeoffs - a missing DRC report is never reported as "0 violations".
- Adding a new physical metric requires (1) a canonical key in run-model.md §6,
  (2) patterns in `src/adapters/metrics.js`, (3) a row in this matrix, and (4)
  tests in `tests/adapters.test.js` + `tests/physical.test.js`.