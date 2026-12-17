// Workspace page - persistent projects, designs, blocks, runs, baselines and
// QoR targets backed by IndexedDB (src/storage/*). Read-only session UI stays
// in App.jsx; this page owns the storage-backed workflow.
//   Project → Design → Block → Runs → baseline / QoR targets → compare.

import { useState, useCallback, useEffect, useMemo } from "react";
import {
  Folder, FolderOpen, FileText, Plus, Trash2, Upload, ChevronRight, X,
  CheckCircle, AlertCircle, Target, GitCompare,
  Layers, Database, Boxes, Search, Download, ShieldAlert,
} from "lucide-react";

import {
  createProject, listProjects, listDesignsByProject, listBlocksByDesign,
  listRunsByBlock, loadRun, orderRuns,
  ingestRun, getBaseline,
  setTargets, getTargets, setGateConfig, listArtifactsByRun, loadArtifactBytes,
  deleteRun, updateRunTags,
  listWaivers, createWaiver, revokeWaiver,
  clearWorkspaceData, subscribeConnection, runDisplayName, formatDurationSec,
} from "./storage/dataSource.js";
import { StorageError } from "./storage/index.js";
import { HierarchyBadge } from "./components/ui.jsx";
import { compareRuns, RUN_CLASS, METRIC_CLASS } from "./analysis/comparison/index.js";
import { correlateRuns, STRENGTH } from "./analysis/correlation/index.js";
import { evaluateGate } from "./analysis/gates/index.js";
import { evaluateReadiness, findMatchingWaiver, isWaiverActive } from "./analysis/signoff/index.js";
import { buildSignoffPacket, formatSignoffMarkdown, formatSignoffHtml } from "./analysis/export/index.js";
import { promoteBaseline, finalizeRunGates, listAuditEvents } from "./workflow/index.js";
import GatePanel from "./GatePanel.jsx";
import WorkflowPanel from "./WorkflowPanel.jsx";
import PhysicalDesignPanel from "./PhysicalDesignPanel.jsx";
import SignoffCard from "./SignoffCard.jsx";
import GovernanceBar from "./components/governance/GovernanceBar.jsx";
import WaiversPanel from "./components/governance/WaiversPanel.jsx";
import PolicySettingsModal from "./components/governance/PolicySettingsModal.jsx";
import TeamServerModal from "./components/governance/TeamServerModal.jsx";
import StorageMaintenanceCard from "./components/governance/StorageMaintenanceCard.jsx";
import { getCurrentActor, downloadTextFile } from "./components/governance/actorConnection.js";
import {
  CARAVEL_PROJECT_NAME,
  seedRealCaravelProject,
  ensureRealDataSeeded,
} from "./realData/caravelBootstrap.js";

const C = {
  error:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  warning: { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  info:    { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note:    { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
};
const STAGE_LABEL = {
  rtl:"RTL", synthesis:"Synthesis", floorplan:"Floorplan", placement:"Placement",
  cts:"CTS", routing:"Routing", sta:"STA", signoff:"Signoff",
};
const STAGE_ORDER = ["rtl","synthesis","floorplan","placement","cts","routing","sta","signoff"];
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

function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  return d.toLocaleString(undefined, { month:"short", day:"numeric", hour:"2-digit", minute:"2-digit" });
}
function fmtNum(v, digits=3) {
  return v === undefined || v === null || isNaN(v) ? "-" : Number(v).toFixed(digits);
}
function errMessage(e) {
  if (e instanceof StorageError) return `${e.code}: ${e.message}`;
  if (e && e.message) return String(e.message);
  return "Something went wrong.";
}

// ── Project tree / workspace header ─────────────────────────────────────────────

function ProjectTree({ projects, selected, selectedBlock, onSelect, onSelectBlock, onReload, refreshKey = 0 }) {
  const [open, setOpen] = useState({});
  const [designs, setDesigns] = useState({});
  const [blocks, setBlocks] = useState({});
  const [loading, setLoading] = useState({});

  const loadDesigns = useCallback(async (projectId) => {
    setLoading((s) => ({ ...s, [projectId]: true }));
    try {
      const ds = await listDesignsByProject(projectId);
      setDesigns((s) => ({ ...s, [projectId]: ds }));
      const blk = {};
      for (const d of ds) {
        const raw = await listBlocksByDesign(d.id);
        blk[d.id] = [...raw].sort((a, b) => {
          if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
          return String(a.name || "").localeCompare(String(b.name || ""));
        });
      }
      setBlocks((s) => ({ ...s, ...blk }));
    } catch (e) {
      // surface silently; refresh retries
    } finally {
      setLoading((s) => ({ ...s, [projectId]: false }));
    }
  }, []);

  useEffect(() => {
    if (selected && selected.id) {
      setOpen((s) => (s[selected.id] ? s : { ...s, [selected.id]: true }));
      loadDesigns(selected.id);
    }
  }, [selected, refreshKey, loadDesigns]);

  const toggle = (id) => {
    setOpen((s) => {
      const next = { ...s, [id]: !s[id] };
      return next;
    });
    if (!designs[id] && !loading[id]) loadDesigns(id);
  };

  const selectProject = (p) => {
    onSelect(p);
    if (!open[p.id]) {
      setOpen((s) => ({ ...s, [p.id]: true }));
      loadDesigns(p.id);
    }
  };

  const selectBlock = (p, b) => {
    onSelectBlock(p, b);
    if (!open[p.id]) {
      setOpen((s) => ({ ...s, [p.id]: true }));
      loadDesigns(p.id);
    }
  };

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
      {projects.map((p) => {
        const isSel = selected?.id === p.id;
        return (
          <div key={p.id}>
            <div style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 8px", borderRadius:8,
              cursor:"pointer", background:isSel ? "var(--bg-selected)" : "transparent",
              border:`1px solid ${isSel ? "var(--accent-primary)" : "transparent"}` }}>
              <button onClick={() => toggle(p.id)} style={{ border:"none", background:"none", cursor:"pointer", padding:0, display:"flex", color:"var(--text-faint)" }}>
                {open[p.id] ? <ChevronRight size={12} style={{ transform:"rotate(90deg)" }}/> : <ChevronRight size={12}/>}
              </button>
              {open[p.id] ? <FolderOpen size={14} color="#378ADD"/> : <Folder size={14} color="#378ADD"/>}
              <button onClick={() => selectProject(p)} style={{ border:"none", background:"none", cursor:"pointer", flex:1, minWidth:0, textAlign:"left", padding:"1px 0",
                fontSize:12, fontWeight:isSel?700:500, color:isSel?"var(--accent-primary-fg)":"var(--text-secondary)", display:"flex", alignItems:"center", gap:6 }}>
                <span style={{ overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", minWidth:0 }}>{p.name}</span>
                {p.name === CARAVEL_PROJECT_NAME && (
                  <span style={{ flexShrink:0, fontSize:8, color:"#0F766E", background:"#CCFBF1", border:"1px solid #5EEAD4", padding:"1px 5px", borderRadius:10, fontWeight:700 }}>
                    {p.technologyNode || "sky130A"}
                  </span>
                )}
              </button>
            </div>
            {open[p.id] && (
              <div style={{ paddingLeft:22, display:"flex", flexDirection:"column", gap:3, marginTop:2 }}>
                {(designs[p.id]||[]).length===0 && !loading[p.id] &&
                  <div style={{ fontSize:11, color:"#9ca3af", padding:"3px 8px" }}>No designs yet - import a run below.</div>}
                {(designs[p.id]||[]).map((d) => {
                  const dBlocks = blocks[d.id] || [];
                  const topBlocks = dBlocks.filter((b) => b.isTop);
                  const macroBlocks = dBlocks.filter((b) => !b.isTop);
                  const renderBlockBtn = (b) => {
                    const isBlockSel = selectedBlock && selectedBlock.id === b.id;
                    const badgeStyle = b.isTop
                      ? { bg: "#E0E7FF", fg: "#3730A3", border: "#A5B4FC", label: "TOP" }
                      : { bg: "#CCFBF1", fg: "#0F766E", border: "#5EEAD4", label: "BLOCK" };
                    return (
                      <button
                        key={b.id}
                        onClick={() => selectBlock(p, b)}
                        style={{ padding:"3px 0", border:"none", background:"none", cursor:"pointer", display:"flex", alignItems:"center", gap:5, width:"100%", textAlign:"left", color:"var(--text-muted)" }}>
                        <Boxes size={10}/>
                        <span style={{
                          fontSize:11,
                          fontWeight:isBlockSel ? 700 : 500,
                          color:isBlockSel ? "var(--accent-primary-fg)" : "var(--text-muted)",
                          background:isBlockSel ? "var(--bg-selected)" : "transparent",
                          borderRadius:6, padding:"1px 6px",
                          overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap",
                        }}>
                          {b.name}
                        </span>
                        <span style={{
                          marginLeft:"auto", fontSize:8.5, fontWeight:800, padding:"1px 5px", borderRadius:999,
                          background:badgeStyle.bg, color:badgeStyle.fg, border:`1px solid ${badgeStyle.border}`,
                          flexShrink:0,
                        }}>
                          {badgeStyle.label}
                        </span>
                      </button>
                    );
                  };
                  return (
                    <div key={d.id} style={{ padding:"4px 8px", fontSize:11 }}>
                      <button
                        onClick={() => {
                          const bl = dBlocks[0];
                          if (bl) selectBlock(p, bl);
                        }}
                        style={{ border:"none", background:"none", cursor:"pointer", padding:0, display:"flex", alignItems:"center", gap:5, width:"100%", textAlign:"left", fontSize:11 }}>
                        <Layers size={11} color="#7F77DD"/>
                        <span style={{ fontWeight:600, color:selectedBlock && selectedBlock.designId === d.id ? "var(--accent-primary-fg)" : "var(--text-muted)" }}>{d.name}</span>
                      </button>
                      <div style={{ paddingLeft:14, marginTop:4, display:"flex", flexDirection:"column", gap:4 }}>
                        {topBlocks.length > 0 && (
                          <div>
                            <div style={{ fontSize:8.5, fontWeight:800, color:"#3730A3", textTransform:"uppercase", letterSpacing:0.6, marginBottom:1 }}>
                              TOP LEVEL
                            </div>
                            {topBlocks.map(renderBlockBtn)}
                          </div>
                        )}
                        {macroBlocks.length > 0 && (
                          <div>
                            <div style={{ fontSize:8.5, fontWeight:800, color:"#0F766E", textTransform:"uppercase", letterSpacing:0.6, marginBottom:1 }}>
                              BLOCK LEVEL
                            </div>
                            {macroBlocks.map(renderBlockBtn)}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Import dialog ───────────────────────────────────────────────────────────────

function ImportDialog({ project, design, block, onClose, onImported }) {
  const [name, setName] = useState("");
  const [stage, setStage] = useState("synthesis");
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const pick = (list) => {
    const out = [];
    for (const f of list) out.push({ file: f });
    setFiles((prev) => [...prev, ...out]);
  };

  const ingest = async () => {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    try {
      const fileInputs = files.map(({ file }) => {
        if (typeof file.content === "string" || file.content instanceof ArrayBuffer || ArrayBuffer.isView(file.content)) {
          return { name: file.name, content: file.content };
        }
        return null;
      });
      if (fileInputs.some((x) => x === null)) {
        // still reading? read now
        const readAll = await Promise.all(files.map(async ({ file }) => {
          const buf = await file.arrayBuffer();
          return { name: file.name, content: buf };
        }));
        await ingestRun({
          projectId: project.id,
          designId: design ? design.id : undefined,
          blockId: block ? block.id : undefined,
          stage,
          tool: undefined,
          startedAt: new Date().toISOString(),
          files: readAll,
        });
      } else {
        await ingestRun({
          projectId: project.id,
          designId: design ? design.id : undefined,
          blockId: block ? block.id : undefined,
          stage,
          tool: undefined,
          startedAt: new Date().toISOString(),
          files: fileInputs,
        });
      }
      onImported();
      onClose();
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(15,23,42,0.4)", zIndex:50, display:"flex", alignItems:"center", justifyContent:"center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background:"#fff", borderRadius:14, width:520, maxWidth:"92vw", maxHeight:"84vh", overflowY:"auto", padding:"20px 24px" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:14 }}>
          <div style={{ fontSize:15, fontWeight:700, color:"#111" }}>Import run</div>
          <button onClick={onClose} style={{ border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><X size={16}/></button>
        </div>

        <div style={{ marginBottom:12, fontSize:12, color:"#6b7280" }}>
          Project <strong>{project.name}</strong>
          {design && <> → Design <strong>{design.name}</strong></>}
          {block && <> → Block <strong>{block.name}</strong></>}
        </div>

        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:12 }}>
          <div>
            <div style={{ fontSize:11, fontWeight:600, color:"#374151", marginBottom:4 }}>Stage</div>
            <select value={stage} onChange={(e) => setStage(e.target.value)}
              style={{ width:"100%", padding:"6px 10px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, background:"#fafafa", color:"#374151" }}>
              {STAGE_ORDER.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]||s}</option>)}
            </select>
          </div>
          <div>
            <div style={{ fontSize:11, fontWeight:600, color:"#374151", marginBottom:4 }}>Run name (optional)</div>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="RUN_001"
              style={{ width:"100%", padding:"6px 10px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, boxSizing:"border-box" }}/>
          </div>
        </div>

        <div onClick={() => fileInputRef.current.click()}
          style={{ border:"2px dashed #cbd5e1", borderRadius:10, padding:"18px", textAlign:"center", cursor:"pointer", background:"#f9fafb", marginBottom:10 }}>
          <Upload size={18} color="#9ca3af" style={{ marginBottom:4 }}/>
          <div style={{ fontSize:12, fontWeight:600, color:"#374151" }}>Click to add EDA files (.log .rpt .txt .csv .sdc .errors .warnings)</div>
          <div style={{ fontSize:10, color:"#9ca3af", marginTop:2 }}>Auto-detected: DC, Genus, PrimeTime, ICC2, Innovus, OpenLane</div>
          <input ref={fileInputRef} type="file" multiple accept=".log,.rpt,.txt,.csv,.sdc,.errors,.warnings"
            style={{ display:"none" }}
            onChange={(e) => { pick(Array.from(e.target.files)); e.target.value=""; }}/>
        </div>

        {files.length>0 && (
          <div style={{ display:"flex", flexDirection:"column", gap:4, marginBottom:10 }}>
            {files.map((f, i) => (
              <div key={i} style={{ display:"flex", alignItems:"center", gap:6, fontSize:11, color:"#374151", background:"#f9fafb", borderRadius:6, padding:"5px 9px" }}>
                <FileText size={12} color="#378ADD"/>
                <span style={{ fontFamily:"monospace", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", flex:1 }}>{f.file.name}</span>
                <button onClick={() => setFiles((p) => p.filter((_, j) => j !== i))} style={{ border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><X size={11}/></button>
              </div>
            ))}
          </div>
        )}

        {error && <div style={{ fontSize:11, color:C.error.fg, background:C.error.bg, border:`1px solid ${C.error.border}`, borderRadius:6, padding:"6px 10px", marginBottom:10, display:"flex", alignItems:"center", gap:6 }}><AlertCircle size={12}/>{error}</div>}

        <div style={{ display:"flex", justifyContent:"flex-end", gap:8 }}>
          <button onClick={onClose} style={{ padding:"7px 14px", borderRadius:8, border:"1px solid #e2e8f0", background:"#f1f5f9", color:"#374151", fontSize:12, fontWeight:600, cursor:"pointer" }}>Cancel</button>
          <button onClick={ingest} disabled={!files.length||busy}
            style={{ padding:"7px 16px", borderRadius:8, border:"none", background:files.length&&!busy?"#0f172a":"#e2e8f0", color:files.length&&!busy?"#f8fafc":"#9ca3af", fontSize:12, fontWeight:600, cursor:files.length&&!busy?"pointer":"default", display:"flex", alignItems:"center", gap:6 }}>
            {busy ? "Importing…" : <><Upload size={12}/>Import run</>}
          </button>
        </div>
      </div>
    </div>
  );
}
const fileInputRef = { current: null };

// ── Run list / detail ───────────────────────────────────────────────────────────

function RunHistory({ project, design, block, runs, selectedId, onSelect, onDeleted }) {
  const ordered = orderRuns(runs);
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
      {ordered.length===0 && <div style={{ fontSize:12, color:"#9ca3af", padding:"8px 2px" }}>No runs yet for this block.</div>}
      {ordered.map((r) => (
        <div key={r.id} onClick={() => onSelect(r.id)}
          style={{ display:"flex", alignItems:"center", gap:8, padding:"7px 11px", borderRadius:8, cursor:"pointer",
            background:selectedId===r.id ? "var(--bg-selected)" : "var(--bg-subtle)",
            border:`1px solid ${selectedId===r.id ? "var(--accent-primary)" : "var(--border-color)"}` }}>
          <div style={{ width:8, height:8, borderRadius:"50%", background:r.status==="failed" ? C.error.mid : r.status==="running" ? C.warning.mid : C.note.mid, flexShrink:0 }}/>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:12, fontWeight:700, color:"var(--text-primary)", fontFamily:"monospace", display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
              {r.id}
              {r.stage && <span style={{ fontSize:9, color:"var(--accent-primary-fg)", background:"var(--accent-primary-bg)", padding:"1px 6px", borderRadius:10, fontWeight:600 }}>{STAGE_LABEL[r.stage]||r.stage}</span>}
            </div>
            <div style={{ fontSize:10, color:"var(--text-muted)", marginTop:1, display:"flex", alignItems:"center", gap:6 }}>
              <span>{TOOL_LABEL[r.tool]||r.tool}</span>
              <span>·</span>
              <span>{fmtTime(r.startedAt||r.createdAt)}</span>
              {r.filename && <><span>·</span><span style={{ fontFamily:"monospace", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", maxWidth:140 }}>{r.filename}</span></>}
            </div>
          </div>
          {r.metrics?.qor?.wns !== undefined && (
            <span style={{ fontSize:11, fontWeight:700, fontFamily:"monospace", color:(r.metrics.qor.wns<0)?C.error.mid:C.note.mid }}>{fmtNum(r.metrics.qor.wns)}</span>
          )}
          <button onClick={(e) => { e.stopPropagation(); onDeleted(r.id); }} title="Delete run"
            style={{ border:"none", background:"none", cursor:"pointer", color:"#cbd5e1", padding:2 }}><Trash2 size={12}/></button>
        </div>
      ))}
    </div>
  );
}

function MetricRow({ label, value, target, color }) {
  const meets = target !== undefined && target !== null && value !== undefined && value !== null
    ? (target >= 0 ? value <= target : value <= target)
    : null;
  return (
    <div style={{ display:"flex", alignItems:"center", gap:8, padding:"5px 0", borderBottom:"1px solid var(--border-row)" }}>
      <span style={{ flex:1, fontSize:11, color:"var(--text-muted)", fontFamily:"monospace" }}>{label}</span>
      <span style={{ fontSize:12, fontWeight:700, color, fontFamily:"monospace" }}>{fmtNum(value)}</span>
      {target !== undefined && target !== null && (
        <span style={{ fontSize:10, color:"var(--text-faint)", fontFamily:"monospace" }}>
          target {fmtNum(target)}
          {meets !== null && (meets ? <CheckCircle size={11} color={C.note.mid} style={{ verticalAlign:"-2", marginLeft:4 }}/> : <AlertCircle size={11} color={C.warning.mid} style={{ verticalAlign:"-2", marginLeft:4 }}/>)}
        </span>
      )}
    </div>
  );
}

// ── Tags editor (experiments.md §3) ────────────────────────────────────────────

function TagEditor({ initialTags, onSave }) {
  const [tags, setTags] = useState(initialTags || []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const add = () => {
    const t = draft.trim().replace(/^#/, "");
    if (t && !tags.includes(t)) setTags((prev) => [...prev, t]);
    setDraft("");
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSave(tags);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom:12 }}>
      <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:5 }}>
        Tags
      </div>
      <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
        {(tags.length===0) && <span style={{ fontSize:11, color:"#9ca3af" }}>No tags.</span>}
        {tags.map((t) => (
          <span key={t} style={{ display:"inline-flex", alignItems:"center", gap:4, fontSize:10, fontWeight:600,
            color:C.info.fg, background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:10, padding:"2px 8px" }}>
            {t}
            <button onClick={() => setTags((prev) => prev.filter((x) => x !== t))} title="Remove tag"
              style={{ border:"none", background:"none", cursor:"pointer", color:C.info.fg, padding:0, display:"flex" }}>
              <X size={9}/>
            </button>
          </span>
        ))}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key==="Enter") add(); }}
          placeholder="experiment:util75"
          style={{ width:140, padding:"4px 8px", border:"1px solid var(--border-color)", borderRadius:6, fontSize:11, fontFamily:"monospace", background:"var(--bg-input)", color:"var(--text-primary)" }}/>
        <button onClick={add} style={{ padding:"4px 10px", borderRadius:6, border:"1px solid var(--btn-secondary-border)", background:"var(--btn-secondary-bg)", color:"var(--btn-secondary-fg)", fontSize:10, fontWeight:600, cursor:"pointer" }}>
          Add
        </button>
        <button onClick={save} disabled={busy} style={{ padding:"4px 10px", borderRadius:6, border:"none", background:busy?"var(--bg-muted)":"var(--btn-primary-bg)", color:busy?"var(--text-faint)":"var(--btn-primary-fg)", fontSize:10, fontWeight:600, cursor:busy?"default":"pointer" }}>
          {busy ? "Saving…" : "Save tags"}
        </button>
      </div>
      <div style={{ fontSize:10, color:"#9ca3af", marginTop:3 }}>
        Tags prefixed <span style={{ fontFamily:"monospace" }}>experiment:</span>, <span style={{ fontFamily:"monospace" }}>exp:</span> or <span style={{ fontFamily:"monospace" }}>group:</span> group this run on the Experiments page.
      </div>
    </div>
  );
}

function targetNum(t, dotted, legacy) {
  const entry = t[dotted] !== undefined ? t[dotted] : t[legacy];
  if (entry === undefined || entry === null) return undefined;
  return typeof entry === "object" ? entry.value : entry;
}

function RunDetail({
  blockId,
  stage,
  run,
  baselineRun,
  targets,
  waivers = [],
  actor,
  onSetBaseline,
  onSetTargets,
  onSaveGateConfig,
  onCreateWaiver,
  onWaiveIssue,
  onExportSignoff,
  onViewArtifact,
  onSaveTags,
  onOpenSignoff,
  context = {},
}) {
  const qor = run.metrics?.qor || {};
  const timing = run.metrics?.timing || {};
  const t = targets?.targets || {};
  const isBaseline = baselineRun && baselineRun.id === run.id;

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
        <span style={{ fontSize:15, fontWeight:700, color:"var(--text-primary)", fontFamily:"monospace" }}>{runDisplayName(run, context)}</span>
        <span style={{ fontSize:10, color:"var(--text-muted)" }}>{STAGE_LABEL[run.stage]||run.stage} · {TOOL_LABEL[run.tool]||run.tool}{run.toolVersion?` v${run.toolVersion}`:""}</span>
        <span style={{ fontSize:10, color:"var(--text-faint)" }}>{fmtTime(run.startedAt||run.createdAt)}</span>
        {run.durationSec !== undefined && (
          <span style={{ fontSize:10, color:"var(--text-faint)" }}>elapsed {formatDurationSec(run.durationSec)}</span>
        )}
        {isBaseline && <span style={{ fontSize:9, background:C.info.bg, color:C.info.fg, padding:"1px 8px", borderRadius:10, border:`1px solid ${C.info.border}`, fontWeight:700 }}>BASELINE</span>}
      </div>

      {run.filename && <div style={{ fontSize:11, color:"var(--text-muted)", fontFamily:"monospace" }}>source: {run.filename}</div>}

      {onSaveTags && <TagEditor initialTags={run.tags} onSave={onSaveTags}/>}

      <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(95px, 1fr))", gap:8 }}>
        {[
          ["WNS", fmtNum(qor.wns), qor.wns<0 ? C.error.mid : C.note.mid],
          ["TNS", fmtNum(qor.tns), qor.tns<0 ? C.warning.mid : C.note.mid],
          ["NVP", qor.nvp ?? "-", qor.nvp>0 ? C.error.mid : C.note.mid],
          ["Area", qor.area ? String(qor.area) : "-", "var(--text-primary)"],
        ].map(([k,v,color]) => (
          <div key={k} style={{ background:"var(--bg-subtle)", border:"1px solid var(--border-subtle)", borderRadius:8, padding:"9px 12px", textAlign:"center", minWidth:0 }}>
            <div style={{ fontSize:9, fontWeight:700, color:"var(--text-faint)", textTransform:"uppercase", letterSpacing:0.6 }}>{k}</div>
            <div style={{ fontSize:17, fontWeight:800, color, fontFamily:"monospace", marginTop:2 }}>{v}</div>
          </div>
        ))}
      </div>

      <div style={{ display:"flex", gap:6, flexWrap:"wrap", alignItems:"center" }}>
        <button onClick={() => onSetTargets(run)} style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, border:"1px solid var(--btn-secondary-border)", background:"var(--btn-secondary-bg)", color:"var(--btn-secondary-fg)", fontSize:11, fontWeight:600, cursor:"pointer" }}>
          <Target size={11}/> Copy metrics as QoR targets
        </button>
        {onExportSignoff && (
          <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:5, flexWrap:"wrap" }}>
            <span style={{ fontSize:10, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.5 }}>Export Signoff Packet:</span>
            {[
              ["html", "HTML"],
              ["md", "Markdown"],
              ["json", "JSON"],
            ].map(([fmt, label]) => (
              <button key={fmt} onClick={() => onExportSignoff(fmt)}
                style={{ display:"inline-flex", alignItems:"center", gap:4, padding:"5px 9px", borderRadius:7, border:"1px solid #85B7EB", background:"#E6F1FB", color:"#0C447C", fontSize:10.5, fontWeight:600, cursor:"pointer" }}>
                <Download size={10}/> {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <div style={{ fontSize:11, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>QoR vs target</div>
        <MetricRow label="qor.wns" value={qor.wns} target={targetNum(t, "qor.wns", "wns")} color={qor.wns<0 ? C.error.mid : C.note.mid}/>
        <MetricRow label="qor.tns" value={qor.tns} target={targetNum(t, "qor.tns", "tns")} color={qor.tns<0 ? C.warning.mid : C.note.mid}/>
        <MetricRow label="qor.nvp" value={qor.nvp} target={targetNum(t, "qor.nvp", "nvp")} color={qor.nvp>0 ? C.error.mid : C.note.mid}/>
        <MetricRow label="qor.area" value={qor.area} target={targetNum(t, "qor.area", "area")} color="var(--text-primary)"/>
        <MetricRow label="timing.holdWns" value={timing.holdWns} target={targetNum(t, "timing.holdWns", "holdWns")} color={timing.holdWns<0 ? C.error.mid : C.note.mid}/>
      </div>

      <WorkflowPanel blockId={blockId} stage={stage} run={run} baselineRun={baselineRun} config={targets} waivers={waivers} actor={actor} onPromote={onSetBaseline}/>

      <PhysicalDesignPanel run={run} baselineRun={baselineRun}/>

      <SignoffCard run={run} config={targets?.policy?.signoff} waivers={waivers} onOpenSignoff={onOpenSignoff}/>

      <GatePanel run={run} baselineRun={baselineRun} config={targets} waivers={waivers} onSaveConfig={onSaveGateConfig} onCreateWaiver={onCreateWaiver}/>

      {baselineRun && baselineRun.id !== run.id && (
        <>
          <ComparisonCard run={run} baselineRun={baselineRun}/>
          <InvestigationCard run={run} baselineRun={baselineRun} onViewArtifact={onViewArtifact}/>
        </>
      )}

      {run.issues && run.issues.length>0 && (
        <div>
          <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>
            Issues <span style={{ color:"#9ca3af" }}>({run.issues.length})</span>
          </div>
          <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid var(--border-color)", borderRadius:8 }}>
            {run.issues.map((i, idx) => {
              const matchedWaiver = findMatchingWaiver({
                waivers,
                run,
                kinds: ["issue"],
                targets: [i.stableKey, i.code, i.toolCode, i.id].filter(Boolean),
              });
              return (
                <div key={i.id || idx} style={{ display:"flex", alignItems:"flex-start", gap:7, padding:"6px 10px", borderBottom:"1px solid var(--border-row)", fontSize:11 }}>
                  <span style={{ fontWeight:700, fontSize:9, color:C[i.severity]?.fg||"var(--text-muted)", background:C[i.severity]?.bg||"var(--bg-muted)", padding:"1px 6px", borderRadius:8, flexShrink:0, textTransform:"uppercase" }}>{i.severity||"info"}</span>
                  <span style={{ fontFamily:"monospace", color:"var(--text-secondary)", wordBreak:"break-word", flex:1 }}>{i.message}</span>
                  {i.code && <span style={{ fontFamily:"monospace", fontSize:9, color:"var(--text-muted)", background:"var(--bg-code)", padding:"1px 5px", borderRadius:4 }}>{i.code}</span>}
                  {matchedWaiver ? (
                    <span title={`Waived by ${matchedWaiver.owner}: ${matchedWaiver.reason}`}
                      style={{ fontSize:9, fontWeight:800, color:"#3730A3", background:"#EEF2FF", border:"1px solid #A5B4FC", borderRadius:6, padding:"1px 6px", flexShrink:0 }}>
                      WAIVED
                    </span>
                  ) : (
                    onWaiveIssue && (
                      <button onClick={() => onWaiveIssue(i)}
                        style={{ display:"inline-flex", alignItems:"center", gap:3, fontSize:9.5, fontWeight:600, color:"#3730A3", background:"#EEF2FF", border:"1px solid #A5B4FC", borderRadius:6, padding:"1px 6px", cursor:"pointer", flexShrink:0 }}>
                        <ShieldAlert size={9}/> Waive
                      </button>
                    )
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ComparisonCard({ run, baselineRun }) {
  const comp = compareRuns(baselineRun, run);
  const cls = comp.classification;
  const color = cls===RUN_CLASS.IMPROVED ? C.note.mid : cls===RUN_CLASS.REGRESSED ? C.error.mid : cls===RUN_CLASS.MIXED ? C.warning.mid : "#9ca3af";
  const changed = comp.metricChanges.filter((m) => m.classification!==METRIC_CLASS.UNCHANGED);

  return (
    <div style={{ borderRadius:10, border:`1px solid ${color}55`, background:"#f9fafb", padding:"12px 14px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
        <GitCompare size={13} color={color}/>
        <span style={{ fontSize:11, fontWeight:600, color:"#374151" }}>vs baseline <span style={{ fontFamily:"monospace" }}>{baselineRun.id}</span></span>
        <span style={{ marginLeft:"auto", fontSize:10, fontWeight:800, color, textTransform:"uppercase", letterSpacing:0.5 }}>{cls}</span>
      </div>
      {changed.length>0 ? (
        <div style={{ display:"flex", flexDirection:"column", gap:3 }}>
          {changed.map((m) => (
            <div key={m.metric} style={{ display:"flex", alignItems:"center", gap:8, fontSize:11 }}>
              <span style={{ fontFamily:"monospace", color:"#6b7280", width:150, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{m.metric}</span>
              <span style={{ fontFamily:"monospace", color:"#374151" }}>
                {m.baselineValue!==undefined?m.baselineValue:"-"} → {m.candidateValue!==undefined?m.candidateValue:"-"}
              </span>
              <span style={{ fontWeight:700, color:m.classification===METRIC_CLASS.IMPROVED ? C.note.mid : m.classification===METRIC_CLASS.REGRESSED ? C.error.mid : "#6b7280" }}>
                {m.delta!==undefined ? (m.delta>=0?"+":"")+m.delta : ""}
              </span>
              <span style={{ marginLeft:"auto", fontSize:9, fontWeight:700, color:"#9ca3af" }}>{m.classification}</span>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize:11, color:"#9ca3af" }}>No comparable metric change vs baseline.</div>
      )}
      {comp.issueChanges && (comp.issueChanges.new.length>0 || comp.issueChanges.fixed.length>0) && (
        <div style={{ fontSize:10, color:"#6b7280", marginTop:5 }}>
          {comp.issueChanges.new.length} new · {comp.issueChanges.fixed.length} fixed issues
        </div>
      )}
    </div>
  );
}

// ── Investigation (evidence-based correlation) ────────────────────────────────────

function StrengthBadge({ strength }) {
  const s = strength === STRENGTH.STRONG ? C.error : strength === STRENGTH.MEDIUM ? C.warning : C.note;
  return (
    <span style={{ fontSize:9, fontWeight:800, letterSpacing:0.4, color:s.fg, background:s.bg, border:`1px solid ${s.border}`, padding:"1px 6px", borderRadius:8 }}>
      {strength}
    </span>
  );
}

function SourceArtifactButton({ artifact, onView }) {
  if (!artifact || !onView) return null;
  return (
    <button onClick={() => onView(artifact)}
      title={`${artifact.name} (${artifact.type})`}
      style={{ fontSize:9, fontFamily:"monospace", color:C.info.fg, background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:6, padding:"1px 6px", cursor:"pointer", whiteSpace:"nowrap" }}>
      src: {artifact.name}
    </button>
  );
}

function InvestigationCard({ run, baselineRun, onViewArtifact }) {
  if (!baselineRun || baselineRun.id === run.id) return null;
  const res = correlateRuns(baselineRun, run);
  if (!res.correlations.length) return null;

  return (
    <div style={{ borderRadius:10, border:"1px solid #e5e7eb", background:"#fafaff", padding:"12px 14px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:8 }}>
        <Search size={13} color="#7F77DD"/>
        <span style={{ fontSize:11, fontWeight:700, color:"#374151" }}>Investigation</span>
        <span style={{ fontSize:9, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5 }}>evidence-based correlations</span>
      </div>

      <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
        {res.correlations.map((c) => (
          <div key={c.id} style={{ padding:"8px 10px", border:"1px solid #eef0f4", borderRadius:8, background:"#fff" }}>
            <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
              <StrengthBadge strength={c.strength}/>
              <span style={{ fontSize:11, fontWeight:700, color:"#374151" }}>{c.label}</span>
              <span style={{ fontSize:9, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5 }}>{c.domains.join(" · ")}</span>
            </div>
            <div style={{ fontSize:10.5, color:"#6b7280", marginTop:3, lineHeight:1.45 }}>{c.explanation}</div>
            {c.evidence.length>0 && (
              <div style={{ marginTop:5, display:"flex", flexDirection:"column", gap:2 }}>
                {c.evidence.slice(0, 6).map((e, i) => (
                  <div key={`${c.id}-${i}`} style={{ display:"flex", alignItems:"center", gap:6, fontSize:10, color:"#374151", fontFamily:"monospace" }}>
                    <span style={{ color:"#cbd5e1" }}>·</span>
                    <span style={{ flex:1, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {e.label || e.key}{e.delta!==undefined && e.delta!==null ? ` ${e.delta>=0?"+":""}${typeof e.delta==="number" ? Math.round(e.delta*1000)/1000 : e.delta}` : ""}
                    </span>
                    <SourceArtifactButton artifact={e.sourceArtifact} onView={onViewArtifact}/>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {res.investigation.length>0 && (
        <div style={{ borderTop:"1px solid #eef0f4", paddingTop:9, marginTop:10 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:6 }}>
            Investigate - ranked by evidence
          </div>
          {res.investigation.map((h) => (
            <div key={h.id} style={{ display:"flex", gap:7, alignItems:"flex-start", marginBottom:6 }}>
              <span style={{ width:16, height:16, borderRadius:"50%", background:"#eef0f4", color:"#6b7280", fontSize:9, fontWeight:700, display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0, marginTop:1 }}>{h.priority}</span>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:11, fontWeight:600, color:"#374151" }}>{h.title}</div>
                <div style={{ fontSize:10, color:"#6b7280", marginTop:1, lineHeight:1.4 }}>{h.reason}</div>
                <div style={{ marginTop:3 }}><SourceArtifactButton artifact={h.sourceArtifact} onView={onViewArtifact}/></div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize:9, color:"#9ca3af", marginTop:8 }}>
        Correlations are evidence, not proof of causation - verify in the artifacts before acting.
      </div>
    </div>
  );
}

// ── Artifacts viewer ────────────────────────────────────────────────────────────

function ArtifactViewer({ runId, openRef }) {
  const [artifacts, setArtifacts] = useState([]);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    listArtifactsByRun(runId)
      .then((a) => { if (live) setArtifacts(a); })
      .catch((e) => { if (live) setError(errMessage(e)); });
    return () => { live = false; };
  }, [runId]);

  const decode = (bytes) =>
    bytes instanceof ArrayBuffer ? new TextDecoder().decode(bytes)
      : bytes instanceof Uint8Array ? new TextDecoder().decode(bytes)
      : String(bytes);

  const view = async (a) => {
    setError(null);
    try {
      const { bytes } = await loadArtifactBytes(a.id);
      setSelected({ ...a, text: decode(bytes) });
    } catch (e) {
      setError(errMessage(e));
    }
  };

  // Open a specific source artifact (from an Investigation hint/evidence).
  useEffect(() => {
    if (!openRef || openRef.runId !== runId) return;
    const match = artifacts.find((a) => a.id === openRef.id);
    if (match) view(match);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRef, runId, artifacts]);

  return (
    <div>
      <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>
        Artifacts <span style={{ color:"#9ca3af" }}>({artifacts.length})</span>
      </div>
      {artifacts.length===0 && <div style={{ fontSize:11, color:"#9ca3af" }}>No artifacts stored for this run.</div>}
      <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
        {artifacts.map((a) => (
          <div key={a.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"5px 9px", borderRadius:6, background:"#f9fafb", border:"1px solid #e5e7eb", fontSize:11 }}>
            <FileText size={12} color="#378ADD"/>
            <span style={{ fontFamily:"monospace", color:"#374151", flex:1, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{a.name}</span>
            <span style={{ fontSize:10, color:"#9ca3af" }}>{a.type}</span>
            <span style={{ fontSize:10, color:"#9ca3af" }}>{a.sizeBytes} B</span>
            <button onClick={() => view(a)} style={{ fontSize:10, fontWeight:600, color:C.info.fg, background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:6, padding:"2px 8px", cursor:"pointer" }}>View</button>
          </div>
        ))}
      </div>
      {error && <div style={{ fontSize:11, color:C.error.fg, marginTop:6 }}>{error}</div>}
      {selected && (
        <div style={{ marginTop:8, border:"1px solid #e5e7eb", borderRadius:8, overflow:"hidden" }}>
          <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"7px 11px", background:"#f9fafb", borderBottom:"1px solid #e5e7eb", fontSize:11, fontWeight:600, color:"#374151" }}>
            <span style={{ fontFamily:"monospace" }}>{selected.name} · sha256 {selected.sha256.slice(0,12)}…</span>
            <button onClick={() => setSelected(null)} style={{ border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><X size={12}/></button>
          </div>
          <pre style={{ margin:0, padding:"10px 12px", maxHeight:260, overflow:"auto", fontSize:10, fontFamily:"monospace", lineHeight:1.5, color:"#374151", whiteSpace:"pre-wrap", wordBreak:"break-word" }}>{selected.text}</pre>
        </div>
      )}
    </div>
  );
}

// ── Main page ───────────────────────────────────────────────────────────────────

export default function WorkspacePage({ onOpenSignoff }) {
  // Re-run every listing when the active data source changes (local <-> Team
  // Server) so the page never shows stale data from the other backend.
  const [dataSourceEpoch, setDataSourceEpoch] = useState(0);
  useEffect(() => subscribeConnection(() => setDataSourceEpoch((n) => n + 1)), []);
  const [projects, setProjects] = useState([]);
  const [selectedProject, setSelectedProject] = useState(null);
  const [designs, setDesigns] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [selectedBlock, setSelectedBlock] = useState(null);
  const [runs, setRuns] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [runDetail, setRunDetail] = useState(null);
  const [baselineRun, setBaselineRun] = useState(null);
  const [targets, setTargets] = useState(null);
  const [waivers, setWaivers] = useState([]);
  const [actor, setActor] = useState(() => getCurrentActor());
  const [showNewProject, setShowNewProject] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showWaivers, setShowWaivers] = useState(false);
  const [waiverPrefill, setWaiverPrefill] = useState(null);
  const [showPolicy, setShowPolicy] = useState(false);
  const [showServer, setShowServer] = useState(false);
  const [storageRefreshKey, setStorageRefreshKey] = useState(0);
  const [newProjName, setNewProjName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [artifactToOpen, setArtifactToOpen] = useState(null);
  const [hierarchyRows, setHierarchyRows] = useState([]);

  const activeStage = (runDetail && runDetail.stage) || (targets && targets.stage) || "synthesis";
  const selectedDesign = useMemo(
    () => (selectedBlock ? designs.find((d) => d.id === selectedBlock.designId) || null : null),
    [selectedBlock, designs]
  );
  const activeWaiverCount = useMemo(
    () => waivers.filter((w) => isWaiverActive(w) && (!w.stage || !runDetail || w.stage === (runDetail.stage || "synthesis"))).length,
    [waivers, runDetail]
  );

  const reloadWaivers = useCallback(async (blockId) => {
    if (!blockId) { setWaivers([]); return []; }
    try {
      const list = await listWaivers({ blockId, includeInactive: true });
      setWaivers(list);
      return list;
    } catch (e) {
      setError(errMessage(e));
      return [];
    }
  }, []);

  const reloadProjects = useCallback(async () => {
    const ps = await listProjects();
    setProjects(ps);
    if (!selectedProject && ps.length) {
      setSelectedProject(ps[0]);
      setSelectedBlock(null);
    }
    return ps;
  }, [selectedProject]);

  useEffect(() => { reloadProjects().catch((e) => setError(errMessage(e))); }, [reloadProjects, dataSourceEpoch]);

  // Real silicon bootstrap: clean up legacy synthetic projects and seed
  // Caravel Sky130 (Block-Level + Top-Level) on first launch.
  useEffect(() => {
    let live = true;
    ensureRealDataSeeded()
      .then((seeded) => {
        if (!seeded || !live) return;
        return reloadProjects().then(() => {
          setStorageRefreshKey((k) => k + 1);
          setNotice("Real Caravel Sky130 data loaded (Block-Level + Top-Level).");
        });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [reloadProjects]);

  useEffect(() => {
    if (!selectedProject) return;
    listDesignsByProject(selectedProject.id)
      .then((ds) => {
        setDesigns(ds);
        const sortBlocks = (list) => [...list].sort((a, b) => {
          if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
          return String(a.name || "").localeCompare(String(b.name || ""));
        });
        if (!selectedBlock && ds.length) {
          return listBlocksByDesign(ds[0].id).then((bs) => {
            const sorted = sortBlocks(bs);
            if (sorted.length) { setBlocks(sorted); setSelectedBlock(sorted[0]); }
          });
        }
        if (selectedBlock) {
          return listBlocksByDesign(selectedBlock.designId).then((bs) => setBlocks(sortBlocks(bs)));
        }
      })
      .catch((e) => setError(errMessage(e)));
  }, [selectedProject, selectedBlock, dataSourceEpoch]);

  // Build Design Hierarchy Summary (Block-Level vs Top-Level) when a design has multiple blocks.
  useEffect(() => {
    let live = true;
    if (!selectedDesign || blocks.length < 2) {
      setHierarchyRows([]);
      return;
    }
    (async () => {
      const rows = [];
      for (const b of blocks) {
        const bRuns = orderRuns(await listRunsByBlock(b.id).catch(() => []));
        const latestSummary = bRuns.length ? bRuns[bRuns.length - 1] : null;
        const latest = latestSummary ? await loadRun(latestSummary.id).catch(() => latestSummary) : null;
        rows.push({ block: b, runCount: bRuns.length, latest });
      }
      if (live) setHierarchyRows(rows);
    })();
    return () => { live = false; };
  }, [selectedDesign, blocks, runs, dataSourceEpoch]);

  const loadBlockRuns = useCallback(async (block) => {
    if (!block) { setRuns([]); setRunDetail(null); setBaselineRun(null); setTargets(null); return; }
    try {
      const all = await listRunsByBlock(block.id);
      const ordered = orderRuns(all);
      setRuns(ordered);
      if (ordered.length > 0) {
        setSelectedRunId((prev) => (prev && ordered.some((r) => r.id === prev) ? prev : ordered[ordered.length - 1].id));
      } else {
        setSelectedRunId(null);
        setRunDetail(null);
      }
    } catch (e) {
      setError(errMessage(e));
    }
  }, []);

  useEffect(() => {
    loadBlockRuns(selectedBlock).catch((e) => setError(errMessage(e)));
    if (selectedBlock) {
      reloadWaivers(selectedBlock.id);
      if (!selectedRunId) {
        getTargets(selectedBlock.id, "synthesis").then((cfg) => setTargets(cfg)).catch(() => {});
      }
    } else {
      setWaivers([]);
    }
  }, [selectedBlock, selectedRunId, loadBlockRuns, reloadWaivers, dataSourceEpoch]);

  useEffect(() => {
    if (!selectedRunId || !selectedBlock) return;
    let cancelled = false;
    loadRun(selectedRunId)
      .then(async (detail) => {
        const stage = detail.stage || "synthesis";
        const terminal = ["completed", "failed", "aborted"].includes(detail.status);
        // Safe workflow automation: a terminal run with no persisted gate
        // status gets one final evaluation (idempotent, best-effort).
        if (terminal && !detail.gateStatus) {
          detail = await finalizeRunGates({ blockId: selectedBlock.id, stage, runId: selectedRunId, actor })
            .then(() => loadRun(selectedRunId))
            .catch(() => detail);
        }
        if (cancelled) return;
        setRunDetail(detail);
        const baseline = await getBaseline(selectedBlock.id, stage);
        setBaselineRun(baseline ? await loadRun(baseline.runId).catch(() => null) : null);
        setTargets(await getTargets(selectedBlock.id, stage));
      })
      .catch((e) => { if (!cancelled) setError(errMessage(e)); });
    return () => { cancelled = true; };
  }, [selectedRunId, selectedBlock, actor, dataSourceEpoch]);

  const openBlock = async (block) => {
    setSelectedBlock(block);
    setSelectedRunId(null);
    setRunDetail(null);
  };

  const refreshBlockRuns = useCallback(async () => {
    if (!selectedBlock) return;
    await loadBlockRuns(selectedBlock);
  }, [selectedBlock, loadBlockRuns]);

  const handleCreateProject = async () => {
    if (!newProjName.trim()) return;
    setBusy(true); setError(null);
    try {
      const p = await createProject({ name: newProjName.trim() });
      setNewProjName("");
      setShowNewProject(false);
      setSelectedProject(p);
      setDesigns([]); setBlocks([]); setSelectedBlock(null); setRuns([]); setRunDetail(null);
      await reloadProjects();
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadCaravel = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const { project, design, macroBlock } = await seedRealCaravelProject();
      setSelectedProject(project);
      setSelectedBlock(macroBlock || null);
      setSelectedRunId(null);
      setRunDetail(null);
      await reloadProjects();
      setStorageRefreshKey((k) => k + 1);
      window.dispatchEvent(new CustomEvent("vlsi-hub:workspace-changed", {
        detail: { projectId: project.id, designId: design.id, blockId: macroBlock?.id, resetRun: true },
      }));
      setNotice("Real Caravel Sky130 loaded (Block-Level: user_proj_example + Top-Level: user_project_wrapper).");
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleClearLocalData = async () => {
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      const ok = window.confirm("Clear all local IndexedDB projects, runs, baselines, and artifacts?");
      if (!ok) return;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      await clearWorkspaceData();
      setProjects([]);
      setSelectedProject(null);
      setDesigns([]);
      setBlocks([]);
      setSelectedBlock(null);
      setRuns([]);
      setSelectedRunId(null);
      setRunDetail(null);
      setBaselineRun(null);
      setTargets(null);
      setWaivers([]);
      setHierarchyRows([]);
      setStorageRefreshKey((k) => k + 1);
      window.dispatchEvent(new CustomEvent("vlsi-hub:workspace-changed", { detail: { resetRun: true } }));
      setNotice("Local workspace data cleared. Upload your own logs or click 'Load Real Caravel (Block + Top)'.");
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRun = async (runId) => {
    try {
      await deleteRun(runId);
      if (selectedRunId === runId) { setSelectedRunId(null); setRunDetail(null); }
      await refreshBlockRuns();
      setStorageRefreshKey((k) => k + 1);
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const handlePromoteBaseline = async (runId, opts = {}) => {
    if (!selectedBlock) return;
    const stage = (runDetail && runDetail.stage) || "synthesis";
    try {
      const policy = (targets && targets.policy) || {};
      const res = await promoteBaseline({ blockId: selectedBlock.id, stage, runId, policy, actor, waivers, ...opts });
      const baseline = await getBaseline(selectedBlock.id, stage);
      setBaselineRun(baseline ? await loadRun(baseline.runId) : null);
      setRunDetail(await loadRun(runId));
      if (res.promoted) {
        setNotice(res.override
          ? `Baseline overridden to ${runId} - override recorded in the audit log.`
          : `Baseline set to ${runId}.`);
      } else if (res.alreadyBaseline) {
        setNotice(`${runId} is already the baseline for this stage.`);
      } else {
        setNotice(`Promotion blocked: ${(res.reasons || []).join(" ")}`);
      }
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Baseline promotion failed.");
      throw e;
    }
  };

  const handleSetTargets = async (run) => {
    if (!selectedBlock) return;
    const stage = run.stage || "synthesis";
    const qor = run.metrics?.qor || {};
    const timing = run.metrics?.timing || {};
    const nextTargets = {};
    if (typeof qor.wns === "number") nextTargets["qor.wns"] = { operator: ">=", value: Math.max(qor.wns, 0), blocking: true };
    if (typeof qor.tns === "number") nextTargets["qor.tns"] = { operator: ">=", value: Math.max(qor.tns, 0), blocking: true };
    if (typeof qor.nvp === "number") nextTargets["qor.nvp"] = { operator: "<=", value: 0, blocking: true };
    if (typeof qor.area === "number") nextTargets["qor.area"] = { operator: "<=", value: qor.area, blocking: true };
    if (typeof timing.holdWns === "number") nextTargets["timing.holdWns"] = { operator: ">=", value: Math.max(timing.holdWns, 0), blocking: true };
    // Never persist an empty map: a run without QoR metrics must not wipe the
    // existing gate configuration (workstream F).
    if (!Object.keys(nextTargets).length) {
      setNotice("This run has no numeric QoR metrics - existing targets were left unchanged.");
      return;
    }
    try {
      const existing = await getTargets(selectedBlock.id, stage);
      const mergedTargets = { ...((existing && existing.targets) || {}), ...nextTargets };
      await setTargets({ blockId: selectedBlock.id, stage, targets: mergedTargets });
      setTargets(await getTargets(selectedBlock.id, stage));
      setNotice("QoR targets updated from this run's metrics (existing targets kept).");
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const handleSaveGateConfig = async ({ targets: nextTargets, baselineRules, policy }) => {
    if (!selectedBlock) return;
    const stage = activeStage;
    try {
      await setGateConfig({
        blockId: selectedBlock.id,
        stage,
        targets: nextTargets,
        baselineRules,
        policy: policy !== undefined ? policy : (targets && targets.policy),
      });
      setTargets(await getTargets(selectedBlock.id, stage));
      setNotice("Engineering gate & stage policy configuration saved.");
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const handleCreateWaiver = async (input) => {
    const created = await createWaiver({
      ...input,
      projectId: input.projectId || (selectedProject && selectedProject.id),
      blockId: input.blockId || (selectedBlock && selectedBlock.id),
      createdBy: input.createdBy || actor,
    });
    if (selectedBlock) await reloadWaivers(selectedBlock.id);
    setNotice(`Waiver created for ${created.kind}:${created.target}.`);
    return created;
  };

  const handleRevokeWaiver = async (id, opts = {}) => {
    const revoked = await revokeWaiver(id, { revokedBy: actor, reason: opts.reason });
    if (selectedBlock) await reloadWaivers(selectedBlock.id);
    setNotice(`Waiver ${revoked.id} revoked.`);
    return revoked;
  };

  const handleImportWaivers = async (list) => {
    let imported = 0;
    for (const w of list) {
      if (!w || typeof w !== "object") continue;
      const kind = w.kind || (w.metric ? "metric" : "issue");
      const target = w.target || w.metric || w.code || w.check;
      const reason = w.reason || "Imported waiver";
      if (!target) continue;
      await createWaiver({
        projectId: selectedProject && selectedProject.id,
        blockId: selectedBlock && selectedBlock.id,
        stage: w.stage || undefined,
        kind,
        target,
        reason,
        owner: w.owner || w.approvedBy || (actor && actor.name) || "local-user",
        expiresAt: w.expiresAt,
        createdBy: actor,
      });
      imported += 1;
    }
    if (selectedBlock) await reloadWaivers(selectedBlock.id);
    return imported;
  };

  const openWaiveModal = (prefill) => {
    setWaiverPrefill(prefill);
    setShowWaivers(true);
  };

  const handleWaiveIssue = (issue) => {
    const target = issue.stableKey || issue.code || issue.toolCode || issue.id || (issue.message ? issue.message.slice(0, 64) : "issue");
    openWaiveModal({
      kind: "issue",
      target,
      reason: issue.message ? `Accepted issue: ${issue.message.slice(0, 120)}` : "",
    });
  };

  const handleExportSignoff = async (format) => {
    if (!runDetail) return;
    try {
      const stage = runDetail.stage || "synthesis";
      const cfg = targets || {};
      const gateReport = evaluateGate({ run: runDetail, baselineRun, config: cfg, waivers });
      const readinessReport = evaluateReadiness({
        run: runDetail,
        config: cfg.policy && cfg.policy.signoff,
        waivers,
      });
      const comparison = baselineRun && baselineRun.id !== runDetail.id
        ? compareRuns(baselineRun, runDetail)
        : null;
      const auditEvents = await listAuditEvents({ runId: runDetail.id, limit: 200 }).catch(() => []);
      const packet = buildSignoffPacket({
        project: selectedProject,
        design: selectedDesign,
        block: selectedBlock,
        run: runDetail,
        baselineRun,
        gateReport,
        readinessReport,
        comparison,
        waivers,
        auditEvents,
        generatedBy: actor,
      });
      if (format === "html") {
        downloadTextFile(formatSignoffHtml(packet), `${runDetail.id}-${stage}-signoff.html`, "text/html;charset=utf-8");
      } else if (format === "md") {
        downloadTextFile(formatSignoffMarkdown(packet), `${runDetail.id}-${stage}-signoff.md`, "text/markdown;charset=utf-8");
      } else {
        downloadTextFile(JSON.stringify(packet, null, 2), `${runDetail.id}-${stage}-signoff.json`, "application/json;charset=utf-8");
      }
      setNotice(`Exported ${format.toUpperCase()} tapeout signoff packet for ${runDetail.id}.`);
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const handleSaveTags = async (tags) => {
    if (!runDetail) return;
    await updateRunTags(runDetail.id, tags);
    setRunDetail(await loadRun(runDetail.id));
    setNotice("Run tags updated - see the Experiments page for grouped analysis.");
  };

  const handleImportImported = async () => {
    await reloadProjects();
    await refreshBlockRuns();
    setStorageRefreshKey((k) => k + 1);
  };

  return (
    <div>
      <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:16, flexWrap:"wrap", gap:10 }}>
        <div>
          <h1 style={{ fontSize:20, fontWeight:700, color:"var(--text-primary)", margin:0 }}>Workspace</h1>
          <p style={{ fontSize:12, color:"var(--text-muted)", margin:"3px 0 0" }}>
            Persistent projects and run history - stored in your browser (IndexedDB).
          </p>
        </div>
        <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
          <button onClick={() => setShowNewProject(true)} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 14px", borderRadius:8, background:"var(--btn-primary-bg)", border:"none", color:"var(--btn-primary-fg)", fontSize:12, fontWeight:600, cursor:"pointer" }}>
            <Plus size={13}/> New project
          </button>
          <button onClick={handleLoadCaravel} disabled={busy} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 14px", borderRadius:8, border:"1px solid var(--btn-secondary-border)", background:"var(--btn-secondary-bg)", color:"var(--btn-secondary-fg)", fontSize:12, fontWeight:600, cursor:busy?"default":"pointer" }}>
            <Database size={13} color="#378ADD"/> Load Real Caravel (Block + Top)
          </button>
          <button onClick={handleClearLocalData} disabled={busy} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 14px", borderRadius:8, border:`1px solid ${C.error.border}`, background:C.error.bg, color:C.error.fg, fontSize:12, fontWeight:600, cursor:busy?"default":"pointer" }}>
            <Trash2 size={13}/> Clear Local Data
          </button>
        </div>
      </div>

      <GovernanceBar
        actor={actor}
        activeWaiverCount={activeWaiverCount}
        hasBlock={!!selectedBlock}
        stage={activeStage}
        onOpenWaivers={() => { setWaiverPrefill(null); setShowWaivers(true); }}
        onOpenPolicy={() => setShowPolicy(true)}
        onOpenServer={() => setShowServer(true)}
      />

      {notice && (
        <div style={{ background:C.note.bg, border:`1px solid ${C.note.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.note.fg, marginBottom:14, display:"flex", alignItems:"center", gap:8 }}>
          <CheckCircle size={13}/>{notice}
          <button onClick={() => setNotice(null)} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:C.note.fg }}><X size={12}/></button>
        </div>
      )}
      {error && (
        <div style={{ background:C.error.bg, border:`1px solid ${C.error.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.error.fg, marginBottom:14, display:"flex", alignItems:"center", gap:8 }}>
          <AlertCircle size={13}/>{error}
          <button onClick={() => setError(null)} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:C.error.fg }}><X size={12}/></button>
        </div>
      )}

      {hierarchyRows.length >= 2 && selectedDesign && (
        <Card style={{ marginBottom: 14, padding: "12px 16px" }}>
          <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, marginBottom:10, flexWrap:"wrap" }}>
            <div style={{ display:"flex", alignItems:"center", gap:7 }}>
              <Layers size={14} color="#7F77DD"/>
              <span style={{ fontSize:11, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.7 }}>
                Design Hierarchy Summary (Block-Level vs Top-Level)
              </span>
              <span style={{ fontSize:11, fontWeight:700, fontFamily:"monospace", color:"var(--text-primary)" }}>
                {selectedDesign.name}
              </span>
            </div>
            <span style={{ fontSize:10.5, color:"var(--text-faint)" }}>
              Click a level to switch active block context
            </span>
          </div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(290px, 1fr))", gap:10 }}>
            {hierarchyRows.map(({ block, runCount, latest }) => {
              const isSel = selectedBlock && selectedBlock.id === block.id;
              const qor = (latest && latest.metrics && latest.metrics.qor) || {};
              const phys = (latest && latest.metrics && latest.metrics.physical) || {};
              const sig = (latest && latest.metrics && latest.metrics.signoff) || {};
              const lvsText = sig.lvsClean === true ? "Clean" : sig.lvsClean === false ? "Mismatch" : "-";
              const accentBorder = block.isTop ? "#818CF8" : "#2DD4BF";
              return (
                <button
                  key={block.id}
                  type="button"
                  onClick={() => openBlock(block)}
                  style={{
                    textAlign:"left", cursor:"pointer", borderRadius:10, padding:"10px 12px",
                    background: isSel ? "var(--bg-selected)" : "var(--bg-subtle)",
                    border: `1.5px solid ${isSel ? accentBorder : "var(--border-color)"}`,
                    display:"flex", flexDirection:"column", gap:7,
                  }}
                >
                  <div style={{ display:"flex", alignItems:"center", gap:7, flexWrap:"wrap" }}>
                    <HierarchyBadge isTop={!!block.isTop} compact />
                    <span style={{ fontSize:12.5, fontWeight:700, fontFamily:"monospace", color:"var(--text-primary)" }}>
                      {block.name}
                    </span>
                    <span style={{ marginLeft:"auto", fontSize:10, fontWeight:600, color:"var(--text-muted)" }}>
                      {runCount} run{runCount !== 1 ? "s" : ""}
                    </span>
                  </div>
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(5, minmax(0, 1fr))", gap:6, fontSize:10.5 }}>
                    <div>
                      <div style={{ fontSize:9, color:"var(--text-faint)", textTransform:"uppercase" }}>WNS</div>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color: qor.wns < 0 ? C.error.mid : C.note.mid }}>
                        {qor.wns !== undefined ? fmtNum(qor.wns) : "-"}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize:9, color:"var(--text-faint)", textTransform:"uppercase" }}>DRC</div>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color: phys.drcViolations > 0 ? C.error.mid : C.note.mid }}>
                        {phys.drcViolations !== undefined ? phys.drcViolations : "-"}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize:9, color:"var(--text-faint)", textTransform:"uppercase" }}>LVS</div>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color: sig.lvsClean === true ? C.note.mid : sig.lvsClean === false ? C.error.mid : "var(--text-muted)" }}>
                        {lvsText}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize:9, color:"var(--text-faint)", textTransform:"uppercase" }}>Antenna</div>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color: phys.antennaViolations > 0 ? C.warning.mid : C.note.mid }}>
                        {phys.antennaViolations !== undefined ? phys.antennaViolations : "-"}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize:9, color:"var(--text-faint)", textTransform:"uppercase" }}>Power</div>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color:"var(--text-secondary)" }}>
                        {qor.dynamicPower !== undefined ? `${fmtNum(qor.dynamicPower)} mW` : "-"}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      <div className="vlsi-workspace-grid">
        {/* Left: project tree + storage maintenance */}
        <div style={{ minWidth:0 }}>
          <Card>
            <SectionTitle>Projects</SectionTitle>
            {projects.length===0
              ? <div style={{ fontSize:12, color:"#9ca3af" }}>No projects yet. Create one or load Real Caravel (Block + Top).</div>
              : <ProjectTree projects={projects} selected={selectedProject} selectedBlock={selectedBlock}
                  onSelect={(p) => { setSelectedProject(p); setSelectedBlock(null); }}
                  onSelectBlock={(p, b) => { setSelectedProject(p); setSelectedBlock(b); setSelectedRunId(null); setRunDetail(null); }}
                  onReload={reloadProjects}
                  refreshKey={storageRefreshKey}/>}
          </Card>
          <StorageMaintenanceCard refreshKey={storageRefreshKey}/>
        </div>

        {/* Middle: block + runs */}
        <Card>
          <SectionTitle>Runs</SectionTitle>
          {!selectedBlock
            ? <div style={{ fontSize:12, color:"#9ca3af", padding:"8px 0" }}>Select a project -&gt; design -&gt; block to see its run history.</div>
            : <>
                <div style={{ fontSize:12, color:"var(--text-muted)", marginBottom:10, display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                  <span style={{ fontWeight:700, color:"var(--text-secondary)" }}>{selectedBlock.name}</span>
                  <HierarchyBadge isTop={!!selectedBlock.isTop} compact />
                  {selectedDesign && <span style={{ fontSize:10, color:"var(--text-faint)", fontFamily:"monospace" }}>{selectedDesign.name}</span>}
                  <button onClick={() => setShowImport(true)} style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, background:"var(--btn-primary-bg)", border:"none", color:"var(--btn-primary-fg)", fontSize:11, fontWeight:600, cursor:"pointer" }}>
                    <Upload size={11}/> Import run
                  </button>
                </div>
                <RunHistory
                  project={selectedProject}
                  design={selectedDesign}
                  block={selectedBlock}
                  runs={runs}
                  selectedId={selectedRunId}
                  onSelect={setSelectedRunId}
                  onDeleted={handleDeleteRun}
                />
              </>}
        </Card>

        {/* Right: run detail */}
        <Card>
          {runDetail
            ? <RunDetail blockId={selectedBlock.id} stage={runDetail.stage || "synthesis"} run={runDetail} baselineRun={baselineRun} targets={targets}
                waivers={waivers} actor={actor}
                context={{ projectName: selectedProject?.name, designName: selectedDesign?.name, blockName: selectedBlock?.name }}
                onSetBaseline={handlePromoteBaseline} onSetTargets={handleSetTargets}
                onSaveGateConfig={handleSaveGateConfig}
                onCreateWaiver={(prefill) => openWaiveModal(prefill)}
                onWaiveIssue={handleWaiveIssue}
                onExportSignoff={handleExportSignoff}
                onSaveTags={handleSaveTags}
                onViewArtifact={(a) => setArtifactToOpen({ id: a.id, runId: a.runId || runDetail.id, nonce: Date.now() })}
                onOpenSignoff={() => onOpenSignoff && onOpenSignoff({
                  projectId: selectedProject?.id,
                  designId: selectedDesign?.id,
                  blockId: selectedBlock?.id,
                  selectRunId: runDetail?.id,
                })}/>
            : <div style={{ fontSize:12, color:"#9ca3af", padding:"8px 0" }}>Select a run to inspect it, compare vs baseline, and view its artifacts.</div>}
          {runDetail && <div style={{ marginTop:16 }}><ArtifactViewer runId={runDetail.id} openRef={artifactToOpen}/></div>}
        </Card>
      </div>

      {showNewProject && (
        <div style={{ position:"fixed", inset:0, background:"rgba(15,23,42,0.4)", zIndex:50, display:"flex", alignItems:"center", justifyContent:"center" }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowNewProject(false); }}>
          <div style={{ background:"#fff", borderRadius:14, width:400, padding:"20px 24px" }}>
            <div style={{ fontSize:15, fontWeight:700, color:"#111", marginBottom:12 }}>New project</div>
            <div style={{ fontSize:11, fontWeight:600, color:"#374151", marginBottom:4 }}>Name</div>
            <input value={newProjName} onChange={(e) => setNewProjName(e.target.value)} onKeyDown={(e) => e.key==="Enter" && handleCreateProject()}
              placeholder="e.g. ariane_riscv"
              style={{ width:"100%", padding:"8px 12px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:13, boxSizing:"border-box" }}/>
            <div style={{ display:"flex", justifyContent:"flex-end", gap:8, marginTop:14 }}>
              <button onClick={() => setShowNewProject(false)} style={{ padding:"7px 14px", borderRadius:8, border:"1px solid #e2e8f0", background:"#f1f5f9", color:"#374151", fontSize:12, fontWeight:600, cursor:"pointer" }}>Cancel</button>
              <button onClick={handleCreateProject} disabled={!newProjName.trim()||busy}
                style={{ padding:"7px 16px", borderRadius:8, border:"none", background:newProjName.trim()&&!busy?"#0f172a":"#e2e8f0", color:newProjName.trim()&&!busy?"#f8fafc":"#9ca3af", fontSize:12, fontWeight:600, cursor:newProjName.trim()&&!busy?"pointer":"default" }}>
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {showImport && selectedBlock && (
        <ImportDialog
          project={selectedProject}
          design={selectedDesign}
          block={selectedBlock}
          onClose={() => setShowImport(false)}
          onImported={handleImportImported}
        />
      )}

      {selectedBlock && (
        <WaiversPanel
          open={showWaivers}
          onClose={() => { setShowWaivers(false); setWaiverPrefill(null); }}
          projectId={selectedProject && selectedProject.id}
          blockId={selectedBlock.id}
          stage={activeStage}
          waivers={waivers}
          actor={actor}
          prefill={waiverPrefill}
          onCreateWaiver={handleCreateWaiver}
          onRevokeWaiver={handleRevokeWaiver}
        />
      )}

      {selectedBlock && (
        <PolicySettingsModal
          open={showPolicy}
          onClose={() => setShowPolicy(false)}
          blockId={selectedBlock.id}
          stage={activeStage}
          gateConfig={targets}
          waivers={waivers}
          onSave={handleSaveGateConfig}
          onImportWaivers={handleImportWaivers}
        />
      )}

      <TeamServerModal
        open={showServer}
        onClose={() => setShowServer(false)}
        project={selectedProject}
        design={selectedDesign}
        block={selectedBlock}
        run={runDetail}
        gateConfig={targets}
        onActorChange={(nextActor) => setActor(nextActor)}
      />
    </div>
  );
}

function SectionTitle({ children }) {
  return <div style={{ fontSize:11, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.8, marginBottom:10 }}>{children}</div>;
}
function Card({ children, style={} }) {
  return <div style={{ background:"var(--bg-card)", borderRadius:12, border:"1px solid var(--border-color)", padding:"18px 22px", minWidth:0, overflowX:"auto", ...style }}>{children}</div>;
}