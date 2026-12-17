// Demo Lab scenario catalog (src/demo/scenarios.js) - realistic EDA tool logs
// covering the outcomes engineers actually see. Each scenario is a full
// tool log (plus optional timing report) that the real adapters parse; the
// "expected" block is the engine's honest verdict for that evidence
// (tests/demo-scenarios.test.js verifies every one against the engines, so
// the catalog can never drift from behavior).
//
// Usage:
//   - "Live stream":   buildScenarioStream(scenario) -> deterministic realtime
//                      replay on the Live Run page
//   - "Add to workspace": ingestRun(...) with scenario.log (+ timingReport)
//   - "Log analyzer":  parseLogText(scenario.log, scenario.filename)
//   - "Timing viewer": parseTimingRpt(scenario.timingReport, "timing.rpt")

const T = {
  dc:       "design_compiler",
  genus:    "genus",
  primetime:"primetime",
  icc2:     "icc2",
  innovus:  "innovus",
};

// -- 1. Clean synthesis - the happy path ---------------------------------------
const dcSynthClean = {
  id: "dc-synth-clean",
  title: "Clean synthesis - everything green",
  tool: T.dc,
  stage: "synthesis",
  filename: "dc_clean.log",
  description:
    "A textbook-clean Design Compiler synthesis: WNS positive, zero violations, " +
    "zero errors. The fastest way to see a PASS gate verdict and a promotable baseline.",
  tags: ["happy path", "PASS", "baseline"],
  expected: { status: "completed", gate: "PASS", readiness: "INCOMPLETE", wns: 0.11 },
  targets: { "qor.wns": 0, "qor.tns": 0, "qor.nvp": 0, "qor.area": 20000 },
  tryThis: [
    "Live stream it, then Mark complete - watch the gate verdict flip to PASS and the workflow promote it.",
    "In Workspace, Set as baseline, then run a worse scenario to see live comparison block it.",
    "Open Signoff Cockpit: timing is green, but hold/DRC/IR evidence is missing - exactly what signoff asks for next.",
  ],
  log:
`Design Compiler Version R-2020.09-SP4
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Information: Reading verilog file aes_core.v
Information: Compiling module aes_subbytes (aes_subbytes.v:1)
Information: Compiling module aes_mixcolumns (aes_mixcolumns.v:1)
Information: Compiling module aes_core (aes_core.v:1)
Warning (OPT-110): High fanout on net 'rst_n' (fanout=512).
Information: Optimizing timing paths...
Information: Total cell count: 45,231
Information: Design area: 12450 um^2
Information: Net count: 48920
Information: WNS = 0.11 ns
Information: TNS = 0.00 ns
Information: NVP = 0
Information: Elapsed time: 00:12:43
Information: Design Compiler finished normally.
`,
};

// -- 2. Synthesis with timing violations ---------------------------------------
const dcSynthTimingFail = {
  id: "dc-synth-timing-fail",
  title: "Synthesis - timing fails hard",
  tool: T.dc,
  stage: "synthesis",
  filename: "dc_timing_fail.log",
  description:
    "Realistic DC log with an elaboration error, hold violations, an undriven net " +
    "and a badly negative setup slack. The gate must FAIL and signoff must block.",
  tags: ["timing", "FAIL", "hold", "elaboration"],
  expected: { status: "completed", gate: "FAIL", readiness: "NOT_READY", wns: -1.23 },
  targets: { "qor.wns": 0, "qor.tns": -2, "qor.nvp": 4, "qor.area": 20000 },
  tryThis: [
    "Watch the GatePanel: WNS -1.23 ns vs target 0 -> blocking FAIL.",
    "Try promoting it in Workspace - the workflow demands an override + reason.",
    "Compare it with dc-synth-clean in Run Comparison: every metric regresses.",
  ],
  log:
`Design Compiler Version R-2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Error (ELAB-302): Cannot find design 'AES_SBOX' referenced in 'AES_CORE'. [aes_core.v:45]
Warning (OPT-110): High fanout on net 'key_schedule[7]' (fanout=342).
Warning (OPT-110): High fanout on net 'round_counter[3]' (fanout=198).
Warning (OPT-110): High fanout on net 'rst_n' (fanout=512).
Error (TIM-104): Hold violation -0.234ns path FF_A/Q to FF_B/D.
Warning: Unable to resolve reference 'glitch_filter' in library 'STDCELL'.
Information: Compiling module aes_mixcolumns (aes_mixcolumns.v:1)
Information: Compiling module aes_subbytes (aes_subbytes.v:1)
Error (UID-95): Undriven net 'output_valid' in module 'AES_CORE'.
Warning (OPT-001): Setup timing not met: clk_core -> data_out. Slack = -1.23ns
Information: Total cell count: 45,231
Information: Design area: 12450 um^2
Information: Net count: 48920
Information: WNS = -1.23 ns
Information: TNS = -8.45 ns
Information: NVP = 6
Information: Elapsed time: 00:14:02
Information: Design Compiler finished normally.
`,
};

// -- 3. RTL elaboration aborts -------------------------------------------------
const genusElabFail = {
  id: "genus-elab-fail",
  title: "Genus RTL - elaboration aborts",
  tool: T.genus,
  stage: "rtl",
  filename: "genus_elab_fail.log",
  description:
    "Cadence Genus kills the run during RTL elaboration: a missing module reference. " +
    "Execution FAILED - no gate verdict is ever fabricated from incomplete evidence.",
  tags: ["rtl", "failed run", "elaboration"],
  expected: { status: "failed", gate: "NOT_EVALUATED", readiness: "INCOMPLETE" },
  targets: {},
  tryThis: [
    "Watch the live session stop with ERROR events instead of a verdict.",
    "Open Log Analyzer - the error line is pinned with a fix hint.",
    "The run is failed, so Workspace never offers baseline promotion.",
  ],
  log:
`Genus Synthesis Version 21.14-s060_1
Copyright (c) 2001-2021 Cadence Design Systems, Inc.
design: AES_CORE
Reading verilog file aes_core.v
Reading verilog file aes_sbox.v
Error [ELAB-302]: Cannot find design 'AES_SBOX' referenced in 'AES_CORE'. [aes_core.v:45]
**ERROR: elaboration aborted
**ERROR: (GEN-ELAB-01): RTL elaboration failed. Fix the errors above and rerun.
`,
};

// -- 4. STA regression vs baseline ---------------------------------------------
const ptStaRegression = {
  id: "pt-sta-regression",
  title: "PrimeTime STA - WNS regresses",
  tool: T.primetime,
  stage: "sta",
  filename: "pt_sta_regression.log",
  description:
    "Post-synthesis STA: WNS -0.31 ns against a -0.05 baseline. The gate must fail on " +
    "regression, and the correlation engine must link it to the baseline evidence.",
  tags: ["sta", "regression", "FAIL", "correlation"],
  expected: { status: "completed", gate: "FAIL", readiness: "NOT_READY", wns: -0.31 },
  targets: { "qor.wns": -0.1, "qor.tns": -2, "qor.nvp": 5 },
  baselineRules: [{ metric: "qor.wns", allowedRegression: 0.05, blocking: true }],
  tryThis: [
    "Compare with dc-synth-clean (or promote it as STA baseline first) - regression FAIL with correlation evidence.",
    "Timing Viewer shows the violated paths and per-clock-domain WNS.",
    "Override the blocked promotion in Workspace with a reason - see it in the audit trail.",
  ],
  log:
`PrimeTime 2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Information: Reading design aes_core_gate.v
Information: Reading constraints aes_core.sdc
Information: STA: 4 scenarios, worst corner slow_max
Information: Worst setup slack: -0.31 ns
Information: Worst hold slack: 0.14 ns
Information: WNS (VIOLATED) -0.31
Information: TNS (VIOLATED) -1.87
Information: NVP (VIOLATED) 5
Information: Elapsed time: 00:08:11
Information: PrimeTime finished.
`,
  timingReport:
`PrimeTime 2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Scenario: func_slow_max
WNS (VIOLATED) -0.31
TNS (VIOLATED) -1.87
NVP (VIOLATED) 5

  Path 0: VIOLATED  Setup
  Startpoint: FF_AES_ROUND/Q
  Endpoint: FF_AES_SBOX_IN/D
  Path Group: clk_core
  Path Type: max

    Point                           Incr    Path
  --------------------------------------------------------------------------
  clock clk_core (rise edge)        0.000   0.000
  clock network delay               0.100   0.100
  FF_AES_ROUND/CLK (DFFR_1)         0.000   0.100
  FF_AES_ROUND/Q (DFFR_1)           0.150   0.250
  net (net_fanout_1)                0.100   0.350
  U_ADD/Z (AOI22_1)                 0.220   0.570
  net (net_fanout_2)                0.080   0.650
  U_SBOX/Z (XOR2_1)                 0.240   0.890
  net (net_fanout_3)                0.070   0.960
  FF_AES_SBOX_IN/D (DFFR_1)         0.190   1.150
  data arrival time                 1.150   1.150

   0.000   1.000  clock clk_core (rise edge)
   1.100   2.100  clock network delay
  -1.100   1.000  clock uncertainty
   0.000   1.000  FF_AES_SBOX_IN/CLK (DFFR_1)
   0.100   1.100  library setup time
   0.900   2.000  data required time
  --------------------------------------------------------------------------
   0.900   2.000  data required time
  -1.150   0.850  data arrival time
  --------------------------------------------------------------------------
  -0.150  -0.150  slack (VIOLATED)

  Path 1: VIOLATED  Setup
  Startpoint: FF_KEY_SCH/Q
  Endpoint: FF_ROUND_CTR/D
  Path Group: clk_core
  Path Type: max

    Point                           Incr    Path
  --------------------------------------------------------------------------
  clock clk_core (rise edge)        0.000   0.000
  clock network delay               0.100   0.100
  FF_KEY_SCH/CLK (DFFR_1)           0.000   0.100
  FF_KEY_SCH/Q (DFFR_1)             0.150   0.250
  net (net_fanout_1)                0.100   0.350
  U_MIX/Z (NAND2_1)                 0.200   0.550
  net (net_fanout_2)                0.080   0.630
  U_XOR/Z (XOR2_1)                  0.240   0.870
  net (net_fanout_3)                0.070   0.940
  FF_ROUND_CTR/D (DFFR_1)           0.190   1.130
  data arrival time                 1.130   1.130

   0.000   1.000  clock clk_core (rise edge)
   1.100   2.100  clock network delay
  -1.100   1.000  clock uncertainty
   0.000   1.000  FF_ROUND_CTR/CLK (DFFR_1)
   0.100   1.100  library setup time
   0.900   2.000  data required time
  --------------------------------------------------------------------------
   0.900   2.000  data required time
  -1.130   0.870  data arrival time
  --------------------------------------------------------------------------
  -0.130  -0.130  slack (VIOLATED)

  Path 2: VIOLATED  Setup
  Startpoint: FF_PCIE_BUF/Q
  Endpoint: FF_BRIDGE/D
  Path Group: clk_pcie
  Path Type: max

    Point                           Incr    Path
  --------------------------------------------------------------------------
  clock clk_pcie (rise edge)        0.000   0.000
  clock network delay               0.100   0.100
  FF_PCIE_BUF/CLK (DFFR_1)         0.000   0.100
  FF_PCIE_BUF/Q (DFFR_1)           0.150   0.250
  net (net_fanout_1)                0.100   0.350
  U_BRIDGE/Z (AOI21_1)              0.260   0.610
  net (net_fanout_2)                0.080   0.690
  U_XOR/Z (XOR2_1)                  0.240   0.930
  net (net_fanout_3)                0.070   1.000
  FF_BRIDGE/D (DFFR_1)              0.190   1.190
  data arrival time                 1.190   1.190

   0.000   1.000  clock clk_pcie (rise edge)
   1.100   2.100  clock network delay
  -1.100   1.000  clock uncertainty
   0.000   1.000  FF_BRIDGE/CLK (DFFR_1)
   0.100   1.100  library setup time
   0.900   2.000  data required time
  --------------------------------------------------------------------------
   0.900   2.000  data required time
  -1.190   0.810  data arrival time
  --------------------------------------------------------------------------
  -0.190  -0.190  slack (VIOLATED)
`,
};

// -- 5. Placement congestion + DRC ---------------------------------------------
const innovusCongestion = {
  id: "innovus-congestion",
  title: "Innovus placement - congestion + DRC",
  tool: T.innovus,
  stage: "placement",
  filename: "innovus_congestion.log",
  description:
    "A packed placement: 89% utilization, 41% congestion, 37 DRC violations. " +
    "Physical evidence drives both the gate verdict and signoff readiness.",
  tags: ["placement", "congestion", "drc", "physical"],
  expected: { status: "completed", gate: "FAIL", readiness: "NOT_READY", wns: -0.6 },
  targets: { "qor.wns": 0, "qor.nvp": 0, "physical.drcViolations": 0, "physical.congestionPct": 35 },
  tryThis: [
    "GatePanel flags DRC 37 vs target 0 as a blocking failure.",
    "Signoff Cockpit: PHYSICAL domain FAIL on DRC - the top blocker.",
    "QoR Trends: utilization/congestion lines move with every run you add.",
  ],
  log:
`Innovus 21.14-s070_1
Copyright (c) 2021 Cadence Design Systems, Inc.
design: AES_CORE
**INFO: Reading netlist aes_core_gate.v
**INFO: Starting placement (mp) at 10:12:05
**INFO: Net 'clk' has 3 loads
**WARN: (OPT-110): High fanout on net 'key_schedule[7]' (fanout=356)
**WARN: (IMPCK-512): 421 cells are not placed
**INFO: Total cell count: 46,900
**INFO: Design area: 129500 um^2
**INFO: Core utilization: 89.4%
**INFO: Congestion: 41.2%
**INFO: DRC violations: 37
**INFO: WNS = -0.60 ns
**INFO: NVP = 12
**INFO: Total wire length: 1,890,400 um
**INFO: Elapsed time: 00:21:18
**INFO: Placement complete.
`,
};

// -- 6. Clean routing - DRC clean ----------------------------------------------
const icc2DrcClean = {
  id: "icc2-drc-clean",
  title: "ICC2 routing - DRC clean, signoff evidence",
  tool: T.icc2,
  stage: "routing",
  filename: "icc2_drc_clean.log",
  description:
    "A routed design with zero DRC violations, met setup AND hold. The fullest " +
    "evidence set a single log can carry - signoff still asks for antenna + IR drop.",
  tags: ["routing", "drc clean", "PASS", "hold"],
  expected: { status: "completed", gate: "PASS", readiness: "INCOMPLETE", wns: 0.02 },
  targets: { "qor.wns": 0, "qor.tns": 0, "qor.nvp": 0, "physical.drcViolations": 0 },
  tryThis: [
    "GatePanel: PASS on every target including DRC = 0.",
    "Signoff Cockpit: timing + physical PASS, only antenna/IR evidence missing - a real signoff hand-off.",
    "Baseline it, then ingest innovus-congestion and watch the gate block the regression.",
  ],
  log:
`IC Compiler II Version 2021.12-SP3
Copyright (c) 1998-2021 Synopsys, Inc.
design: AES_CORE
Information: Reading netlist aes_core_final.v
Information: Running global route (route_global) ...
Information: Running detailed route (route_detail) ...
Information: DRC violations: 0
Information: Core utilization: 71.0%
Information: Congestion: 12.4%
Information: WNS = 0.02 ns
Information: TNS = 0.00 ns
Information: NVP = 0
Information: Worst hold slack: 0.08 ns
Information: Elapsed time: 00:32:05
Information: IC Compiler II finished.
`,
};

// -- 7. STA missing a required scenario ----------------------------------------
const ptMissingScenario = {
  id: "pt-missing-scenario",
  title: "STA - a required scenario is missing",
  tool: T.primetime,
  stage: "sta",
  filename: "pt_missing_scenario.log",
  description:
    "Timing numbers are clean (WNS +0.04) but only one of three required scenarios was " +
    "reported. Signoff cannot confirm coverage - the honest verdict is INCOMPLETE, " +
    "not PASS.",
  tags: ["sta", "scenario coverage", "INCOMPLETE"],
  expected: { status: "completed", gate: "PASS", readiness: "INCOMPLETE", wns: 0.04 },
  targets: { "qor.wns": -0.1, "qor.tns": -2, "qor.nvp": 5 },
  signoffConfig: {
    timing: { requiredScenarios: ["func_slow_max", "func_typ_max", "func_fast_min"] },
  },
  tryThis: [
    "GatePanel passes on numbers - the completeness story is in Signoff Cockpit.",
    "Scenario coverage shows func_slow_max reported, two missing.",
    "Add the missing scenarios to your STA flow and watch INCOMPLETE clear.",
  ],
  log:
`PrimeTime 2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Information: Reading design aes_core_gate.v
Information: Reading constraints aes_core.sdc
Information: STA: 1 scenario reported of 3 required
Information: Worst setup slack: 0.04 ns
Information: Worst hold slack: 0.09 ns
Information: WNS 0.04
Information: TNS 0.00
Information: NVP 0
Information: Elapsed time: 00:07:54
Information: PrimeTime finished.
`,
  timingReport:
`PrimeTime 2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Scenario: func_slow_max
WNS 0.04
TNS 0.00
NVP 0

  Path 0: VIOLATED  Setup
  Startpoint: FF_AES_ROUND/Q
  Endpoint: FF_AES_SBOX_IN/D
  Path Group: clk_core
  Path Type: max

    Point                           Incr    Path
  --------------------------------------------------------------------------
  clock clk_core (rise edge)        0.000   0.000
  clock network delay               0.100   0.100
  FF_AES_ROUND/CLK (DFFR_1)         0.000   0.100
  FF_AES_ROUND/Q (DFFR_1)           0.150   0.250
  net (net_fanout_1)                0.100   0.350
  U_ADD/Z (AOI22_1)                 0.220   0.570
  net (net_fanout_2)                0.080   0.650
  U_SBOX/Z (XOR2_1)                 0.240   0.890
  net (net_fanout_3)                0.070   0.960
  FF_AES_SBOX_IN/D (DFFR_1)         0.190   1.150
  data arrival time                 1.150   1.150

   0.000   1.000  clock clk_core (rise edge)
   1.100   2.100  clock network delay
  -1.100   1.000  clock uncertainty
   0.000   1.000  FF_AES_SBOX_IN/CLK (DFFR_1)
   0.100   1.100  library setup time
   0.900   2.000  data required time
  --------------------------------------------------------------------------
   0.900   2.000  data required time
  -1.150   0.850  data arrival time
  --------------------------------------------------------------------------
   0.040   0.040  slack (MET)
`,
};

// -- 8. Power limit violated ---------------------------------------------------
const ptPowerViolation = {
  id: "pt-power-violation",
  title: "PrimeTime power - limit exceeded",
  tool: T.primetime,
  stage: "sta",
  filename: "pt_power_violation.log",
  description:
    "Power-aware STA: 89.5 mW dynamic against a 70 mW target. The gate fails on " +
    "the power target while signoff still flags IR-drop evidence as missing.",
  tags: ["power", "FAIL", "limit"],
  expected: { status: "completed", gate: "FAIL", readiness: "INCOMPLETE", wns: 0.04 },
  targets: { "qor.wns": 0, "qor.dynamicPower": 70, "qor.leakagePower": 100 },
  tryThis: [
    "GatePanel: dynamic power 89.5 mW > 70 mW target -> FAIL.",
    "Signoff Cockpit POWER domain: the limit is visible; IR drop stays missing evidence.",
    "QoR Trends adds a power line for the block+stage.",
  ],
  log:
`PrimeTime 2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Information: Reading design aes_core_gate.v
Information: Reading constraints aes_core.sdc
Information: Power analysis: func_typ_max
Information: Total cell dynamic power = 89.5 mW
Information: Total leakage power = 12.3 uW
Information: IR drop (VDD) = 0.084 V
Information: WNS = 0.04 ns
Information: TNS = 0.00 ns
Information: NVP = 0
Information: Elapsed time: 00:09:47
Information: PrimeTime finished.
`,
};

// -- 9. Optimization improves WNS ----------------------------------------------
const dcSynthImprovement = {
  id: "dc-synth-improvement",
  title: "Synthesis retry - WNS improves",
  tool: T.dc,
  stage: "synthesis",
  filename: "dc_improvement.log",
  description:
    "The follow-up run to the timing-fail scenario: a constrained retry that pulls " +
    "WNS from -1.23 ns to -0.05 ns. The product's job is to make that delta visible.",
  tags: ["synthesis", "improvement", "PASS", "comparison"],
  expected: { status: "completed", gate: "PASS", readiness: "NOT_READY", wns: -0.05 },
  targets: { "qor.wns": -0.1, "qor.tns": -2, "qor.nvp": 4, "qor.area": 20000 },
  tryThis: [
    "Add it after dc-synth-timing-fail, then Run Comparison: every metric improved, deltas green.",
    "Correlation ties the improvement to the same block+stage evidence.",
    "Promote it to baseline and the workflow accepts it without override.",
  ],
  log:
`Design Compiler Version R-2020.09
Copyright (c) 1988-2020 Synopsys, Inc.
design: AES_CORE
Information: Compiling module aes_core (aes_core.v:1)
Information: Optimizing critical paths...
Warning (OPT-001): Setup timing not met: clk_core -> data_out. Slack = -0.05ns
Information: Total cell count: 46,120
Information: Design area: 12640 um^2
Information: Net count: 49,302
Information: WNS = -0.05 ns
Information: TNS = -0.21 ns
Information: NVP = 1
Information: Elapsed time: 00:15:31
Information: Design Compiler finished normally.
`,
};

// -- 10. Tool crashes mid-run --------------------------------------------------
const innovusAbort = {
  id: "innovus-tool-abort",
  title: "Innovus - tool crashes mid-run",
  tool: T.innovus,
  stage: "placement",
  filename: "innovus_abort.log",
  description:
    "The tool segfaults during detailed placement. The run is FAILED - the partial " +
    "metrics observed so far still gate honestly (FAIL), but a failed run can never " +
    "be promoted and nothing is fabricated.",
  tags: ["placement", "failed run", "crash", "watch"],
  expected: { status: "failed", gate: "FAIL", readiness: "NOT_READY", wns: -0.15 },
  targets: { "qor.wns": 0, "qor.nvp": 0, "physical.drcViolations": 0 },
  tryThis: [
    "Live stream it: watch partial metrics land, then the ERROR events and FAILED status.",
    "Workspace shows FAILED - promotion is impossible, no override path.",
    "Log Analyzer pins the segfault line with the tool's own code (IMPCK-720).",
  ],
  log:
`Innovus 21.14-s070_1
Copyright (c) 2021 Cadence Design Systems, Inc.
design: AES_CORE
**INFO: Reading netlist aes_core_gate.v
**INFO: Starting placement (mp) at 10:12:05
**WARN: (OPT-110): High fanout on net 'key_schedule[7]' (fanout=356)
**INFO: Total cell count: 46,900
**INFO: Core utilization: 71.5%
**INFO: WNS = -0.15 ns
**ERROR: (IMPCK-720): Segmentation fault (core dumped) during detailed placement
**ERROR: Innovus terminated abnormally.
`,
};

export const SCENARIOS = [
  dcSynthClean,
  dcSynthTimingFail,
  genusElabFail,
  ptStaRegression,
  innovusCongestion,
  icc2DrcClean,
  ptMissingScenario,
  ptPowerViolation,
  dcSynthImprovement,
  innovusAbort,
];

export const SCENARIO_MAP = Object.fromEntries(SCENARIOS.map((s) => [s.id, s]));

export function scenarioById(id) {
  return SCENARIO_MAP[id] || null;
}