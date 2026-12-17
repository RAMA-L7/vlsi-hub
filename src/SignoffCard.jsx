// Compact signoff readiness card for the Workspace Run Detail
// (docs/signoff-readiness.md §21). Shows the overall status + per-domain
// chips and blockers count; the full cockpit lives on the Signoff page.

import { ShieldCheck, ChevronRight } from "lucide-react";

import { evaluateReadiness } from "./analysis/signoff/index.js";

const C = {
  error:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  warning: { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  info:    { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note:    { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
};

const CLASS_STYLE = {
  READY:        { label:"READY",        fg:C.note.fg, bg:C.note.bg, border:C.note.border },
  NOT_READY:    { label:"NOT READY",    fg:C.error.fg, bg:C.error.bg, border:C.error.border },
  INCOMPLETE:   { label:"INCOMPLETE",   fg:C.warning.fg, bg:C.warning.bg, border:C.warning.border },
  NOT_EVALUATED:{ label:"NOT EVALUATED", fg:"#6b7280", bg:"#f3f4f6", border:"#e5e7eb" },
  PASS:         { label:"PASS",         fg:C.note.fg, bg:C.note.bg, border:C.note.border },
  FAIL:         { label:"FAIL",         fg:C.error.fg, bg:C.error.bg, border:C.error.border },
  INCOMPLETE_D: { label:"INCOMPLETE",   fg:C.warning.fg, bg:C.warning.bg, border:C.warning.border },
  EXTERNAL:     { label:"EXTERNAL",     fg:C.info.fg, bg:C.info.bg, border:C.info.border },
};

function chip(style, children, key) {
  return (
    <span key={key} style={{ display:"inline-flex", alignItems:"center", gap:4, padding:"1px 8px", borderRadius:10,
      fontSize:9.5, fontWeight:700, textTransform:"uppercase", letterSpacing:0.4, ...style }}>
      {children}
    </span>
  );
}

export default function SignoffCard({ run, config, waivers, onOpenSignoff }) {
  let report = null;
  try {
    report = evaluateReadiness({ run, config, waivers });
  } catch {
    return null;
  }
  const overall = CLASS_STYLE[report.classification] || CLASS_STYLE.NOT_EVALUATED;
  const domains = Object.keys(report.domains);

  return (
    <div style={{ borderRadius:10, border:"1px solid var(--border-color)", background:"var(--bg-card)", padding:"12px 16px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8, flexWrap:"wrap" }}>
        <ShieldCheck size={14} color={overall.fg}/>
        <span style={{ fontSize:11, fontWeight:700, color:"var(--text-secondary)" }}>Signoff readiness</span>
        {chip(overall, overall.label, "overall")}
        {report.blockers.length > 0 && (
          <span style={{ fontSize:10, color:C.warning.fg, background:C.warning.bg, border:`1px solid ${C.warning.border}`, padding:"1px 7px", borderRadius:10, fontWeight:600 }}>
            {report.blockers.length} blocker{report.blockers.length === 1 ? "" : "s"}
          </span>
        )}
        {onOpenSignoff && (
          <button onClick={onOpenSignoff} style={{ marginLeft:"auto", display:"inline-flex", alignItems:"center", gap:4, border:"none", background:"none", cursor:"pointer", fontSize:10.5, fontWeight:600, color:C.info.fg }}>
            Open Signoff Cockpit <ChevronRight size={11}/>
          </button>
        )}
      </div>
      <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
        {domains.map((d) => {
          const s = report.domains[d].external
            ? CLASS_STYLE.EXTERNAL
            : (report.domains[d].status === "INCOMPLETE" ? CLASS_STYLE.INCOMPLETE_D : (CLASS_STYLE[report.domains[d].status] || CLASS_STYLE.NOT_EVALUATED));
          return chip(s, `${d}: ${s.label}`, d);
        })}
      </div>
      {report.blockers.length > 0 && (
        <div style={{ marginTop:8, fontSize:10.5, color:"#6b7280", lineHeight:1.6 }}>
          {report.blockers.slice(0, 3).map((b, idx) => (
            <div key={`${b.domain}/${b.check}/${b.scenario ? b.scenario.name : "run"}/${idx}`} style={{ display:"flex", alignItems:"center", gap:6 }}>
              <span style={{ color:b.kind === "FAIL" ? C.error.mid : C.warning.mid, fontWeight:800 }}>•</span>
              <span><strong style={{ fontFamily:"monospace", fontSize:9.5 }}>{b.domain}/{b.check}</strong> - {b.message}</span>
            </div>
          ))}
          {report.blockers.length > 3 && <div style={{ color:"#9ca3af", marginTop:2 }}>… and {report.blockers.length - 3} more</div>}
        </div>
      )}
    </div>
  );
}
