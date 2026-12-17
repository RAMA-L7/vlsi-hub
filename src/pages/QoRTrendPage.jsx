import { useMemo, useRef, useState } from "react";
import {
  AreaChart, Area, LineChart, Line, XAxis, YAxis, Tooltip,
  ResponsiveContainer, CartesianGrid, ReferenceLine,
} from "recharts";
import {
  Award, CheckCircle, TrendingUp, Target, Upload, X, AlertCircle, Info,
} from "lucide-react";
import {
  C, TOOL_LABEL, RUN_COLORS, Card, SectionTitle, PageHeader, RunContextBar,
} from "../components/ui.jsx";
import { runToUiLog } from "../storage/dataSource.js";

const METRICS = [
  { id: "wns", label: "WNS", color: "#378ADD", unit: " ns" },
  { id: "errors", label: "Errors", color: "#E24B4A", unit: "" },
  { id: "warnings", label: "Warnings", color: "#EF9F27", unit: "" },
  { id: "tns", label: "TNS", color: "#7F77DD", unit: " ns" },
  { id: "nvp", label: "NVP", color: "#D85A30", unit: "" },
  { id: "cells", label: "Cells", color: "#1D9E75", unit: "" },
];

export default function QoRTrendPage({
  projects = [],
  selectedProjectId,
  onSelectProject,
  blocks = [],
  selectedBlockId,
  onSelectBlock,
  runs = [],
  onUploadFiles,
}) {
  const [selRunId, setSelRunId] = useState(null);
  const [metric, setMetric] = useState("wns");
  const [threshold, setThreshold] = useState("");
  const [showThr, setShowThr] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const fileRef = useRef();

  const displayRuns = useMemo(
    () => runs.map((r, i) => {
      const ui = runToUiLog(r);
      const qor = r.metrics?.qor || {};
      const timing = r.metrics?.timing || {};
      return {
        rid: r.id,
        filename: ui.filename,
        tool: ui.tool,
        color: RUN_COLORS[i % RUN_COLORS.length],
        summary: ui.summary,
        stats: {
          ...ui.stats,
          wns: qor.wns ?? timing.wns ?? null,
          tns: qor.tns ?? timing.tns ?? null,
          nvp: qor.nvp ?? timing.nvp ?? null,
          cellsNum: qor.cells ?? null,
          areaNum: qor.area ?? null,
        },
      };
    }),
    [runs]
  );

  const handleFilesSelected = async (fileList) => {
    const arr = Array.from(fileList || []);
    if (!arr.length || !onUploadFiles) return;
    setUploading(true);
    setUploadError(null);
    try {
      const prepared = [];
      for (const f of arr) {
        const isGz = /\.gz$/i.test(f.name || "");
        const content = isGz ? new Uint8Array(await f.arrayBuffer()) : await f.text();
        prepared.push({ name: f.name, content });
      }
      await onUploadFiles(prepared, { multiAsSeparateRuns: true });
    } catch (err) {
      setUploadError(err && err.message ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const trendData = useMemo(
    () => {
      const counts = {};
      return displayRuns.map((r, i) => {
        const stem = (r.filename || r.rid).replace(/\.\w+(\.gz)?$/i, "");
        const shortBase = stem.length > 20 ? `${stem.slice(0, 10)}..${stem.slice(-8)}` : stem;
        counts[shortBase] = (counts[shortBase] || 0) + 1;
        const name = counts[shortBase] > 1 ? `${shortBase} (${r.rid})` : shortBase;
        return {
          name,
          run: i + 1,
          errors: r.summary.errors,
          warnings: r.summary.warnings,
          wns: r.stats.wns != null && !isNaN(r.stats.wns) ? r.stats.wns : null,
          tns: r.stats.tns != null && !isNaN(r.stats.tns) ? r.stats.tns : null,
          nvp: r.stats.nvp ?? null,
          cells: r.stats.cellsNum ?? null,
          area: r.stats.areaNum ?? null,
          color: r.color,
        };
      });
    },
    [displayRuns]
  );

  const runsWithWns = displayRuns.filter((r) => r.stats.wns != null);
  const bestWNS = runsWithWns.length > 0
    ? runsWithWns.reduce((b, r) => (r.stats.wns > b.stats.wns ? r : b))
    : null;
  const bestErr = displayRuns.length > 0
    ? displayRuns.reduce((b, r) => (r.summary.errors < b.summary.errors ? r : b))
    : null;
  const mostImproved = runsWithWns.length >= 2
    ? { delta: runsWithWns[runsWithWns.length - 1].stats.wns - runsWithWns[0].stats.wns }
    : null;

  const thrVal = threshold !== "" && !isNaN(parseFloat(threshold)) ? parseFloat(threshold) : null;
  const curMetric = METRICS.find((m) => m.id === metric) || METRICS[0];
  const xAngle = displayRuns.length > 5 ? -35 : 0;
  const xHeight = displayRuns.length > 5 ? 76 : 24;
  const selRun = displayRuns.find((r) => r.rid === selRunId) || null;

  return (
    <div>
      <PageHeader
        title="QoR Trend Dashboard"
        subtitle="Track quality of results across persisted runs in the selected block"
        actions={
          <>
            <button
              onClick={() => setShowThr((s) => !s)}
              style={{
                display: "flex", alignItems: "center", gap: 6, padding: "7px 12px",
                border: `1.5px solid ${showThr ? "#E24B4A" : "var(--btn-secondary-border)"}`,
                borderRadius: 8,
                background: showThr ? "#FCEBEB" : "var(--btn-secondary-bg)",
                color: showThr ? "#A32D2D" : "var(--btn-secondary-fg)",
                fontSize: 11, fontWeight: 600, cursor: "pointer",
              }}
            >
              <Target size={12} /> {showThr ? "Hide threshold" : "Set WNS threshold"}
            </button>
            <button
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              style={{
                display: "flex", alignItems: "center", gap: 7, padding: "8px 16px",
                background: "var(--btn-primary-bg)", border: "none", borderRadius: 8,
                color: "var(--btn-primary-fg)", fontSize: 12, fontWeight: 600,
                cursor: uploading ? "wait" : "pointer",
              }}
            >
              <Upload size={13} /> {uploading ? "Ingesting..." : "Add runs"}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".log,.rpt,.txt,.gz"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = "";
              }}
            />
          </>
        }
      />

      <RunContextBar
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={onSelectProject}
        blocks={blocks}
        selectedBlockId={selectedBlockId}
        onSelectBlock={onSelectBlock}
        runs={runs}
      />

      {uploadError && (
        <div style={{
          background: C.error.bg, border: `1px solid ${C.error.border}`, borderRadius: 8,
          padding: "8px 14px", fontSize: 12, color: C.error.fg, marginBottom: 14,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <AlertCircle size={13} /> {uploadError}
        </div>
      )}

      {showThr && (
        <Card style={{ marginBottom: 14, padding: "12px 18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <Target size={14} color={C.error.mid} />
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>WNS regression threshold</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="number"
                step="0.01"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                placeholder="-0.5"
                style={{
                  width: 90, padding: "4px 8px", borderRadius: 6,
                  border: "1px solid var(--border-color)", background: "var(--bg-input)",
                  fontSize: 12, color: "var(--text-secondary)", fontFamily: "monospace",
                }}
              />
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>ns</span>
            </div>
            {thrVal !== null && (
              <span style={{
                fontSize: 11, color: C.error.fg, background: C.error.bg,
                padding: "2px 8px", borderRadius: 20, border: `1px solid ${C.error.border}`,
              }}>
                Any run with WNS below {thrVal.toFixed(3)} ns is flagged
              </span>
            )}
            {threshold && (
              <button onClick={() => setThreshold("")} aria-label="Clear threshold" style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)" }}>
                <X size={12} />
              </button>
            )}
          </div>
        </Card>
      )}

      {displayRuns.length === 0 ? (
        <div style={{
          background: C.info.bg, border: `1px solid ${C.info.border}`, borderRadius: 8,
          padding: "16px", fontSize: 12, color: C.info.fg, display: "flex", alignItems: "center", gap: 8,
        }}>
          <Info size={14} /> No persisted runs in this block yet. Click <strong>Add runs</strong> to ingest .log, .rpt, .txt, or .gz files.
        </div>
      ) : (
        <>
          <div className="vlsi-grid-3" style={{ marginBottom: 20 }}>
            <Card style={{ padding: "14px 18px", borderTop: `3px solid ${C.note.mid}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 8, background: C.note.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <Award size={17} color={C.note.mid} />
                </div>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>Best WNS</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: C.note.mid }}>
                    {bestWNS?.stats?.wns != null ? `${bestWNS.stats.wns.toFixed(3)} ns` : "-"}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 1, fontFamily: "monospace" }}>
                    {bestWNS?.filename?.slice(0, 22) ?? "-"}
                  </div>
                </div>
              </div>
            </Card>
            <Card style={{ padding: "14px 18px", borderTop: `3px solid ${C.note.mid}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 8, background: C.note.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <CheckCircle size={17} color={C.note.mid} />
                </div>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>Fewest Errors</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: C.note.mid }}>
                    {bestErr ? `${bestErr.summary.errors} errors` : "-"}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 1, fontFamily: "monospace" }}>
                    {bestErr?.filename?.slice(0, 22) ?? "-"}
                  </div>
                </div>
              </div>
            </Card>
            <Card style={{ padding: "14px 18px", borderTop: `3px solid ${mostImproved ? (mostImproved.delta > 0 ? C.note.mid : mostImproved.delta < 0 ? C.error.mid : "#378ADD") : "#378ADD"}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 8, background: mostImproved && mostImproved.delta < 0 ? C.error.bg : mostImproved && mostImproved.delta > 0 ? C.note.bg : "#E6F1FB", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <TrendingUp size={17} color={mostImproved && mostImproved.delta < 0 ? C.error.mid : mostImproved && mostImproved.delta > 0 ? C.note.mid : "#378ADD"} />
                </div>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>
                    {mostImproved ? (mostImproved.delta > 0 ? "WNS improved" : mostImproved.delta < 0 ? "WNS regressed" : "WNS unchanged") : "WNS net change"}
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: mostImproved && mostImproved.delta < 0 ? C.error.mid : mostImproved && mostImproved.delta > 0 ? C.note.mid : "#378ADD" }}>
                    {mostImproved ? `${mostImproved.delta > 0 ? "+" : ""}${mostImproved.delta.toFixed(3)} ns` : "-"}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 1 }}>
                    {displayRuns.length >= 2 ? `run 1 -> run ${displayRuns.length}` : "needs >= 2 runs"}
                  </div>
                </div>
              </div>
            </Card>
          </div>

          <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
            {METRICS.map((m) => (
              <button
                key={m.id}
                onClick={() => setMetric(m.id)}
                style={{
                  padding: "5px 12px", borderRadius: 20, border: "1.5px solid",
                  borderColor: metric === m.id ? m.color : "var(--border-color)",
                  background: metric === m.id ? m.color + "18" : "var(--bg-card)",
                  color: metric === m.id ? m.color : "var(--text-muted)",
                  fontSize: 11, fontWeight: 600, cursor: "pointer",
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          <Card style={{ marginBottom: 16 }}>
            <SectionTitle>{curMetric.label} trend across persisted runs</SectionTitle>
            {trendData.filter((d) => d[metric] != null).length === 0 ? (
              <div style={{ padding: "28px 0", textAlign: "center", color: "var(--text-faint)", fontSize: 12 }}>
                No {curMetric.label} values reported across persisted runs.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={trendData.filter((d) => d[metric] != null)} margin={{ top: 6, right: 16, left: 4, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                  <XAxis dataKey="name" interval={0} tick={{ fontSize: 10, angle: xAngle, textAnchor: xAngle !== 0 ? "end" : "middle" }} height={xHeight} />
                  <YAxis tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(v) => [`${parseFloat(v).toFixed(3)}${curMetric.unit}`, curMetric.label]} />
                  {metric === "wns" && thrVal !== null && (
                    <ReferenceLine
                      y={thrVal}
                      stroke={C.error.mid}
                      strokeDasharray="5 3"
                      strokeWidth={1.5}
                      label={{ value: `threshold ${thrVal}ns`, position: "insideTopRight", fontSize: 9, fill: C.error.mid }}
                    />
                  )}
                  <ReferenceLine y={0} stroke="var(--border-color)" strokeDasharray="4 2" />
                  <Area
                    type="monotone"
                    dataKey={metric}
                    stroke={curMetric.color}
                    fill={curMetric.color + "22"}
                    strokeWidth={2}
                    dot={({ cx, cy, payload }) => {
                      const isBelow = metric === "wns" && thrVal !== null && (payload[metric] ?? 0) < thrVal;
                      return (
                        <circle
                          key={`${payload.run}-${cx}`}
                          cx={cx}
                          cy={cy}
                          r={4}
                          fill={isBelow ? C.error.mid : curMetric.color}
                          stroke="#fff"
                          strokeWidth={1.5}
                        />
                      );
                    }}
                    connectNulls={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </Card>

          <div className="vlsi-grid-2" style={{ marginBottom: 20 }}>
            {[
              { key: "errors", label: "Errors", color: C.error.mid },
              { key: "wns", label: "WNS (ns)", color: "#378ADD" },
              { key: "warnings", label: "Warnings", color: C.warning.mid },
              { key: "cells", label: "Cells", color: "#1D9E75" },
            ].map((c) => (
              <Card key={c.key} style={{ padding: "12px 16px" }}>
                <SectionTitle>{c.label}</SectionTitle>
                <ResponsiveContainer width="100%" height={100}>
                  <LineChart data={trendData.filter((d) => d[c.key] != null)}>
                    <XAxis dataKey="name" tick={{ fontSize: 8 }} height={16} />
                    <YAxis tick={{ fontSize: 8 }} width={34} />
                    <Tooltip formatter={(v) => [parseFloat(v).toFixed(3), c.label]} />
                    {c.key === "wns" && thrVal !== null && (
                      <ReferenceLine y={thrVal} stroke={C.error.mid} strokeDasharray="4 2" />
                    )}
                    <Line type="monotone" dataKey={c.key} stroke={c.color} strokeWidth={1.5} dot={{ r: 2 }} connectNulls={false} />
                  </LineChart>
                </ResponsiveContainer>
              </Card>
            ))}
          </div>

          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div style={{
              padding: "11px 16px", borderBottom: "1px solid var(--border-subtle)",
              display: "flex", alignItems: "center", justifyContent: "space-between",
            }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                {displayRuns.length} persisted run{displayRuns.length !== 1 ? "s" : ""}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-faint)" }}>Click a row for run details</div>
            </div>
            <div className="vlsi-table-scroll">
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 640 }}>
                <thead>
                  <tr style={{ background: "var(--bg-table-head)", borderBottom: "1px solid var(--border-subtle)" }}>
                    {["", "Run", "Tool", "Errors", "Warnings", "WNS", "TNS", "Cells", "Area"].map((h, i) => (
                      <th key={i} style={{ padding: "6px 10px", textAlign: "left", fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase" }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {displayRuns.map((r) => {
                    const wns = r.stats.wns;
                    const belowThreshold = thrVal !== null && wns != null && wns < thrVal;
                    return (
                      <tr
                        key={r.rid}
                        onClick={() => setSelRunId(selRunId === r.rid ? null : r.rid)}
                        style={{
                          borderBottom: "1px solid var(--border-row)", cursor: "pointer",
                          background: selRunId === r.rid ? "var(--bg-selected)" : belowThreshold ? "#FEFCE8" : "transparent",
                          borderLeft: belowThreshold ? `3px solid ${C.error.mid}` : "3px solid transparent",
                        }}
                      >
                        <td style={{ padding: "8px 10px" }}>
                          <div style={{ width: 8, height: 8, borderRadius: "50%", background: r.color }} />
                        </td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 11, color: "var(--text-secondary)", maxWidth: 190, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          <span style={{ color: "var(--text-faint)", marginRight: 5 }}>{r.rid}</span>
                          {r.filename}
                          {belowThreshold && (
                            <span style={{
                              marginLeft: 5, fontSize: 9, color: C.error.fg, background: C.error.bg,
                              padding: "1px 5px", borderRadius: 10, border: `1px solid ${C.error.border}`,
                            }}>
                              below threshold
                            </span>
                          )}
                        </td>
                        <td style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-muted)" }}>{TOOL_LABEL[r.tool] || r.tool}</td>
                        <td style={{ padding: "8px 10px", fontWeight: 700, color: r.summary.errors > 0 ? C.error.mid : C.note.mid }}>{r.summary.errors}</td>
                        <td style={{ padding: "8px 10px", color: r.summary.warnings > 0 ? C.warning.mid : "var(--text-muted)" }}>{r.summary.warnings}</td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontWeight: 700, color: wns != null && wns < 0 ? C.error.mid : C.note.mid }}>
                          {wns != null ? wns.toFixed(3) : "-"}
                        </td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 11, color: r.stats.tns != null && r.stats.tns < 0 ? C.warning.mid : "var(--text-muted)" }}>
                          {r.stats.tns != null ? r.stats.tns.toFixed(3) : "-"}
                        </td>
                        <td style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-muted)" }}>{r.stats.cells ?? "-"}</td>
                        <td style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-muted)" }}>{r.stats.area ?? "-"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {selRun && (
            <Card style={{ marginTop: 12, borderLeft: `3px solid ${selRun.color}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", fontFamily: "monospace" }}>
                  {selRun.rid} - {selRun.filename}
                </div>
                <button onClick={() => setSelRunId(null)} aria-label="Close run details" style={{ border: "none", background: "none", cursor: "pointer" }}>
                  <X size={13} color="var(--text-faint)" />
                </button>
              </div>
              <div className="vlsi-grid-4" style={{ gap: 8 }}>
                {[
                  ["Errors", selRun.summary.errors],
                  ["Warnings", selRun.summary.warnings],
                  ["WNS", selRun.stats.wns != null ? selRun.stats.wns.toFixed(3) : "-"],
                  ["TNS", selRun.stats.tns != null ? selRun.stats.tns.toFixed(3) : "-"],
                  ["Cells", selRun.stats.cells ?? "-"],
                  ["Area", selRun.stats.area ?? "-"],
                  ["Elapsed", selRun.stats.elapsed ?? "-"],
                  ["Tool", TOOL_LABEL[selRun.tool] || selRun.tool],
                ].map(([k, v]) => (
                  <div key={k} style={{ background: "var(--bg-subtle)", borderRadius: 6, padding: "7px 10px" }}>
                    <div style={{ fontSize: 9, color: "var(--text-faint)", fontWeight: 700, textTransform: "uppercase", marginBottom: 2 }}>{k}</div>
                    <div style={{ fontFamily: "monospace", fontSize: 11, color: "var(--text-secondary)" }}>{v}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
