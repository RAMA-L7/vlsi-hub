// Experiments page (docs/experiments.md) - multi-run design-space analysis.
// Groups a block's runs by experiment tag, ranks them per metric, shows
// spread/variance, compares each group's winner against the stage baseline,
// and displays categorical signoff readiness (readinessByExperiment).

import { useState, useEffect, useMemo, useCallback } from "react";
import { FlaskConical, Trophy, Database, Tag, X, AlertCircle, Plus, Save, Trash2, Play, ShieldCheck } from "lucide-react";

import {
  listProjects, listDesignsByProject, listBlocksByDesign,
  listRunsByBlock, orderRuns, getBaseline, loadRun,
  createExperiment, listExperimentsByBlock,
  addExperimentRuns, removeExperimentRun,
  setExperimentBaseline, setExperimentStatus, setExperimentObjective,
  deleteExperiment, loadExperimentRuns, subscribeConnection,
} from "./storage/dataSource.js";
import { EXPERIMENT_STATUSES } from "./storage/index.js";
import {
  analyzeExperiments, DEFAULT_METRICS,
} from "./analysis/experiments/index.js";
import {
  experimentTradeoffs, objectiveKeys, METRIC_CLASS,
} from "./analysis/physical/index.js";
import { metricDirection, RUN_CLASS } from "./analysis/comparison/index.js";
import { readinessByExperiment } from "./analysis/signoff/index.js";
import VirtualTable from "./components/VirtualTable.jsx";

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
const RUN_CLASS_STYLE = {
  [RUN_CLASS.IMPROVED]: C.note,
  [RUN_CLASS.REGRESSED]: C.error,
  [RUN_CLASS.MIXED]: C.warning,
  [RUN_CLASS.UNCHANGED]: C.info,
  [RUN_CLASS.INSUFFICIENT_DATA]: null,
};
const READINESS_STYLE = {
  READY:         { label:"READY",         ...C.note },
  NOT_READY:     { label:"NOT READY",     ...C.error },
  INCOMPLETE:    { label:"INCOMPLETE",    ...C.warning },
  NOT_EVALUATED: { label:"NOT EVALUATED", fg:"#6b7280", bg:"#f3f4f6", border:"#e5e7eb" },
};
const VIRTUAL_THRESHOLD = 20;

function fmtNum(v, digits = 3) {
  return v === undefined || v === null || isNaN(v) ? "-" : Number(v).toFixed(digits);
}

function VerdictBadge({ classification }) {
  const s = RUN_CLASS_STYLE[classification];
  if (!s) return <span style={{ fontSize:9, color:"#9ca3af", fontWeight:700, textTransform:"uppercase", letterSpacing:0.5 }}>{classification || "-"}</span>;
  return (
    <span style={{ fontSize:9, fontWeight:800, letterSpacing:0.4, textTransform:"uppercase",
      color:s.fg, background:s.bg, border:`1px solid ${s.border}`, padding:"1px 7px", borderRadius:8 }}>
      {classification}
    </span>
  );
}

function ReadinessBadge({ readiness, blockers }) {
  const s = READINESS_STYLE[readiness] || READINESS_STYLE.NOT_EVALUATED;
  const title = typeof blockers === "number"
    ? `Signoff readiness: ${s.label} (${blockers} blocker${blockers === 1 ? "" : "s"})`
    : `Signoff readiness: ${s.label}`;
  return (
    <span title={title} style={{
      display:"inline-flex", alignItems:"center", gap:4,
      fontSize:8.5, fontWeight:800, letterSpacing:0.4, textTransform:"uppercase",
      color:s.fg, background:s.bg, border:`1px solid ${s.border}`,
      padding:"1px 6px", borderRadius:8, whiteSpace:"nowrap",
    }}>
      {s.label}
    </span>
  );
}

// -- Group card ---------------------------------------------------------------

function GroupCard({ group, primaryMetric, readiness }) {
  const metricKeys = Object.keys(group.ranking || {});
  const winnerId = group.best ? group.best.runId : null;
  const baseline = group.vsBaseline;

  const readinessMap = useMemo(() => {
    const map = new Map();
    if (readiness && Array.isArray(readiness.runs)) {
      for (const r of readiness.runs) map.set(r.runId, r);
    }
    return map;
  }, [readiness]);

  const rankingRows = useMemo(() => {
    const byMetricAndRun = {};
    for (const k of metricKeys) {
      const m = new Map();
      for (const entry of group.ranking[k] || []) m.set(entry.runId, entry);
      byMetricAndRun[k] = m;
    }
    return (group.runs || []).map((runId) => {
      const rInfo = readinessMap.get(runId) || null;
      return {
        runId,
        isWinner: runId === winnerId,
        readiness: rInfo ? rInfo.readiness : null,
        blockers: rInfo ? rInfo.blockers : null,
        entries: byMetricAndRun,
      };
    });
  }, [group.runs, group.ranking, metricKeys, winnerId, readinessMap]);

  const rankingColumns = useMemo(() => {
    const cols = [
      {
        key: "runId",
        label: "Run",
        width: 150,
        render: (r) => (
          <span style={{ fontFamily:"monospace", fontWeight:r.isWinner ? 800 : 500, color:r.isWinner ? "#92400E" : "#374151", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
            {r.runId}
            {r.isWinner && <span style={{ marginLeft:6, fontSize:8, fontWeight:800, color:"#EF9F27" }}>WINNER</span>}
          </span>
        ),
      },
      {
        key: "readiness",
        label: "Signoff",
        width: 115,
        render: (r) => r.readiness
          ? <ReadinessBadge readiness={r.readiness} blockers={r.blockers}/>
          : <span style={{ fontSize:10, color:"#d1d5db" }}>-</span>,
      },
    ];
    for (const k of metricKeys) {
      const bestVal = group.ranking[k] && group.ranking[k][0] ? group.ranking[k][0].value : undefined;
      cols.push({
        key: k,
        label: `${metricDirection(k).label}${k === primaryMetric ? " *" : ""}`,
        width: 100,
        align: "right",
        render: (r) => {
          const entry = r.entries[k].get(r.runId);
          if (!entry) return <span style={{ color:"#d1d5db" }}>-</span>;
          const bestHere = entry.value === bestVal;
          return (
            <span style={{
              fontFamily:"monospace",
              color: bestHere && k === primaryMetric ? C.note.mid : bestHere ? "#1D9E75" : "#374151",
              fontWeight: bestHere ? 800 : 500,
            }}>
              {fmtNum(entry.value)}
            </span>
          );
        },
      });
    }
    return cols;
  }, [metricKeys, group.ranking, primaryMetric]);

  return (
    <div style={{ background:"var(--bg-card)", borderRadius:12, border:"1px solid var(--border-color)", padding:"16px 18px", display:"flex", flexDirection:"column", gap:12, minWidth:0 }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
        <FlaskConical size={14} color="#7F77DD"/>
        <span style={{ fontSize:14, fontWeight:700, color:"var(--text-primary)", fontFamily:"monospace" }}>{group.name}</span>
        <span style={{ fontSize:10, color:"#6b7280", background:"#f1f5f9", borderRadius:10, padding:"1px 8px", fontWeight:600 }}>{group.count} run{group.count !== 1 ? "s" : ""}</span>
        {baseline && <span style={{ marginLeft:"auto" }}><VerdictBadge classification={baseline.classification}/></span>}
      </div>

      {group.best ? (
        <div style={{ display:"flex", alignItems:"center", gap:10, background:"#fafbff", border:"1px solid #e8eaf2", borderRadius:10, padding:"10px 13px" }}>
          <Trophy size={15} color="#EF9F27"/>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:11, color:"#6b7280" }}>
              Winner <strong style={{ fontFamily:"monospace", color:"#111" }}>{group.best.runId}</strong>
              {baseline && <> vs baseline <strong style={{ fontFamily:"monospace", color:"#374151" }}>{baseline.metric}</strong></>}
            </div>
            <div style={{ fontSize:10, color:"#9ca3af", marginTop:1 }}>
              best <span style={{ fontFamily:"monospace" }}>{group.best.metric}</span> = <strong style={{ fontFamily:"monospace", color:"#111" }}>{fmtNum(group.best.value)}</strong>
              {baseline && baseline.runId !== group.best.runId && <> · verdict on {baseline.runId}</>}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ fontSize:11, color:"#9ca3af", background:"#f9fafb", borderRadius:10, padding:"10px 13px" }}>
          No rankable metric in this group - the runs carry no requested metric.
        </div>
      )}

      {group.perRun && group.perRun.length > 0 && (
        <div style={{ display:"flex", alignItems:"center", gap:5, flexWrap:"wrap" }}>
          <span style={{ fontSize:9, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5 }}>vs baseline</span>
          {group.perRun.slice(0, 24).map((p) => {
            const s = RUN_CLASS_STYLE[p.classification];
            return (
              <span key={p.runId} title={p.runId}
                style={{ fontSize:9, fontWeight:700, fontFamily:"monospace", cursor:"default",
                  color:s ? s.fg : "#9ca3af", background:s ? s.bg : "#f1f5f9", border:`1px solid ${s ? s.border : "#e2e8f0"}`, borderRadius:10, padding:"1px 7px" }}>
                {p.runId} {p.classification}
              </span>
            );
          })}
          {group.perRun.length > 24 && (
            <span style={{ fontSize:9, color:"#9ca3af" }}>+{group.perRun.length - 24} more</span>
          )}
        </div>
      )}

      {readiness && Array.isArray(readiness.runs) && readiness.runs.length > 0 && (
        <div style={{ display:"flex", alignItems:"center", gap:5, flexWrap:"wrap" }}>
          <span style={{ fontSize:9, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5, display:"inline-flex", alignItems:"center", gap:3 }}>
            <ShieldCheck size={10}/> signoff
          </span>
          {readiness.runs.slice(0, 24).map((r) => (
            <span key={r.runId} style={{ display:"inline-flex", alignItems:"center", gap:4, fontSize:9.5, fontFamily:"monospace", color:"#374151", background:"#f8fafc", border:"1px solid #e2e8f0", borderRadius:10, padding:"1px 7px" }}>
              <span>{r.runId}</span>
              <ReadinessBadge readiness={r.readiness} blockers={r.blockers}/>
            </span>
          ))}
          {readiness.runs.length > 24 && (
            <span style={{ fontSize:9, color:"#9ca3af" }}>+{readiness.runs.length - 24} more in table</span>
          )}
        </div>
      )}

      {metricKeys.length > 0 && (
        <div>
          <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4, display:"flex", alignItems:"center", gap:6 }}>
            <span>Ranking <span style={{ color:"#9ca3af" }}>- best first per metric</span></span>
            {rankingRows.length > VIRTUAL_THRESHOLD && (
              <span style={{ fontSize:9, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
                virtualized ({rankingRows.length} runs)
              </span>
            )}
          </div>
          {rankingRows.length > VIRTUAL_THRESHOLD ? (
            <VirtualTable
              rows={rankingRows}
              columns={rankingColumns}
              rowHeight={34}
              height={320}
              getRowKey={(r) => r.runId}
              ariaLabel="Experiment run ranking"
            />
          ) : (
            <div style={{ overflowX:"auto" }}>
              <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign:"left", padding:"4px 6px", color:"#9ca3af", fontWeight:600 }}>Run</th>
                    <th style={{ textAlign:"left", padding:"4px 6px", color:"#9ca3af", fontWeight:600 }}>Signoff</th>
                    {metricKeys.map((k) => (
                      <th key={k} style={{ textAlign:"right", padding:"4px 6px", color: k === primaryMetric ? C.info.fg : "#9ca3af", fontWeight:k === primaryMetric ? 800 : 600 }}>
                        {metricDirection(k).label}{k === primaryMetric ? " *" : ""}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rankingRows.map((row) => (
                    <tr key={row.runId} style={{ background:row.isWinner ? "#FFF8EC" : "transparent" }}>
                      <td style={{ padding:"4px 6px", fontFamily:"monospace", fontWeight:row.isWinner ? 800 : 500, color:row.isWinner ? "#92400E" : "#374151" }}>
                        {row.runId}{row.isWinner && <span style={{ marginLeft:6, fontSize:8, fontWeight:800, color:"#EF9F27" }}>WINNER</span>}
                      </td>
                      <td style={{ padding:"4px 6px" }}>
                        {row.readiness ? <ReadinessBadge readiness={row.readiness} blockers={row.blockers}/> : <span style={{ color:"#d1d5db" }}>-</span>}
                      </td>
                      {metricKeys.map((k) => {
                        const entry = row.entries[k].get(row.runId);
                        if (!entry) return <td key={k} style={{ textAlign:"right", padding:"4px 6px", color:"#d1d5db" }}>-</td>;
                        const bestHere = entry.value === group.ranking[k][0].value;
                        return (
                          <td key={k} style={{ textAlign:"right", padding:"4px 6px", fontFamily:"monospace",
                            color:bestHere && k === primaryMetric ? C.note.mid : bestHere ? "#1D9E75" : "#374151", fontWeight:bestHere ? 800 : 500 }}>
                            {fmtNum(entry.value)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {group.spread.length > 0 && (
        <div>
          <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>
            Spread <span style={{ color:"#9ca3af" }}>- min · max · mean · stdev across runs</span>
          </div>
          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:10.5 }}>
            <thead>
              <tr>
                <th style={{ textAlign:"left", padding:"3px 6px", color:"#9ca3af", fontWeight:600 }}>Metric</th>
                {["n","min","max","mean","stdev","range"].map((h) => (
                  <th key={h} style={{ textAlign:"right", padding:"3px 6px", color:"#9ca3af", fontWeight:600 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.spread.map((s) => (
                <tr key={s.metric}>
                  <td style={{ padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>{s.metric}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", color:"#9ca3af", fontFamily:"monospace" }}>{s.count}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>{fmtNum(s.min)}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>{fmtNum(s.max)}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>{fmtNum(s.mean)}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>{fmtNum(s.stdev)}</td>
                  <td style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#6b7280" }}>{fmtNum(s.range)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// -- Persistent experiment card (phase 10) ------------------------------------

const STATUS_STYLE = {
  DRAFT: { fg:"#6b7280", bg:"#f1f5f9", border:"#e2e8f0" },
  ACTIVE: { fg:C.info.fg, bg:C.info.bg, border:C.info.border },
  COMPLETED: { fg:C.note.fg, bg:C.note.bg, border:C.note.border },
  ARCHIVED: { fg:"#9ca3af", bg:"#f3f4f6", border:"#e5e7eb" },
};

function ObjectiveEditor({ objective, onSave }) {
  const [primary, setPrimary] = useState((objective && objective.primary) || "");
  const [secondary, setSecondary] = useState(((objective && objective.secondary) || []).join(", "));
  const [constraints, setConstraints] = useState(((objective && objective.constraints) || []).join(", "));
  const inputStyle = {
    padding:"5px 9px", border:"1px solid #e5e7eb", borderRadius:7, fontSize:11,
    fontFamily:"monospace", background:"#fafafa", color:"#374151", minWidth:0, flex:1,
  };
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
      <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
        <input style={{ ...inputStyle, flex:2 }} placeholder="primary (qor.wns)" value={primary}
          onChange={(e) => setPrimary(e.target.value)} title="Primary objective metric key"/>
        <input style={inputStyle} placeholder="secondary (comma-separated keys)" value={secondary}
          onChange={(e) => setSecondary(e.target.value)} title="Secondary objective metric keys"/>
        <input style={inputStyle} placeholder="constraints (e.g. physical.drcViolations = 0)" value={constraints}
          onChange={(e) => setConstraints(e.target.value)} title="Constraint metric keys (must-hold, never ranked)"/>
        <button onClick={() => onSave({
          primary: primary.trim() || undefined,
          secondary: secondary.split(",").map((s) => s.trim()).filter(Boolean),
          constraints: constraints.split(",").map((s) => s.trim()).filter(Boolean),
        })}
          style={{ display:"flex", alignItems:"center", gap:5, padding:"5px 12px", borderRadius:7, border:"1px solid #c7d2fe",
            background:"#EEF2FF", color:"#4338CA", fontSize:11, fontWeight:700, cursor:"pointer" }}>
          <Save size={11}/> Save objective
        </button>
      </div>
    </div>
  );
}

const CLASS_CHIP_STYLE = {
  [METRIC_CLASS.IMPROVED]: { fg:C.note.mid },
  [METRIC_CLASS.REGRESSED]: { fg:C.error.mid },
  [METRIC_CLASS.UNCHANGED]: { fg:C.info.mid },
};

function TradeoffTable({ tradeoffs, readiness }) {
  const keys = tradeoffs.objectiveKeys;
  const headers = [...keys.rankKeys, ...keys.constraintKeys];

  const readinessMap = useMemo(() => {
    const map = new Map();
    if (readiness && Array.isArray(readiness.runs)) {
      for (const r of readiness.runs) map.set(r.runId, r);
    }
    return map;
  }, [readiness]);

  const columns = useMemo(() => {
    const cols = [
      {
        key: "runId",
        label: "Run",
        width: 140,
        render: (row) => <span style={{ fontFamily:"monospace", color:"#374151", fontWeight:600 }}>{row.runId}</span>,
      },
      {
        key: "readiness",
        label: "Signoff",
        width: 115,
        render: (row) => {
          const rInfo = readinessMap.get(row.runId);
          return rInfo ? <ReadinessBadge readiness={rInfo.readiness} blockers={rInfo.blockers}/> : <span style={{ color:"#d1d5db" }}>-</span>;
        },
      },
    ];
    for (const k of headers) {
      cols.push({
        key: k,
        label: `${metricDirection(k).label}${keys.constraintKeys.includes(k) ? " !" : ""}`,
        width: 110,
        align: "right",
        render: (row) => {
          const m = (row.metrics || []).find((x) => x.key === k);
          if (!m) return <span style={{ color:"#d1d5db" }}>-</span>;
          const s = CLASS_CHIP_STYLE[m.classification];
          return (
            <div style={{ textAlign:"right", fontFamily:"monospace", lineHeight:1.15 }}>
              <div style={{ color:"#374151", fontSize:11 }}>{m.value !== undefined ? fmtNum(m.value) : "-"}</div>
              {m.classification !== METRIC_CLASS.NOT_AVAILABLE && (
                <div style={{ fontSize:8, fontWeight:800, color: s ? s.fg : "#9ca3af", textTransform:"uppercase" }}>{m.classification}</div>
              )}
            </div>
          );
        },
      });
    }
    cols.push({
      key: "summary",
      label: "Summary",
      minWidth: 140,
      align: "right",
      render: (row) => (
        <span style={{
          fontSize:9.5,
          color: row.summary.some((s) => s.includes("worse")) ? C.error.fg : row.summary.some((s) => s.includes("better")) ? C.note.fg : "#9ca3af",
          overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap",
        }}>
          {row.summary.join(" · ") || "-"}
        </span>
      ),
    });
    return cols;
  }, [headers, keys.constraintKeys, readinessMap]);

  if (!headers.length) return null;

  return (
    <div>
      <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4, display:"flex", alignItems:"center", gap:6 }}>
        <span>Tradeoffs <span style={{ color:"#9ca3af" }}>- explicit objectives, engineer decides</span></span>
        {tradeoffs.runs.length > VIRTUAL_THRESHOLD && (
          <span style={{ fontSize:9, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
            virtualized ({tradeoffs.runs.length} runs)
          </span>
        )}
      </div>
      {tradeoffs.runs.length > VIRTUAL_THRESHOLD ? (
        <VirtualTable
          rows={tradeoffs.runs}
          columns={columns}
          rowHeight={40}
          height={320}
          getRowKey={(row) => row.runId}
          ariaLabel="Experiment physical tradeoffs"
        />
      ) : (
        <div style={{ overflowX:"auto" }}>
          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:10.5 }}>
            <thead>
              <tr>
                <th style={{ textAlign:"left", padding:"3px 6px", color:"#9ca3af", fontWeight:600 }}>Run</th>
                <th style={{ textAlign:"left", padding:"3px 6px", color:"#9ca3af", fontWeight:600 }}>Signoff</th>
                {headers.map((k) => (
                  <th key={k} style={{ textAlign:"right", padding:"3px 6px", color:"#9ca3af", fontWeight:600, fontFamily:"monospace" }}>
                    {metricDirection(k).label}
                    {keys.constraintKeys.includes(k) && <span style={{ color:"#ef9f27" }}> !</span>}
                  </th>
                ))}
                <th style={{ textAlign:"right", padding:"3px 6px", color:"#9ca3af", fontWeight:600 }}>Summary</th>
              </tr>
            </thead>
            <tbody>
              {tradeoffs.runs.map((row) => {
                const rInfo = readinessMap.get(row.runId);
                return (
                  <tr key={row.runId}>
                    <td style={{ padding:"3px 6px", fontFamily:"monospace", color:"#374151", fontWeight:600 }}>{row.runId}</td>
                    <td style={{ padding:"3px 6px" }}>
                      {rInfo ? <ReadinessBadge readiness={rInfo.readiness} blockers={rInfo.blockers}/> : <span style={{ color:"#d1d5db" }}>-</span>}
                    </td>
                    {row.metrics.map((m) => {
                      const s = CLASS_CHIP_STYLE[m.classification];
                      return (
                        <td key={m.key} style={{ textAlign:"right", padding:"3px 6px", fontFamily:"monospace", color:"#374151" }}>
                          {m.value !== undefined ? fmtNum(m.value) : "-"}
                          {m.classification !== METRIC_CLASS.NOT_AVAILABLE && (
                            <div style={{ fontSize:8, fontWeight:800, color: s ? s.fg : "#9ca3af", textTransform:"uppercase" }}>{m.classification}</div>
                          )}
                        </td>
                      );
                    })}
                    <td style={{ textAlign:"right", padding:"3px 6px", fontSize:9.5, color: row.summary.some((s) => s.includes("worse")) ? C.error.fg : row.summary.some((s) => s.includes("better")) ? C.note.fg : "#9ca3af" }}>
                      {row.summary.join(" · ") || "-"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ExperimentCard({ experiment, blockRuns, actions, analysis, busy }) {
  const memberIds = experiment.runIds || [];
  const candidateRuns = blockRuns.filter((r) => !memberIds.includes(r.id));
  const statusStyle = STATUS_STYLE[experiment.status] || STATUS_STYLE.DRAFT;
  const report = analysis && analysis.report;
  const tradeoffs = analysis && analysis.tradeoffs;
  const readiness = analysis && analysis.readiness;

  return (
    <div style={{ background:"var(--bg-card)", borderRadius:12, border:"1px solid var(--border-color)", padding:"14px 16px", display:"flex", flexDirection:"column", gap:10, minWidth:0 }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
        <FlaskConical size={14} color="#7F77DD"/>
        <span style={{ fontSize:13.5, fontWeight:700, color:"var(--text-primary)", fontFamily:"monospace" }}>{experiment.name}</span>
        {experiment.stage && (
          <span style={{ fontSize:10, color:"#6b7280", background:"#f1f5f9", borderRadius:10, padding:"1px 8px", fontWeight:600 }}>
            {STAGE_LABEL[experiment.stage] || experiment.stage}
          </span>
        )}
        <span style={{ fontSize:10, fontWeight:700, color:statusStyle.fg, background:statusStyle.bg, border:`1px solid ${statusStyle.border}`, borderRadius:10, padding:"1px 8px" }}>
          {experiment.status}
        </span>
        <span style={{ fontSize:10, color:"#9ca3af" }}>{memberIds.length} run{memberIds.length !== 1 ? "s" : ""}</span>
        <span style={{ marginLeft:"auto", display:"flex", gap:5 }}>
          {EXPERIMENT_STATUSES.filter((s) => s !== "DRAFT").map((s) => (
            <button key={s} onClick={() => actions.onStatus(experiment, s)} disabled={experiment.status === s || busy}
              style={{ fontSize:9, fontWeight:700, padding:"3px 9px", borderRadius:7, border:"1px solid #e2e8f0",
                background: experiment.status === s ? "#f1f5f9" : "#fff", color:"#6b7280", cursor:"pointer" }}>
              {s}
            </button>
          ))}
          <button onClick={() => actions.onDelete(experiment)} disabled={busy}
            style={{ display:"flex", alignItems:"center", gap:4, fontSize:9, fontWeight:700, padding:"3px 9px", borderRadius:7,
              border:"1px solid #F09595", background:"#FCEBEB", color:C.error.fg, cursor:"pointer" }}>
            <Trash2 size={9}/> Delete
          </button>
        </span>
      </div>

      <ObjectiveEditor objective={experiment.objective} onSave={(objective) => actions.onObjective(experiment, objective)}/>

      <div style={{ display:"flex", alignItems:"flex-start", gap:10, flexWrap:"wrap" }}>
        <div style={{ flex:1, minWidth:200 }}>
          <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:4 }}>
            Runs <span style={{ color:"#9ca3af" }}>- references only; runs stay the source of truth</span>
          </div>
          <div style={{ display:"flex", gap:5, flexWrap:"wrap", marginBottom:6 }}>
            {memberIds.length === 0 && <span style={{ fontSize:10.5, color:"#9ca3af" }}>No runs yet - add runs below.</span>}
            {memberIds.map((rid) => (
              <span key={rid} style={{ display:"inline-flex", alignItems:"center", gap:4, fontSize:10, fontFamily:"monospace",
                color:"#374151", background:"#f1f5f9", border:"1px solid #e2e8f0", borderRadius:10, padding:"2px 8px" }}>
                {experiment.baselineRunId === rid && <span style={{ fontWeight:800, color:C.info.fg, fontSize:8.5 }}>BASE</span>}
                {rid}
                <button onClick={() => actions.onRemoveRun(experiment, rid)} disabled={busy} title="Remove run"
                  style={{ border:"none", background:"none", cursor:"pointer", color:"#9ca3af", padding:0, display:"flex" }}>
                  <X size={10}/>
                </button>
              </span>
            ))}
          </div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", alignItems:"center" }}>
            <select id={`add-${experiment.id}`} style={{ padding:"5px 9px", border:"1px solid #e5e7eb", borderRadius:7, fontSize:11, background:"#fafafa", color:"#374151", maxWidth:220 }}>
              {candidateRuns.length === 0 && <option value="">no more runs in block</option>}
              {candidateRuns.map((r) => (
                <option key={r.id} value={r.id}>{r.id} · {r.stage || "?"} · {r.tool || "?"}</option>
              ))}
            </select>
            <button onClick={() => {
              const sel = document.getElementById(`add-${experiment.id}`);
              const rid = sel && sel.value;
              if (rid) actions.onAddRuns(experiment, [rid]);
            }} disabled={busy || !candidateRuns.length}
              style={{ display:"flex", alignItems:"center", gap:5, padding:"5px 11px", borderRadius:7, border:"1px solid #e2e8f0",
                background:"#f9fafb", color:"#374151", fontSize:11, fontWeight:600, cursor:"pointer" }}>
              <Plus size={11}/> Add run
            </button>
            <select id={`base-${experiment.id}`} defaultValue={experiment.baselineRunId || ""} style={{ padding:"5px 9px", border:"1px solid #e5e7eb", borderRadius:7, fontSize:11, background:"#fafafa", color:"#374151", maxWidth:150 }}>
              <option value="">baseline...</option>
              {memberIds.map((rid) => (
                <option key={rid} value={rid}>{rid}</option>
              ))}
            </select>
            <button onClick={() => {
              const sel = document.getElementById(`base-${experiment.id}`);
              const rid = sel && sel.value;
              if (rid) actions.onSetBaseline(experiment, rid);
            }} disabled={busy}
              style={{ padding:"5px 11px", borderRadius:7, border:"1px solid #e2e8f0", background:"#f9fafb", color:"#374151", fontSize:11, fontWeight:600, cursor:"pointer" }}>
              Set baseline
            </button>
            {experiment.baselineRunId && (
              <button onClick={() => actions.onSetBaseline(experiment, null)} disabled={busy}
                style={{ padding:"5px 11px", borderRadius:7, border:"1px solid #e2e8f0", background:"#f9fafb", color:"#6b7280", fontSize:11, cursor:"pointer" }}>
                Clear baseline
              </button>
            )}
            <button onClick={() => actions.onAnalyze(experiment)} disabled={busy || !memberIds.length}
              style={{ display:"flex", alignItems:"center", gap:5, marginLeft:"auto", padding:"5px 12px", borderRadius:7,
                border:"1px solid #c7d2fe", background:"#EEF2FF", color:"#4338CA", fontSize:11, fontWeight:700, cursor:"pointer" }}>
              <Play size={11}/> Analyze
            </button>
          </div>
        </div>
      </div>

      {analysis && analysis.missingCount > 0 && (
        <div style={{ fontSize:10.5, color:C.warning.fg, background:C.warning.bg, border:`1px solid ${C.warning.border}`, borderRadius:7, padding:"6px 10px" }}>
          {analysis.missingCount} member run(s) no longer exist and were skipped: {analysis.missingRunIds.join(", ")}
        </div>
      )}

      {readiness && Array.isArray(readiness.runs) && readiness.runs.length > 0 && (
        <div style={{ background:"#f8fafc", border:"1px solid #e2e8f0", borderRadius:8, padding:"8px 10px" }}>
          <div style={{ fontSize:9.5, fontWeight:700, color:"#475569", textTransform:"uppercase", letterSpacing:0.5, marginBottom:5, display:"flex", alignItems:"center", gap:5 }}>
            <ShieldCheck size={11} color="#378ADD"/> Signoff Readiness (categorical per run, never scored)
          </div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
            {readiness.runs.map((r) => (
              <span key={r.runId} style={{ display:"inline-flex", alignItems:"center", gap:5, fontSize:10, fontFamily:"monospace", background:"#fff", border:"1px solid #e5e7eb", borderRadius:8, padding:"2px 8px" }}>
                <span>{r.runId}</span>
                <ReadinessBadge readiness={r.readiness} blockers={r.blockers}/>
                <span style={{ fontSize:9, color:"#9ca3af" }}>({r.blockers} blocker{r.blockers === 1 ? "" : "s"})</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {report && report.groups.length > 0 && (
        <GroupCard group={report.groups[0]} primaryMetric={report.primaryMetric} readiness={readiness}/>
      )}

      {tradeoffs && <TradeoffTable tradeoffs={tradeoffs} readiness={readiness}/>}
    </div>
  );
}

// -- Main page ----------------------------------------------------------------

export default function ExperimentsPage() {
  const [dataSourceEpoch, setDataSourceEpoch] = useState(0);
  useEffect(() => subscribeConnection(() => setDataSourceEpoch((n) => n + 1)), []);
  const [projects, setProjects] = useState([]);
  const [designs, setDesigns] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [projectId, setProjectId] = useState("");
  const [designId, setDesignId] = useState("");
  const [blockId, setBlockId] = useState("");
  const [runs, setRuns] = useState([]);
  const [stage, setStage] = useState("synthesis");
  const [baselineRun, setBaselineRun] = useState(null);
  const [error, setError] = useState(null);
  const [experiments, setExperiments] = useState([]);
  const [draftName, setDraftName] = useState("");
  const [expBusy, setExpBusy] = useState(false);
  const [analyses, setAnalyses] = useState({});

  useEffect(() => {
    listProjects().then(setProjects).catch((e) => setError(String((e && e.message) || e)));
  }, [dataSourceEpoch]);

  useEffect(() => {
    if (!projectId) { setDesigns([]); setDesignId(""); return; }
    listDesignsByProject(projectId).then(setDesigns).catch((e) => setError(String((e && e.message) || e)));
  }, [projectId, dataSourceEpoch]);

  useEffect(() => {
    if (!designId) { setBlocks([]); setBlockId(""); return; }
    listBlocksByDesign(designId)
      .then((raw) => {
        const sorted = [...raw].sort((a, b) => {
          if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
          return String(a.name || "").localeCompare(String(b.name || ""));
        });
        setBlocks(sorted);
      })
      .catch((e) => setError(String((e && e.message) || e)));
  }, [designId, dataSourceEpoch]);

  useEffect(() => {
    if (!blockId) { setRuns([]); setBaselineRun(null); return; }
    let cancelled = false;
    listRunsByBlock(blockId)
      .then((all) => { if (!cancelled) setRuns(orderRuns(all)); })
      .catch((e) => { if (!cancelled) setError(String((e && e.message) || e)); });
    return () => { cancelled = true; };
  }, [blockId, dataSourceEpoch]);

  useEffect(() => {
    if (!blockId) { setExperiments([]); return; }
    let cancelled = false;
    listExperimentsByBlock(blockId)
      .then((all) => { if (!cancelled) setExperiments(all); })
      .catch((e) => { if (!cancelled) setError(String((e && e.message) || e)); });
    return () => { cancelled = true; };
  }, [blockId, dataSourceEpoch]);

  const reloadExperiments = useCallback(() => {
    if (!blockId) return;
    listExperimentsByBlock(blockId).then(setExperiments).catch((e) => setError(String((e && e.message) || e)));
  }, [blockId]);

  const withExpBusy = async (fn) => {
    setExpBusy(true);
    try {
      await fn();
      await reloadExperiments();
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      setExpBusy(false);
    }
  };

  const expActions = {
    onStatus: (exp, status) => withExpBusy(() => setExperimentStatus(exp.id, status)),
    onDelete: (exp) => withExpBusy(() => deleteExperiment(exp.id)),
    onObjective: (exp, objective) => withExpBusy(() => setExperimentObjective(exp.id, objective)),
    onAddRuns: (exp, runIds) => withExpBusy(() => addExperimentRuns(exp.id, runIds)),
    onRemoveRun: (exp, runId) => withExpBusy(() => removeExperimentRun(exp.id, runId)),
    onSetBaseline: (exp, runId) => withExpBusy(() => setExperimentBaseline(exp.id, runId)),
    onAnalyze: async (exp) => {
      setExpBusy(true);
      try {
        const { runs: expRuns, missingRunIds } = await loadExperimentRuns(exp.id);
        const baseline = exp.baselineRunId ? await loadRun(exp.baselineRunId).catch(() => null) : null;
        const { rankKeys } = objectiveKeys(exp.objective);
        const metrics = rankKeys.length ? [...rankKeys, ...DEFAULT_METRICS.filter((k) => !rankKeys.includes(k))] : DEFAULT_METRICS;
        const report = analyzeExperiments({ runs: expRuns, baselineRun: baseline, metrics, groupName: exp.name });
        const tradeoffs = experimentTradeoffs({ runs: expRuns, baselineRun: baseline, objective: exp.objective });
        const readiness = readinessByExperiment(exp, expRuns);
        setAnalyses((prev) => ({
          ...prev,
          [exp.id]: { report, tradeoffs, readiness, missingCount: missingRunIds.length, missingRunIds },
        }));
      } catch (e) {
        setError(String((e && e.message) || e));
      } finally {
        setExpBusy(false);
      }
    },
  };

  const handleCreateExperiment = () => {
    if (!draftName.trim()) return;
    withExpBusy(async () => {
      const exp = await createExperiment({ projectId, blockId, designId, stage, name: draftName.trim() });
      setDraftName("");
      setExperiments((prev) => [...prev, exp]);
    });
  };

  const stages = useMemo(() => {
    const order = {};
    STAGE_ORDER.forEach((s, i) => { order[s] = i; });
    const uniq = [...new Set(runs.map((r) => r.stage || "synthesis"))];
    return uniq.sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
  }, [runs]);

  useEffect(() => {
    if (stages.length && !stages.includes(stage)) setStage(stages[0]);
  }, [stages, stage]);

  useEffect(() => {
    if (!blockId || !stage) { setBaselineRun(null); return; }
    let cancelled = false;
    getBaseline(blockId, stage)
      .then(async (baseline) => {
        if (cancelled) return;
        setBaselineRun(baseline ? await loadRun(baseline.runId).catch(() => null) : null);
      })
      .catch(() => { if (!cancelled) setBaselineRun(null); });
    return () => { cancelled = true; };
  }, [blockId, stage, dataSourceEpoch]);

  const stagedRuns = useMemo(
    () => runs.filter((r) => (r.stage || "synthesis") === stage),
    [runs, stage]
  );

  const report = useMemo(
    () => analyzeExperiments({ runs: stagedRuns, baselineRun, metrics: DEFAULT_METRICS }),
    [stagedRuns, baselineRun]
  );

  const groupReadiness = useMemo(() => {
    const out = {};
    for (const g of report.groups || []) {
      out[g.name] = readinessByExperiment({ id: g.name, name: g.name, runIds: g.runs }, stagedRuns);
    }
    return out;
  }, [report.groups, stagedRuns]);

  const selProject = projects.find((p) => p.id === projectId) || null;
  const selDesign = designs.find((d) => d.id === designId) || null;
  const selBlock = blocks.find((b) => b.id === blockId) || null;

  return (
    <div>
      <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:16 }}>
        <div>
          <h1 style={{ fontSize:20, fontWeight:700, color:"var(--text-primary)", margin:0 }}>Experiments</h1>
          <p style={{ fontSize:12, color:"var(--text-muted)", margin:"3px 0 0" }}>
            Multi-run design-space analysis - which configuration wins, and how much spread is there?
          </p>
        </div>
      </div>

      {error && (
        <div style={{ background:C.error.bg, border:`1px solid ${C.error.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.error.fg, marginBottom:14, display:"flex", alignItems:"center", gap:8 }}>
          <AlertCircle size={13}/>{error}
          <button onClick={() => setError(null)} style={{ marginLeft:"auto", border:"none", background:"none", cursor:"pointer", color:C.error.fg }}><X size={12}/></button>
        </div>
      )}

      {projects.length === 0 ? (
        <div style={{ background:"#fff", border:"1px dashed #cbd5e1", borderRadius:12, padding:"40px", textAlign:"center" }}>
          <Database size={22} color="#9ca3af" style={{ marginBottom:8 }}/>
          <div style={{ fontSize:13, fontWeight:600, color:"#374151" }}>No projects yet</div>
          <div style={{ fontSize:11, color:"#9ca3af", marginTop:4 }}>
            Load Real Caravel (Block + Top) in the Workspace (or import runs with <span style={{ fontFamily:"monospace" }}>experiment:</span> tags) to see grouped analysis here.
          </div>
        </div>
      ) : (
        <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
          {/* Selectors */}
          <div style={{ background:"var(--bg-card)", border:"1px solid var(--border-color)", borderRadius:12, padding:"14px 18px" }}>
            <div style={{ display:"flex", gap:12, flexWrap:"wrap", alignItems:"flex-end" }}>
              {[
                ["Project", projectId, setProjectId, projects, (p) => p.name],
                ["Design", designId, setDesignId, designs, (d) => d.name],
                ["Block", blockId, setBlockId, blocks, (b) => `${b.name} ${b.isTop ? "[TOP]" : "[BLOCK]"}`],
              ].map(([label, value, set, list, nameOf]) => (
                <div key={label} style={{ minWidth:180 }}>
                  <div style={{ fontSize:11, fontWeight:600, color:"var(--text-secondary)", marginBottom:4 }}>{label}</div>
                  <select value={value} onChange={(e) => set(e.target.value)}
                    style={{ width:"100%", padding:"6px 10px", border:"1px solid var(--border-color)", borderRadius:8, fontSize:12, background:"var(--bg-input)", color:"var(--text-secondary)" }}>
                    <option value="">-</option>
                    {list.map((item) => <option key={item.id} value={item.id}>{nameOf(item)}</option>)}
                  </select>
                </div>
              ))}
              {stages.length > 0 && (
                <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
                  <div style={{ fontSize:11, fontWeight:600, color:"var(--text-secondary)" }}>Stage</div>
                  <div style={{ display:"flex", gap:5, flexWrap:"wrap" }}>
                    {stages.map((s) => (
                      <button key={s} onClick={() => setStage(s)}
                        style={{ padding:"6px 12px", borderRadius:8, border:stage === s ? "1px solid var(--accent-primary)" : "1px solid var(--btn-secondary-border)",
                          background:stage === s ? "var(--accent-primary-bg)" : "var(--btn-secondary-bg)", color:stage === s ? "var(--accent-primary-fg)" : "var(--text-muted)",
                          fontSize:11, fontWeight:600, cursor:"pointer" }}>
                        {STAGE_LABEL[s] || s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {selBlock && (
              <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:10, fontSize:11, color:"#6b7280", flexWrap:"wrap" }}>
                <span><strong style={{ color:"#374151" }}>{selProject ? selProject.name : ""}</strong> -&gt; {selDesign ? selDesign.name : ""} -&gt; {selBlock.name} {selBlock.isTop ? "[TOP]" : "[BLOCK]"}</span>
                <span style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:5 }}>
                  {report.runCount} runs · {report.groupCount} groups · {report.ungroupedCount} ungrouped
                  {report.primaryMetric && <span style={{ color:"#9ca3af" }}>· primary {report.primaryMetric}</span>}
                </span>
              </div>
            )}
          </div>

          {!blockId ? (
            <div style={{ background:"#fff", border:"1px dashed #cbd5e1", borderRadius:12, padding:"30px", textAlign:"center", fontSize:12, color:"#9ca3af" }}>
              Select a project -&gt; design -&gt; block to analyze its run history.
            </div>
          ) : (
            <>
              <div style={{ background:"#fff", border:"1px solid #e5e7eb", borderRadius:12, padding:"14px 18px", display:"flex", flexDirection:"column", gap:10 }}>
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  <span style={{ fontSize:12, fontWeight:700, color:"#111" }}>Persistent Experiments</span>
                  <span style={{ fontSize:10, color:"#9ca3af" }}>first-class experiment entities - runs stay the source of truth</span>
                </div>
                <div style={{ display:"flex", gap:8 }}>
                  <input value={draftName} onChange={(e) => setDraftName(e.target.value)} placeholder="Experiment name (e.g. Utilization Sweep)"
                    onKeyDown={(e) => { if (e.key === "Enter") handleCreateExperiment(); }}
                    style={{ flex:1, padding:"7px 11px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, background:"#fafafa", color:"#374151" }}/>
                  <button onClick={handleCreateExperiment} disabled={expBusy || !draftName.trim()}
                    style={{ display:"flex", alignItems:"center", gap:5, padding:"7px 14px", borderRadius:8, border:"1px solid #c7d2fe",
                      background:"#EEF2FF", color:"#4338CA", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    <Plus size={12}/> Create DRAFT experiment
                  </button>
                </div>
                {experiments.length > 0 && (
                  <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
                    {experiments.map((exp) => (
                      <ExperimentCard key={exp.id} experiment={exp} blockRuns={runs}
                        actions={expActions} analysis={analyses[exp.id]} busy={expBusy}/>
                    ))}
                  </div>
                )}
              </div>

              {!baselineRun && (
                <div style={{ background:C.warning.bg, border:`1px solid ${C.warning.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.warning.fg, display:"flex", alignItems:"center", gap:8 }}>
                  No baseline set for {STAGE_LABEL[stage] || stage} in this block - per-run verdicts vs baseline are skipped. Set one in Workspace (Run -&gt; promote baseline).
                </div>
              )}

              {report.groupCount === 0 && report.ungroupedCount === 0 && (
                <div style={{ background:"#fff", border:"1px dashed #cbd5e1", borderRadius:12, padding:"30px", textAlign:"center", fontSize:12, color:"#9ca3af" }}>
                  No runs in this stage yet - import runs in the Workspace.
                </div>
              )}

              {report.groups.length > 0 && (
                <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(380px, 1fr))", gap:14, alignItems:"start" }}>
                  {report.groups.map((g) => (
                    <GroupCard key={g.name} group={g} primaryMetric={report.primaryMetric} readiness={groupReadiness[g.name]}/>
                  ))}
                </div>
              )}

              {report.ungroupedCount > 0 && (
                <div style={{ background:"#fff", border:"1px solid #e5e7eb", borderRadius:12, padding:"12px 16px" }}>
                  <div style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, marginBottom:6 }}>
                    Ungrouped <span style={{ color:"#9ca3af" }}>({report.ungroupedCount})</span>
                  </div>
                  <div style={{ display:"flex", gap:5, flexWrap:"wrap" }}>
                    {report.ungrouped.map((rid) => (
                      <span key={rid} style={{ fontSize:10, fontFamily:"monospace", color:"#6b7280", background:"#f9fafb", border:"1px solid #e5e7eb", borderRadius:10, padding:"2px 8px" }}>{rid}</span>
                    ))}
                  </div>
                  <div style={{ fontSize:10, color:"#9ca3af", marginTop:6, display:"flex", alignItems:"center", gap:5 }}>
                    <Tag size={10}/> Tag runs in the Workspace (e.g. <span style={{ fontFamily:"monospace" }}>experiment:util75</span>) to group them here.
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
