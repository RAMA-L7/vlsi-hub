import { useCallback, useRef, useState } from "react";
import {
  Upload, AlertCircle, AlertTriangle, CheckCircle, Info, ChevronDown,
  ChevronUp, ShieldCheck, FileCode, Plus, Trash2, Download, Zap,
} from "lucide-react";
import { parseSDC } from "../integrations/rta/deprecated/parseSDC.js";
import {
  C, Card, CopyBtn, PageHeader, ST, SDCSev, Inp, Chk, Sel, FField, ColSec, InfoBox,
} from "../components/ui.jsx";

function SDCCheckerPage() {
  const [sdcText, setSdcText] = useState("");
  const [filename, setFilename] = useState("");
  const [result, setResult] = useState(null);
  const [expanded, setExpanded] = useState({});
  const [drag, setDrag] = useState(false);
  const fileRef = useRef();

  const analyze = useCallback((text, name) => {
    setSdcText(text);
    setFilename(name);
    setResult(parseSDC(text));
    setExpanded({});
  }, []);

  const handleFile = useCallback((file) => {
    const r = new FileReader();
    r.onload = (e) => analyze(e.target.result, file.name);
    r.readAsText(file);
  }, [analyze]);

  const toggle = (id) => setExpanded((e) => ({ ...e, [id]: !e[id] }));
  const errors = result?.issues.filter((i) => i.sev === "error") || [];
  const warnings = result?.issues.filter((i) => i.sev === "warning") || [];

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
        onClick={() => fileRef.current.click()}
        style={{
          border: `2px dashed ${drag ? "#378ADD" : "var(--border-strong)"}`,
          borderRadius: 12, padding: "22px 20px", textAlign: "center", cursor: "pointer",
          background: drag ? "var(--accent-primary-bg)" : "var(--bg-subtle)",
          transition: "all 0.2s", marginBottom: 16,
        }}
      >
        <Upload size={22} color={drag ? "#378ADD" : "var(--text-faint)"} style={{ margin: "0 auto 8px", display: "block" }} />
        <div style={{ fontSize: 13, fontWeight: 600, color: drag ? "#378ADD" : "var(--text-secondary)" }}>
          {filename || "Drop your .sdc file here or click to browse"}
        </div>
        <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 4 }}>.sdc .tcl .txt</div>
        <input
          ref={fileRef}
          type="file"
          accept=".sdc,.tcl,.txt"
          style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files[0]; if (f) handleFile(f); e.target.value = ""; }}
        />
      </div>

      {!result && (
        <Card style={{ marginBottom: 16, padding: "12px 16px" }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", marginBottom: 8 }}>Or paste SDC text directly</div>
          <textarea
            value={sdcText}
            onChange={(e) => setSdcText(e.target.value)}
            placeholder={"set sdc_version 2.2\nset_units -time ns -capacitance pF\ncreate_clock -name clk_core -period 5.0 [get_ports clk]\n..."}
            style={{
              width: "100%", height: 130, padding: "8px 12px", border: "1px solid var(--border-color)",
              borderRadius: 8, fontSize: 11, fontFamily: "monospace", color: "var(--text-secondary)",
              resize: "vertical", outline: "none", background: "var(--bg-input)", boxSizing: "border-box",
            }}
          />
          <button
            onClick={() => { if (sdcText.trim()) analyze(sdcText, "pasted.sdc"); }}
            disabled={!sdcText.trim()}
            style={{
              marginTop: 8, padding: "7px 16px",
              background: sdcText.trim() ? "var(--btn-primary-bg)" : "var(--border-color)",
              border: "none", borderRadius: 8,
              color: sdcText.trim() ? "var(--btn-primary-fg)" : "var(--text-faint)",
              fontSize: 12, fontWeight: 600, cursor: sdcText.trim() ? "pointer" : "default",
            }}
          >
            Analyze SDC
          </button>
        </Card>
      )}

      {result && (
        <>
          <div className="vlsi-grid-4" style={{ gap: 10, marginBottom: 14 }}>
            {[
              { label: "Errors", val: errors.length, color: errors.length > 0 ? C.error.mid : "#9ca3af", bg: errors.length > 0 ? C.error.bg : "var(--bg-subtle)" },
              { label: "Warnings", val: warnings.length, color: warnings.length > 0 ? C.warning.mid : "#9ca3af", bg: warnings.length > 0 ? C.warning.bg : "var(--bg-subtle)" },
              { label: "Info", val: result.info.length, color: C.info.mid, bg: C.info.bg },
              { label: "Clocks", val: result.stats.clocks, color: "#7F77DD", bg: "#F5F3FF" },
            ].map((s) => (
              <Card key={s.label} style={{ textAlign: "center", padding: "11px", background: s.bg, borderColor: s.color + "44" }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: s.color, lineHeight: 1 }}>{s.val}</div>
                <div style={{ fontSize: 10, color: "#6b7280", marginTop: 4, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5 }}>{s.label}</div>
              </Card>
            ))}
          </div>

          <div style={{
            display: "flex", alignItems: "center", gap: 10, padding: "10px 16px", borderRadius: 10, marginBottom: 14,
            background: errors.length === 0 && warnings.length === 0 ? C.note.bg : errors.length > 0 ? C.error.bg : C.warning.bg,
            border: `1px solid ${errors.length === 0 && warnings.length === 0 ? C.note.border : errors.length > 0 ? C.error.border : C.warning.border}`,
          }}>
            {errors.length === 0 && warnings.length === 0 ? (
              <><CheckCircle size={15} color={C.note.mid} /><span style={{ fontSize: 13, fontWeight: 600, color: C.note.fg }}>SDC looks clean - no errors or warnings.</span></>
            ) : errors.length > 0 ? (
              <><AlertCircle size={15} color={C.error.mid} /><span style={{ fontSize: 13, fontWeight: 600, color: C.error.fg }}>{errors.length} error{errors.length !== 1 ? "s" : ""} found.</span></>
            ) : (
              <><AlertTriangle size={15} color={C.warning.mid} /><span style={{ fontSize: 13, fontWeight: 600, color: C.warning.fg }}>{warnings.length} warning{warnings.length !== 1 ? "s" : ""} to review.</span></>
            )}
          </div>

          {result.issues.length > 0 && (
            <Card style={{ padding: 0, overflow: "hidden", marginBottom: 12 }}>
              <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border-subtle)", fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                Issues - {result.issues.length} in <span style={{ fontFamily: "monospace", color: "var(--text-muted)" }}>{filename}</span>
              </div>
              {result.issues.map((issue, i) => (
                <div key={i} style={{ borderBottom: "1px solid var(--border-row)", background: expanded[i] ? "var(--bg-hover)" : "var(--bg-card)" }}>
                  <div onClick={() => toggle(i)} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 16px", cursor: "pointer" }}>
                    <SDCSev sev={issue.sev} label={issue.sev === "error" ? "Error" : "Warning"} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ fontFamily: "monospace", fontSize: 11, fontWeight: 700, background: "var(--bg-code)", color: "var(--text-secondary)", padding: "1px 6px", borderRadius: 4, marginRight: 6 }}>{issue.code}</span>
                      <span style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>{issue.msg}</span>
                    </div>
                    {expanded[i] ? <ChevronUp size={13} color="var(--text-faint)" /> : <ChevronDown size={13} color="var(--text-faint)" />}
                  </div>
                </div>
              ))}
            </Card>
          )}

          {result.info.length > 0 && (
            <Card style={{ padding: 0, overflow: "hidden", marginBottom: 12 }}>
              <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border-subtle)", fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                Best practices - {result.info.length}
              </div>
              {result.info.map((item, i) => (
                <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "9px 16px", borderBottom: "1px solid var(--border-row)" }}>
                  <Info size={13} color={C.info.mid} style={{ marginTop: 2, flexShrink: 0 }} />
                  <div>
                    <span style={{ fontFamily: "monospace", fontSize: 11, fontWeight: 700, background: C.info.bg, color: C.info.fg, padding: "1px 6px", borderRadius: 4, marginRight: 6 }}>{item.code}</span>
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{item.msg}</span>
                  </div>
                </div>
              ))}
            </Card>
          )}

          <Card style={{ padding: "12px 18px", marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>Contents</div>
              {[
                ["Clocks", result.stats.clocks], ["Gen clocks", result.stats.genClocks], ["Virtual clks", result.stats.virtualClocks],
                ["Input delays", result.stats.inputDelay], ["Output delays", result.stats.outputDelay],
                ["False paths", result.stats.falsePaths], ["Multicycle", result.stats.mcPaths],
                ["Clk groups", result.stats.clkGroups], ["Uncertainty", result.stats.clkUncertainty],
                ["Clk transition", result.stats.clkTransition], ["Max trans", result.stats.maxTrans],
                ["Case analysis", result.stats.caseAnalysis], ["Disable arcs", result.stats.disableTiming],
                ["Derate", result.stats.timingDerate], ["Group path", result.stats.groupPath], ["Propagated", result.stats.propagated],
              ].map(([k, v]) => (
                <div key={k} style={{ fontSize: 11 }}>
                  <span style={{ color: "var(--text-faint)", marginRight: 4 }}>{k}</span>
                  <span style={{ fontFamily: "monospace", fontWeight: 700, color: v > 0 ? "var(--text-secondary)" : "var(--text-faint)" }}>{v}</span>
                </div>
              ))}
            </div>
          </Card>
          <button
            onClick={() => { setResult(null); setSdcText(""); setFilename(""); }}
            style={{
              padding: "7px 14px", background: "var(--btn-secondary-bg)",
              border: "1px solid var(--btn-secondary-border)", borderRadius: 8,
              fontSize: 12, fontWeight: 600, color: "var(--btn-secondary-fg)", cursor: "pointer",
            }}
          >
            Check another file
          </button>
        </>
      )}
    </div>
  );
}

const BLANK_CLK = () => ({
  id: Date.now() + Math.random(), name: "", port: "", period: "", uncertainty: "0.15", clkType: "primary",
  masterClock: "", divideBy: "2", multiplyBy: "", dutyCycle: "", edgeShift: "",
  invert: false, preinvert: false, addFlag: false, combinational: false,
});

function SDCGeneratorPage() {
  const [design, setDesign] = useState("MY_DESIGN");
  const [sdcVer, setSdcVer] = useState("2.2");
  const [addUnits, setAddUnits] = useState(true);
  const [timeUnit, setTimeUnit] = useState("ns");
  const [capUnit, setCapUnit] = useState("pF");
  const [resUnit, setResUnit] = useState("kOhm");

  const [clocks, setClocks] = useState([{
    id: 1, name: "clk_core", port: "clk", period: "5.0", uncertainty: "0.15", clkType: "primary",
    masterClock: "", divideBy: "2", multiplyBy: "", dutyCycle: "", edgeShift: "",
    invert: false, preinvert: false, addFlag: false, combinational: false,
  }]);
  const [addClkJitter, setAddClkJitter] = useState(false);
  const [clkJitterVal, setClkJitterVal] = useState("0.05");
  const [addClkTrans, setAddClkTrans] = useState(false);
  const [clkTransVal, setClkTransVal] = useState("0.1");
  const [addClkGating, setAddClkGating] = useState(false);
  const [clkGateSetup, setClkGateSetup] = useState("0.5");
  const [clkGateHold, setClkGateHold] = useState("0.2");
  const [addLatency, setAddLatency] = useState(false);
  const [latencyVal, setLatencyVal] = useState("0.5");
  const [addPropagated, setAddPropagated] = useState(false);

  const [inDelayMax, setInDelayMax] = useState("1.2");
  const [inDelayMin, setInDelayMin] = useState("0.4");
  const [outDelayMax, setOutDelayMax] = useState("1.5");
  const [outDelayMin, setOutDelayMin] = useState("0.5");
  const [addDriveCell, setAddDriveCell] = useState(true);
  const [driveCellName, setDriveCellName] = useState("BUF_X4");
  const [addInpTrans, setAddInpTrans] = useState(false);
  const [inpTransVal, setInpTransVal] = useState("0.1");
  const [addLoad, setAddLoad] = useState(true);
  const [loadVal, setLoadVal] = useState("0.05");

  const [maxFanout, setMaxFanout] = useState("20");
  const [maxTrans, setMaxTrans] = useState("0.2");
  const [maxCap, setMaxCap] = useState("0.1");
  const [minCap, setMinCap] = useState("");
  const [maxArea, setMaxArea] = useState("");

  const [addOperCond, setAddOperCond] = useState(false);
  const [operCondName, setOperCondName] = useState("WORST");
  const [addDerate, setAddDerate] = useState(false);
  const [derateCellL, setDerateCellL] = useState("0.92");
  const [derateNetL, setDerateNetL] = useState("1.0");
  const [derateCellE, setDerateCellE] = useState("1.08");
  const [derateNetE, setDerateNetE] = useState("1.0");

  const [addIdealRst, setAddIdealRst] = useState(true);
  const [rstPort, setRstPort] = useState("rst_n");
  const [addScan, setAddScan] = useState(false);
  const [scanPort, setScanPort] = useState("scan_en");
  const [addMinPulse, setAddMinPulse] = useState(false);
  const [minPulseVal, setMinPulseVal] = useState("0.5");
  const [caseEntries, setCaseEntries] = useState([{ target: "scan_en", value: "0", objType: "port" }]);

  const [disableArcs, setDisableArcs] = useState([{ cell: "", fromPin: "", toPin: "" }]);
  const [addGroupPath, setAddGroupPath] = useState(false);
  const [pathGroups, setPathGroups] = useState([{ name: "reg2reg", from: "", to: "", weight: "1" }]);
  const [addWireLoad, setAddWireLoad] = useState(false);
  const [wireLoadMode, setWireLoadMode] = useState("top");
  const [wireLoadModel, setWireLoadModel] = useState("");

  const [falsePaths, setFalsePaths] = useState([{ from: "", to: "" }]);
  const [mcPaths, setMcPaths] = useState([{ from: "", to: "", cycles: "2" }]);
  const [halfPaths, setHalfPaths] = useState([{ clock: "", direction: "rise_to_fall" }]);
  const [showHalf, setShowHalf] = useState(false);

  const [addPower, setAddPower] = useState(false);
  const [maxDynPow, setMaxDynPow] = useState("100");
  const [maxLeakPow, setMaxLeakPow] = useState("10");
  const [dontUse, setDontUse] = useState([{ cell: "" }]);

  const [showClk, setShowClk] = useState(true);
  const [showIO, setShowIO] = useState(true);
  const [showRules, setShowRules] = useState(true);
  const [showOper, setShowOper] = useState(false);
  const [showDerate, setShowDerate] = useState(false);
  const [showIdeal, setShowIdeal] = useState(false);
  const [showDisable, setShowDisable] = useState(false);
  const [showGrpPath, setShowGrpPath] = useState(false);
  const [showWire, setShowWire] = useState(false);
  const [showExcept, setShowExcept] = useState(false);
  const [showPower, setShowPower] = useState(false);
  const [showDontUse, setShowDontUse] = useState(false);

  const setClock = (id, k, v) => setClocks((c) => c.map((cl) => (cl.id === id ? { ...cl, [k]: v } : cl)));

  const generateSDC = () => {
    const L = [];
    const ts = new Date().toISOString().slice(0, 10);
    const primaryClkNames = clocks.filter((c) => c.clkType === "primary" && c.name);
    const pClk = primaryClkNames[0]?.name || "clk_core";
    const clkPortList = clocks.filter((c) => c.port && c.clkType !== "virtual").map((c) => c.port).join(" ");
    const excludePorts = [clkPortList, rstPort || "rst_n"].filter(Boolean).join(" ");

    L.push(`set sdc_version ${sdcVer}`);
    if (addUnits) L.push(`set_units -time ${timeUnit} -capacitance ${capUnit} -resistance ${resUnit}`);
    L.push(`# ${design}.sdc  -  generated by VLSI Hub SDC Tools  ${ts}`);
    L.push(`# NOTE: Review all values before using in synthesis.`);
    L.push("");

    L.push(`# -- Clock definitions ------------------------------------------`);
    clocks.filter((c) => c.name).forEach((c) => {
      if (c.clkType === "virtual") {
        L.push(`# Virtual clock - no physical port source`);
        L.push(`create_clock -name ${c.name} -period ${c.period || "10.0"}`);
      } else if (c.clkType === "primary") {
        if (!c.port || !c.period) return;
        const wave = c.dutyCycle ? ` -waveform {0 ${(parseFloat(c.period) * parseFloat(c.dutyCycle) / 100).toFixed(3)}}` : "";
        L.push(`create_clock -name ${c.name} -period ${c.period}${wave} [get_ports ${c.port}]`);
      } else {
        if (!c.port || !c.masterClock) return;
        L.push(`create_generated_clock -name ${c.name} \\`);
        L.push(`  -source [get_ports ${c.masterClock}] \\`);
        if (c.multiplyBy) L.push(`  -multiply_by ${c.multiplyBy} \\`);
        else L.push(`  -divide_by ${c.divideBy || "2"} \\`);
        if (c.dutyCycle) L.push(`  -duty_cycle ${c.dutyCycle} \\`);
        if (c.edgeShift) L.push(`  -edge_shift {${c.edgeShift}} \\`);
        if (c.invert) L.push(`  -invert \\`);
        if (c.preinvert) L.push(`  -preinvert \\`);
        if (c.combinational) L.push(`  -combinational \\`);
        if (c.addFlag) L.push(`  -add \\`);
        if (primaryClkNames.length > 1) L.push(`  -master_clock ${c.masterClock} \\`);
        L.push(`  [get_ports ${c.port}]`);
      }
    });
    L.push("");

    L.push(`# -- Clock attributes -------------------------------------------`);
    clocks.filter((c) => c.name && c.uncertainty).forEach((c) => {
      const hold = (parseFloat(c.uncertainty) * 0.5).toFixed(3);
      L.push(`set_clock_uncertainty -setup ${c.uncertainty} [get_clocks ${c.name}]`);
      L.push(`set_clock_uncertainty -hold  ${hold} [get_clocks ${c.name}]`);
    });
    if (addLatency && latencyVal) {
      const allNames = clocks.filter((c) => c.name).map((c) => c.name).join(" ");
      L.push(`set_clock_latency -source ${latencyVal} [get_clocks {${allNames}}]`);
    }
    const propClks = clocks.filter((c) => c.clkType !== "virtual" && c.name);
    if (addPropagated && propClks.length > 0) {
      L.push(`set_propagated_clock [get_clocks {${propClks.map((c) => c.name).join(" ")}}]`);
    }
    if (addClkTrans && clkTransVal) L.push(`set_clock_transition ${clkTransVal} [all_clocks]`);
    if (addClkJitter && clkJitterVal) {
      const allNames = clocks.filter((c) => c.name).map((c) => c.name).join(" ");
      L.push(`set_clock_jitter -clock [get_clocks {${allNames}}] -cycle ${clkJitterVal}`);
    }
    if (addClkGating) L.push(`set_clock_gating_check -setup ${clkGateSetup} -hold ${clkGateHold}`);

    const pClks = clocks.filter((c) => c.clkType === "primary" && c.name);
    if (pClks.length > 1) {
      L.push("");
      L.push(`# -- CDC - asynchronous clock groups ----------------------------`);
      L.push(`set_clock_groups -asynchronous \\`);
      pClks.forEach((c, i) => L.push(`  -group [get_clocks ${c.name}]${i < pClks.length - 1 ? " \\" : ""}`));
    }
    L.push("");

    L.push(`# -- I/O constraints --------------------------------------------`);
    if (inDelayMax) { L.push(`set_input_delay -max ${inDelayMax} -clock ${pClk} \\`); L.push(`  [remove_from_collection [all_inputs] [get_ports {${excludePorts}}]]`); }
    if (inDelayMin) { L.push(`set_input_delay -min ${inDelayMin} -clock ${pClk} \\`); L.push(`  [remove_from_collection [all_inputs] [get_ports {${excludePorts}}]]`); }
    if (outDelayMax) L.push(`set_output_delay -max ${outDelayMax} -clock ${pClk} [all_outputs]`);
    if (outDelayMin) L.push(`set_output_delay -min ${outDelayMin} -clock ${pClk} [all_outputs]`);
    if (addDriveCell && driveCellName && !addInpTrans) {
      L.push(`set_driving_cell -lib_cell ${driveCellName} -pin Z \\`);
      L.push(`  [remove_from_collection [all_inputs] [get_ports {${clkPortList}}]]`);
    }
    if (addInpTrans && inpTransVal && !addDriveCell) {
      L.push(`set_input_transition ${inpTransVal} \\`);
      L.push(`  [remove_from_collection [all_inputs] [get_ports {${clkPortList}}]]`);
    }
    if (addLoad && loadVal) L.push(`set_load ${loadVal} [all_outputs]`);
    L.push("");

    L.push(`# -- Design rule constraints ------------------------------------`);
    if (maxFanout) L.push(`set_max_fanout     ${maxFanout} [all_inputs]`);
    if (maxTrans) L.push(`set_max_transition ${maxTrans} [all_nets]`);
    if (maxCap) L.push(`set_max_capacitance ${maxCap} [all_nets]`);
    if (minCap) L.push(`set_min_capacitance ${minCap} [all_nets]`);
    if (maxArea) L.push(`set_max_area ${maxArea}`);
    L.push("");

    if (addOperCond && operCondName) {
      L.push(`# -- Operating conditions ---------------------------------------`);
      L.push(`set_operating_conditions -max ${operCondName}`);
      L.push("");
    }
    if (addDerate) {
      L.push(`# -- Timing derate (AOCV) ---------------------------------------`);
      L.push(`set_timing_derate -late  -cell_delay ${derateCellL} [all_nets]`);
      L.push(`set_timing_derate -early -cell_delay ${derateCellE} [all_nets]`);
      L.push(`set_timing_derate -late  -net_delay  ${derateNetL}  [all_nets]`);
      L.push(`set_timing_derate -early -net_delay  ${derateNetE}  [all_nets]`);
      L.push("");
    }
    if (addIdealRst && rstPort) {
      L.push(`# -- Ideal networks ---------------------------------------------`);
      L.push(`set_ideal_network [get_ports ${rstPort}]`);
      L.push(`set_false_path -from [get_ports ${rstPort}]`);
      L.push("");
    }
    if (addScan && scanPort) {
      L.push(`# -- Scan / DFT -------------------------------------------------`);
      L.push(`set_case_analysis 0 [get_ports ${scanPort}]`);
      L.push(`set_ideal_network [get_ports ${scanPort}]`);
      L.push("");
    }
    if (addMinPulse && minPulseVal) {
      L.push(`set_min_pulse_width -low ${minPulseVal} [all_clocks]`);
      L.push(`set_min_pulse_width -high ${minPulseVal} [all_clocks]`);
      L.push("");
    }
    const validCA = caseEntries.filter((e) => e.target && e.value);
    if (validCA.length > 0) {
      L.push(`# -- Case analysis entries --------------------------------------`);
      validCA.forEach((e) => {
        const obj = e.objType === "pin" ? `[get_pins ${e.target}]` : `[get_ports ${e.target}]`;
        L.push(`set_case_analysis ${e.value} ${obj}`);
      });
      L.push("");
    }
    const validDA = disableArcs.filter((d) => d.cell && d.fromPin && d.toPin);
    if (showDisable && validDA.length > 0) {
      L.push(`# -- Disable timing arcs ----------------------------------------`);
      validDA.forEach((d) => L.push(`set_disable_timing -from ${d.fromPin} -to ${d.toPin} [get_cells ${d.cell}]`));
      L.push("");
    }
    if (addGroupPath && showGrpPath) {
      const validGP = pathGroups.filter((g) => g.name);
      if (validGP.length > 0) {
        L.push(`# -- Path groups ------------------------------------------------`);
        validGP.forEach((g) => {
          let cmd = `group_path -name ${g.name}`;
          if (g.from) cmd += ` -from [get_ports ${g.from}]`;
          if (g.to) cmd += ` -to [get_ports ${g.to}]`;
          if (g.weight && g.weight !== "1") cmd += ` -weight ${g.weight}`;
          L.push(cmd);
        });
        L.push("");
      }
    }
    if (addWireLoad) {
      L.push(`# -- Wire load --------------------------------------------------`);
      L.push(`set_wire_load_mode ${wireLoadMode}`);
      if (wireLoadModel) L.push(`set_wire_load_model -name ${wireLoadModel} [current_design]`);
      L.push("");
    }
    const validFP = falsePaths.filter((f) => f.from && f.to);
    const validMC = mcPaths.filter((m) => m.from && m.to && m.cycles);
    if (showExcept && (validFP.length > 0 || validMC.length > 0)) {
      if (validFP.length > 0) {
        L.push(`# -- False paths ------------------------------------------------`);
        validFP.forEach((fp) => L.push(`set_false_path -from [get_ports ${fp.from}] -to [get_ports ${fp.to}]`));
        L.push("");
      }
      if (validMC.length > 0) {
        L.push(`# -- Multicycle paths -------------------------------------------`);
        validMC.forEach((mc) => {
          L.push(`set_multicycle_path -setup ${mc.cycles} -from [get_cells ${mc.from}] -to [get_cells ${mc.to}]`);
          L.push(`set_multicycle_path -hold  ${parseInt(mc.cycles, 10) - 1} -from [get_cells ${mc.from}] -to [get_cells ${mc.to}]`);
        });
        L.push("");
      }
    }
    const validHP = halfPaths.filter((h) => h.clock);
    if (showHalf && validHP.length > 0) {
      L.push(`# -- Half-cycle paths -------------------------------------------`);
      L.push(`# Half-cycle: launches on one edge, captures on opposite (budget = period/2)`);
      validHP.forEach((h) => {
        const ref = `[get_clocks ${h.clock}]`;
        if (h.direction === "rise_to_fall" || h.direction === "both") {
          L.push(`set_multicycle_path -setup 1 -end -rise_to ${ref}`);
          L.push(`set_multicycle_path -hold  0 -end -rise_to ${ref}`);
        }
        if (h.direction === "fall_to_rise" || h.direction === "both") {
          L.push(`set_multicycle_path -setup 1 -end -fall_to ${ref}`);
          L.push(`set_multicycle_path -hold  0 -end -fall_to ${ref}`);
        }
      });
      L.push("");
    }
    if (addPower && showPower) {
      L.push(`# -- Power constraints ------------------------------------------`);
      if (maxDynPow) L.push(`set_max_dynamic_power ${maxDynPow} mW`);
      if (maxLeakPow) L.push(`set_max_leakage_power ${maxLeakPow} uW`);
      L.push("");
    }
    const validDU = dontUse.filter((d) => d.cell);
    if (showDontUse && validDU.length > 0) {
      L.push(`# -- Dont-use cells ---------------------------------------------`);
      validDU.forEach((d) => L.push(`set_dont_use [get_lib_cells */${d.cell}]`));
    }
    return L.join("\n");
  };

  const sdc = generateSDC();

  const ClkTypeBadge = ({ type, onClick }) => {
    const styles = {
      primary: { bg: C.note.bg, col: C.note.fg, border: "#97C459", label: "Primary" },
      generated: { bg: C.info.bg, col: C.info.fg, border: "#85B7EB", label: "Generated" },
      virtual: { bg: "#F5F3FF", col: "#4c1d95", border: "#ddd6fe", label: "Virtual" },
    };
    const s = styles[type] || styles.primary;
    return (
      <button
        onClick={onClick}
        style={{
          padding: "2px 10px", borderRadius: 20, fontSize: 10, fontWeight: 600,
          cursor: "pointer", border: `1px solid ${s.border}`, background: s.bg, color: s.col,
        }}
      >
        {s.label}
      </button>
    );
  };

  const cycleClkType = (c) => {
    const order = ["primary", "generated", "virtual"];
    const next = order[(order.indexOf(c.clkType) + 1) % 3];
    setClock(c.id, "clkType", next);
  };

  const smallBtnStyle = {
    display: "flex", alignItems: "center", gap: 4, padding: "4px 10px",
    border: "1px solid var(--btn-secondary-border)", borderRadius: 6,
    background: "var(--btn-secondary-bg)", fontSize: 11, fontWeight: 600,
    color: "var(--btn-secondary-fg)", cursor: "pointer",
  };

  return (
    <div className="vlsi-grid-2" style={{ gap: 16, alignItems: "start" }}>
      <div>
        <Card style={{ marginBottom: 10 }}>
          <ST>File header</ST>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
            <FField label="Design name"><Inp value={design} onChange={setDesign} placeholder="MY_DESIGN" /></FField>
            <FField label="SDC version">
              <Sel value={sdcVer} onChange={setSdcVer}>
                <option value="2.2">2.2 (recommended)</option>
                <option value="2.1">2.1</option>
                <option value="2.0">2.0</option>
                <option value="1.9">1.9</option>
              </Sel>
            </FField>
          </div>
          <Chk checked={addUnits} onChange={setAddUnits} label="Add set_units" />
          {addUnits && (
            <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Time</span>
                <Sel value={timeUnit} onChange={setTimeUnit} style={{ width: 70 }}><option>ns</option><option>ps</option></Sel>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Cap</span>
                <Sel value={capUnit} onChange={setCapUnit} style={{ width: 70 }}><option>pF</option><option>fF</option></Sel>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Res</span>
                <Sel value={resUnit} onChange={setResUnit} style={{ width: 80 }}><option>kOhm</option><option>Ohm</option></Sel>
              </div>
            </div>
          )}
        </Card>

        <ColSec label="Clock definitions" badge={clocks.length} open={showClk} onToggle={() => setShowClk((s) => !s)}>
          {clocks.map((c) => (
            <div key={c.id} style={{ background: "var(--bg-subtle)", borderRadius: 10, padding: "12px 14px", marginBottom: 10, border: "1px solid var(--border-color)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-secondary)" }}>Clock</span>
                  <ClkTypeBadge type={c.clkType} onClick={() => cycleClkType(c)} />
                  <span style={{ fontSize: 10, color: "var(--text-faint)" }}>click to cycle type</span>
                </div>
                {clocks.length > 1 && (
                  <button onClick={() => setClocks((cl) => cl.filter((x) => x.id !== c.id))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: 0 }}>
                    <Trash2 size={13} />
                  </button>
                )}
              </div>

              {c.clkType === "primary" && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
                  <FField label="Name"><Inp value={c.name} onChange={(v) => setClock(c.id, "name", v)} placeholder="clk_core" /></FField>
                  <FField label="Port"><Inp value={c.port} onChange={(v) => setClock(c.id, "port", v)} placeholder="clk" /></FField>
                  <FField label="Period (ns)"><Inp value={c.period} onChange={(v) => setClock(c.id, "period", v)} placeholder="5.0" type="number" /></FField>
                  <FField label="Duty cycle %" hint="Optional"><Inp value={c.dutyCycle} onChange={(v) => setClock(c.id, "dutyCycle", v)} placeholder="50" type="number" /></FField>
                  <FField label="Uncertainty (ns)" hint="Hold = half"><Inp value={c.uncertainty} onChange={(v) => setClock(c.id, "uncertainty", v)} placeholder="0.15" type="number" /></FField>
                </div>
              )}

              {c.clkType === "virtual" && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                  <FField label="Name"><Inp value={c.name} onChange={(v) => setClock(c.id, "name", v)} placeholder="vclk_io" /></FField>
                  <FField label="Period (ns)"><Inp value={c.period} onChange={(v) => setClock(c.id, "period", v)} placeholder="10.0" type="number" /></FField>
                  <FField label="Uncertainty (ns)"><Inp value={c.uncertainty} onChange={(v) => setClock(c.id, "uncertainty", v)} placeholder="0.15" type="number" /></FField>
                </div>
              )}

              {c.clkType === "generated" && (
                <div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8, marginBottom: 8 }}>
                    <FField label="Name"><Inp value={c.name} onChange={(v) => setClock(c.id, "name", v)} placeholder="clk_div2" /></FField>
                    <FField label="Output port"><Inp value={c.port} onChange={(v) => setClock(c.id, "port", v)} placeholder="clk_div2_out" /></FField>
                    <FField label="-source (master port)"><Inp value={c.masterClock} onChange={(v) => setClock(c.id, "masterClock", v)} placeholder="clk" /></FField>
                    <FField label="Uncertainty (ns)"><Inp value={c.uncertainty} onChange={(v) => setClock(c.id, "uncertainty", v)} placeholder="0.15" type="number" /></FField>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(100px, 1fr))", gap: 8, marginBottom: 8 }}>
                    <FField label="-divide_by"><Inp value={c.divideBy} onChange={(v) => setClock(c.id, "divideBy", v)} placeholder="2" type="number" /></FField>
                    <FField label="-multiply_by" hint="Overrides divide"><Inp value={c.multiplyBy} onChange={(v) => setClock(c.id, "multiplyBy", v)} placeholder="" type="number" /></FField>
                    <FField label="-duty_cycle %" hint="Optional"><Inp value={c.dutyCycle} onChange={(v) => setClock(c.id, "dutyCycle", v)} placeholder="" type="number" /></FField>
                    <FField label="-edge_shift list" hint="Optional"><Inp value={c.edgeShift} onChange={(v) => setClock(c.id, "edgeShift", v)} placeholder="0 0 0" /></FField>
                  </div>
                  <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                    <Chk checked={c.invert} onChange={(v) => setClock(c.id, "invert", v)} label="-invert" />
                    <Chk checked={c.preinvert} onChange={(v) => setClock(c.id, "preinvert", v)} label="-preinvert" />
                    <Chk checked={c.combinational} onChange={(v) => setClock(c.id, "combinational", v)} label="-combinational" />
                    <Chk checked={c.addFlag} onChange={(v) => setClock(c.id, "addFlag", v)} label="-add (multiple clocks on same pin)" />
                  </div>
                </div>
              )}
            </div>
          ))}

          <button onClick={() => setClocks((c) => [...c, BLANK_CLK()])} style={{ ...smallBtnStyle, marginBottom: 12 }}>
            <Plus size={11} /> Add clock
          </button>

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 8 }}>Clock attributes</div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
              <Chk checked={addLatency} onChange={setAddLatency} label="Latency (ns)" />
              {addLatency && <Inp value={latencyVal} onChange={setLatencyVal} placeholder="0.5" type="number" style={{ width: 80 }} />}
              <Chk checked={addPropagated} onChange={setAddPropagated} label="set_propagated_clock" />
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
              <Chk checked={addClkTrans} onChange={setAddClkTrans} label="Clock transition (ns)" />
              {addClkTrans && <Inp value={clkTransVal} onChange={setClkTransVal} placeholder="0.1" type="number" style={{ width: 80 }} />}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
              <Chk checked={addClkJitter} onChange={setAddClkJitter} label="Clock jitter -cycle (ns)" />
              {addClkJitter && <Inp value={clkJitterVal} onChange={setClkJitterVal} placeholder="0.05" type="number" style={{ width: 80 }} />}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Chk checked={addClkGating} onChange={setAddClkGating} label="Clock gating check" />
              {addClkGating && (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Setup</span>
                  <Inp value={clkGateSetup} onChange={setClkGateSetup} placeholder="0.5" type="number" style={{ width: 70 }} />
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Hold</span>
                  <Inp value={clkGateHold} onChange={setClkGateHold} placeholder="0.2" type="number" style={{ width: 70 }} />
                </div>
              )}
            </div>
          </div>
        </ColSec>

        <ColSec label="I/O constraints" badge={0} open={showIO} onToggle={() => setShowIO((s) => !s)}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <FField label="Input delay -max (ns)"><Inp value={inDelayMax} onChange={setInDelayMax} placeholder="1.2" type="number" /></FField>
            <FField label="Input delay -min (ns)" hint="Hold"><Inp value={inDelayMin} onChange={setInDelayMin} placeholder="0.4" type="number" /></FField>
            <FField label="Output delay -max (ns)"><Inp value={outDelayMax} onChange={setOutDelayMax} placeholder="1.5" type="number" /></FField>
            <FField label="Output delay -min (ns)" hint="Hold"><Inp value={outDelayMin} onChange={setOutDelayMin} placeholder="0.5" type="number" /></FField>
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 4 }}>
            <div>
              <Chk checked={addDriveCell && !addInpTrans} onChange={(v) => { setAddDriveCell(v); if (v) setAddInpTrans(false); }} label="set_driving_cell" />
              {addDriveCell && !addInpTrans && <Inp value={driveCellName} onChange={setDriveCellName} placeholder="BUF_X4" style={{ marginTop: 4 }} />}
            </div>
            <div>
              <Chk checked={addInpTrans && !addDriveCell} onChange={(v) => { setAddInpTrans(v); if (v) setAddDriveCell(false); }} label="set_input_transition (ns)" />
              {addInpTrans && !addDriveCell && <Inp value={inpTransVal} onChange={setInpTransVal} placeholder="0.1" type="number" style={{ width: 80, marginTop: 4 }} />}
            </div>
            <div>
              <Chk checked={addLoad} onChange={setAddLoad} label="set_load (pF)" />
              {addLoad && <Inp value={loadVal} onChange={setLoadVal} placeholder="0.05" type="number" style={{ width: 80, marginTop: 4 }} />}
            </div>
          </div>
        </ColSec>

        <ColSec label="Design rule constraints" badge={0} open={showRules} onToggle={() => setShowRules((s) => !s)}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
            <FField label="Max fanout"><Inp value={maxFanout} onChange={setMaxFanout} placeholder="20" type="number" /></FField>
            <FField label="Max transition (ns)"><Inp value={maxTrans} onChange={setMaxTrans} placeholder="0.2" type="number" /></FField>
            <FField label="Max cap (pF)"><Inp value={maxCap} onChange={setMaxCap} placeholder="0.1" type="number" /></FField>
            <FField label="Min cap (pF)" hint="Optional"><Inp value={minCap} onChange={setMinCap} placeholder="" type="number" /></FField>
            <FField label="Max area" hint="0 = minimize"><Inp value={maxArea} onChange={setMaxArea} placeholder="" type="number" /></FField>
          </div>
        </ColSec>

        <ColSec label="Operating conditions" badge={0} open={showOper} onToggle={() => setShowOper((s) => !s)}>
          <Chk checked={addOperCond} onChange={setAddOperCond} label="Add set_operating_conditions" />
          {addOperCond && <div style={{ marginTop: 8 }}><FField label="Corner name"><Inp value={operCondName} onChange={setOperCondName} placeholder="WORST" /></FField></div>}
        </ColSec>

        <ColSec label="Timing derate - AOCV" badge={0} open={showDerate} onToggle={() => setShowDerate((s) => !s)}>
          <InfoBox sev="info">-late raises setup timing barrier, -early lowers hold timing barrier.</InfoBox>
          <Chk checked={addDerate} onChange={setAddDerate} label="Add set_timing_derate" />
          {addDerate && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginTop: 8 }}>
              <FField label="-late cell"><Inp value={derateCellL} onChange={setDerateCellL} placeholder="0.92" type="number" /></FField>
              <FField label="-early cell"><Inp value={derateCellE} onChange={setDerateCellE} placeholder="1.08" type="number" /></FField>
              <FField label="-late net"><Inp value={derateNetL} onChange={setDerateNetL} placeholder="1.0" type="number" /></FField>
              <FField label="-early net"><Inp value={derateNetE} onChange={setDerateNetE} placeholder="1.0" type="number" /></FField>
            </div>
          )}
        </ColSec>

        <ColSec label="Ideal networks & DFT" badge={0} open={showIdeal} onToggle={() => setShowIdeal((s) => !s)}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 10 }}>
            <div>
              <Chk checked={addIdealRst} onChange={setAddIdealRst} label="Reset - ideal + false path" />
              {addIdealRst && <Inp value={rstPort} onChange={setRstPort} placeholder="rst_n" style={{ marginTop: 6 }} />}
            </div>
            <div>
              <Chk checked={addScan} onChange={setAddScan} label="Scan enable - case analysis + ideal" />
              {addScan && <Inp value={scanPort} onChange={setScanPort} placeholder="scan_en" style={{ marginTop: 6 }} />}
            </div>
          </div>
          <Chk checked={addMinPulse} onChange={setAddMinPulse} label="Min pulse width (ns)" />
          {addMinPulse && <Inp value={minPulseVal} onChange={setMinPulseVal} placeholder="0.5" type="number" style={{ width: 90, marginTop: 6, marginBottom: 12 }} />}

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10, marginTop: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>
              set_case_analysis entries
              <span style={{ fontSize: 10, fontWeight: 400, color: "var(--text-faint)", marginLeft: 6 }}>0 / 1 / rising / falling</span>
            </div>
            {caseEntries.map((e, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 80px 90px auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
                <FField label={i === 0 ? "Port or pin" : ""}><Inp value={e.target} onChange={(v) => setCaseEntries((a) => a.map((x, j) => (j === i ? { ...x, target: v } : x)))} placeholder="scan_en" /></FField>
                <FField label={i === 0 ? "Value" : ""}>
                  <Sel value={e.value} onChange={(v) => setCaseEntries((a) => a.map((x, j) => (j === i ? { ...x, value: v } : x)))}>
                    <option value="0">0</option>
                    <option value="1">1</option>
                    <option value="rising">rising</option>
                    <option value="falling">falling</option>
                  </Sel>
                </FField>
                <FField label={i === 0 ? "Object type" : ""}>
                  <Sel value={e.objType} onChange={(v) => setCaseEntries((a) => a.map((x, j) => (j === i ? { ...x, objType: v } : x)))}>
                    <option value="port">port</option>
                    <option value="pin">pin</option>
                  </Sel>
                </FField>
                <button onClick={() => setCaseEntries((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <button onClick={() => setCaseEntries((a) => [...a, { target: "", value: "0", objType: "port" }])} style={smallBtnStyle}>
              <Plus size={11} /> Add entry
            </button>
          </div>
        </ColSec>

        <ColSec label="Disable timing arcs" badge={disableArcs.filter((d) => d.cell && d.fromPin && d.toPin).length} open={showDisable} onToggle={() => setShowDisable((s) => !s)}>
          <InfoBox sev="warning">Only disable arcs that are physically non-functional. Always specify -from and -to pins.</InfoBox>
          {disableArcs.map((d, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
              <FField label={i === 0 ? "Cell" : ""}><Inp value={d.cell} onChange={(v) => setDisableArcs((a) => a.map((x, j) => (j === i ? { ...x, cell: v } : x)))} placeholder="U_MUX" /></FField>
              <FField label={i === 0 ? "-from pin" : ""}><Inp value={d.fromPin} onChange={(v) => setDisableArcs((a) => a.map((x, j) => (j === i ? { ...x, fromPin: v } : x)))} placeholder="S0" /></FField>
              <FField label={i === 0 ? "-to pin" : ""}><Inp value={d.toPin} onChange={(v) => setDisableArcs((a) => a.map((x, j) => (j === i ? { ...x, toPin: v } : x)))} placeholder="Z" /></FField>
              <button onClick={() => setDisableArcs((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button onClick={() => setDisableArcs((a) => [...a, { cell: "", fromPin: "", toPin: "" }])} style={smallBtnStyle}>
            <Plus size={11} /> Add arc
          </button>
        </ColSec>

        <ColSec label="Path groups" badge={pathGroups.filter((g) => g.name).length} open={showGrpPath} onToggle={() => setShowGrpPath((s) => !s)}>
          <Chk checked={addGroupPath} onChange={setAddGroupPath} label="Generate group_path commands" />
          {addGroupPath && (
            <div style={{ marginTop: 8 }}>
              {pathGroups.map((g, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 60px auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
                  <FField label={i === 0 ? "Name" : ""}><Inp value={g.name} onChange={(v) => setPathGroups((a) => a.map((x, j) => (j === i ? { ...x, name: v } : x)))} placeholder="reg2reg" /></FField>
                  <FField label={i === 0 ? "From" : ""}><Inp value={g.from} onChange={(v) => setPathGroups((a) => a.map((x, j) => (j === i ? { ...x, from: v } : x)))} placeholder="optional" /></FField>
                  <FField label={i === 0 ? "To" : ""}><Inp value={g.to} onChange={(v) => setPathGroups((a) => a.map((x, j) => (j === i ? { ...x, to: v } : x)))} placeholder="optional" /></FField>
                  <FField label={i === 0 ? "Weight" : ""}><Inp value={g.weight} onChange={(v) => setPathGroups((a) => a.map((x, j) => (j === i ? { ...x, weight: v } : x)))} placeholder="1" type="number" /></FField>
                  <button onClick={() => setPathGroups((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button onClick={() => setPathGroups((a) => [...a, { name: "", from: "", to: "", weight: "1" }])} style={smallBtnStyle}>
                <Plus size={11} /> Add group
              </button>
            </div>
          )}
        </ColSec>

        <ColSec label="Wire load (legacy)" badge={0} open={showWire} onToggle={() => setShowWire((s) => !s)}>
          <Chk checked={addWireLoad} onChange={setAddWireLoad} label="Add wire load constraints" />
          {addWireLoad && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
              <FField label="Mode">
                <Sel value={wireLoadMode} onChange={setWireLoadMode}>
                  <option value="top">top</option>
                  <option value="enclosed">enclosed</option>
                  <option value="segmented">segmented</option>
                </Sel>
              </FField>
              <FField label="Model name" hint="Optional"><Inp value={wireLoadModel} onChange={setWireLoadModel} placeholder="5K_hvratio_1_1" /></FField>
            </div>
          )}
        </ColSec>

        <ColSec label="Timing exceptions" badge={falsePaths.filter((f) => f.from && f.to).length + mcPaths.filter((m) => m.from && m.to).length} open={showExcept} onToggle={() => setShowExcept((s) => !s)}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>False paths</div>
          <InfoBox sev="warning">Only add for genuinely async crossings or test logic.</InfoBox>
          {falsePaths.map((fp, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
              <FField label={i === 0 ? "From" : ""}><Inp value={fp.from} onChange={(v) => setFalsePaths((a) => a.map((x, j) => (j === i ? { ...x, from: v } : x)))} placeholder="rst_n" /></FField>
              <FField label={i === 0 ? "To" : ""}><Inp value={fp.to} onChange={(v) => setFalsePaths((a) => a.map((x, j) => (j === i ? { ...x, to: v } : x)))} placeholder="FF_OUT/D" /></FField>
              <button onClick={() => setFalsePaths((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button onClick={() => setFalsePaths((a) => [...a, { from: "", to: "" }])} style={{ ...smallBtnStyle, marginBottom: 14 }}>
            <Plus size={11} /> Add
          </button>

          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>Multicycle paths</div>
          <InfoBox sev="info"><Zap size={11} style={{ marginRight: 4, verticalAlign: -1 }} />-hold fix (cycles-1) auto-added.</InfoBox>
          {mcPaths.map((mc, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 70px auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
              <FField label={i === 0 ? "From cell" : ""}><Inp value={mc.from} onChange={(v) => setMcPaths((a) => a.map((x, j) => (j === i ? { ...x, from: v } : x)))} placeholder="U_REG_A" /></FField>
              <FField label={i === 0 ? "To cell" : ""}><Inp value={mc.to} onChange={(v) => setMcPaths((a) => a.map((x, j) => (j === i ? { ...x, to: v } : x)))} placeholder="U_REG_B" /></FField>
              <FField label={i === 0 ? "Cycles" : ""}><Inp value={mc.cycles} onChange={(v) => setMcPaths((a) => a.map((x, j) => (j === i ? { ...x, cycles: v } : x)))} placeholder="2" type="number" /></FField>
              <button onClick={() => setMcPaths((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button onClick={() => setMcPaths((a) => [...a, { from: "", to: "", cycles: "2" }])} style={{ ...smallBtnStyle, marginBottom: 14 }}>
            <Plus size={11} /> Add
          </button>

          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 4 }}>Half-cycle paths</div>
          <InfoBox sev="info">Paths where launch and capture edges are on opposite clock phases. Budget = period/2. -hold 0 is mandatory.</InfoBox>
          <Chk checked={showHalf} onChange={setShowHalf} label="Generate half-cycle path constraints" />
          {showHalf && (
            <div style={{ marginTop: 8 }}>
              {halfPaths.map((h, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
                  <FField label={i === 0 ? "Clock name" : ""}><Inp value={h.clock} onChange={(v) => setHalfPaths((a) => a.map((x, j) => (j === i ? { ...x, clock: v } : x)))} placeholder="clk_core" /></FField>
                  <FField label={i === 0 ? "Direction" : ""}>
                    <Sel value={h.direction} onChange={(v) => setHalfPaths((a) => a.map((x, j) => (j === i ? { ...x, direction: v } : x)))}>
                      <option value="rise_to_fall">Rise to Fall (-rise_to)</option>
                      <option value="fall_to_rise">Fall to Rise (-fall_to)</option>
                      <option value="both">Both directions</option>
                    </Sel>
                  </FField>
                  <button onClick={() => setHalfPaths((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button onClick={() => setHalfPaths((a) => [...a, { clock: "", direction: "rise_to_fall" }])} style={smallBtnStyle}>
                <Plus size={11} /> Add
              </button>
            </div>
          )}
        </ColSec>

        <ColSec label="Power constraints" badge={0} open={showPower} onToggle={() => setShowPower((s) => !s)}>
          <Chk checked={addPower} onChange={setAddPower} label="Add power constraints" />
          {addPower && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
              <FField label="Max dynamic power (mW)"><Inp value={maxDynPow} onChange={setMaxDynPow} placeholder="100" type="number" /></FField>
              <FField label="Max leakage power (uW)"><Inp value={maxLeakPow} onChange={setMaxLeakPow} placeholder="10" type="number" /></FField>
            </div>
          )}
        </ColSec>

        <ColSec label="Dont-use cells" badge={dontUse.filter((d) => d.cell).length} open={showDontUse} onToggle={() => setShowDontUse((s) => !s)}>
          {dontUse.map((d, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6, alignItems: "end", marginBottom: 6 }}>
              <FField label={i === 0 ? "Cell pattern" : ""}><Inp value={d.cell} onChange={(v) => setDontUse((a) => a.map((x, j) => (j === i ? { ...x, cell: v } : x)))} placeholder="CLKBUF_X1" /></FField>
              <button onClick={() => setDontUse((a) => a.filter((_, j) => j !== i))} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: "6px 0", marginBottom: 10 }}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button onClick={() => setDontUse((a) => [...a, { cell: "" }])} style={smallBtnStyle}>
            <Plus size={11} /> Add cell
          </button>
        </ColSec>
      </div>

      <div style={{ position: "sticky", top: 0 }}>
        <Card style={{ padding: 0, overflow: "hidden" }}>
          <div style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "10px 16px", borderBottom: "1px solid var(--border-subtle)", background: "var(--bg-subtle)",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <FileCode size={14} color="#639922" />
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>{design || "design"}.sdc</span>
              <span style={{ fontSize: 10, color: "var(--text-faint)" }}>{sdc.split("\n").length} lines</span>
              <span style={{ fontSize: 10, background: C.note.bg, color: C.note.fg, padding: "1px 6px", borderRadius: 10, fontWeight: 600 }}>v{sdcVer}</span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <CopyBtn text={sdc} />
              <a
                href={`data:text/plain;charset=utf-8,${encodeURIComponent(sdc)}`}
                download={`${design || "design"}.sdc`}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 10px",
                  background: "var(--btn-primary-bg)", borderRadius: 6, color: "var(--btn-primary-fg)",
                  fontSize: 11, fontWeight: 600, cursor: "pointer", textDecoration: "none",
                }}
              >
                <Download size={11} /> Download .sdc
              </a>
            </div>
          </div>
          <pre style={{
            margin: 0, padding: "14px 16px", fontSize: 11, fontFamily: "monospace", lineHeight: 1.75,
            color: "var(--text-secondary)", background: "var(--bg-card)", overflowX: "auto",
            maxHeight: 720, overflowY: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word",
          }}>
            {sdc.split("\n").map((line, i) => (
              <span
                key={i}
                style={{
                  color: line.trim().startsWith("#")
                    ? "var(--text-faint)"
                    : /^(create_|set_|group_)/.test(line.trim())
                      ? "var(--accent-primary)"
                      : "var(--text-secondary)",
                }}
              >
                {line}{"\n"}
              </span>
            ))}
          </pre>
        </Card>
      </div>
    </div>
  );
}

export default function SDCToolsPage() {
  const [tab, setTab] = useState("checker");
  return (
    <div>
      <PageHeader title="SDC Tools" subtitle="Validate existing constraints · Generate a complete SDC for your design" />
      <div style={{ display: "flex", marginBottom: 20, borderBottom: "2px solid var(--border-subtle)" }}>
        {[
          { id: "checker", label: "Checker / Validator", icon: <ShieldCheck size={13} /> },
          { id: "generator", label: "SDC Generator", icon: <FileCode size={13} /> },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            style={{
              display: "flex", alignItems: "center", gap: 6, padding: "9px 20px",
              border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600, background: "transparent",
              color: tab === t.id ? "var(--accent-primary-fg)" : "var(--text-muted)",
              borderBottom: tab === t.id ? "2px solid #378ADD" : "2px solid transparent",
              marginBottom: -2,
            }}
          >
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      {tab === "checker" && <SDCCheckerPage />}
      {tab === "generator" && <SDCGeneratorPage />}
    </div>
  );
}
