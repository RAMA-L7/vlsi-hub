// Engineering Gates UI (docs/regression-gates.md §16–§19). Shared by the
// Workspace run detail and the live run page. Renders the gate report and a
// simple target/baseline-rule configuration table.

import { useMemo, useState } from "react";
import { ShieldCheck, ShieldAlert, Settings2, Plus, Trash2, X } from "lucide-react";
import { evaluateGate, OPERATORS } from "./analysis/gates/index.js";

const C = {
  pass:   { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
  warn:   { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  fail:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  waived: { fg:"#3730A3", bg:"#EEF2FF", border:"#A5B4FC", mid:"#4F46E5" },
  info:   { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  muted:  { fg:"#6b7280", bg:"#f3f4f6", border:"#e5e7eb", mid:"#9ca3af" },
};

const VERDICT_STYLE = {
  PASS: { label:"PASS", color:C.pass },
  PASS_WITH_WARNINGS: { label:"PASS w/ warnings", color:C.warn },
  FAIL: { label:"FAIL", color:C.fail },
  INCOMPLETE: { label:"INCOMPLETE", color:C.info },
  NOT_EVALUATED: { label:"NOT EVALUATED", color:C.muted },
};

const STATUS_STYLE = {
  PASS: C.pass,
  FAIL: C.fail,
  WAIVED: C.waived,
  NOT_EVALUATED: C.muted,
};

export default function GatePanel({ run, baselineRun, config, waivers = [], onSaveConfig, onCreateWaiver, compact = false }) {
  const cfg = {
    targets: (config && config.targets) || {},
    baselineRules: (config && config.baselineRules) || [],
  };
  const report = useMemo(
    () => evaluateGate({ run, baselineRun, config: cfg, waivers }),
    [run, baselineRun, cfg.targets, cfg.baselineRules, waivers]
  );
  const [showConfig, setShowConfig] = useState(false);
  const vs = VERDICT_STYLE[report.status] || VERDICT_STYLE.NOT_EVALUATED;
  const waivedList = (report.waivedItems && report.waivedItems.length ? report.waivedItems : report.waivedFailures) || [];

  return (
    <div style={{ borderRadius:10, border:`1px solid ${vs.color.border}`, background:"var(--bg-card)", padding:"12px 14px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
        <ShieldCheck size={14} color={vs.color.mid}/>
        <span style={{ fontSize:11, fontWeight:700, color:"var(--text-secondary)", textTransform:"uppercase", letterSpacing:0.6 }}>Engineering Gates</span>
        <span style={{ marginLeft:"auto", fontSize:11, fontWeight:800, color:vs.color.mid, padding:"2px 10px", borderRadius:10, background:vs.color.bg, border:`1px solid ${vs.color.border}` }}>
          {vs.label}
        </span>
      </div>

      <div style={{ fontSize:11, color:"#6b7280", marginBottom:8, display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
        <span>
          {report.summary.total} gates · {report.summary.passed} pass · {report.summary.failed} fail
          {report.summary.waived > 0 ? ` · ${report.summary.waived} waived` : ""}
          {" · "}{report.summary.warnings} warned · {report.summary.notEvaluated} not evaluated
        </span>
        {!report.hasConfig && <span style={{ color:"#9ca3af" }}>No gates configured for this stage.</span>}
        {report.completeness === "INCOMPLETE" && (
          <span style={{ color:C.info.mid, fontWeight:600 }}>Live run - verdict may change as data arrives.</span>
        )}
      </div>

      {report.errors && report.errors.length > 0 && (
        <div style={{ background:C.fail.bg, border:`1px solid ${C.fail.border}`, color:C.fail.fg, borderRadius:8, padding:"6px 10px", fontSize:11, marginBottom:8 }}>
          {report.errors.map((e, i) => <div key={i} style={{ fontFamily:"monospace" }}>[{e.code}] {e.message}</div>)}
        </div>
      )}

      {!compact && report.targetResults && report.targetResults.length > 0 && (
        <div style={{ marginBottom:8 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>Targets</div>
          {report.targetResults.map((r) => (
            <ResultRow key={r.id} r={r} label={`${r.operator} ${fmt(r.expected)}`} onCreateWaiver={onCreateWaiver}/>
          ))}
        </div>
      )}

      {!compact && report.baselineResults && report.baselineResults.length > 0 && (
        <div style={{ marginBottom:8 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>Baseline regression</div>
          {report.baselineResults.map((r) => (
            <ResultRow
              key={r.id}
              r={r}
              label={`base ${fmt(r.baselineValue)} → ${fmt(r.actual)}  delta ${fmtSigned(r.delta)} (allowed ${fmt(r.allowedRegression)})`}
              onCreateWaiver={onCreateWaiver}
            />
          ))}
        </div>
      )}

      {!compact && waivedList.length > 0 && (
        <div style={{ marginBottom:8, borderRadius:8, border:`1px solid ${C.waived.border}`, background:C.waived.bg, padding:"7px 10px" }}>
          <div style={{ fontSize:10, fontWeight:700, color:C.waived.fg, textTransform:"uppercase", letterSpacing:0.6, marginBottom:4, display:"flex", alignItems:"center", gap:5 }}>
            <ShieldAlert size={11}/> Waived gates ({waivedList.length})
          </div>
          {waivedList.map((w, idx) => {
            const owner = w.waiverOwner || (w.waiver && w.waiver.approvedBy) || "owner";
            const reason = w.waiverReason || (w.waiver && w.waiver.reason) || "waived";
            const exp = w.waiverExpiresAt || (w.waiver && w.waiver.expiresAt);
            return (
              <div key={w.id || `${w.metric}-${idx}`} style={{ fontSize:10.5, color:C.waived.fg, padding:"2px 0", display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                <span style={{ fontFamily:"monospace", fontWeight:700 }}>{w.metric}</span>
                <span>by <strong>{owner}</strong>: {reason}</span>
                {exp && <span style={{ fontSize:9.5, opacity:0.85 }}>(expires {fmtExpiry(exp)})</span>}
              </div>
            );
          })}
        </div>
      )}

      {report.correlations && report.correlations.length > 0 && (
        <div style={{ marginBottom:8 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>Related evidence</div>
          {report.correlations.map((c, i) => (
            <div key={i} style={{ fontSize:11, color:"#374151", padding:"4px 0", borderBottom:"1px solid #f9fafb" }}>
              <span style={{ fontSize:9, fontWeight:700, color:C.warn.mid, textTransform:"uppercase", marginRight:6 }}>{c.strength}</span>
              {c.label}
            </div>
          ))}
        </div>
      )}

      <button onClick={() => setShowConfig(true)}
        style={{ display:"flex", alignItems:"center", gap:5, padding:"5px 12px", borderRadius:8, border:"1px solid #e2e8f0", background:"#f1f5f9", color:"#374151", fontSize:11, fontWeight:600, cursor:"pointer" }}>
        <Settings2 size={11}/> Configure gates
      </button>

      {showConfig && (
        <GateConfigModal
          initial={cfg}
          onClose={() => setShowConfig(false)}
          onSave={async (next) => { await onSaveConfig(next); setShowConfig(false); }}
        />
      )}
    </div>
  );
}

function ResultRow({ r, label, onCreateWaiver }) {
  const s = STATUS_STYLE[r.status] || C.muted;
  const owner = r.waiverOwner || (r.waiver && r.waiver.approvedBy);
  const wReason = r.waiverReason || (r.waiver && r.waiver.reason);
  const wExp = r.waiverExpiresAt || (r.waiver && r.waiver.expiresAt);
  return (
    <div style={{ display:"flex", alignItems:"flex-start", gap:7, padding:"4px 0", borderBottom:"1px solid #f9fafb", fontSize:11 }}>
      <span style={{ fontWeight:800, fontSize:9, color:s.fg, background:s.bg, border:`1px solid ${s.border}`, padding:"1px 6px", borderRadius:8, flexShrink:0 }}>{r.status}</span>
      <div style={{ flex:1, minWidth:0 }}>
        <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
          <span style={{ fontFamily:"monospace", color:"#374151" }}>{r.metric}</span>
          <span style={{ fontFamily:"monospace", fontSize:10, color:"#9ca3af" }}>{label}</span>
          <span style={{ fontSize:9, color:"#9ca3af", textTransform:"capitalize" }}>{r.blocking ? "blocking" : "warning"}</span>
        </div>
        <div style={{ fontSize:10, color:"#6b7280", marginTop:1 }}>{r.status === "NOT_EVALUATED" ? (r.reason || r.explanation) : r.explanation}</div>
        {r.status === "WAIVED" && (owner || wReason || wExp) && (
          <div style={{ fontSize:9.5, color:C.waived.fg, marginTop:2 }}>
            Waiver: {owner ? `owner ${owner}` : "active"}
            {wReason ? ` - ${wReason}` : ""}
            {wExp ? ` (expires ${fmtExpiry(wExp)})` : ""}
          </div>
        )}
      </div>
      {r.status === "FAIL" && onCreateWaiver && (
        <button
          onClick={() => onCreateWaiver({ kind:"metric", target:r.metric, metric:r.metric, gateId:r.id, explanation:r.explanation, result:r })}
          title={`Waive ${r.metric}`}
          style={{ flexShrink:0, padding:"2px 8px", borderRadius:6, border:`1px solid ${C.waived.border}`, background:C.waived.bg, color:C.waived.fg, fontSize:10, fontWeight:600, cursor:"pointer" }}
        >
          Waive
        </button>
      )}
    </div>
  );
}

function GateConfigModal({ initial, onClose, onSave }) {
  const [targets, setTargets] = useState(toTargetRows(initial.targets));
  const [rules, setRules] = useState(initial.baselineRules.map((r, i) => ({ id: i, ...r })));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const updateTarget = (id, patch) => setTargets((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const updateRule = (id, patch) => setRules((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const save = async () => {
    const outTargets = {};
    for (const t of targets) {
      const metric = (t.metric || "").trim();
      if (!metric) continue;
      if (t.value === "" || isNaN(Number(t.value))) { setError(`Target for "${metric}" needs a numeric value.`); return; }
      outTargets[metric] = { operator: t.operator, value: Number(t.value), blocking: t.blocking };
    }
    const outRules = [];
    for (const r of rules) {
      const metric = (r.metric || "").trim();
      if (!metric) continue;
      if (r.allowed === "" || isNaN(Number(r.allowed)) || Number(r.allowed) < 0) { setError(`Baseline rule for "${metric}" needs a non-negative numeric allowed regression.`); return; }
      outRules.push({ metric, allowedRegression: Number(r.allowed), blocking: r.blocking });
    }
    setError(null);
    setBusy(true);
    try {
      await onSave({ targets: outTargets, baselineRules: outRules });
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Failed to save gate configuration.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(15,23,42,0.4)", zIndex:60, display:"flex", alignItems:"center", justifyContent:"center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background:"#fff", borderRadius:14, width:560, maxWidth:"94vw", padding:"18px 22px", maxHeight:"86vh", overflowY:"auto" }}>
        <div style={{ display:"flex", alignItems:"center", marginBottom:12 }}>
          <span style={{ fontSize:15, fontWeight:700, color:"#111" }}>Configure gates - {targets.length} targets · {rules.length} baseline rules</span>
          <button onClick={onClose} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><X size={14}/></button>
        </div>

        <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:6 }}>QoR targets</div>
        {targets.length === 0 && <div style={{ fontSize:11, color:"#9ca3af", marginBottom:6 }}>No targets yet. Add metric gates below.</div>}
        {targets.map((t) => (
          <div key={t.id} style={{ display:"flex", gap:6, alignItems:"center", marginBottom:6 }}>
            <input value={t.metric} onChange={(e) => updateTarget(t.id, { metric: e.target.value })} placeholder="qor.wns"
              style={{ width:170, padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, fontFamily:"monospace" }}/>
            <select value={t.operator} onChange={(e) => updateTarget(t.id, { operator: e.target.value })} style={{ padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12 }}>
              {OPERATORS.map((op) => <option key={op} value={op}>{op}</option>)}
            </select>
            <input value={t.value} onChange={(e) => updateTarget(t.id, { value: e.target.value })} placeholder="0" type="number" step="any"
              style={{ width:90, padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, fontFamily:"monospace" }}/>
            <label style={{ display:"flex", alignItems:"center", gap:4, fontSize:11, color:"#374151" }}>
              <input type="checkbox" checked={t.blocking} onChange={(e) => updateTarget(t.id, { blocking: e.target.checked })}/> blocking
            </label>
            <button onClick={() => setTargets((rows) => rows.filter((r) => r.id !== t.id))} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><Trash2 size={13}/></button>
          </div>
        ))}
        <button onClick={() => setTargets((rows) => [...rows, { id: Date.now(), metric: "", operator: ">=", value: "", blocking: true }])}
          style={{ display:"flex", alignItems:"center", gap:4, border:"1px dashed #d1d5db", background:"#fff", color:"#6b7280", fontSize:11, fontWeight:600, padding:"5px 10px", borderRadius:8, cursor:"pointer", marginBottom:14 }}>
          <Plus size={12}/> Add target
        </button>

        <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:6 }}>Baseline regression rules</div>
        {rules.length === 0 && <div style={{ fontSize:11, color:"#9ca3af", marginBottom:6 }}>No baseline rules. Regressions vs the stage baseline are only blocked when a rule names the metric.</div>}
        {rules.map((r) => (
          <div key={r.id} style={{ display:"flex", gap:6, alignItems:"center", marginBottom:6 }}>
            <input value={r.metric} onChange={(e) => updateRule(r.id, { metric: e.target.value })} placeholder="qor.wns"
              style={{ width:170, padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, fontFamily:"monospace" }}/>
            <span style={{ fontSize:11, color:"#6b7280" }}>allowed Δ</span>
            <input value={r.allowed} onChange={(e) => updateRule(r.id, { allowed: e.target.value })} placeholder="0.05" type="number" step="any" min="0"
              style={{ width:90, padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, fontFamily:"monospace" }}/>
            <label style={{ display:"flex", alignItems:"center", gap:4, fontSize:11, color:"#374151" }}>
              <input type="checkbox" checked={r.blocking} onChange={(e) => updateRule(r.id, { blocking: e.target.checked })}/> blocking
            </label>
            <button onClick={() => setRules((rows) => rows.filter((x) => x.id !== r.id))} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><Trash2 size={13}/></button>
          </div>
        ))}
        <button onClick={() => setRules((rows) => [...rows, { id: Date.now(), metric: "", allowed: "", blocking: true }])}
          style={{ display:"flex", alignItems:"center", gap:4, border:"1px dashed #d1d5db", background:"#fff", color:"#6b7280", fontSize:11, fontWeight:600, padding:"5px 10px", borderRadius:8, cursor:"pointer" }}>
          <Plus size={12}/> Add baseline rule
        </button>

        {error && <div style={{ marginTop:10, background:C.fail.bg, border:`1px solid ${C.fail.border}`, color:C.fail.fg, borderRadius:8, padding:"6px 10px", fontSize:11 }}>{error}</div>}

        <div style={{ display:"flex", justifyContent:"flex-end", gap:8, marginTop:14 }}>
          <button onClick={onClose} style={{ padding:"7px 14px", borderRadius:8, border:"1px solid #e2e8f0", background:"#f1f5f9", color:"#374151", fontSize:12, fontWeight:600, cursor:"pointer" }}>Cancel</button>
          <button onClick={save} disabled={busy}
            style={{ padding:"7px 16px", borderRadius:8, border:"none", background:busy ? "#e2e8f0" : "#0f172a", color:busy ? "#9ca3af" : "#f8fafc", fontSize:12, fontWeight:600, cursor:busy ? "default" : "pointer" }}>
            {busy ? "Saving…" : "Save gates"}
          </button>
        </div>
      </div>
    </div>
  );
}

function toTargetRows(targets) {
  return Object.entries(targets).map(([metric, spec], i) => {
    if (spec && typeof spec === "object") {
      return { id: i, metric, operator: spec.operator || ">=", value: String(spec.value ?? ""), blocking: spec.blocking !== false };
    }
    return { id: i, metric, operator: ">=", value: String(spec ?? ""), blocking: true };
  });
}

function fmt(v) {
  return v === undefined || v === null || isNaN(v) ? "-" : Number(v).toFixed(3);
}
function fmtSigned(v) {
  return v === undefined || v === null || isNaN(v) ? "-" : (v >= 0 ? "+" : "") + Number(v).toFixed(3);
}
function fmtExpiry(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString();
}