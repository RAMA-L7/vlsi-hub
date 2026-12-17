// Signoff Readiness Cockpit (docs/signoff-readiness.md, phase 11).
// Answers: "how much trustworthy signoff evidence does this run have, what is
// missing, what failed, what changed, and where is the evidence?"
// NOT a signoff engine - VLSI Hub consumes EDA tool results and reports
// readiness against explicit configuration. No fake health scores.

import { useState, useCallback, useEffect, useMemo } from "react";
import {
  ShieldCheck, ShieldAlert, CheckCircle, XCircle, HelpCircle, ExternalLink,
  AlertTriangle, GitCompare, FileSearch, Download, Layers,
} from "lucide-react";

import {
  listProjects, listDesignsByProject, listBlocksByDesign, listRunsByBlock,
  loadRun, orderRuns, listWaivers, getBaseline, getGateConfig, subscribeConnection, baselineCandidates,
} from "./storage/dataSource.js";
import {
  evaluateReadiness, compareReadiness, TRANSITION, coverageForAll,
  DOMAIN_LABEL, EVIDENCE_STATUS, normalizeScenarioMetrics, scenarioKey,
} from "./analysis/signoff/index.js";
import { evaluateGate } from "./analysis/gates/index.js";
import { compareRuns } from "./analysis/comparison/index.js";
import { listAuditEvents } from "./workflow/index.js";
import {
  buildSignoffPacket, formatSignoffMarkdown, formatSignoffHtml,
} from "./analysis/export/index.js";
import { RTA } from "./integrations/external-tools/index.js";
import VirtualTable from "./components/VirtualTable.jsx";

const C = {
  error:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  warning: { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  info:    { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note:    { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
  waived:  { fg:"#3730A3", bg:"#E0E7FF", border:"#A5B4FC", mid:"#4F46E5" },
};

const CLASS_STYLE = {
  READY:        { label:"READY",         fg:C.note.fg,    bg:C.note.bg,    border:C.note.border },
  NOT_READY:    { label:"NOT READY",     fg:C.error.fg,   bg:C.error.bg,   border:C.error.border },
  INCOMPLETE:   { label:"INCOMPLETE",    fg:C.warning.fg, bg:C.warning.bg, border:C.warning.border },
  NOT_EVALUATED:{ label:"NOT EVALUATED", fg:"#6b7280",    bg:"#f3f4f6",    border:"#e5e7eb" },
  EXTERNAL:     { label:"EXTERNAL",      fg:C.info.fg,    bg:C.info.bg,    border:C.info.border },
  PASS:         { label:"PASS",          fg:C.note.fg,    bg:C.note.bg,    border:C.note.border },
  FAIL:         { label:"FAIL",          fg:C.error.fg,   bg:C.error.bg,   border:C.error.border },
  WAIVED:       { label:"WAIVED",        fg:C.waived.fg,  bg:C.waived.bg,  border:C.waived.border },
  NOT_AVAILABLE:{ label:"NO EVIDENCE",   fg:C.warning.fg, bg:C.warning.bg, border:C.warning.border },
  REPORTED:     { label:"REPORTED",      fg:C.info.fg,    bg:C.info.bg,    border:C.info.border },
};

const STATUS_ICON = {
  PASS: <CheckCircle size={12} color={C.note.mid}/>,
  FAIL: <XCircle size={12} color={C.error.mid}/>,
  WAIVED: <ShieldAlert size={12} color={C.waived.mid}/>,
  NOT_AVAILABLE: <AlertTriangle size={12} color={C.warning.mid}/>,
  NOT_EVALUATED: <HelpCircle size={12} color="#9ca3af"/>,
};

const TRANSITION_STYLE = {
  [TRANSITION.REGRESSED]: { label:"regressed", color:C.error.mid },
  [TRANSITION.RESOLVED]: { label:"resolved", color:C.note.mid },
  [TRANSITION.EVIDENCE_LOST]: { label:"evidence lost", color:C.warning.mid },
  [TRANSITION.EVIDENCE_GAINED]: { label:"evidence gained", color:C.note.mid },
  [TRANSITION.STALE]: { label:"stale", color:C.warning.mid },
  [TRANSITION.UNCHANGED]: { label:"unchanged", color:"#9ca3af" },
  [TRANSITION.CHANGED]: { label:"changed", color:"#6b7280" },
};

function fmtVal(v, digits = 3) {
  if (v === undefined || v === null || typeof v !== "number" || Number.isNaN(v)) return "-";
  return Number.isInteger(v) ? String(v) : v.toFixed(digits);
}

function fmtInt(v) {
  if (v === undefined || v === null || typeof v !== "number" || Number.isNaN(v)) return "-";
  return String(Math.round(v));
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function findRawScenarioHoldNvp(run, targetScenario) {
  const raw = run && run.scenarioMetrics;
  if (!raw) return undefined;
  const targetKey = scenarioKey(targetScenario) || (targetScenario && targetScenario.name);
  const extract = (entry) => {
    if (!entry || typeof entry !== "object") return undefined;
    const src = entry.metrics && typeof entry.metrics === "object" ? entry.metrics : entry;
    const val = (src.timing && src.timing.holdNvp) ?? src.holdNvp;
    return typeof val === "number" && Number.isFinite(val) ? val : undefined;
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const sc = item.scenario || item;
      const k = scenarioKey(sc) || item.name;
      if (k && targetKey && String(k).toUpperCase() === String(targetKey).toUpperCase()) {
        return extract(item);
      }
    }
  } else if (typeof raw === "object") {
    for (const [k, val] of Object.entries(raw)) {
      const sc = (val && val.scenario) || { name: k };
      const sk = scenarioKey(sc) || k;
      if (sk && targetKey && String(sk).toUpperCase() === String(targetKey).toUpperCase()) {
        return extract(val);
      }
    }
  }
  return undefined;
}

function buildMcmmMatrixRows(run, report) {
  const normalized = run ? normalizeScenarioMetrics(run) : [];
  const reportMatrix = (report && Array.isArray(report.scenarioMatrix)) ? report.scenarioMatrix : [];
  const domainScenarioChecks = [
    ...((report && report.domains && report.domains.TIMING && report.domains.TIMING.scenarioChecks) || []),
    ...((report && report.domains && report.domains.POWER && report.domains.POWER.scenarioChecks) || []),
  ];

  const byKey = new Map();

  for (const entry of normalized) {
    const key = scenarioKey(entry.scenario) || entry.scenario.name;
    if (!key) continue;
    byKey.set(key, {
      key,
      scenario: entry.scenario,
      metrics: entry.metrics || {},
      holdNvp: findRawScenarioHoldNvp(run, entry.scenario),
      status: "REPORTED",
      checks: [],
    });
  }

  for (const row of reportMatrix) {
    const sc = row && row.scenario;
    const key = (sc && (scenarioKey(sc) || sc.name)) || null;
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.status = row.status || existing.status;
      existing.checks = Array.isArray(row.checks) ? row.checks : existing.checks;
    } else {
      byKey.set(key, {
        key,
        scenario: sc,
        metrics: {},
        holdNvp: undefined,
        status: row.status || "NOT_EVALUATED",
        checks: Array.isArray(row.checks) ? row.checks : [],
      });
    }
  }

  for (const chk of domainScenarioChecks) {
    const sc = chk.scenario || (chk.scenarioName ? { name: chk.scenarioName } : null);
    const key = (sc && (scenarioKey(sc) || sc.name)) || null;
    if (!key) continue;
    let existing = byKey.get(key);
    if (!existing) {
      existing = {
        key,
        scenario: sc,
        metrics: {},
        holdNvp: undefined,
        status: "NOT_EVALUATED",
        checks: [],
      };
      byKey.set(key, existing);
    }
    if (!existing.checks.some((c) => c.domain === chk.domain && c.check === chk.check)) {
      existing.checks.push(chk);
    }
  }

  return Array.from(byKey.values()).map((item) => {
    const qor = (item.metrics && item.metrics.qor) || {};
    const timing = (item.metrics && item.metrics.timing) || {};
    const power = (item.metrics && item.metrics.power) || {};
    const waivedChecks = item.checks.filter((c) => c.status === EVIDENCE_STATUS.WAIVED);
    const failingChecks = item.checks.filter((c) => c.status === EVIDENCE_STATUS.FAIL);

    let status = item.status;
    if (!status || status === "REPORTED") {
      if (failingChecks.length) status = EVIDENCE_STATUS.FAIL;
      else if (waivedChecks.length) status = EVIDENCE_STATUS.WAIVED;
      else if (item.checks.some((c) => c.status === EVIDENCE_STATUS.PASS)) status = EVIDENCE_STATUS.PASS;
    }

    return {
      ...item,
      status,
      setupWns: qor.wns,
      setupTns: qor.tns,
      setupNvp: qor.nvp,
      holdWns: timing.holdWns,
      holdTns: timing.holdTns,
      holdNvp: item.holdNvp,
      dynamicPower: qor.dynamicPower ?? power.dynamicPower,
      leakagePower: qor.leakagePower ?? power.leakagePower,
      waivedChecks,
      failingChecks,
    };
  });
}

function Chip({ style, children }) {
  return (
    <span style={{ display:"inline-flex", alignItems:"center", gap:4, padding:"1px 8px", borderRadius:10,
      fontSize:10, fontWeight:700, textTransform:"uppercase", letterSpacing:0.4, ...style }}>
      {children}
    </span>
  );
}

function RunPicker({ value, label, runs, onChange, allowNone }) {
  return (
    <div style={{ display:"flex", alignItems:"center", gap:8 }}>
      <span style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.6, width:130 }}>{label}</span>
      <select value={value || ""} onChange={(e) => onChange(e.target.value || null)} style={{ flex:1, padding:"6px 10px", border:"1px solid #e5e7eb", borderRadius:8, fontSize:12, color:"#374151", background:"#fafafa" }}>
        <option value="">{allowNone ? "- none -" : "select a run..."}</option>
        {runs.map((r) => (
          <option key={r.id} value={r.id}>{r.id} · {r.stage} · {r.tool}</option>
        ))}
      </select>
    </div>
  );
}

function EvidenceRow({ ev, transitions }) {
  const t = transitions && transitions.find((x) => x.domain === ev.domain && x.check === ev.check);
  const sc = ev.scenarios && ev.scenarios.length ? ev.scenarios.map((s) => s.name).join(", ") : null;
  const style = CLASS_STYLE[ev.status] || CLASS_STYLE.NOT_EVALUATED;
  const isWaived = ev.status === EVIDENCE_STATUS.WAIVED;

  return (
    <div style={{
      display:"flex", alignItems:"flex-start", gap:8, padding:"6px 6px",
      borderBottom:"1px solid #f3f4f6",
      background: isWaived ? "#f5f7ff" : "transparent",
      borderRadius: isWaived ? 6 : 0,
      marginBottom: isWaived ? 2 : 0,
    }}>
      <div style={{ flexShrink:0, marginTop:1 }}>{STATUS_ICON[ev.status] || <HelpCircle size={12} color="#9ca3af"/>}</div>
      <div style={{ flex:1, minWidth:0 }}>
        <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
          <span style={{ fontFamily:"monospace", fontSize:11, fontWeight:600, color:"#374151" }}>{ev.check}</span>
          {ev.required && <span style={{ fontSize:8, fontWeight:700, color:"#6b7280", background:"#f3f4f6", padding:"1px 6px", borderRadius:8, textTransform:"uppercase", letterSpacing:0.5 }}>required</span>}
          <Chip style={style}>{style.label}</Chip>
          {sc && <span style={{ fontSize:9.5, color:"#7F77DD", fontFamily:"monospace" }}>@{sc}</span>}
          {t && (
            <span style={{ fontSize:9.5, fontWeight:700, color:TRANSITION_STYLE[t.transition].color }}>
              {t.prevStatus ? `${t.prevStatus} -> ` : ""}{t.currStatus} · {TRANSITION_STYLE[t.transition].label}
            </span>
          )}
        </div>
        <div style={{ fontSize:10.5, color:"#6b7280", marginTop:2, lineHeight:1.5 }}>{ev.message}</div>
        {isWaived && (
          <div style={{ fontSize:10, color:C.waived.fg, background:C.waived.bg, border:`1px solid ${C.waived.border}`, borderRadius:6, padding:"3px 8px", marginTop:4, display:"inline-flex", gap:8, flexWrap:"wrap" }}>
            <span><strong>Owner:</strong> {ev.waiverOwner || "owner"}</span>
            <span><strong>Reason:</strong> {ev.waiverReason || "approved waiver"}</span>
            {ev.originalStatus && <span><strong>Original:</strong> {ev.originalStatus}</span>}
            {ev.waiverExpiresAt && <span><strong>Expires:</strong> {new Date(ev.waiverExpiresAt).toLocaleDateString()}</span>}
          </div>
        )}
        {(ev.sourceTool || ev.sourceArtifact) && (
          <div style={{ fontSize:9.5, color:"#9ca3af", marginTop:2, fontFamily:"monospace" }}>
            {ev.sourceTool || "?"}{ev.sourceArtifact ? ` · ${ev.sourceArtifact}` : ""}
            {ev.sha256 ? ` · sha ${ev.sha256.slice(0, 8)}` : ""}
            {ev.lifecycle ? ` · ${ev.lifecycle.toLowerCase()}` : ""}
          </div>
        )}
      </div>
    </div>
  );
}

function McmmMatrixSection({ rows }) {
  const columns = useMemo(() => [
    {
      key: "scenario",
      label: "Scenario",
      width: 210,
      render: (r) => {
        const sc = r.scenario || {};
        const meta = [sc.mode, sc.corner, sc.voltageC != null ? `${sc.voltageC}V` : null, sc.temperatureC != null ? `${sc.temperatureC}C` : null]
          .filter(Boolean).join(" / ");
        return (
          <div style={{ minWidth:0 }}>
            <div style={{ fontFamily:"monospace", fontWeight:700, fontSize:11, color:"#111", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
              {sc.name || r.key}
            </div>
            {meta && <div style={{ fontSize:9.5, color:"#9ca3af", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{meta}</div>}
          </div>
        );
      },
    },
    {
      key: "status",
      label: "Status",
      width: 110,
      render: (r) => {
        const st = CLASS_STYLE[r.status] || CLASS_STYLE.NOT_EVALUATED;
        return <Chip style={st}>{st.label}</Chip>;
      },
    },
    {
      key: "setupWns",
      label: "Setup WNS",
      width: 90,
      align: "right",
      render: (r) => (
        <span style={{ fontFamily:"monospace", fontWeight:600, color: typeof r.setupWns === "number" && r.setupWns < 0 ? C.error.mid : "#374151" }}>
          {fmtVal(r.setupWns)}
        </span>
      ),
    },
    {
      key: "setupTns",
      label: "Setup TNS",
      width: 90,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtVal(r.setupTns)}</span>,
    },
    {
      key: "setupNvp",
      label: "Setup NVP",
      width: 85,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtInt(r.setupNvp)}</span>,
    },
    {
      key: "holdWns",
      label: "Hold WNS",
      width: 90,
      align: "right",
      render: (r) => (
        <span style={{ fontFamily:"monospace", fontWeight:600, color: typeof r.holdWns === "number" && r.holdWns < 0 ? C.error.mid : "#374151" }}>
          {fmtVal(r.holdWns)}
        </span>
      ),
    },
    {
      key: "holdTns",
      label: "Hold TNS",
      width: 90,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtVal(r.holdTns)}</span>,
    },
    {
      key: "holdNvp",
      label: "Hold NVP",
      width: 85,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtInt(r.holdNvp)}</span>,
    },
    {
      key: "dynamicPower",
      label: "Dyn Power",
      width: 90,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtVal(r.dynamicPower)}</span>,
    },
    {
      key: "leakagePower",
      label: "Leakage",
      width: 90,
      align: "right",
      render: (r) => <span style={{ fontFamily:"monospace", color:"#374151" }}>{fmtVal(r.leakagePower)}</span>,
    },
    {
      key: "attribution",
      label: "Notes / Waivers",
      minWidth: 160,
      render: (r) => {
        if (r.waivedChecks && r.waivedChecks.length) {
          const w = r.waivedChecks[0];
          return (
            <span style={{ fontSize:10, color:C.waived.fg, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}
              title={r.waivedChecks.map((x) => `${x.check} waived by ${x.waiverOwner || "owner"}: ${x.waiverReason || ""}`).join("; ")}>
              {r.waivedChecks.length} waived ({w.waiverOwner || "owner"}: {w.waiverReason || "waived"})
            </span>
          );
        }
        if (r.failingChecks && r.failingChecks.length) {
          return (
            <span style={{ fontSize:10, color:C.error.fg, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
              {r.failingChecks.map((c) => c.check).join(", ")} failing
            </span>
          );
        }
        return <span style={{ fontSize:10, color:"#9ca3af" }}>-</span>;
      },
    },
  ], []);

  return (
    <div style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"14px 20px", marginBottom:14 }}>
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10, flexWrap:"wrap" }}>
        <Layers size={14} color="#7F77DD"/>
        <span style={{ fontSize:11, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:0.8 }}>
          MCMM Scenario x Metric Matrix
        </span>
        <span style={{ fontSize:10, color:"#9ca3af" }}>
          {rows.length} reported corner{rows.length === 1 ? "" : "s"} - missing corners or metrics stay "-", never fabricated
        </span>
      </div>

      {rows.length > 50 ? (
        <VirtualTable
          rows={rows}
          columns={columns}
          rowHeight={42}
          height={360}
          getRowKey={(r) => r.key}
          ariaLabel="MCMM Scenario Metric Matrix"
        />
      ) : (
        <div style={{ overflowX:"auto" }}>
          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
            <thead>
              <tr style={{ borderBottom:"1px solid #e5e7eb", background:"#f9fafb" }}>
                <th style={thStyle("left")}>Scenario</th>
                <th style={thStyle("left")}>Status</th>
                <th style={thStyle("right")}>Setup WNS</th>
                <th style={thStyle("right")}>Setup TNS</th>
                <th style={thStyle("right")}>Setup NVP</th>
                <th style={thStyle("right")}>Hold WNS</th>
                <th style={thStyle("right")}>Hold TNS</th>
                <th style={thStyle("right")}>Hold NVP</th>
                <th style={thStyle("right")}>Dyn Power</th>
                <th style={thStyle("right")}>Leakage</th>
                <th style={thStyle("left")}>Waivers / Notes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = CLASS_STYLE[r.status] || CLASS_STYLE.NOT_EVALUATED;
                const sc = r.scenario || {};
                const meta = [sc.mode, sc.corner, sc.voltageC != null ? `${sc.voltageC}V` : null, sc.temperatureC != null ? `${sc.temperatureC}C` : null]
                  .filter(Boolean).join(" / ");
                return (
                  <tr key={r.key} style={{ borderBottom:"1px solid #f3f4f6", background: r.status === EVIDENCE_STATUS.WAIVED ? "#f5f7ff" : "transparent" }}>
                    <td style={tdStyle("left")}>
                      <div style={{ fontFamily:"monospace", fontWeight:700, color:"#111" }}>{sc.name || r.key}</div>
                      {meta && <div style={{ fontSize:9.5, color:"#9ca3af" }}>{meta}</div>}
                    </td>
                    <td style={tdStyle("left")}><Chip style={st}>{st.label}</Chip></td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace", fontWeight:600, color: typeof r.setupWns === "number" && r.setupWns < 0 ? C.error.mid : "#374151" }}>{fmtVal(r.setupWns)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtVal(r.setupTns)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtInt(r.setupNvp)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace", fontWeight:600, color: typeof r.holdWns === "number" && r.holdWns < 0 ? C.error.mid : "#374151" }}>{fmtVal(r.holdWns)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtVal(r.holdTns)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtInt(r.holdNvp)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtVal(r.dynamicPower)}</td>
                    <td style={{ ...tdStyle("right"), fontFamily:"monospace" }}>{fmtVal(r.leakagePower)}</td>
                    <td style={tdStyle("left")}>
                      {r.waivedChecks && r.waivedChecks.length > 0 ? (
                        <div style={{ fontSize:10, color:C.waived.fg }}>
                          {r.waivedChecks.map((w, idx) => (
                            <div key={idx}>
                              <strong>{w.check}</strong> waived by {w.waiverOwner || "owner"}: {w.waiverReason || "-"}
                            </div>
                          ))}
                        </div>
                      ) : r.failingChecks && r.failingChecks.length > 0 ? (
                        <span style={{ fontSize:10, color:C.error.fg }}>{r.failingChecks.map((c) => c.check).join(", ")} failed</span>
                      ) : (
                        <span style={{ color:"#9ca3af" }}>-</span>
                      )}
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

function thStyle(align) {
  return {
    textAlign: align,
    padding: "6px 8px",
    fontSize: 10,
    fontWeight: 700,
    color: "#6b7280",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    whiteSpace: "nowrap",
  };
}

function tdStyle(align) {
  return {
    textAlign: align,
    padding: "7px 8px",
    color: "#374151",
    verticalAlign: "middle",
  };
}

export default function SignoffCockpitPage({ initialContext = null }) {
  const [dataSourceEpoch, setDataSourceEpoch] = useState(0);
  useEffect(() => subscribeConnection(() => setDataSourceEpoch((n) => n + 1)), []);
  const [projects, setProjects] = useState([]);
  const [designs, setDesigns] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [runs, setRuns] = useState([]);
  const [sel, setSel] = useState({ project: null, design: null, block: null, run: null, baseline: null });
  const [selectedRun, setSelectedRun] = useState(null);
  const [baselineRunObj, setBaselineRunObj] = useState(null);
  const [waivers, setWaivers] = useState([]);
  const [report, setReport] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [runDiff, setRunDiff] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  useEffect(() => {
    listProjects().then(setProjects).catch(() => {});
  }, [dataSourceEpoch]);

  const loadScopedWaivers = useCallback(async (run) => {
    if (!run) return [];
    const filter = run.projectId
      ? { projectId: run.projectId }
      : run.blockId
        ? { blockId: run.blockId }
        : {};
    const list = await listWaivers(filter).catch(() => []);
    return list.filter((w) =>
      (!w.blockId || !run.blockId || w.blockId === run.blockId) &&
      (!w.stage || !run.stage || w.stage === run.stage)
    );
  }, []);

  const loadSignoffPolicy = useCallback(async (run) => {
    if (!run || !run.blockId || !run.stage) return undefined;
    const gateCfg = await getGateConfig(run.blockId, run.stage).catch(() => null);
    return (gateCfg && gateCfg.policy && gateCfg.policy.signoff) || undefined;
  }, []);

  const onProject = useCallback(async (id) => {
    setSel((s) => ({ ...s, project: id, design: null, block: null, run: null, baseline: null }));
    setSelectedRun(null); setBaselineRunObj(null); setWaivers([]);
    setReport(null); setComparison(null); setRunDiff(null);
    if (!id) { setDesigns([]); setBlocks([]); setRuns([]); return; }
    setDesigns(await listDesignsByProject(id));
    setBlocks([]); setRuns([]);
  }, []);

  const onDesign = useCallback(async (id) => {
    setSel((s) => ({ ...s, design: id, block: null, run: null, baseline: null }));
    setSelectedRun(null); setBaselineRunObj(null); setWaivers([]);
    setReport(null); setComparison(null); setRunDiff(null);
    if (!id) { setBlocks([]); setRuns([]); return; }
    const rawBlocks = await listBlocksByDesign(id);
    const sorted = [...rawBlocks].sort((a, b) => {
      if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
    setBlocks(sorted);
    setRuns([]);
  }, []);

  const onBlock = useCallback(async (id) => {
    setSel((s) => ({ ...s, block: id, run: null, baseline: null }));
    setSelectedRun(null); setBaselineRunObj(null); setWaivers([]);
    setReport(null); setComparison(null); setRunDiff(null);
    if (!id) { setRuns([]); return; }
    setRuns(orderRuns(await listRunsByBlock(id)));
  }, []);

  const onRun = useCallback(async (runId, which) => {
    setSel((s) => ({ ...s, [which]: runId }));
    setError(null);
    if (which !== "run") return;
    if (!runId) {
      setSelectedRun(null); setWaivers([]); setReport(null);
      setComparison(null); setRunDiff(null);
      return;
    }
    setLoading(true);
    try {
      const run = await loadRun(runId);
      const [activeWaivers, signoffConfig] = await Promise.all([
        loadScopedWaivers(run),
        loadSignoffPolicy(run),
      ]);
      setSelectedRun(run);
      setWaivers(activeWaivers);
      setReport(evaluateReadiness({ run, config: signoffConfig, waivers: activeWaivers }));
      setComparison(null);
      setRunDiff(null);
      setBaselineRunObj(null);
    } catch (e) {
      setError(String((e && e.message) || e));
      setSelectedRun(null);
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [loadScopedWaivers, loadSignoffPolicy]);

  useEffect(() => {
    if (!initialContext || !initialContext.projectId) return;
    let alive = true;
    (async () => {
      const { projectId, designId, blockId, selectRunId } = initialContext;
      const ds = projectId ? await listDesignsByProject(projectId).catch(() => []) : [];
      if (!alive) return;
      const bsRaw = designId ? await listBlocksByDesign(designId).catch(() => []) : [];
      if (!alive) return;
      const bs = [...bsRaw].sort((a, b) => {
        if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });
      const rs = blockId ? orderRuns(await listRunsByBlock(blockId).catch(() => [])) : [];
      if (!alive) return;
      setDesigns(ds);
      setBlocks(bs);
      setRuns(rs);
      setSel({
        project: projectId || null,
        design: designId || null,
        block: blockId || null,
        run: selectRunId || null,
        baseline: null,
      });
      if (selectRunId) {
        await onRun(selectRunId, "run");
      }
    })();
    return () => { alive = false; };
  }, [initialContext, onRun, dataSourceEpoch]);

  const onCompare = useCallback(async (runId) => {
    setSel((s) => ({ ...s, baseline: runId }));
    setComparison(null);
    setRunDiff(null);
    setBaselineRunObj(null);
    if (!runId || !sel.run) return;
    try {
      const prev = await loadRun(runId);
      const curr = selectedRun || await loadRun(sel.run);
      const [prevWaivers, currWaivers, prevConfig, currConfig] = await Promise.all([
        loadScopedWaivers(prev),
        loadScopedWaivers(curr),
        loadSignoffPolicy(prev),
        loadSignoffPolicy(curr),
      ]);
      setBaselineRunObj(prev);
      setComparison(compareReadiness(
        evaluateReadiness({ run: prev, config: prevConfig, waivers: prevWaivers }),
        evaluateReadiness({ run: curr, config: currConfig, waivers: currWaivers })
      ));
      setRunDiff(compareRuns(prev, curr));
    } catch (e) {
      setError(String((e && e.message) || e));
    }
  }, [sel.run, selectedRun, loadScopedWaivers, loadSignoffPolicy]);

  const handleExport = useCallback(async (format) => {
    if (!report || !selectedRun) return;
    setExportBusy(true);
    setError(null);
    try {
      const project = projects.find((p) => p.id === sel.project) || null;
      const design = designs.find((d) => d.id === sel.design) || null;
      const block = blocks.find((b) => b.id === sel.block) || null;

      let blRun = baselineRunObj;
      if (!blRun && selectedRun.blockId && selectedRun.stage) {
        const blRec = await getBaseline(selectedRun.blockId, selectedRun.stage).catch(() => null);
        if (blRec && blRec.runId && blRec.runId !== selectedRun.id) {
          blRun = await loadRun(blRec.runId).catch(() => null);
        }
      }

      const gateConfig = selectedRun.blockId && selectedRun.stage
        ? await getGateConfig(selectedRun.blockId, selectedRun.stage).catch(() => null)
        : null;
      const gateReport = gateConfig
        ? evaluateGate({ run: selectedRun, baselineRun: blRun, config: gateConfig, waivers })
        : null;
      const cmp = runDiff || (blRun ? compareRuns(blRun, selectedRun) : null);
      const auditEvents = selectedRun.blockId
        ? await listAuditEvents({ blockId: selectedRun.blockId, runId: selectedRun.id }).catch(() => [])
        : [];

      const packet = buildSignoffPacket({
        project,
        design,
        block,
        run: selectedRun,
        baselineRun: blRun,
        gateReport,
        readinessReport: report,
        comparison: cmp,
        waivers,
        auditEvents,
      });

      const baseName = `${selectedRun.id || "signoff"}-signoff-report`;
      if (format === "html") {
        downloadFile(`${baseName}.html`, formatSignoffHtml(packet), "text/html;charset=utf-8");
      } else if (format === "md") {
        downloadFile(`${baseName}.md`, formatSignoffMarkdown(packet), "text/markdown;charset=utf-8");
      } else {
        downloadFile(`${baseName}.json`, JSON.stringify(packet, null, 2), "application/json;charset=utf-8");
      }
    } catch (e) {
      setError(`Export failed: ${String((e && e.message) || e)}`);
    } finally {
      setExportBusy(false);
    }
  }, [report, selectedRun, projects, designs, blocks, sel, baselineRunObj, waivers, runDiff]);

  const coverage = report ? coverageForAll(report) : [];
  const tCounts = comparison ? comparison.summary : null;

  const mcmmRows = useMemo(
    () => (report ? buildMcmmMatrixRows(selectedRun, report) : []),
    [selectedRun, report]
  );
  const showMcmmMatrix = Boolean(
    report && (
      (selectedRun && selectedRun.scenarioMetrics) ||
      (report.scenarioMatrix && report.scenarioMatrix.length > 0) ||
      mcmmRows.length > 0
    )
  );

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <h1 style={{ fontSize:20, fontWeight:700, color:"var(--text-primary)", margin:0 }}>Signoff Readiness</h1>
        <p style={{ fontSize:12, color:"var(--text-muted)", margin:"3px 0 0" }}>
          Evidence cockpit - how much trustworthy signoff evidence this run has, what is missing,
          what failed, what changed. VLSI Hub never performs signoff itself.
        </p>
      </div>

      <div style={{ display:"flex", gap:8, marginBottom:14, flexWrap:"wrap" }}>
        <select value={sel.project || ""} onChange={(e) => onProject(e.target.value)} style={selStyle}>
          <option value="">Project...</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={sel.design || ""} onChange={(e) => onDesign(e.target.value)} style={selStyle} disabled={!sel.project}>
          <option value="">Design...</option>
          {designs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select value={sel.block || ""} onChange={(e) => onBlock(e.target.value)} style={selStyle} disabled={!sel.design}>
          <option value="">Block...</option>
          {blocks.map((b) => <option key={b.id} value={b.id}>{b.name} {b.isTop ? "[TOP]" : "[BLOCK]"}</option>)}
        </select>
        <select value={sel.run || ""} onChange={(e) => onRun(e.target.value, "run")} style={{ ...selStyle, flex:1 }} disabled={!sel.block}>
          <option value="">Run...</option>
          {runs.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.stage} · {r.tool}</option>)}
        </select>
      </div>

      {error && <div style={{ background:C.error.bg, border:`1px solid ${C.error.border}`, color:C.error.fg, borderRadius:8, padding:"8px 14px", fontSize:12, marginBottom:12 }}>{error}</div>}

      {loading && <div style={{ fontSize:12, color:"#9ca3af", padding:20 }}>Evaluating signoff evidence...</div>}

      {!report && !loading && (
        <div style={{ background:"#f9fafb", border:"1px dashed #d1d5db", borderRadius:12, padding:"36px 20px", textAlign:"center", color:"#9ca3af", fontSize:13 }}>
          Select a run to evaluate its signoff evidence. Readiness uses the default check configuration
          (setup/hold required, DRC/antenna required, IR-drop required - see docs/signoff-readiness.md §12).
        </div>
      )}

      {report && (
        <>
          {/* Header + Export Signoff Report */}
          <div style={{ display:"flex", alignItems:"center", gap:10, background:"#fff", border:"1px solid #e5e7eb", borderRadius:12, padding:"14px 20px", marginBottom:14, flexWrap:"wrap" }}>
            <ShieldCheck size={22} color={CLASS_STYLE[report.classification].fg}/>
            <div style={{ fontSize:18, fontWeight:800, color:"#111" }}>{report.runId}</div>
            <Chip style={CLASS_STYLE[report.classification]}>{CLASS_STYLE[report.classification].label}</Chip>
            {report.waivedItems && report.waivedItems.length > 0 && (
              <Chip style={CLASS_STYLE.WAIVED}>{report.waivedItems.length} WAIVED</Chip>
            )}
            <div style={{ fontSize:11, color:"#6b7280" }}>
              policy: missing required -&gt; {report.policy.toLowerCase()}
              {report.stage ? ` · stage ${report.stage}` : ""}
            </div>
            <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
              <span style={{ fontSize:10, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.5 }}>
                Export Signoff Report:
              </span>
              <button onClick={() => handleExport("html")} disabled={exportBusy} style={exportBtnStyle(true)}>
                <Download size={11}/> HTML
              </button>
              <button onClick={() => handleExport("md")} disabled={exportBusy} style={exportBtnStyle(false)}>
                <Download size={11}/> Markdown
              </button>
              <button onClick={() => handleExport("json")} disabled={exportBusy} style={exportBtnStyle(false)}>
                <Download size={11}/> JSON
              </button>
            </div>
          </div>

          {/* Compare */}
          <div style={{ background:"#fff", border:"1px solid #e5e7eb", borderRadius:12, padding:"12px 20px", marginBottom:14 }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
              <GitCompare size={13} color="#7F77DD"/>
              <span style={{ fontSize:11, fontWeight:700, color:"#374151" }}>Compare with an earlier run (same evidence configuration)</span>
            </div>
            <RunPicker label="Baseline run" value={sel.baseline} runs={baselineCandidates(runs, sel.run)} onChange={onCompare} allowNone/>
            {tCounts && (
              <div style={{ display:"flex", gap:14, marginTop:10, fontSize:11, color:"#6b7280", flexWrap:"wrap" }}>
                <span>{tCounts.regressed} regressed</span>
                <span style={{ color:C.warning.mid, fontWeight:700 }}>{tCounts.evidenceLost} evidence lost</span>
                <span>{tCounts.evidenceGained} gained</span>
                <span>{tCounts.resolved} resolved</span>
                <span>{tCounts.stale} stale</span>
                <span>{tCounts.unchanged} unchanged</span>
              </div>
            )}
          </div>

          {/* Domain cards */}
          <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(340px, 1fr))", gap:12, marginBottom:14 }}>
            {Object.keys(report.domains).map((domain) => {
              const d = report.domains[domain];
              const style = d.external ? CLASS_STYLE.EXTERNAL : (CLASS_STYLE[d.status] || CLASS_STYLE.NOT_EVALUATED);
              const cov = coverage.find((c) => c.domain === domain);
              return (
                <div key={domain} style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"14px 18px" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
                    <span style={{ fontSize:12, fontWeight:700, color:"#374151" }}>{DOMAIN_LABEL[domain]}</span>
                    <Chip style={style}>{d.external ? d.externalTool || "EXTERNAL" : style.label}</Chip>
                    {d.waivedCount > 0 && (
                      <Chip style={CLASS_STYLE.WAIVED}>{d.waivedCount} waived</Chip>
                    )}
                    {!d.external && cov && (
                      <span style={{ marginLeft:"auto", fontSize:10, color:"#9ca3af" }}>
                        coverage {cov.evaluated}/{cov.total}{cov.ratio != null ? ` (${cov.ratio}%)` : ""}
                      </span>
                    )}
                  </div>
                  {d.external && (
                    <div style={{ fontSize:11, color:"#6b7280", marginTop:6, lineHeight:1.6 }}>
                      Constraint analysis lives in <strong>{RTA.fullName}</strong> - a separate external tool. Evidence is not imported programmatically.
                      <div style={{ marginTop:8 }}>
                        <a href={RTA.url} target={RTA.target} rel={RTA.rel} style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"6px 12px", borderRadius:8, background:"#0f172a", color:"#f8fafc", fontSize:11, fontWeight:600, textDecoration:"none" }}>
                          <ExternalLink size={11}/> Open {RTA.fullName}
                        </a>
                      </div>
                    </div>
                  )}
                  {!d.external && d.checks.map((ev) => (
                    <EvidenceRow key={`${ev.domain}/${ev.check}`} ev={ev} transitions={comparison ? comparison.transitions : null}/>
                  ))}
                </div>
              );
            })}
          </div>

          {/* MCMM Scenario x Metric Matrix */}
          {showMcmmMatrix && <McmmMatrixSection rows={mcmmRows}/>}

          {/* Waived items */}
          {report.waivedItems && report.waivedItems.length > 0 && (
            <div style={{ background:"#fff", borderRadius:12, border:`1px solid ${C.waived.border}`, padding:"14px 20px", marginBottom:14 }}>
              <div style={{ fontSize:11, fontWeight:700, color:C.waived.fg, textTransform:"uppercase", letterSpacing:0.8, marginBottom:8, display:"flex", alignItems:"center", gap:6 }}>
                <ShieldAlert size={13}/> Waived Items <span style={{ color:C.waived.mid }}>({report.waivedItems.length})</span>
              </div>
              <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                {report.waivedItems.map((w, idx) => (
                  <div key={`${w.target}-${idx}`} style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap", padding:"7px 10px", borderRadius:8, background:C.waived.bg, border:`1px solid ${C.waived.border}`, fontSize:11 }}>
                    <Chip style={CLASS_STYLE.WAIVED}>{w.kind || "waived"}</Chip>
                    <strong style={{ fontFamily:"monospace", color:"#111" }}>{w.target}</strong>
                    <span style={{ color:C.waived.fg }}>
                      owner: <strong>{w.waiverOwner || "owner"}</strong>
                    </span>
                    <span style={{ color:"#374151" }}>- {w.waiverReason || "no reason"}</span>
                    {w.originalStatus && <span style={{ fontSize:10, color:"#6b7280" }}>(was {w.originalStatus})</span>}
                    {w.waiverExpiresAt && (
                      <span style={{ marginLeft:"auto", fontSize:10, color:"#6b7280", fontFamily:"monospace" }}>
                        expires {new Date(w.waiverExpiresAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Blockers */}
          <div style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"14px 20px", marginBottom:14 }}>
            <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8 }}>
              Blockers <span style={{ color:"#9ca3af" }}>({report.blockers.length})</span>
            </div>
            {report.blockers.length === 0
              ? <div style={{ fontSize:12, color:C.note.fg, background:C.note.bg, border:`1px solid ${C.note.border}`, borderRadius:8, padding:"8px 12px" }}>No blockers - all required evidence present and passing (or waived).</div>
              : <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                  {report.blockers.map((b, i) => (
                    <div key={i} style={{ display:"flex", alignItems:"flex-start", gap:8, fontSize:11.5, color:"#374151" }}>
                      {b.kind === "FAIL"
                        ? <XCircle size={13} color={C.error.mid} style={{ marginTop:1, flexShrink:0 }}/>
                        : <AlertTriangle size={13} color={C.warning.mid} style={{ marginTop:1, flexShrink:0 }}/>}
                      <span><strong style={{ fontFamily:"monospace" }}>{b.domain}/{b.check}</strong> - {b.message}</span>
                    </div>
                  ))}
                </div>}
          </div>

          {/* Investigate */}
          <div style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"14px 20px" }}>
            <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8, display:"flex", alignItems:"center", gap:6 }}>
              <FileSearch size={13}/> Where the evidence lives
            </div>
            <div style={{ fontSize:11, color:"#6b7280", lineHeight:1.7 }}>
              Every row above names its source artifact, tool and sha when the run carries them.
              Open the run&apos;s artifacts in <strong>Workspace</strong> to inspect the raw reports.
              Provenance is best-effort: it prefers explicit metricSources, then artifact type, then the run&apos;s tool.
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const selStyle = {
  padding:"6px 10px", border:"1px solid var(--border-color)", borderRadius:8, fontSize:12, color:"var(--text-secondary)",
  background:"var(--bg-input)", minWidth:130,
};

function exportBtnStyle(primary) {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "6px 11px",
    borderRadius: 8,
    border: primary ? "none" : "1px solid #e2e8f0",
    background: primary ? "#0f172a" : "#f8fafc",
    color: primary ? "#f8fafc" : "#374151",
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
  };
}
