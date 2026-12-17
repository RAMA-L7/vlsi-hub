// Safe gate-driven workflow UI (docs/workflow-automation.md §10). Shows the
// run's Engineering Status - execution status, gate status, baseline
// eligibility - and the ONLY two promotion paths: the safe "Set as baseline"
// action and the explicit, reason-required override. Renders the append-only
// audit timeline for the run. Promotion itself is executed by the parent via
// promoteBaseline (src/workflow), never here.

import { useEffect, useMemo, useState } from "react";
import {
  Workflow, Star, ShieldX, ShieldCheck, AlertTriangle, X, History, User,
} from "lucide-react";
import { evaluateWorkflow, listAuditEvents, RUN_GATE_STATUS } from "./workflow/index.js";
import { formatActorLabel, getCurrentActor } from "./components/governance/actorConnection.js";

const C = {
  pass:   { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
  warn:   { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  fail:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  info:   { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  muted:  { fg:"#6b7280", bg:"#f3f4f6", border:"#e5e7eb", mid:"#9ca3af" },
  dark:   { fg:"#f8fafc", bg:"#0f172a", border:"#0f172a", mid:"#64748b" },
};

const EXEC_STYLE = {
  completed: { label:"COMPLETED", color:C.pass },
  running:   { label:"RUNNING", color:C.info },
  discovered:{ label:"DISCOVERED", color:C.muted },
  failed:    { label:"FAILED", color:C.fail },
  aborted:   { label:"ABORTED", color:C.muted },
};

const GATE_STYLE = {
  [RUN_GATE_STATUS.PASS]:             { label:"PASS", color:C.pass },
  [RUN_GATE_STATUS.PASS_WITH_WARNINGS]: { label:"PASS W/ WARNINGS", color:C.warn },
  [RUN_GATE_STATUS.FAIL]:             { label:"FAIL", color:C.fail },
  [RUN_GATE_STATUS.INCOMPLETE]:       { label:"INCOMPLETE", color:C.info },
  [RUN_GATE_STATUS.NOT_EVALUATED]:    { label:"NOT EVALUATED", color:C.muted },
};

const ACTION_COLOR = {
  RUN_GATE_EVALUATED: C.info,
  BASELINE_PROMOTION_REQUESTED: C.muted,
  BASELINE_PROMOTED: C.pass,
  BASELINE_PROMOTION_BLOCKED: C.warn,
  BASELINE_OVERRIDE: C.fail,
  RUN_MARKED_COMPLETE: C.pass,
  RUN_MARKED_FAILED: C.fail,
  RUN_MARKED_ABORTED: C.muted,
};

export default function WorkflowPanel({ blockId, stage, run, baselineRun, config, waivers = [], actor, onPromote }) {
  const resolvedActor = useMemo(
    () => (actor !== undefined && actor !== null ? actor : getCurrentActor()),
    [actor]
  );
  const policy = config && config.policy;
  const wf = useMemo(
    () => evaluateWorkflow({
      run,
      baselineRun,
      config: { targets: config && config.targets, baselineRules: config && config.baselineRules },
      policy,
      waivers,
    }),
    [run, baselineRun, config, policy, waivers]
  );
  const isBaseline = !!baselineRun && baselineRun.id === run.id;
  const execStyle = EXEC_STYLE[run.status] || EXEC_STYLE.discovered;
  const gateStyle = GATE_STYLE[wf.gateStatus] || GATE_STYLE[RUN_GATE_STATUS.NOT_EVALUATED];

  const [modal, setModal] = useState(null); // "confirm" | "override"
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [events, setEvents] = useState([]);

  useEffect(() => {
    let live = true;
    listAuditEvents({ runId: run.id, limit: 40 })
      .then((evs) => { if (live) setEvents(evs); })
      .catch(() => { /* audit is best-effort in the UI */ });
    return () => { live = false; };
  }, [run.id, run.gateStatus, baselineRun && baselineRun.id]);

  const runPromote = async (opts) => {
    setBusy(true); setActionError(null);
    try {
      await onPromote(run.id, { ...opts, actor: resolvedActor });
      setModal(null);
      setReason("");
      listAuditEvents({ runId: run.id, limit: 40 }).then(setEvents).catch(() => {});
    } catch (e) {
      setActionError(e && e.message ? String(e.message) : "Promotion failed.");
    } finally {
      setBusy(false);
    }
  };

  const reasons = wf.reasons || [];
  const blocked = !wf.baselineEligible && run.status === "completed";
  const active = run.status === "running" || run.status === "discovered";

  return (
    <div style={{ borderRadius:10, border:`1px solid ${execStyle.color.border}`, background:"var(--bg-card)", padding:"12px 14px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8, flexWrap:"wrap" }}>
        <Workflow size={14} color={execStyle.color.mid}/>
        <span style={{ fontSize:11, fontWeight:700, color:"var(--text-secondary)", textTransform:"uppercase", letterSpacing:0.6 }}>Engineering Status</span>
        <span style={{ marginLeft:"auto", display:"flex", gap:6, flexWrap:"wrap" }}>
          <span style={{ fontSize:10, fontWeight:800, color:execStyle.color.mid, padding:"2px 10px", borderRadius:10, background:execStyle.color.bg, border:`1px solid ${execStyle.color.border}` }}>
            exec {execStyle.label}
          </span>
          <span style={{ fontSize:10, fontWeight:800, color:gateStyle.color.mid, padding:"2px 10px", borderRadius:10, background:gateStyle.color.bg, border:`1px solid ${gateStyle.color.border}` }}>
            gate {gateStyle.label}
          </span>
        </span>
      </div>

      <div style={{ fontSize:11, color:"var(--text-muted)", marginBottom:8 }}>
        Baseline: <strong style={{ fontFamily:"monospace", color:"var(--text-secondary)" }}>{wf.baselineRunId || "(none)"}</strong>
        {isBaseline && <span style={{ marginLeft:6, color:C.info.mid }}>- this run is the current baseline</span>}
      </div>

      <div style={{ display:"flex", gap:6, flexDirection:"column", marginBottom:10 }}>
        {reasons.map((r, i) => (
          <div key={i} style={{ fontSize:10.5, color:"var(--text-muted)", display:"flex", gap:6, alignItems:"flex-start", lineHeight:1.4 }}>
            {wf.baselineEligible
              ? <ShieldCheck size={11} color={C.pass.mid} style={{ marginTop:1, flexShrink:0 }}/>
              : <ShieldX size={11} color={blocked ? C.warn.mid : C.muted.mid} style={{ marginTop:1, flexShrink:0 }}/>}
            <span>{r}</span>
          </div>
        ))}
      </div>

      {active && (
        <div style={{ fontSize:11, color:C.info.mid, background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:8, padding:"6px 10px", marginBottom:8 }}>
          Live run - gate verdict and eligibility update as data arrives; promotion is only possible after completion.
        </div>
      )}

      <div style={{ display:"flex", gap:8, flexWrap:"wrap", marginBottom:4 }}>
        {isBaseline ? (
          <button disabled style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, border:`1px solid ${C.info.border}`, background:C.info.bg, color:C.info.fg, fontSize:11, fontWeight:600, cursor:"default" }}>
            <Star size={11}/> Current baseline
          </button>
        ) : wf.baselineEligible ? (
          <button onClick={() => setModal("confirm")} disabled={busy}
            style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, border:"none", background:"#0f172a", color:"#f8fafc", fontSize:11, fontWeight:600, cursor:busy ? "default" : "pointer" }}>
            <Star size={11}/> Set as baseline
          </button>
        ) : run.status === "completed" ? (
          <button onClick={() => setModal("override")} disabled={busy}
            style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, border:`1px solid ${C.warn.border}`, background:C.warn.bg, color:C.warn.fg, fontSize:11, fontWeight:600, cursor:busy ? "default" : "pointer" }}>
            <AlertTriangle size={11}/> Promote anyway (override)
          </button>
        ) : (
          <span style={{ fontSize:11, color:"#9ca3af" }}>Promotion only after completion.</span>
        )}
      </div>

      {actionError && (
        <div style={{ marginTop:8, background:C.fail.bg, border:`1px solid ${C.fail.border}`, color:C.fail.fg, borderRadius:8, padding:"6px 10px", fontSize:11 }}>
          <AlertTriangle size={11} style={{ verticalAlign:"-2", marginRight:4 }}/>{actionError}
        </div>
      )}

      {events.length > 0 && (
        <div style={{ marginTop:10, borderTop:"1px solid #f3f4f6", paddingTop:8 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4, display:"flex", alignItems:"center", gap:5 }}>
            <History size={10}/> Workflow audit
          </div>
          <div style={{ display:"flex", flexDirection:"column", gap:2, maxHeight:150, overflowY:"auto" }}>
            {[...events].reverse().map((e) => {
              const ac = ACTION_COLOR[e.action] || C.muted;
              const actorText = formatActorLabel(e.actor);
              return (
                <div key={e.id} style={{ display:"flex", alignItems:"flex-start", gap:6, fontSize:10, color:"#6b7280" }}>
                  <span style={{ fontWeight:700, fontSize:9, color:ac.fg, background:ac.bg, border:`1px solid ${ac.border}`, padding:"1px 5px", borderRadius:6, flexShrink:0, whiteSpace:"nowrap" }}>{e.action.replace(/_/g, " ")}</span>
                  <span style={{ fontFamily:"monospace", color:"#9ca3af", flexShrink:0 }}>{fmtTime(e.timestamp)}</span>
                  <span style={{ display:"inline-flex", alignItems:"center", gap:3, fontSize:9.5, color:"#374151", background:"#f3f4f6", borderRadius:6, padding:"0 5px", flexShrink:0 }}>
                    <User size={9}/>{actorText}
                  </span>
                  <span style={{ overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{e.reason || ""}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {modal === "confirm" && (
        <PromoteModal
          title="Set as baseline"
          tone={C.pass}
          candidate={run.id}
          currentBaseline={wf.baselineRunId}
          wf={wf}
          reason={null}
          confirmLabel="Set as baseline"
          onCancel={() => { setModal(null); setReason(""); }}
          onConfirm={() => runPromote({})}
          busy={busy}
        />
      )}

      {modal === "override" && (
        <PromoteModal
          title="Promote anyway - override"
          tone={C.warn}
          candidate={run.id}
          currentBaseline={wf.baselineRunId}
          wf={wf}
          reason={reason}
          reasonRequired={true}
          onReason={setReason}
          confirmLabel="Promote anyway"
          onCancel={() => { setModal(null); setReason(""); }}
          onConfirm={() => runPromote({ override: true, reason })}
          busy={busy}
        />
      )}
    </div>
  );
}

function PromoteModal({ title, tone, candidate, currentBaseline, wf, reason, reasonRequired, onReason, confirmLabel, onCancel, onConfirm, busy }) {
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(15,23,42,0.4)", zIndex:70, display:"flex", alignItems:"center", justifyContent:"center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div style={{ background:"#fff", borderRadius:14, width:520, maxWidth:"94vw", padding:"18px 22px", maxHeight:"86vh", overflowY:"auto" }}>
        <div style={{ display:"flex", alignItems:"center", marginBottom:10 }}>
          <span style={{ fontSize:15, fontWeight:700, color:"#111" }}>{title}</span>
          <button onClick={onCancel} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:"#9ca3af" }}><X size={14}/></button>
        </div>

        <div style={{ fontSize:11, color:"#6b7280", marginBottom:10, lineHeight:1.5 }}>
          Candidate <strong style={{ fontFamily:"monospace" }}>{candidate}</strong>
          {" "}becomes the baseline for this stage.
          {currentBaseline && currentBaseline !== candidate
            ? <> Current baseline <strong style={{ fontFamily:"monospace" }}>{currentBaseline}</strong> is preserved in baseline history (never deleted).</>
            : " No previous baseline for this stage."}
        </div>

        <div style={{ background:"#f9fafb", borderRadius:8, border:`1px solid ${tone.border}`, padding:"10px 12px", marginBottom:10 }}>
          {wf.reasons.map((r, i) => (
            <div key={i} style={{ fontSize:11, color:"#374151", display:"flex", gap:6, marginBottom:i < wf.reasons.length - 1 ? 4 : 0 }}>
              <AlertTriangle size={11} color={tone.mid} style={{ marginTop:1, flexShrink:0 }}/>{r}
            </div>
          ))}
        </div>

        {gateEvidence(wf.report)}

        {reasonRequired && (
          <div style={{ marginBottom:10 }}>
            <div style={{ fontSize:11, fontWeight:700, color:"#374151", marginBottom:4 }}>
              Reason <span style={{ color:"#A32D2D" }}>*</span> - required to override a blocked promotion.
            </div>
            <textarea value={reason} onChange={(e) => onReason(e.target.value)} rows={2}
              placeholder="e.g. exploratory run - accepted temporary WNS regression"
              style={{ width:"100%", boxSizing:"border-box", padding:"8px 10px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, fontFamily:"inherit", resize:"vertical" }}/>
          </div>
        )}

        <div style={{ display:"flex", justifyContent:"flex-end", gap:8 }}>
          <button onClick={onCancel} style={{ padding:"7px 14px", borderRadius:8, border:"1px solid #e2e8f0", background:"#f1f5f9", color:"#374151", fontSize:12, fontWeight:600, cursor:"pointer" }}>Cancel</button>
          <button onClick={onConfirm} disabled={busy || (reasonRequired && !(reason || "").trim())}
            style={{ padding:"7px 16px", borderRadius:8, border:"none", background:busy || (reasonRequired && !(reason || "").trim()) ? "#e2e8f0" : tone.bg === C.warn.bg ? "#b45309" : "#0f172a", color:"#f8fafc", fontSize:12, fontWeight:600, cursor:busy || (reasonRequired && !(reason || "").trim()) ? "default" : "pointer" }}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function gateEvidence(report) {
  if (!report) return null;
  const rows = [...(report.blockingFailures || []), ...(report.warnings || [])];
  if (!rows.length) return null;
  return (
    <div style={{ marginBottom:10 }}>
      <div style={{ fontSize:10, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>Gate evidence</div>
      {rows.map((r, i) => (
        <div key={`${r.metric}-${i}`} style={{ fontSize:10.5, fontFamily:"monospace", color:"#374151", padding:"3px 0", borderBottom:"1px solid #f9fafb" }}>
          {r.metric} {r.operator ? `${r.operator} ${fmtNum(r.expected)}` : `Δ vs base ${fmtNum(r.baselineValue)}`} - actual {fmtNum(r.actual)}
          {r.source && <span style={{ color:"#9ca3af" }}> · {r.source.sourceType}</span>}
        </div>
      ))}
    </div>
  );
}

function fmtNum(v) {
  return v === undefined || v === null || Number.isNaN(v) ? "-" : String(Math.round(v * 1000) / 1000);
}

function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}