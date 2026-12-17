# EDA Adapter Contract

> Adapters translate tool-specific artifacts into the [normalized Run model](./run-model.md). A new tool = a new adapter, never a core change.

Status: **Implemented - `src/adapters/` (pure ESM, no React deps; runs under the Node test runner)**. Companion doc: [adapter-test-baseline.md](./adapter-test-baseline.md) records the pre-fix v0.7.0 failures.

---

## 1. Principle

```text
Tool artifact  ──adapter──►  normalized structures
                              (metrics, issues, paths, clockDomains, stats)
                                    │
                                    ▼
                              Normalized Run Model
```

Adapters are pure functions over text/binary artifact content. They are deterministic, dependency-free where possible, and tested against real golden files.

---

## 2. Adapter interface

The shipped registry is in `src/adapters/index.js`; each parser is a pure function
in its own module:

| Module | Exports |
|---|---|
| `src/adapters/contract.js` | `CODE_RE`, `toNumber`, `normalizeMessage`, `issueStableKey`, `timingPathStableKey`, `inferCategory`, `hoistCode`, `SEV_ALIAS` |
| `src/adapters/metrics.js` | `extractMetrics` (shared metric dictionary) |
| `src/adapters/log.js` | `detectLog`, `parseMessageLine`, `parseLogContent` |
| `src/adapters/timing.js` | `parseTimingContent` |
| `src/adapters/qor.js` | `parseQorContent` |
| `src/adapters/sdc.js` | `detectSdc`, `parseSdcContent` (forward-to-Ṛta envelope) |
| `src/adapters/fixhints.js` | `FIX_HINTS` (moved out of the UI) |
| `src/adapters/compat.js` | legacy UI shapes (`parseLogText`, `parseTimingRpt`) |
| `src/adapters/index.js` | `ADAPTERS`, `detectAdapter`, `parseArtifact`, `inferType` |

All modules are `import`-only and dependency-free so the same code runs in the
browser and under `node --test` (the `"test": "node --test \"tests/*.test.js\""`
script in `package.json`).

**Contract rules** (all enforced by `tests/adapters.test.js`)

1. `parse` never throws on malformed input - it returns what it found plus `warnings`.
2. `detect` returns 0 when unsure; the ingestion layer picks the highest-confidence adapter above a threshold (e.g. 0.6).
3. Unknown metrics are `undefined`, never fabricated zeros.
4. Adapters must normalize tool codes into canonical issue codes where the mapping is stable, and always preserve `toolCode`.

**Regression coverage (from the v0.7.0 audit, all now passing):**

| v0.7.0 bug | Adapter fix |
|---|---|
| Genus `Error [ELAB-405] msg` (no colon) unparsed | `parseMessageLine` word-prefix + `hoistCode` leading `[CODE]` |
| Innovus `**WARN:` / `**ERROR:` dropped | star-prefix variant |
| DC trailing `msg (OPT-007)` code not extracted | `hoistCode` trailing `(CODE)` / `[CODE]` |
| ICC2 `[PREF-231]` left in message | `hoistCode` leading `[CODE]` |
| `Path 1: VIOLATED` → 1 of 2 paths | `splitPaths` on `Path N` **and** bare `Startpoint:` |
| header `WNS (VIOLATED) -0.321` → 0 | metric `WNS` regex tolerates `(qualifier)` |
| `Path Type: max` not normalized | `normalizePathType` → `setup` / `hold` |
| no stable keys | `issueStableKey` / `timingPathStableKey` |

---

## 3. Tool coverage

| Canonical id | Tool | Adapter handles |
|---|---|---|
| `yosys` | Yosys | log |
| `openroad` | OpenROAD | log, qor_rpt, metrics, def |
| `opensta` | OpenSTA | timing_rpt |
| `dc` | Design Compiler (Synopsys) | log, timing_rpt |
| `genus` | Genus (Cadence) | log |
| `innovus` | Innovus (Cadence) | log, qor_rpt |
| `icc2` | IC Compiler II (Synopsys) | log, qor_rpt |
| `primetime` | PrimeTime (Synopsys) | log, timing_rpt |
| `tempus` | Tempus (Cadence) | log, timing_rpt |
| *(schema)* | SDC | sdc → handled by Ṛta, not an adapter (see [rta-integration.md](./rta-integration.md)) |

---

## 4. Metric normalization dictionary

Canonical key → per-tool extraction hints. Adapters implement these; the dictionary lives here so it stays tool-agnostic.

| Canonical metric | DC | Genus | OpenROAD | Innovus | ICC2 |
|---|---|---|---|---|---|
| `qor.area` (µm²) | `Design area` | `Design area` / `area (um²)` | `Total area` | `Total area` | `Total area` |
| `qor.cells` | `Total cell count` | `Number of cells` | `Number of cells` | `Total cell count` | `Total cell count` |
| `qor.nets` | `Net count` | `Number of nets` | `Number of nets` | `Number of nets` | `Net count` |
| `qor.wns` (ns) | `WNS =` / `WNS (VIOLATED)` | `wns` / `WNS` | `worst slack` | `wns` | `wns` |
| `qor.tns` | `TNS =` | `tns` | `tns` | `tns` | `tns` |
| `qor.nvp` | `NVP =` | `nvp` | `number of violating paths` | `nvp` | `nvp` |
| `physical.congestionPct` | - | - | `congestion` | `congestion` | `congestion` |
| `physical.utilizationPct` | - | - | `utilization` | `utilization` | `utilization` |
| `physical.drcViolations` | - | - | `DRC violations` | `DRC violations` | `DRC violations` |
| `physical.wireLength` | - | - | `wirelength` | `total wire length` | `total wire length` |
| `timing.holdWns` | - | - | `worst hold slack` | `Hold WNS` | `Hold WNS` |

**Format tolerance (adapter requirements, from the v0.7.0 audit):**

- `WNS` may appear as `WNS = -0.321`, `WNS (VIOLATED) -0.321`, or `WNS: -0.321` - all must extract. (v0.7.0 bug: `(VIOLATED)` form returned 0.)
- Genus messages `Error   [ELAB-405]  msg` (no colon) must parse. (v0.7.0 bug: zero entries extracted.)
- Innovus `**WARN:` and `**ERROR: (CODE)` must parse. (v0.7.0 bug: `**WARN:` dropped, `(CODE)` not extracted.)
- PrimeTime path headers `Path 1: VIOLATED  Setup` must split correctly. (v0.7.0 bug: paths merged.)

---

## 5. Log adapter output

A log adapter returns `issues` (and stats when the log contains a QoR summary). Issue normalization:

```ts
// Genus
"Error   [ELAB-405]  Design 'fifo' not found."
  → { severity: "error", code: "ELAB-405", category: "elaboration", toolCode: "ELAB-405" }

// Innovus
"**WARN: (IMPCK-512) : Unplaced cells exist"
  → { severity: "warning", toolCode: "IMPCK-512", category: "physical" }

// DC - trailing code
"Error: Can't read file. (OPT-007)"
  → { severity: "error", code: "OPT-007", category: "optimization" }
```

Category inference order: explicit code map → message keywords (timing/clock/netlist/physical) → `null`.

### Log Intelligence extras

Log adapters additionally annotate each issue with:

```ts
firstSeenRunId?: string
lastSeenRunId?: string
occurrences: number              // grouped by stableKey within the run
```

Cross-run clustering (new/fixed/persistent/increasing/decreasing) is computed by the analysis layer using `stableKey`, not inside the adapter.

---

## 6. Timing report adapter output

A timing adapter returns `paths`, `clockDomains`, and `metrics.timing`.

```ts
// PrimeTime / Tempus
"Path 1: VIOLATED  Setup"
  Startpoint / Endpoint / Path Group / Path Type / slack (VIOLATED|MET)

  → TimingPath { pathType: "setup", violated: slack < 0, stableKey: `${start}|${end}|${clock}` }
```

Derived fields:
- `wns` = min slack over paths (fallback when the header line is absent)
- `tns` = sum of negative slacks
- `nvp` = count of violated paths
- `clockDomains` grouped by `Path Group` / `clocked by`

Adapter requirements (from the v0.7.0 audit):
- Header stats with `(VIOLATED)`/`(MET)` qualifiers extract correctly.
- Path split handles `Path 1`, `Path 1: VIOLATED`, `Path 1: MET`.
- `Path Type: max` normalizes to `setup`, `min` → `hold`.
- Logic delay vs net delay split, when the report provides per-point data:
  - `logicDelay` = sum of cell `Incr` deltas
  - `netDelay` = sum of net `Incr` deltas
  - falls back to `undefined` if unavailable (never fakes it).

---

## 7. SDC handling

SDC is **not** parsed by an adapter. It is forwarded to the Ṛta integration, which returns constraint health. The `sdc` artifact only stores content + `sha256` for change detection. See [rta-integration.md](./rta-integration.md).

---

## 8. Adapter registration

```ts
// ingestion/adapterRegistry.ts
registerAdapter(openroadAdapter)
registerAdapter(genusAdapter)
// ...

function ingest(projectId, designId, blockId, stage, files: File[]): Promise<Run[]>
```

`ingest` walks each file:

1. Determine `ArtifactType` from extension + content (`detect`).
2. Pick the highest-confidence adapter (or explicit `tool` when known from run metadata).
3. `parse` → normalized structures.
4. Merge into a `Run` (or attach to the run the file belongs to).
5. Persist.

---

## 9. Testing

Run: `npm test` (Node built-in test runner, `node --test "tests/*.test.js"`, no new deps).

```text
tests/
├── adapters.test.js          # unit: contract, message formats, metrics, timing, sdc, registry, compat shapes
├── fixtures.test.js          # integration: every fixture parses + detects the expected tool/type
└── fixtures/
    ├── genus/genus_synth.log
    ├── design-compiler/dc_synth.log
    ├── primetime/pt_timing.rpt
    ├── innovus/innovus_place.log
    ├── icc2/icc2_place.log
    ├── tempus/tempus_signoff.log
    ├── openroad/openroad_place.log
    ├── opensta/opensta_timing.rpt
    └── yosys/yosys_synth.log
```

Test contract: `parse(goldenFile)` returns the normalized structures asserted in the
suite (issues/codes, metrics, paths/stableKeys, header vs derived stats). The v0.7.0
parser bugs listed in §2 and §6 are encoded as regression tests. Fixtures are
realistic sanitized/representative logs (no licensed tool output shipped; the tools
are not installed on the dev machine).

Two invariants hold across every fixture and unit case:
- never throws on malformed/empty/binary-ish input;
- metrics and delay splits stay `undefined` when the source does not provide them.
## 10. OpenLane / OpenROAD evidence (v0.12)

`metrics.csv` maps the real OpenLane columns: `antenna_violations` (or the
net/pin breakdown), `lvs_total_errors` (boolean clean + raw count),
`cvc_total_errors`, `klayout_violations`, `tritonRoute_violations` and the
short/metspc/offgrid/minhole/other families, the slowest/typical/fastest
internal/switching/leakage power columns (W converted to mW/uW), and
`total_runtime` (parsed into `durationSec`). `-1` means not reported and stays
`undefined`.

Per-step `.errors` and `.warnings` files are accepted as logs. SDC files expose
`create_clock -period` as clock domains (and `physical.clockPeriod`); no
constraint analysis is performed. OpenROAD `[LEVEL TOOL-CODE]` lines hoist the
tool code, and unknown messages fall back to the normalized message for
grouping.
