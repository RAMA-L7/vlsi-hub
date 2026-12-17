# Signoff Evidence - Tool Coverage Audit (v0.11)

> VLSI Hub consumes signoff evidence produced by EDA tools. This is the honest
> audit of what evidence the current adapters and run model can capture per
> tool - **SUPPORTED** (fixtures + tests exist), **PARTIAL** (patterns exist,
> incomplete coverage), **UNAVAILABLE** (no adapter/pattern; the readiness
> cockpit reports `NOT_AVAILABLE`, never 0).

## TIMING

| Tool | Evidence | Adapter | Status |
|---|---|---|---|
| PrimeTime | setup/hold WNS, TNS, NVP, violating paths, path groups, scenario banner | `src/adapters/timing.js` + `metrics.js` | **SUPPORTED** |
| Tempus | same formats as PrimeTime | `src/adapters/timing.js` + `metrics.js` | **SUPPORTED** |
| OpenSTA | report_timing format (Startpoint/Endpoint/slack) | `src/adapters/timing.js` | **SUPPORTED** (header stats PARTIAL) |
| Design Compiler | WNS/TNS/NVP in log summary lines | `src/adapters/metrics.js` | **PARTIAL** (per-path reports not parsed) |

Scenario preservation (v0.11): `Scenario :` banners in PT/Tempus QoR and timing
reports are normalized (`ss_0p72V_125C` → mode/voltage/temperature) and carried
on the run as `run.scenarios`. Multiple scenarios per run are preserved - never
collapsed. A run without scenario banners reports "no scenario information in
evidence".

## PHYSICAL

| Tool | Evidence | Adapter | Status |
|---|---|---|---|
| Innovus | utilization, congestion (RUDY), DRC violations, wirelength, skew, clock buffers, insertion delay | `src/adapters/metrics.js` (physical.* patterns) | **PARTIAL** (log/report summary lines; per-region congestion, signoff DRC reports not parsed) |
| ICC2 | same physical.* summary lines | `src/adapters/metrics.js` | **PARTIAL** (same limits) |
| OpenROAD | same physical.* summary lines | `src/adapters/metrics.js` | **PARTIAL** (same limits) |
| Calibre | LVS, signoff DRC reports | - | **UNAVAILABLE** |
| Pegasus | signoff DRC | - | **UNAVAILABLE** |
| Genus / DC | none (synthesis has no physical signoff evidence) | - | **UNAVAILABLE** |

`peakCongestion`, `densityPct`, `antennaViolations`, `unconnectedPins` have no
adapter patterns - the readiness cockpit therefore reports the antenna check as
`NOT_AVAILABLE` (required by default config) until an adapter exists.

## POWER

| Tool | Evidence | Adapter | Status |
|---|---|---|---|
| Innovus / DC | dynamic power, leakage power (report totals) | `src/adapters/metrics.js` (qor.dynamicPower/leakagePower) | **PARTIAL** (totals only, no per-instance) |
| Voltus / RedHawk | IR drop, EM | - | **UNAVAILABLE** |
| PrimeTime (PX) | per-scenario power | - | **UNAVAILABLE** (not parsed) |

`signoff.irDropMax` is part of the run model (`signoff.*` namespace) but has no
pattern yet - IR-drop evidence is `NOT_AVAILABLE` today and, being a required
check in the default config, keeps readiness honestly `INCOMPLETE` until an
adapter supplies it.

## CONSTRAINTS

| Tool | Evidence | Adapter | Status |
|---|---|---|---|
| Ṛta | SDC constraint intelligence (external application) | launch-only (`src/integrations/external-tools/rta.js`) | **EXTERNAL** - never imported programmatically; the cockpit shows `Constraints: EXTERNAL` and offers the launch link. No constraint evidence is fabricated. |

## What this means for readiness

With the default configuration (setup/hold required; DRC/antenna required;
IR-drop required) a typical run is honestly `INCOMPLETE` until antenna and
IR-drop evidence exist - the cockpit surfaces exactly which required checks
are missing and where their evidence would come from. Adding an adapter is the
path to filling a cell; nothing is silently upgraded.