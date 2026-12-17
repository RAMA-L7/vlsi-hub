// Physical Design panel for Run Detail (docs/physical-design-intelligence.md §9).
// Shows the run's normalized physical metrics, per-metric classification vs
// the baseline (when one is selected), related timing evidence, deterministic
// investigation hints and artifact provenance. Every number comes from the
// pure physical engine - nothing is fabricated, no opaque scores.

import { useMemo } from "react";
import { Boxes, TrendingUp, TrendingDown, Minus, AlertTriangle, Search, FileText } from "lucide-react";

import {
  comparePhysicalMetrics,
  physicalVerdict,
  PHYSICAL_VERDICT,
  METRIC_CLASS,
  congestionAnalysis,
  wireLengthAnalysis,
  drcAnalysis,
  correlatePhysicalTiming,
  physicalInvestigation,
  physicalSourceArtifact,
  relevantForStage,
  physicalMetricsOf,
} from "./analysis/physical/index.js";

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

function fmt(v, digits = 2) {
  return v === undefined || v === null || isNaN(v) ? "-" : Number(v).toFixed(digits);
}

function fmtInt(v) {
  return v === undefined || v === null || isNaN(v) ? "-" : String(Math.round(v * 1000) / 1000);
}

const CLASS_STYLE = {
  [METRIC_CLASS.IMPROVED]: { color:C.note.mid, bg:C.note.bg, border:C.note.border, icon:<TrendingDown size={11}/> },
  [METRIC_CLASS.REGRESSED]: { color:C.error.mid, bg:C.error.bg, border:C.error.border, icon:<TrendingUp size={11}/> },
  [METRIC_CLASS.UNCHANGED]: { color:C.info.mid, bg:C.info.bg, border:C.info.border, icon:<Minus size={11}/> },
  REPORTED: { color:"#0369a1", bg:"#e0f2fe", border:"#bae6fd", icon:null },
  [METRIC_CLASS.NOT_AVAILABLE]: { color:"#9ca3af", bg:"#f1f5f9", border:"#e2e8f0", icon:null },
};

const UNIT_BY_KEY = {
  "physical.utilizationPct": "%",
  "physical.congestionPct": "%",
};

function ClassChip({ cls, label }) {
  const s = CLASS_STYLE[cls] || CLASS_STYLE[METRIC_CLASS.NOT_AVAILABLE];
  return (
    <span style={{ display:"inline-flex", alignItems:"center", gap:4, fontSize:9, fontWeight:800,
      color:s.color, background:s.bg, border:`1px solid ${s.border}`, padding:"1px 7px", borderRadius:10,
      textTransform:"uppercase", letterSpacing:0.4 }}>
      {s.icon}{label || cls}
    </span>
  );
}

function MetricStat({ label, value, unit, delta, deltaPp, relativePct, cls, artifactName, relevant }) {
  const s = CLASS_STYLE[cls] || CLASS_STYLE[METRIC_CLASS.NOT_AVAILABLE];
  return (
    <div style={{ background:"var(--bg-subtle)", border:"1px solid var(--border-subtle)", borderRadius:8, padding:"9px 11px", minWidth:0 }}>
      <div style={{ display:"flex", alignItems:"center", gap:5, flexWrap:"wrap" }}>
        <span style={{ fontSize:9, fontWeight:700, color:"var(--text-faint)", textTransform:"uppercase", letterSpacing:0.6 }}>{label}</span>
        {!relevant && <span style={{ fontSize:8, color:"var(--text-faint)", fontStyle:"italic" }}>(not stage-relevant)</span>}
      </div>
      <div style={{ fontSize:15, fontWeight:800, color:"var(--text-primary)", fontFamily:"monospace", marginTop:2 }}>
        {fmt(value)}{unit && value !== undefined ? <span style={{ fontSize:9, color:"var(--text-faint)", fontWeight:500 }}> {unit}</span> : null}
      </div>
      <div style={{ display:"flex", alignItems:"center", gap:5, marginTop:2, flexWrap:"wrap" }}>
        <ClassChip cls={cls}/>
        {delta !== undefined && cls !== METRIC_CLASS.NOT_AVAILABLE && (
          <span style={{ fontSize:9, fontFamily:"monospace", color:s.color, fontWeight:700 }}>
            {delta>=0?"↑":"↓"} {fmtInt(delta)}{deltaPp !== undefined ? " pp" : unit ? ` ${unit}` : ""}
            {relativePct !== undefined && <span style={{ color:"#9ca3af", fontWeight:500 }}> ({fmt(relativePct,1)}% rel)</span>}
          </span>
        )}
      </div>
      {artifactName && <div style={{ fontSize:8.5, color:"#9ca3af", marginTop:3, fontFamily:"monospace", display:"flex", alignItems:"center", gap:3 }}>
        <FileText size={8}/> {artifactName}
      </div>}
    </div>
  );
}

export default function PhysicalDesignPanel({ run, baselineRun }) {
  const stage = run && run.stage;
  const physical = run && run.metrics && run.metrics.physical ? run.metrics.physical : {};

  const analysis = useMemo(() => {
    if (!baselineRun || baselineRun.id === run.id) return null;
    const changes = comparePhysicalMetrics(baselineRun, run, { stage });
    const verdict = physicalVerdict(changes);
    const corr = correlatePhysicalTiming(baselineRun, run, { stage });
    const hints = physicalInvestigation({
      changes,
      affectedClocks: corr.timing.affectedClocks,
      netDelay: corr.netDelay,
      baselineRun,
      candidateRun: run,
    });
    return { changes, verdict, corr, hints };
  }, [run, baselineRun, stage]);

  const byKey = useMemo(() => {
    const m = {};
    if (!analysis) return m;
    for (const c of analysis.changes) m[c.metric] = c;
    return m;
  }, [analysis]);

  const keys = ["physical.utilizationPct", "physical.congestionPct", "physical.wireLength", "physical.drcViolations"];

  if (!physicalMetricsOf(run).length) {
    return (
      <div style={{ borderRadius:10, border:"1px solid var(--border-color)", background:"var(--bg-card)", padding:"12px 14px" }}>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
          <Boxes size={13} color="var(--text-faint)"/>
          <span style={{ fontSize:11, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.6 }}>Physical Design</span>
        </div>
        <div style={{ fontSize:11, color:"var(--text-faint)" }}>
          No normalized physical metrics for this run - import a floorplan/placement/CTS/routing/signoff artifact to enable physical analysis.
        </div>
      </div>
    );
  }

  const verdictStyle = analysis && (analysis.verdict.status === PHYSICAL_VERDICT.REGRESSION || analysis.verdict.status === PHYSICAL_VERDICT.MIXED)
    ? C.error : analysis && analysis.verdict.status === PHYSICAL_VERDICT.IMPROVEMENT ? C.note : C.info;

  return (
    <div style={{ borderRadius:10, border:`1px solid ${analysis ? verdictStyle.border : "var(--border-color)"}`, background:"var(--bg-card)", padding:"12px 14px", display:"flex", flexDirection:"column", gap:10, minWidth:0 }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
        <Boxes size={13} color={analysis ? verdictStyle.mid : "var(--text-muted)"}/>
        <span style={{ fontSize:11, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.6 }}>
          Physical Design {stage ? <span style={{ color:"var(--text-faint)" }}>· {STAGE_LABEL[stage] || stage}</span> : null}
        </span>
        {analysis && (
          <span style={{ marginLeft:"auto", fontSize:10, fontWeight:800, color:verdictStyle.mid, textTransform:"uppercase", letterSpacing:0.5 }}>
            {analysis.verdict.status === PHYSICAL_VERDICT.NO_EVIDENCE ? "No comparable physical evidence" : analysis.verdict.status}
          </span>
        )}
      </div>

      <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(130px, 1fr))", gap:8 }}>
        {keys.map((key) => {
          const change = analysis ? byKey[key] : null;
          const artifactName = physicalSourceArtifact(run, key);
          const field = key.split(".")[1];
          const val = physical[field];
          const cls = change
            ? change.classification
            : (val !== undefined ? "REPORTED" : METRIC_CLASS.NOT_AVAILABLE);
          return (
            <MetricStat key={key}
              label={change ? change.label : field}
              value={val}
              unit={change ? change.unit : UNIT_BY_KEY[key]}
              delta={change && change.delta}
              deltaPp={change && change.deltaPp}
              relativePct={change && change.relativePct}
              cls={cls}
              artifactName={artifactName && artifactName.name}
              relevant={stage ? relevantForStage(key, stage) : true}
            />
          );
        })}
      </div>

      {!analysis && (
        <div style={{ fontSize:10.5, color:"#9ca3af" }}>
          Select a baseline run in the Workspace to compare physical metrics, see related timing evidence and investigation hints.
        </div>
      )}

      {analysis && analysis.verdict.regressed.length > 0 && (
        <div style={{ background:verdictStyle.bg, border:`1px solid ${verdictStyle.border}`, borderRadius:8, padding:"8px 12px", display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
          <AlertTriangle size={12} color={verdictStyle.fg}/>
          <span style={{ fontSize:11, fontWeight:700, color:verdictStyle.fg }}>
            Physical regression - {analysis.verdict.regressed.length} metric(s)
          </span>
          <span style={{ display:"flex", gap:5, flexWrap:"wrap" }}>
            {analysis.verdict.regressed.map((m) => <ClassChip key={m.metric} cls={m.classification} label={m.label}/>)}
          </span>
        </div>
      )}

      {analysis && analysis.corr.correlations.length > 0 && (
        <div>
          <div style={{ fontSize:10, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>Related timing</div>
          <div style={{ fontSize:11, color:"var(--text-secondary)", display:"flex", flexDirection:"column", gap:3 }}>
            {analysis.corr.correlations.map((corr) => (
              <div key={corr.type} style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                <span style={{ fontWeight:700, fontSize:9, color:C.warning.fg, background:C.warning.bg, padding:"1px 7px", borderRadius:8, border:`1px solid ${C.warning.border}` }}>
                  {corr.strength}
                </span>
                <span>{corr.explanation}</span>
              </div>
            ))}
            {analysis.corr.timing.affectedClocks.map((c) => (
              <div key={c.clock} style={{ fontSize:10.5, fontFamily:"monospace", color:"var(--text-muted)" }}>
                {c.clock}: {c.regressedPathCount} regressed path(s)
              </div>
            ))}
          </div>
        </div>
      )}

      {analysis && analysis.hints.length > 0 && (
        <div>
          <div style={{ fontSize:10, fontWeight:700, color:"var(--text-muted)", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4, display:"flex", alignItems:"center", gap:5 }}>
            <Search size={10}/> Investigate
          </div>
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            {analysis.hints.map((h) => (
              <div key={h.id} style={{ display:"flex", alignItems:"flex-start", gap:7, fontSize:10.5 }}>
                <span style={{ fontWeight:800, color:"var(--text-faint)", fontFamily:"monospace", flexShrink:0 }}>{h.priority}.</span>
                <div style={{ flex:1, minWidth:0 }}>
                  <span style={{ fontWeight:600, color:"var(--text-primary)" }}>{h.title}</span>
                  <span style={{ color:"var(--text-muted)" }}> - {h.reason}</span>
                  {h.sourceArtifact && (
                    <div style={{ fontSize:9, color:"var(--text-faint)", fontFamily:"monospace", display:"flex", alignItems:"center", gap:3, marginTop:1 }}>
                      <FileText size={8}/> {h.sourceArtifact.name}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}