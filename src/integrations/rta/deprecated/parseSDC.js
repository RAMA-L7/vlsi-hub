// ⚠️ DEPRECATED - kept only so the SDC Tools page keeps working until the Ṛta
// engine is integrated (docs/rta-integration.md §6). This is the v0.7.0
// heuristic constraint analyzer, moved verbatim from src/App.jsx. It is NOT
// part of the adapter contract: the adapter layer forwards SDC to Ṛta intact
// (src/adapters/sdc.js) and does no constraint analysis itself.
//
// `sdcToRtaResult` maps the v0.7.0 output onto the RtaResult shape so the
// Ṛta swap-in is a drop-in replacement.
//
//   health   = 100 − 20·errors − 5·warnings (floored)
//   readiness = blockers = errors (status "blocked" when any)
//   coverage  = recomputed from stats into the canonical classes

export function parseSDC(text) {
  const issues=[], info=[];
  const grab=re=>[...text.matchAll(re)].map(m=>m[0]);

  const clocks         = grab(/create_clock[^;\n]*/g);
  const genClocks      = grab(/create_generated_clock[^;\n]*/g);
  const groupPath      = grab(/group_path[^;\n]*/g);
  const clkGatingChk   = grab(/set_clock_gating_check[^;\n]*/g);
  const clkGroups      = grab(/set_clock_groups[^;\n]*/g);
  const clkJitter      = grab(/set_clock_jitter[^;\n]*/g);
  const clkLatency     = grab(/set_clock_latency[^;\n]*/g);
  const clkTransition  = grab(/set_clock_transition[^;\n]*/g);
  const clkUncertainty = grab(/set_clock_uncertainty[^;\n]*/g);
  const dataCheck      = grab(/set_data_check[^;\n]*/g);
  const disableTiming  = grab(/set_disable_timing[^;\n]*/g);
  const falsePaths     = grab(/set_false_path[^;\n]*/g);
  const idealNetwork   = grab(/set_ideal_network[^;\n]*/g);
  const inputDelay     = grab(/set_input_delay[^;\n]*/g);
  const minPulseWidth  = grab(/set_min_pulse_width[^;\n]*/g);
  const outputDelay    = grab(/set_output_delay[^;\n]*/g);
  const propagated     = grab(/set_propagated_clock[^;\n]*/g);
  const timingDerate   = grab(/set_timing_derate[^;\n]*/g);
  const maxDelay       = grab(/set_max_delay[^;\n]*/g);
  const minDelay       = grab(/set_min_delay[^;\n]*/g);
  const mcPaths        = grab(/set_multicycle_path[^;\n]*/g);
  const caseAnalysis   = grab(/set_case_analysis[^;\n]*/g);
  const drive          = grab(/set_drive[^;\n]*/g);
  const drivingCell    = grab(/set_driving_cell[^;\n]*/g);
  const inputTransition= grab(/set_input_transition[^;\n]*/g);
  const load           = grab(/set_load[^;\n]*/g);
  const maxArea        = grab(/set_max_area[^;\n]*/g);
  const maxCap         = grab(/set_max_capacitance[^;\n]*/g);
  const maxFanout      = grab(/set_max_fanout[^;\n]*/g);
  const maxTrans       = grab(/set_max_transition[^;\n]*/g);
  const operCond       = grab(/set_operating_conditions[^;\n]*/g);
  const wireLoadMode   = grab(/set_wire_load_mode[^;\n]*/g);
  const wireLoadModel  = grab(/set_wire_load_model[^;\n]*/g);
  const dontTouch      = grab(/set_dont_touch[^;\n]*/g);
  const dontUse        = grab(/set_dont_use[^;\n]*/g);
  const sdcVersion     = grab(/set\s+sdc_version[^;\n]*/g);
  const setUnits       = grab(/set_units[^;\n]*/g);
  const maxDynPower    = grab(/set_max_dynamic_power[^;\n]*/g);
  const maxLeakPower   = grab(/set_max_leakage_power[^;\n]*/g);
  const voltage        = grab(/set_voltage[^;\n]*/g);
  const voltageArea    = grab(/create_voltage_area[^;\n]*/g);

  const virtualClocks = clocks.filter(c=>!/\[get_ports/.test(c)&&!/\[get_pins/.test(c));
  const realClocks    = clocks.filter(c=>/\[get_ports/.test(c)||/\[get_pins/.test(c));

  // ── ERRORS ──────────────────────────────────────────────────────────────────
  if (clocks.length===0&&genClocks.length===0)
    issues.push({ sev:"error", code:"SDC-001", msg:"No create_clock defined. Synthesis has no timing reference - all paths are unconstrained." });

  const cnames=clocks.map(c=>{ const m=c.match(/-name\s+(\S+)/); return m?m[1]:null; }).filter(Boolean);
  const seen=new Set(), dupes=new Set();
  cnames.forEach(n=>{ if(seen.has(n)) dupes.add(n); seen.add(n); });
  dupes.forEach(n=>issues.push({ sev:"error", code:"SDC-002", msg:`Duplicate clock name "${n}" - two create_clock commands use the same name. Last one wins but results are unpredictable.` }));

  genClocks.forEach(gc=>{
    if (!/-source\s+\S+/.test(gc))
      issues.push({ sev:"error", code:"SDC-003", msg:`create_generated_clock missing required -source: "${gc.slice(0,70)}…"` });
    if (/-divide_by/.test(gc)&&/-multiply_by/.test(gc))
      issues.push({ sev:"error", code:"SDC-004", msg:`create_generated_clock has both -divide_by and -multiply_by: "${gc.slice(0,60)}" - use one or the other.` });
  });

  if (inputDelay.length===0&&clocks.length>0)
    issues.push({ sev:"error", code:"SDC-005", msg:"No set_input_delay - all input ports are unconstrained." });
  if (outputDelay.length===0&&clocks.length>0)
    issues.push({ sev:"error", code:"SDC-006", msg:"No set_output_delay - all output ports are unconstrained." });

  clocks.forEach(c=>{
    const port=c.match(/\[get_ports\s+([^\]]+)\]/);
    if (port&&/\bdata\b|\baddr\b|\bbus\b|\bwdata\b|\brdata\b|\bdin\b|\bdout\b/.test(port[1].toLowerCase()))
      issues.push({ sev:"error", code:"SDC-007", msg:`create_clock on likely data port "${port[1]}" - define clocks only on dedicated clock ports.` });
  });

  clocks.forEach(c=>{
    const per=c.match(/-period\s+([\d.]+)/); if (!per) return;
    const period=parseFloat(per[1]);
    inputDelay.forEach(id=>{ const v=id.match(/set_input_delay\s+([\d.]+)/); if(v&&parseFloat(v[1])>=period) issues.push({ sev:"error", code:"SDC-008", msg:`set_input_delay ${v[1]}ns >= clock period ${period}ns - zero margin for internal paths.` }); });
    outputDelay.forEach(od=>{ const v=od.match(/set_output_delay\s+([\d.]+)/); if(v&&parseFloat(v[1])>=period) issues.push({ sev:"error", code:"SDC-009", msg:`set_output_delay ${v[1]}ns >= clock period ${period}ns - no margin for output register logic.` }); });
  });

  virtualClocks.forEach(vc=>{
    const name=vc.match(/-name\s+(\S+)/)?.[1];
    if (name&&propagated.some(p=>p.includes(name)))
      issues.push({ sev:"error", code:"SDC-010", msg:`set_propagated_clock applied to virtual clock "${name}" - virtual clocks have no physical source. Remove this.` });
  });

  caseAnalysis.forEach(ca=>{
    const val=ca.match(/set_case_analysis\s+(\S+)/)?.[1];
    if (val&&!["0","1","rising","falling","rise","fall"].includes(val.toLowerCase()))
      issues.push({ sev:"error", code:"SDC-011", msg:`set_case_analysis invalid value "${val}" - allowed values: 0, 1, rising, falling.` });
  });

  // ── WARNINGS ────────────────────────────────────────────────────────────────
  falsePaths.forEach(fp=>{
    if (!/-from.*async|-to.*async|-through.*scan|-from.*test/i.test(fp)) {
      const f=fp.match(/-from\s+(\S+)/), t=fp.match(/-to\s+(\S+)/);
      if (f&&t) issues.push({ sev:"warning", code:"SDC-020", msg:`set_false_path from ${f[1]} to ${t[1]} - confirm this is a genuine false path, not a real timing path being masked.` });
    }
  });

  mcPaths.forEach(mc=>{
    const s=mc.match(/-setup\s+(\d+)/)||mc.match(/set_multicycle_path\s+(\d+)/);
    if (s&&parseInt(s[1])>1&&!/-hold/.test(mc))
      issues.push({ sev:"warning", code:"SDC-021", msg:`Multicycle path -setup ${s[1]} has no -hold fix. Hold violations likely without -hold ${parseInt(s[1])-1}.` });
  });

  clkUncertainty.forEach(u=>{
    const v=u.match(/set_clock_uncertainty\s+([\d.]+)/);
    if (v&&parseFloat(v[1])<0.05) issues.push({ sev:"warning", code:"SDC-022", msg:`Clock uncertainty ${v[1]}ns is unrealistically tight.` });
    if (v&&parseFloat(v[1])>0.5)  issues.push({ sev:"warning", code:"SDC-023", msg:`Clock uncertainty ${v[1]}ns is very high (>0.5ns).` });
  });

  if (clocks.length>1&&clkGroups.length===0)
    issues.push({ sev:"warning", code:"SDC-024", msg:`${clocks.length} clocks but no set_clock_groups. CDC paths may be analyzed as synchronous.` });

  dontTouch.forEach(dt=>{
    if (/\[all_cells\]|\*/.test(dt))
      issues.push({ sev:"warning", code:"SDC-025", msg:"set_dont_touch with wildcard - blocks all optimization and degrades QoR." });
  });

  maxTrans.forEach(mt=>{ const v=mt.match(/set_max_transition\s+([\d.]+)/); if(v&&parseFloat(v[1])<0.05) issues.push({ sev:"warning", code:"SDC-026", msg:`set_max_transition ${v[1]}ns extremely tight.` }); });
  maxDelay.forEach(md=>{ if(!/-datapath_only/.test(md)) issues.push({ sev:"warning", code:"SDC-027", msg:`set_max_delay without -datapath_only - hold constraints on same path may be violated.` }); });

  if (inputDelay.length>0&&!inputDelay.some(id=>/-min/.test(id)))
    issues.push({ sev:"warning", code:"SDC-028", msg:"No set_input_delay -min - hold timing at input ports cannot be checked." });
  if (outputDelay.length>0&&!outputDelay.some(od=>/-min/.test(od)))
    issues.push({ sev:"warning", code:"SDC-029", msg:"No set_output_delay -min - hold timing at output ports is unconstrained." });

  if (clocks.length>0&&propagated.length===0)
    issues.push({ sev:"warning", code:"SDC-030", msg:"No set_propagated_clock - ideal clock model is over-optimistic." });

  clkGroups.forEach(cg=>{
    if (!/-asynchronous|-logically_exclusive|-physically_exclusive/.test(cg))
      issues.push({ sev:"warning", code:"SDC-031", msg:`set_clock_groups without -asynchronous/-logically_exclusive/-physically_exclusive.` });
  });

  if (timingDerate.length>0) {
    const hasEarly=timingDerate.some(t=>/-early/.test(t));
    const hasLate=timingDerate.some(t=>/-late/.test(t));
    if (hasEarly&&!hasLate) issues.push({ sev:"warning", code:"SDC-032", msg:"set_timing_derate has -early but no -late." });
    if (hasLate&&!hasEarly)  issues.push({ sev:"warning", code:"SDC-033", msg:"set_timing_derate has -late but no -early." });
  }

  dataCheck.forEach(dc=>{ if(!/-clock/.test(dc)) issues.push({ sev:"warning", code:"SDC-034", msg:`set_data_check without -clock reference.` }); });

  if (disableTiming.length>5)
    issues.push({ sev:"warning", code:"SDC-035", msg:`${disableTiming.length} set_disable_timing commands - large count can hide real violations.` });
  disableTiming.forEach(dt=>{
    if (!/-from/.test(dt)&&!/-to/.test(dt))
      issues.push({ sev:"warning", code:"SDC-036", msg:`set_disable_timing without -from/-to disables ALL arcs on the cell - almost always wrong.` });
  });

  const halfSetup=mcPaths.filter(mc=>/-setup/.test(mc)&&(/-rise_to/.test(mc)||/-fall_to/.test(mc)));
  const halfHold=mcPaths.filter(mc=>/-hold/.test(mc)&&(/-rise_to/.test(mc)||/-fall_to/.test(mc)));
  if (halfSetup.length>0&&halfHold.length===0)
    issues.push({ sev:"warning", code:"SDC-037", msg:"Half-cycle setup paths found but no matching -hold 0 counterpart. Hold analysis will be incorrect." });

  // ── INFO ────────────────────────────────────────────────────────────────────
  if (!sdcVersion.length)     info.push({ code:"SDC-100", msg:"No sdc_version declaration. Add 'set sdc_version 2.2' at the top." });
  if (!setUnits.length)       info.push({ code:"SDC-101", msg:"No set_units. Add 'set_units -time ns -capacitance pF' to avoid unit mismatches between tools." });
  if (!maxFanout.length)      info.push({ code:"SDC-102", msg:"No set_max_fanout - add set_max_fanout 20 [all_inputs]." });
  if (!maxTrans.length)       info.push({ code:"SDC-103", msg:"No set_max_transition - add set_max_transition 0.2 [all_nets]." });
  if (!maxCap.length)         info.push({ code:"SDC-104", msg:"No set_max_capacitance." });
  if (!load.length)           info.push({ code:"SDC-105", msg:"No set_load on outputs." });
  if (!drivingCell.length&&!inputTransition.length&&!drive.length)
                              info.push({ code:"SDC-106", msg:"No set_driving_cell / set_input_transition / set_drive - input slew is ideal." });
  if (!clkLatency.length)     info.push({ code:"SDC-107", msg:"No set_clock_latency - model insertion delay with set_clock_latency -source before CTS." });
  if (!clkTransition.length)  info.push({ code:"SDC-108", msg:"No set_clock_transition - constrain clock slew with set_clock_transition 0.1 [all_clocks]." });
  if (!caseAnalysis.length)   info.push({ code:"SDC-109", msg:"No set_case_analysis - use for scan_en, test_mode to prevent DFT paths from dominating timing." });
  if (!idealNetwork.length&&clocks.length>0) info.push({ code:"SDC-110", msg:"No set_ideal_network - mark reset/scan_en as ideal." });
  if (falsePaths.length>10)   info.push({ code:"SDC-111", msg:`${falsePaths.length} set_false_path commands - audit each.` });
  if (mcPaths.length>8)       info.push({ code:"SDC-112", msg:`${mcPaths.length} set_multicycle_path commands - document each.` });
  if (!dontUse.length)        info.push({ code:"SDC-113", msg:"No set_dont_use - consider excluding weak/problematic cells." });
  if (!operCond.length)       info.push({ code:"SDC-114", msg:"No set_operating_conditions - specify PVT corner explicitly." });
  if (!timingDerate.length)   info.push({ code:"SDC-115", msg:"No set_timing_derate - needed for AOCV/POCVM advanced signoff." });
  if (!clkJitter.length)      info.push({ code:"SDC-116", msg:"No set_clock_jitter - model random jitter separately from uncertainty." });
  if (!groupPath.length)      info.push({ code:"SDC-117", msg:"No group_path - improves synthesis optimization focus on critical interfaces." });
  if (!clkGatingChk.length)   info.push({ code:"SDC-118", msg:"No set_clock_gating_check - needed if design uses clock gating cells." });
  if (disableTiming.length>0) info.push({ code:"SDC-119", msg:`${disableTiming.length} set_disable_timing found - verify each is intentional.` });
  if (minDelay.length>0)      info.push({ code:"SDC-120", msg:`${minDelay.length} set_min_delay - verify no conflicts with hold constraints.` });
  if (!wireLoadMode.length&&!wireLoadModel.length) info.push({ code:"SDC-121", msg:"No wire load constraints - needed for flows without extracted RC." });
  if (!maxArea.length)        info.push({ code:"SDC-122", msg:"No set_max_area - add area target for synthesis." });
  if (!maxDynPower.length&&!maxLeakPower.length) info.push({ code:"SDC-123", msg:"No power constraints." });
  if (!minPulseWidth.length&&clkGatingChk.length>0) info.push({ code:"SDC-124", msg:"set_clock_gating_check present but no set_min_pulse_width." });
  if (voltage.length>0&&voltageArea.length===0)    info.push({ code:"SDC-125", msg:"set_voltage found but no create_voltage_area." });
  if (virtualClocks.length>0) info.push({ code:"SDC-126", msg:`${virtualClocks.length} virtual clock(s) detected - ensure set_input_delay/set_output_delay references them correctly.` });

  const stats={
    clocks:clocks.length, genClocks:genClocks.length, virtualClocks:virtualClocks.length,
    inputDelay:inputDelay.length, outputDelay:outputDelay.length,
    falsePaths:falsePaths.length, mcPaths:mcPaths.length,
    clkGroups:clkGroups.length, clkUncertainty:clkUncertainty.length,
    clkTransition:clkTransition.length, clkJitter:clkJitter.length,
    maxTrans:maxTrans.length, maxCap:maxCap.length,
    caseAnalysis:caseAnalysis.length, disableTiming:disableTiming.length,
    timingDerate:timingDerate.length, operCond:operCond.length,
    groupPath:groupPath.length, propagated:propagated.length,
  };
  return { issues, info, stats };
}

/**
 * Map v0.7.0 parseSDC output onto the RtaResult shape (rta-integration.md §6)
 * so the Ṛta swap-in is a drop-in replacement.
 */
export function sdcToRtaResult(parsed, sourceName = "sdc") {
  const errors = (parsed.issues || []).filter((i) => i.sev === "error").length;
  const warnings = (parsed.issues || []).filter((i) => i.sev === "warning").length;
  const infos = (parsed.info || []).length;

  const health = Math.max(0, 100 - 20 * errors - 5 * warnings);
  const status = errors > 0 ? "critical" : warnings > 0 ? "attention" : "healthy";
  const blocked = errors > 0;

  return {
    engineVersion: "v0.7.0-deprecated",
    source: sourceName,
    coverage: parsed.stats || {},
    errors: (parsed.issues || []).filter((i) => i.sev === "error").map((i) => i.code),
    warnings: (parsed.issues || []).filter((i) => i.sev === "warning").map((i) => i.code),
    infos: (parsed.info || []).map((i) => i.code),
    health: { status, score: health },
    readiness: {
      status: blocked ? "blocked" : "ready",
      blockers: (parsed.issues || []).filter((i) => i.sev === "error").map((i) => i.code),
    },
  };
}