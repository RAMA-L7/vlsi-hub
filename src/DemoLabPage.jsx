// Real Silicon Lab page (src/DemoLabPage.jsx) - showcases the real open-source
// Efabless Caravel Sky130 OpenLane signoff data with Block-Level (user_proj_example)
// and Top-Level (user_project_wrapper) separation under caravel_user_project.

import { useState, useEffect, useCallback } from "react";
import {
  Play, Database, FileText, Clock, FlaskConical, ChevronRight,
  CheckCircle, Loader, AlertCircle, Activity, BarChart2, GitCompare,
  ShieldCheck, Radio, Zap, Microscope, Layers, Boxes, ChevronDown,
} from "lucide-react";

import { SCENARIOS } from "./demo/scenarios.js";
import {
  listProjects, listDesignsByProject, listBlocksByDesign,
  listRunsByBlock, loadRun, orderRuns, ingestRun, setGateConfig, getGateConfig,
  listWaivers, createProject, createDesign, getOrCreateTopBlock,
} from "./storage/index.js";
import {
  CARAVEL_PROJECT_NAME, CARAVEL_DESIGN_NAME,
  seedRealCaravelProject, ensureRealDataSeeded,
} from "./realData/caravelBootstrap.js";
import { evaluateReadiness } from "./analysis/signoff/index.js";
import { HierarchyBadge } from "./components/ui.jsx";

const C = {
  error:   { fg: "#A32D2D", bg: "#FCEBEB", border: "#F09595", mid: "#E24B4A" },
  warning: { fg: "#633806", bg: "#FAEEDA", border: "#FAC775", mid: "#EF9F27" },
  info:    { fg: "#0C447C", bg: "#E6F1FB", border: "#85B7EB", mid: "#378ADD" },
  note:    { fg: "#27500A", bg: "#EAF3DE", border: "#97C459", mid: "#639922" },
};

const TOOL_LABEL = {
  design_compiler: "Design Compiler",
  genus: "Genus",
  primetime: "PrimeTime",
  icc2: "ICC2",
  innovus: "Innovus",
  openroad: "OpenROAD",
  opensta: "OpenSTA",
  yosys: "Yosys",
  unknown: "Unknown",
};
const STAGE_LABEL = {
  rtl: "RTL", synthesis: "Synthesis", floorplan: "Floorplan", placement: "Placement",
  cts: "CTS", routing: "Routing", sta: "STA", signoff: "Signoff",
};
const STATUS_CHIP = {
  completed: { label: "COMPLETED", c: C.note },
  failed:    { label: "FAILED",    c: C.error },
  aborted:   { label: "ABORTED",   c: { fg: "#4b5563", bg: "#f3f4f6", border: "#d1d5db", mid: "#9ca3af" } },
};
const GATE_CHIP = {
  PASS:               { label: "Gate PASS",          c: C.note },
  PASS_WITH_WARNINGS: { label: "Gate PASS w/ warn",  c: C.warning },
  FAIL:               { label: "Gate FAIL",          c: C.error },
  INCOMPLETE:         { label: "Gate INCOMPLETE",    c: C.warning },
  NOT_EVALUATED:      { label: "Gate not evaluated", c: { fg: "#4b5563", bg: "#f3f4f6", border: "#d1d5db", mid: "#9ca3af" } },
};
const READINESS_CHIP = {
  READY:         { label: "Signoff READY",         c: C.note },
  NOT_READY:     { label: "Signoff NOT READY",     c: C.error },
  INCOMPLETE:    { label: "Signoff INCOMPLETE",    c: C.warning },
  NOT_EVALUATED: { label: "Signoff not evaluated", c: { fg: "#4b5563", bg: "#f3f4f6", border: "#d1d5db", mid: "#9ca3af" } },
};

function fmtNum(v, digits = 3) {
  return v === undefined || v === null || Number.isNaN(Number(v)) ? "-" : Number(v).toFixed(digits);
}

function Chip({ meta, title }) {
  return (
    <span title={title}
      style={{
        display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 20,
        fontSize: 10.5, fontWeight: 700, background: meta.c.bg, color: meta.c.fg, border: `1px solid ${meta.c.border}`, whiteSpace: "nowrap",
      }}>
      {meta.label}
    </span>
  );
}

function CaravelBlockCard({ project, design, block, run, signoffConfig, waivers, onSelectAndOpen, onOpen }) {
  const qor = (run && run.metrics && run.metrics.qor) || {};
  const timing = (run && run.metrics && run.metrics.timing) || {};
  const phys = (run && run.metrics && run.metrics.physical) || {};
  const sig = (run && run.metrics && run.metrics.signoff) || {};
  const readiness = run ? evaluateReadiness({ run, config: signoffConfig, waivers }) : null;
  const rdMeta = readiness ? (READINESS_CHIP[readiness.classification] || READINESS_CHIP.NOT_EVALUATED) : READINESS_CHIP.NOT_EVALUATED;

  const isTop = !!block.isTop;
  const borderAccent = isTop ? "#818CF8" : "#2DD4BF";
  const lvsLabel = sig.lvsClean === true ? "Clean" : sig.lvsClean === false ? "Mismatch" : "-";

  const go = (page) => {
    if (onSelectAndOpen && run) {
      onSelectAndOpen(page, {
        projectId: project.id,
        designId: design.id,
        blockId: block.id,
        selectRunId: run.id,
      });
    } else if (onOpen) {
      onOpen(page);
    }
  };

  return (
    <div style={{
      background: "var(--bg-card)",
      borderRadius: 12,
      border: `1.5px solid ${borderAccent}`,
      padding: "16px 18px",
      display: "flex",
      flexDirection: "column",
      gap: 12,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
        <HierarchyBadge isTop={isTop} />
        <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "#eef2ff", color: "#4338ca" }}>
          OpenROAD / OpenLane
        </span>
        <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "#f1f5f9", color: "#475569" }}>
          sky130A · Signoff
        </span>
        <span style={{ marginLeft: "auto" }}>
          <Chip meta={rdMeta} title="Signoff evidence readiness" />
        </span>
      </div>

      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <Boxes size={15} color={isTop ? "#4F46E5" : "#0D9488"} />
          <span style={{ fontSize: 16, fontWeight: 800, fontFamily: "monospace", color: "var(--text-primary)" }}>
            {block.name}
          </span>
          {run && (
            <span style={{ fontSize: 11, fontFamily: "monospace", color: "var(--text-faint)" }}>
              ({run.id})
            </span>
          )}
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>
          {isTop
            ? "Top-level Caravel harness wrapper integrating the user macro, padframe IO, PDN, RC-extracted STA, Magic DRC, Netgen LVS, and vccd1 IR-drop checks."
            : "Block-level user project macro (OpenLane hardening flow): synthesis, floorplan, placement, CTS, routing, RC-extracted STA, Magic DRC, Netgen LVS, and antenna check."}
        </div>
      </div>

      {run ? (
        <div style={{
          display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(95px, 1fr))", gap: 8,
          background: "var(--bg-subtle)", border: "1px solid var(--border-subtle)", borderRadius: 10, padding: "10px 12px",
        }}>
          {[
            ["Setup WNS", qor.wns !== undefined ? `${fmtNum(qor.wns)} ns` : "-", qor.wns < 0 ? C.error.mid : C.note.mid],
            ["Hold WNS", timing.holdWns !== undefined ? `${fmtNum(timing.holdWns)} ns` : "-", timing.holdWns < 0 ? C.error.mid : C.note.mid],
            ["Magic DRC", phys.drcViolations !== undefined ? String(phys.drcViolations) : "-", phys.drcViolations > 0 ? C.error.mid : C.note.mid],
            ["Netgen LVS", lvsLabel, sig.lvsClean === true ? C.note.mid : sig.lvsClean === false ? C.error.mid : "var(--text-muted)"],
            ["Antenna", phys.antennaViolations !== undefined ? String(phys.antennaViolations) : "-", phys.antennaViolations > 0 ? C.warning.mid : C.note.mid],
            ["Power", qor.dynamicPower !== undefined ? `${fmtNum(qor.dynamicPower)} mW` : "-", "var(--text-primary)"],
            ["Wire Length", phys.wireLength !== undefined ? Number(phys.wireLength).toLocaleString() : "-", "var(--text-secondary)"],
            ["Artifacts", String((run.artifacts && run.artifacts.length) || 0), "#378ADD"],
          ].map(([k, v, color]) => (
            <div key={k}>
              <div style={{ fontSize: 9, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.5 }}>{k}</div>
              <div style={{ fontSize: 13, fontWeight: 800, fontFamily: "monospace", color, marginTop: 2 }}>{v}</div>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "10px 12px", background: "var(--bg-subtle)", borderRadius: 8 }}>
          No run ingested for this block yet.
        </div>
      )}

      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: "auto" }}>
        <button
          type="button"
          disabled={!run}
          onClick={() => go("logs")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8, border: "none",
            background: "#0f172a", color: "#f8fafc", fontSize: 11.5, fontWeight: 700, cursor: run ? "pointer" : "not-allowed", opacity: run ? 1 : 0.6,
          }}
        >
          <FileText size={12} /> Inspect Logs
        </button>
        <button
          type="button"
          disabled={!run}
          onClick={() => go("timing")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)",
            color: "var(--btn-secondary-fg)", fontSize: 11.5, fontWeight: 600, cursor: run ? "pointer" : "not-allowed", opacity: run ? 1 : 0.6,
          }}
        >
          <Clock size={12} /> Inspect Timing
        </button>
        <button
          type="button"
          disabled={!run}
          onClick={() => go("overview")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)",
            color: "var(--btn-secondary-fg)", fontSize: 11.5, fontWeight: 600, cursor: run ? "pointer" : "not-allowed", opacity: run ? 1 : 0.6,
          }}
        >
          <Activity size={12} /> Overview
        </button>
        <button
          type="button"
          onClick={() => onOpen("workspace")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)",
            color: "var(--btn-secondary-fg)", fontSize: 11.5, fontWeight: 600, cursor: "pointer",
          }}
        >
          <Database size={12} /> Open Workspace
        </button>
        <button
          type="button"
          onClick={() => onOpen("signoff")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)",
            color: "var(--btn-secondary-fg)", fontSize: 11.5, fontWeight: 600, cursor: "pointer",
          }}
        >
          <ShieldCheck size={12} /> Open Signoff
        </button>
      </div>
    </div>
  );
}

function ScenarioCard({ sc, onLive, onAnalyze, onTiming, busyId, added, onAdd }) {
  const st = STATUS_CHIP[sc.expected.status] || STATUS_CHIP.completed;
  const gt = GATE_CHIP[sc.expected.gate] || GATE_CHIP.NOT_EVALUATED;
  const rd = READINESS_CHIP[sc.expected.readiness] || READINESS_CHIP.NOT_EVALUATED;
  const busy = busyId === sc.id;
  const done = added[sc.id];

  return (
    <div style={{ background: "var(--bg-card)", borderRadius: 12, border: "1px solid var(--border-color)", padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "#eef2ff", color: "#4338ca", whiteSpace: "nowrap" }}>
          {TOOL_LABEL[sc.tool] || sc.tool}
        </span>
        <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "#f1f5f9", color: "#475569", whiteSpace: "nowrap" }}>
          {STAGE_LABEL[sc.stage] || sc.stage}
        </span>
        <span style={{ flex: 1 }} />
        <Chip meta={st} title="Run execution status" />
        <Chip meta={gt} title="Expected gate verdict" />
        <Chip meta={rd} title="Expected signoff readiness" />
      </div>

      <div>
        <div style={{ fontSize: 14.5, fontWeight: 700, color: "var(--text-primary)" }}>{sc.title}</div>
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3, lineHeight: 1.45 }}>{sc.description}</div>
      </div>

      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
        {sc.tags.map((t) => (
          <span key={t} style={{ fontSize: 10, color: "#64748b", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 20, padding: "1px 8px" }}>
            {t}
          </span>
        ))}
      </div>

      {sc.tryThis && (
        <div style={{ fontSize: 11, color: "#374151", background: "#f8fafc", border: "1px solid #eef2f7", borderRadius: 8, padding: "8px 11px", lineHeight: 1.5 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.7, marginBottom: 4 }}>What to try</div>
          {sc.tryThis.map((t, i) => (
            <div key={i} style={{ display: "flex", gap: 5 }}>
              <ChevronRight size={11} style={{ flexShrink: 0, marginTop: 2, color: "#378ADD" }} />{t}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 7, marginTop: "auto", flexWrap: "wrap" }}>
        <button onClick={() => onLive(sc.id)}
          style={{
            display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8, border: "none",
            background: "#0f172a", color: "#f8fafc", fontSize: 11.5, fontWeight: 700, cursor: "pointer",
          }}>
          <Play size={12} /> Live stream
        </button>
        <button onClick={() => onAdd(sc)} disabled={busy || done}
          style={{
            display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid #e2e8f0", background: done ? "#EAF3DE" : "#fff",
            color: done ? "#27500A" : "#374151", fontSize: 11.5, fontWeight: 600, cursor: busy ? "wait" : "pointer",
          }}>
          {busy ? <Loader size={12} /> : done ? <CheckCircle size={12} /> : <Database size={12} />}
          {done ? "Added to workspace" : "Add to workspace"}
        </button>
        <button onClick={() => onAnalyze(sc)}
          style={{
            display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
            border: "1px solid #e2e8f0", background: "#fff", color: "#374151", fontSize: 11.5, fontWeight: 600, cursor: "pointer",
          }}>
          <FileText size={12} /> Log analyzer
        </button>
        {sc.timingReport && (
          <button onClick={() => onTiming(sc)}
            style={{
              display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8,
              border: "1px solid #e2e8f0", background: "#fff", color: "#374151", fontSize: 11.5, fontWeight: 600, cursor: "pointer",
            }}>
            <Clock size={12} /> Timing report
          </button>
        )}
      </div>
    </div>
  );
}

export default function DemoLabPage({ onLive, onAnalyze, onTiming, onOpen, onSelectAndOpen }) {
  const [caravelState, setCaravelState] = useState({ loading: true, project: null, design: null, items: [] });
  const [seeding, setSeeding] = useState(false);
  const [showScenarios, setShowScenarios] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [added, setAdded] = useState({});
  const [error, setError] = useState(null);

  const loadCaravel = useCallback(async () => {
    setCaravelState((s) => ({ ...s, loading: true }));
    try {
      await ensureRealDataSeeded().catch(() => {});
      const projects = await listProjects();
      const project = projects.find((p) => p.name === CARAVEL_PROJECT_NAME) || null;
      if (!project) {
        setCaravelState({ loading: false, project: null, design: null, items: [] });
        return;
      }
      const designs = await listDesignsByProject(project.id);
      const design = designs.find((d) => d.name.toLowerCase() === CARAVEL_DESIGN_NAME) || designs[0] || null;
      if (!design) {
        setCaravelState({ loading: false, project, design: null, items: [] });
        return;
      }
      const rawBlocks = await listBlocksByDesign(design.id);
      const blocks = [...rawBlocks].sort((a, b) => {
        if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });
      const items = [];
      for (const block of blocks) {
        const ordered = orderRuns(await listRunsByBlock(block.id));
        const latest = ordered.length ? ordered[ordered.length - 1] : null;
        const fullRun = latest ? await loadRun(latest.id).catch(() => latest) : null;
        const [gateCfg, blockWaivers] = fullRun
          ? await Promise.all([
              fullRun.stage ? getGateConfig(block.id, fullRun.stage).catch(() => null) : Promise.resolve(null),
              listWaivers({ blockId: block.id }).catch(() => []),
            ])
          : [null, []];
        items.push({
          block,
          run: fullRun,
          signoffConfig: gateCfg && gateCfg.policy && gateCfg.policy.signoff,
          waivers: blockWaivers,
        });
      }
      setCaravelState({ loading: false, project, design, items });
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
      setCaravelState((s) => ({ ...s, loading: false }));
    }
  }, []);

  useEffect(() => {
    loadCaravel();
  }, [loadCaravel]);

  const handleLoadCaravel = async () => {
    setSeeding(true);
    setError(null);
    try {
      await seedRealCaravelProject();
      await loadCaravel();
      window.dispatchEvent(new CustomEvent("vlsi-hub:workspace-changed", { detail: { resetRun: true } }));
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
    } finally {
      setSeeding(false);
    }
  };

  const addToWorkspace = async (sc) => {
    setBusyId(sc.id);
    setError(null);
    try {
      let projects = await listProjects();
      let proj = projects[0];
      if (!proj) {
        proj = await createProject({ name: "Workspace", description: "Local VLSI Hub project" });
      }
      let designs = await listDesignsByProject(proj.id);
      let design = designs[0];
      if (!design) {
        design = await createDesign({ projectId: proj.id, name: "custom_design" });
      }
      const block = await getOrCreateTopBlock(design.id, "TOP");
      const files = [{ name: sc.filename, content: sc.log }];
      if (sc.timingReport) files.push({ name: "timing.rpt", content: sc.timingReport });
      await ingestRun({
        projectId: proj.id,
        designId: design.id,
        blockId: block.id,
        stage: sc.stage,
        tool: sc.tool,
        status: sc.expected.status,
        id: `replay-${sc.id}-${Date.now().toString(36)}`,
        files,
      });
      await setGateConfig({
        blockId: block.id,
        stage: sc.stage,
        targets: sc.targets || {},
        baselineRules: sc.baselineRules || [],
      });
      setAdded((s) => ({ ...s, [sc.id]: true }));
      window.dispatchEvent(new CustomEvent("vlsi-hub:workspace-changed", { detail: { resetRun: true } }));
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const explore = [
    { id: "overview",    icon: <Activity size={12} />,     label: "Overview" },
    { id: "workspace",   icon: <Database size={12} />,     label: "Workspace" },
    { id: "live",        icon: <Radio size={12} />,        label: "Live Run" },
    { id: "logs",        icon: <FileText size={12} />,     label: "Log Analyzer" },
    { id: "timing",      icon: <Clock size={12} />,        label: "Timing Viewer" },
    { id: "compare",     icon: <GitCompare size={12} />,   label: "Run Comparison" },
    { id: "qor",         icon: <BarChart2 size={12} />,    label: "QoR Trends" },
    { id: "signoff",     icon: <ShieldCheck size={12} />,  label: "Signoff" },
    { id: "experiments", icon: <FlaskConical size={12} />, label: "Experiments" },
    { id: "constraints", icon: <Microscope size={12} />,   label: "Constraints" },
    { id: "advisor",     icon: <Zap size={12} />,          label: "Fixes Advisor" },
  ];

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: "var(--text-primary)", margin: 0 }}>Real Silicon Lab</h1>
          <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "3px 0 0" }}>
            Open-source Efabless Caravel Sky130 silicon signoff runs - Block-Level macro vs Top-Level wrapper under a single design.
          </p>
        </div>
        <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
          {explore.map((e) => (
            <button key={e.id} onClick={() => onOpen(e.id)}
              style={{
                display: "flex", alignItems: "center", gap: 5, padding: "6px 11px", borderRadius: 8,
                border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)",
                color: "var(--btn-secondary-fg)", fontSize: 11, fontWeight: 600, cursor: "pointer",
              }}>
              {e.icon}{e.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div style={{ background: C.error.bg, border: `1px solid ${C.error.border}`, borderRadius: 8, padding: "8px 14px", fontSize: 12, color: C.error.fg, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
          <AlertCircle size={13} /> {error}
        </div>
      )}

      {/* Primary View: Real Caravel Sky130 Block-Level vs Top-Level */}
      <div style={{
        background: "var(--bg-card)", border: "1px solid var(--border-color)", borderRadius: 12,
        padding: "14px 18px", marginBottom: 16,
      }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Layers size={16} color="#378ADD" />
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>
              {CARAVEL_PROJECT_NAME}
            </span>
            <span style={{ fontSize: 11, fontFamily: "monospace", color: "var(--text-secondary)", background: "var(--bg-subtle)", border: "1px solid var(--border-color)", borderRadius: 6, padding: "2px 8px" }}>
              design: {CARAVEL_DESIGN_NAME}
            </span>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: "#0F766E", background: "#CCFBF1", border: "1px solid #5EEAD4", borderRadius: 20, padding: "2px 8px" }}>
              sky130A · Real OpenLane Artifacts
            </span>
          </div>
          {!caravelState.project && !caravelState.loading && (
            <button
              type="button"
              onClick={handleLoadCaravel}
              disabled={seeding}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 14px", borderRadius: 8,
                border: "none", background: "var(--btn-primary-bg)", color: "var(--btn-primary-fg)",
                fontSize: 12, fontWeight: 600, cursor: seeding ? "wait" : "pointer",
              }}
            >
              {seeding ? <Loader size={13} /> : <Database size={13} />}
              Load Real Caravel (Block + Top)
            </button>
          )}
        </div>

        {caravelState.loading ? (
          <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "24px 0", textAlign: "center" }}>
            Loading Caravel Sky130 runs...
          </div>
        ) : caravelState.items.length === 0 ? (
          <div style={{ border: "1px dashed var(--border-strong)", borderRadius: 10, padding: "28px 18px", textAlign: "center", color: "var(--text-muted)", fontSize: 12.5 }}>
            Real Caravel Sky130 data is not currently in IndexedDB. Click <strong>Load Real Caravel (Block + Top)</strong> above to ingest the OpenLane artifacts from <code>examples/caravel/</code>.
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 14 }}>
            {caravelState.items.map(({ block, run, signoffConfig, waivers }) => (
              <CaravelBlockCard
                key={block.id}
                project={caravelState.project}
                design={caravelState.design}
                block={block}
                run={run}
                signoffConfig={signoffConfig}
                waivers={waivers}
                onSelectAndOpen={onSelectAndOpen}
                onOpen={onOpen}
              />
            ))}
          </div>
        )}
      </div>

      {/* Secondary collapsible section: Live Stream Replay Scenarios */}
      <div style={{ background: "var(--bg-card)", border: "1px solid var(--border-color)", borderRadius: 12, padding: "12px 18px" }}>
        <button
          type="button"
          onClick={() => setShowScenarios((s) => !s)}
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%",
            background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left",
          }}
        >
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)" }}>
              Live Stream Replay Scenarios ({SCENARIOS.length})
            </div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
              Optional synthetic log streams for testing Live Run streaming, gate verdicts, and ad-hoc log parsing (never preloaded into Workspace).
            </div>
          </div>
          <ChevronDown size={16} color="var(--text-muted)" style={{ transform: showScenarios ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
        </button>

        {showScenarios && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 12, marginTop: 14 }}>
            {SCENARIOS.map((sc) => (
              <ScenarioCard
                key={sc.id}
                sc={sc}
                onLive={onLive}
                onAnalyze={onAnalyze}
                onTiming={onTiming}
                busyId={busyId}
                added={added}
                onAdd={addToWorkspace}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
