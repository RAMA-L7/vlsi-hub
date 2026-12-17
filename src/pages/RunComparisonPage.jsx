import { useEffect, useMemo, useState } from "react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  LineChart, Line, CartesianGrid, ReferenceLine,
} from "recharts";
import {
  Info, AlertCircle, AlertTriangle, CheckCircle, Minus, Zap, Trash2,
} from "lucide-react";
import { compareRuns, buildHistory, RUN_CLASS, METRIC_CLASS } from "../analysis/comparison/index.js";
import {
  C, TOOL_LABEL, RUN_COLORS, Badge, Card, SectionTitle, PageHeader,
  DropZone, RunContextBar, PaginationBar, DeltaBadge, DeltaFloat,
} from "../components/ui.jsx";
import { runToUiLog } from "../storage/dataSource.js";

export default function RunComparisonPage({
  projects = [],
  selectedProjectId,
  onSelectProject,
  blocks = [],
  selectedBlockId,
  onSelectBlock,
  runs = [],
  onUploadFiles,
  onDeleteRun,
}) {
  const [selAId, setSelAId] = useState(null);
  const [selBId, setSelBId] = useState(null);
  const [tab, setTab] = useState("new");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [progressText, setProgressText] = useState("");
  const [uploadError, setUploadError] = useState(null);

  const uiRuns = useMemo(
    () => runs.map((r, i) => ({
      raw: r,
      ui: runToUiLog(r),
      id: r.id,
      color: RUN_COLORS[i % RUN_COLORS.length],
    })),
    [runs]
  );

  // Default A and B to the two most recent persisted runs in the block
  useEffect(() => {
    const ids = new Set(uiRuns.map((r) => r.id));
    const aValid = selAId && ids.has(selAId);
    const bValid = selBId && ids.has(selBId);
    if (uiRuns.length >= 2) {
      if (!aValid || !bValid || selAId === selBId) {
        setSelAId(uiRuns[uiRuns.length - 2].id);
        setSelBId(uiRuns[uiRuns.length - 1].id);
      }
    } else if (uiRuns.length === 1) {
      if (!aValid) setSelAId(uiRuns[0].id);
      if (bValid) setSelBId(null);
    } else {
      if (selAId !== null) setSelAId(null);
      if (selBId !== null) setSelBId(null);
    }
  }, [uiRuns, selAId, selBId]);

  useEffect(() => {
    setPage(1);
  }, [tab, selAId, selBId]);

  const handleSelA = (id) => {
    setSelAId(id);
    if (selBId === id) setSelBId(null);
  };
  const handleSelB = (id) => {
    setSelBId(id);
    if (selAId === id) setSelAId(null);
  };

  const entryA = uiRuns.find((r) => r.id === selAId) || null;
  const entryB = uiRuns.find((r) => r.id === selBId) || null;
  const canCompare = !!(entryA && entryB && entryA.id !== entryB.id);

  const comp = useMemo(
    () => (canCompare ? compareRuns(entryA.raw, entryB.raw) : null),
    [canCompare, entryA, entryB]
  );

  const diff = comp
    ? {
        newIssues: comp.issueChanges.new,
        fixed: comp.issueChanges.fixed,
        common: comp.issueChanges.persistent,
      }
    : null;

  const uiA = entryA?.ui;
  const uiB = entryB?.ui;
  const errDelta = canCompare ? uiB.summary.errors - uiA.summary.errors : 0;
  const warnDelta = canCompare ? uiB.summary.warnings - uiA.summary.warnings : 0;
  const wnsDelta = canCompare ? (uiB.stats?.wns ?? 0) - (uiA.stats?.wns ?? 0) : 0;
  const tnsDelta = canCompare ? (uiB.stats?.tns ?? 0) - (uiA.stats?.tns ?? 0) : 0;
  const cellDelta = canCompare && uiA.stats?.cells && uiB.stats?.cells
    ? parseInt(String(uiB.stats.cells).replace(/,/g, ""), 10) - parseInt(String(uiA.stats.cells).replace(/,/g, ""), 10)
    : null;
  const areaDelta = canCompare && uiA.stats?.area && uiB.stats?.area
    ? parseInt(String(uiB.stats.area).replace(/,/g, ""), 10) - parseInt(String(uiA.stats.area).replace(/,/g, ""), 10)
    : null;

  const catDiff = useMemo(() => {
    if (!canCompare) return [];
    const cats = [...new Set([...uiA.entries, ...uiB.entries].map((e) => e.category).filter(Boolean))];
    return cats
      .map((cat) => {
        const aCount = uiA.entries.filter((e) => e.category === cat && (e.severity === "error" || e.severity === "warning")).length;
        const bCount = uiB.entries.filter((e) => e.category === cat && (e.severity === "error" || e.severity === "warning")).length;
        return { cat, aCount, bCount, delta: bCount - aCount };
      })
      .filter((c) => c.aCount > 0 || c.bCount > 0);
  }, [canCompare, uiA, uiB]);

  const tabEntries = diff
    ? tab === "new"
      ? diff.newIssues
      : tab === "fixed"
        ? diff.fixed
        : diff.common
    : [];

  const totalPages = Math.max(1, Math.ceil(tabEntries.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleTabEntries = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return tabEntries.slice(start, start + pageSize);
  }, [tabEntries, safePage, pageSize]);

  const trendData = useMemo(
    () => uiRuns.map((r) => ({
      name: (r.ui.filename || r.id).replace(/\.\w+(\.gz)?$/i, "").slice(0, 14),
      errors: r.ui.summary.errors,
      warnings: r.ui.summary.warnings,
      wns: r.ui.stats?.wns ?? null,
    })),
    [uiRuns]
  );

  const bestRun = uiRuns.length > 0
    ? uiRuns.reduce((b, r) => (r.ui.summary.errors < b.ui.summary.errors ? r : b))
    : null;

  const historyTransitions = useMemo(
    () => (runs.length >= 2 ? buildHistory(runs) : []),
    [runs]
  );

  const handleUpload = async (files) => {
    setUploadError(null);
    setProgressText("");
    try {
      const res = await onUploadFiles(files, {
        multiAsSeparateRuns: true,
        onProgress: (p) => {
          const pct = Math.round((p.overallProgress ?? p.progress ?? 0) * 100);
          setProgressText(`Parsing ${p.file || "file"} in worker (${pct}%)...`);
        },
      });
      if (res?.runs?.length >= 2) {
        setSelAId(res.runs[res.runs.length - 2].id);
        setSelBId(res.runs[res.runs.length - 1].id);
      } else if (res?.runs?.length === 1 && selBId !== res.runs[0].id) {
        if (selAId && selAId !== res.runs[0].id) {
          setSelBId(res.runs[0].id);
        } else {
          setSelAId(res.runs[0].id);
        }
      }
    } catch (err) {
      setUploadError(err && err.message ? err.message : String(err));
    } finally {
      setProgressText("");
    }
  };

  return (
    <div>
      <PageHeader
        title="Run Comparison"
        subtitle="Compare any two persisted runs in this block side by side, or upload additional logs/reports"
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

      <DropZone
        multiple
        onFiles={handleUpload}
        progressText={progressText}
        accept=".log,.rpt,.txt,.gz"
        label="Drop or click to ingest additional runs (.log, .rpt, .txt, .gz)"
        hint="Multi-select supported - each file is parsed in Web Worker and persisted to the selected block"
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

      {uiRuns.length > 0 && (
        <Card style={{ padding: 0, overflow: "hidden", marginBottom: 16 }}>
          <div style={{
            padding: "11px 16px", borderBottom: "1px solid var(--border-subtle)",
            display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8,
          }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
              {uiRuns.length} persisted run{uiRuns.length !== 1 ? "s" : ""}
              {bestRun && (
                <span style={{
                  marginLeft: 8, fontSize: 11, color: C.note.fg, background: C.note.bg,
                  padding: "1px 8px", borderRadius: 20, border: `1px solid ${C.note.border}`,
                }}>
                  Fewest errors: {bestRun.ui.filename.slice(0, 22)}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-faint)" }}>Select baseline A and candidate B</div>
          </div>
          <div className="vlsi-table-scroll">
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 620 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", background: "var(--bg-table-head)" }}>
                  {["", "Run", "Tool", "Errors", "Warnings", "WNS", "A", "B", ""].map((h, i) => (
                    <th key={i} style={{ padding: "6px 12px", textAlign: "left", fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {uiRuns.map((r) => {
                  const isA = r.id === selAId;
                  const isB = r.id === selBId;
                  return (
                    <tr
                      key={r.id}
                      style={{
                        borderBottom: "1px solid var(--border-row)",
                        background: isA ? "var(--bg-selected)" : isB ? "var(--bg-selected-alt)" : "transparent",
                        borderLeft: isA ? "3px solid #378ADD" : isB ? "3px solid #7F77DD" : "3px solid transparent",
                      }}
                    >
                      <td style={{ padding: "8px 12px" }}>
                        <div style={{ width: 9, height: 9, borderRadius: "50%", background: r.color }} />
                      </td>
                      <td style={{ padding: "8px 12px", fontFamily: "monospace", fontSize: 11, color: "var(--text-secondary)", maxWidth: 260 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            <span style={{ color: "var(--text-faint)", marginRight: 5 }}>{r.id}</span>
                            {r.ui.filename}
                          </span>
                          {isA && <span style={{ flexShrink: 0, fontSize: 9, background: "#378ADD", color: "#fff", padding: "1px 5px", borderRadius: 4 }}>A</span>}
                          {isB && <span style={{ flexShrink: 0, fontSize: 9, background: "#7F77DD", color: "#fff", padding: "1px 5px", borderRadius: 4 }}>B</span>}
                        </div>
                      </td>
                      <td style={{ padding: "8px 12px", color: "var(--text-muted)", fontSize: 11 }}>{TOOL_LABEL[r.ui.tool] || r.ui.tool}</td>
                      <td style={{ padding: "8px 12px", fontWeight: 700, color: r.ui.summary.errors > 0 ? C.error.mid : C.note.mid }}>{r.ui.summary.errors}</td>
                      <td style={{ padding: "8px 12px", color: r.ui.summary.warnings > 0 ? C.warning.mid : "var(--text-muted)" }}>{r.ui.summary.warnings}</td>
                      <td style={{ padding: "8px 12px", fontFamily: "monospace", fontWeight: 700, color: (r.ui.stats?.wns ?? 0) < 0 ? C.error.mid : C.note.mid }}>
                        {r.ui.stats?.wns != null ? r.ui.stats.wns.toFixed(3) : "-"}
                      </td>
                      <td style={{ padding: "8px 12px" }}>
                        <button
                          onClick={() => handleSelA(r.id)}
                          style={{
                            width: 28, height: 22, borderRadius: 6,
                            border: `1.5px solid ${isA ? "#378ADD" : "var(--border-color)"}`,
                            background: isA ? "#378ADD" : "var(--bg-card)",
                            color: isA ? "#fff" : "var(--text-muted)", fontSize: 10, fontWeight: 700, cursor: "pointer",
                          }}
                        >
                          A
                        </button>
                      </td>
                      <td style={{ padding: "8px 12px" }}>
                        <button
                          onClick={() => handleSelB(r.id)}
                          style={{
                            width: 28, height: 22, borderRadius: 6,
                            border: `1.5px solid ${isB ? "#7F77DD" : "var(--border-color)"}`,
                            background: isB ? "#7F77DD" : "var(--bg-card)",
                            color: isB ? "#fff" : "var(--text-muted)", fontSize: 10, fontWeight: 700, cursor: "pointer",
                          }}
                        >
                          B
                        </button>
                      </td>
                      <td style={{ padding: "8px 12px" }}>
                        {onDeleteRun && (
                          <button
                            onClick={() => onDeleteRun(r.id)}
                            title="Delete run from store"
                            aria-label={`Delete run ${r.id}`}
                            style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: 0 }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {historyTransitions.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <SectionTitle>Transition history (previous -&gt; current)</SectionTitle>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {historyTransitions.map((t, i) => {
              const cls = t.comparison.classification;
              const color = cls === RUN_CLASS.IMPROVED
                ? C.note.mid
                : cls === RUN_CLASS.REGRESSED
                  ? C.error.mid
                  : cls === RUN_CLASS.MIXED
                    ? C.warning.mid
                    : "#9ca3af";
              return (
                <div
                  key={i}
                  style={{
                    display: "flex", alignItems: "center", gap: 8, background: "var(--bg-subtle)",
                    border: `1px solid ${color}55`, borderRadius: 8, padding: "5px 12px", fontSize: 11,
                  }}
                >
                  <span style={{ fontFamily: "monospace", color: "var(--text-muted)" }}>{String(t.from)}</span>
                  <span style={{ color: "var(--text-faint)" }}>-&gt;</span>
                  <span style={{ fontFamily: "monospace", color: "var(--text-secondary)" }}>{String(t.to)}</span>
                  <span style={{ fontWeight: 800, color, textTransform: "uppercase", letterSpacing: 0.5 }}>{cls}</span>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {uiRuns.length >= 2 && (
        <div className="vlsi-grid-2" style={{ marginBottom: 16 }}>
          <Card>
            <SectionTitle>Error trend</SectionTitle>
            <ResponsiveContainer width="100%" height={140}>
              <LineChart data={trendData}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                <XAxis dataKey="name" tick={{ fontSize: 9 }} />
                <YAxis tick={{ fontSize: 9 }} allowDecimals={false} />
                <Tooltip />
                <Line type="monotone" dataKey="errors" stroke={C.error.mid} strokeWidth={2} dot={{ r: 3 }} name="Errors" />
                <Line type="monotone" dataKey="warnings" stroke={C.warning.mid} strokeWidth={2} dot={{ r: 3 }} name="Warnings" />
              </LineChart>
            </ResponsiveContainer>
          </Card>
          <Card>
            <SectionTitle>WNS trend</SectionTitle>
            <ResponsiveContainer width="100%" height={140}>
              <LineChart data={trendData.filter((d) => d.wns !== null)}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                <XAxis dataKey="name" tick={{ fontSize: 9 }} />
                <YAxis tick={{ fontSize: 9 }} />
                <Tooltip formatter={(v) => [`${parseFloat(v).toFixed(3)} ns`, "WNS"]} />
                <ReferenceLine y={0} stroke="var(--border-color)" strokeDasharray="4 2" />
                <Line type="monotone" dataKey="wns" stroke="#378ADD" strokeWidth={2} dot={{ r: 3 }} name="WNS" />
              </LineChart>
            </ResponsiveContainer>
          </Card>
        </div>
      )}

      {uiRuns.length === 0 && (
        <div style={{
          background: C.info.bg, border: `1px solid ${C.info.border}`, borderRadius: 8,
          padding: "12px 16px", fontSize: 12, color: C.info.fg, display: "flex", alignItems: "center", gap: 8,
        }}>
          <Info size={13} /> Upload at least 2 log or report files to start comparing.
        </div>
      )}
      {uiRuns.length === 1 && (
        <div style={{
          background: C.warning.bg, border: `1px solid ${C.warning.border}`, borderRadius: 8,
          padding: "12px 16px", fontSize: 12, color: C.warning.fg, display: "flex", alignItems: "center", gap: 8,
        }}>
          <Info size={13} /> 1 persisted run loaded. Upload one more, then select A and B.
        </div>
      )}
      {uiRuns.length >= 2 && !canCompare && (
        <div style={{
          background: C.warning.bg, border: `1px solid ${C.warning.border}`, borderRadius: 8,
          padding: "12px 16px", fontSize: 12, color: C.warning.fg, display: "flex", alignItems: "center", gap: 8,
        }}>
          <Info size={13} /> Select two different runs (A and B) in the table above to compare.
        </div>
      )}

      {canCompare && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>Comparing:</div>
            <span style={{ fontFamily: "monospace", fontSize: 11, background: "#EFF6FF", color: "#1e40af", padding: "3px 10px", borderRadius: 6, border: "1px solid #bfdbfe" }}>
              A: {uiA.filename}
            </span>
            <span style={{ color: "var(--text-faint)", fontSize: 14 }}>-&gt;</span>
            <span style={{ fontFamily: "monospace", fontSize: 11, background: "#F5F3FF", color: "#4c1d95", padding: "3px 10px", borderRadius: 6, border: "1px solid #ddd6fe" }}>
              B: {uiB.filename}
            </span>
          </div>

          <div className="vlsi-grid-4" style={{ marginBottom: 14 }}>
            {[
              { label: "Error delta", value: <DeltaBadge delta={errDelta} />, sub: `${uiA.summary.errors} -> ${uiB.summary.errors}` },
              { label: "Warning delta", value: <DeltaBadge delta={warnDelta} />, sub: `${uiA.summary.warnings} -> ${uiB.summary.warnings}` },
              { label: "WNS delta", value: <DeltaFloat delta={wnsDelta} unit=" ns" invert />, sub: `${(uiA.stats?.wns ?? 0).toFixed(3)} -> ${(uiB.stats?.wns ?? 0).toFixed(3)}` },
              { label: "TNS delta", value: <DeltaFloat delta={tnsDelta} unit=" ns" invert />, sub: `${(uiA.stats?.tns ?? 0).toFixed(3)} -> ${(uiB.stats?.tns ?? 0).toFixed(3)}` },
            ].map((s) => (
              <Card key={s.label} style={{ textAlign: "center", padding: "12px" }}>
                <div style={{ fontSize: 9, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 5 }}>{s.label}</div>
                <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 4 }}>{s.value}</div>
                <div style={{ fontSize: 10, color: "var(--text-faint)", fontFamily: "monospace" }}>{s.sub}</div>
              </Card>
            ))}
          </div>

          {catDiff.length > 0 && (
            <Card style={{ marginBottom: 14 }}>
              <SectionTitle>Per-category diff - errors &amp; warnings</SectionTitle>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {catDiff.map((c) => (
                  <div key={c.cat} style={{ background: "var(--bg-subtle)", border: "1px solid var(--border-color)", borderRadius: 8, padding: "8px 14px", minWidth: 120 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>{c.cat}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontFamily: "monospace", fontSize: 12, color: "var(--text-secondary)" }}>{c.aCount} -&gt; {c.bCount}</span>
                      <DeltaBadge delta={c.delta} />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {(cellDelta !== null || areaDelta !== null) && (
            <Card style={{ marginBottom: 14, padding: "10px 16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>Design stats delta</div>
                {cellDelta !== null && (
                  <div style={{ fontSize: 12 }}>
                    Cells <span style={{ fontFamily: "monospace", fontWeight: 700, color: "var(--text-secondary)" }}>{uiA.stats.cells}</span> -&gt;{" "}
                    <span style={{ fontFamily: "monospace", fontWeight: 700, color: "var(--text-secondary)" }}>{uiB.stats.cells}</span>{" "}
                    <DeltaBadge delta={cellDelta} />
                  </div>
                )}
                {areaDelta !== null && (
                  <div style={{ fontSize: 12 }}>
                    Area <span style={{ fontFamily: "monospace", fontWeight: 700, color: "var(--text-secondary)" }}>{uiA.stats.area}</span> -&gt;{" "}
                    <span style={{ fontFamily: "monospace", fontWeight: 700, color: "var(--text-secondary)" }}>{uiB.stats.area}</span> um^2{" "}
                    <DeltaBadge delta={areaDelta} />
                  </div>
                )}
              </div>
            </Card>
          )}

          <Card style={{ marginBottom: 14 }}>
            <SectionTitle>Issue breakdown A vs B</SectionTitle>
            <ResponsiveContainer width="100%" height={140}>
              <BarChart
                data={[
                  { name: "Errors", A: uiA.summary.errors, B: uiB.summary.errors },
                  { name: "Warnings", A: uiA.summary.warnings, B: uiB.summary.warnings },
                  { name: "Infos", A: uiA.summary.infos, B: uiB.summary.infos },
                ]}
                barGap={4}
                barSize={26}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="A" name={`A: ${uiA.filename.slice(0, 16)}`} fill="#378ADD" radius={[4, 4, 0, 0]} />
                <Bar dataKey="B" name={`B: ${uiB.filename.slice(0, 16)}`} fill="#7F77DD" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card style={{ padding: 0, overflow: "hidden", marginBottom: 14 }}>
            <div style={{ display: "flex", borderBottom: "2px solid var(--border-subtle)", flexWrap: "wrap" }}>
              {[
                { id: "new", label: `New in B (${diff.newIssues.length})`, color: C.error.mid },
                { id: "fixed", label: `Fixed (${diff.fixed.length})`, color: C.note.mid },
                { id: "common", label: `Remaining (${diff.common.length})`, color: C.warning.mid },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  style={{
                    padding: "10px 18px", border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                    background: "transparent", color: tab === t.id ? t.color : "var(--text-muted)",
                    borderBottom: tab === t.id ? `2px solid ${t.color}` : "2px solid transparent", marginBottom: -2,
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div style={{ maxHeight: 360, overflowY: "auto" }}>
              {visibleTabEntries.length === 0 ? (
                <div style={{ padding: "28px", textAlign: "center", color: "var(--text-faint)", fontSize: 13 }}>
                  {tab === "new" ? "No new issues in B." : tab === "fixed" ? "No issues fixed." : "No common issues."}
                </div>
              ) : (
                visibleTabEntries.map((e, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "9px 16px", borderBottom: "1px solid var(--border-row)" }}>
                    <Badge sev={e.severity} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 2, flexWrap: "wrap" }}>
                        {e.code && (
                          <span style={{ fontFamily: "monospace", fontSize: 11, fontWeight: 700, background: "var(--bg-code)", color: "var(--text-secondary)", padding: "1px 6px", borderRadius: 4 }}>
                            {e.code}
                          </span>
                        )}
                        {e.category && <span style={{ fontSize: 9, color: "var(--text-faint)", textTransform: "uppercase" }}>{e.category}</span>}
                        {tab === "new" && <span style={{ fontSize: 9, color: C.error.fg, background: C.error.bg, padding: "1px 6px", borderRadius: 10, border: `1px solid ${C.error.border}` }}>new in B</span>}
                        {tab === "fixed" && <span style={{ fontSize: 9, color: C.note.fg, background: C.note.bg, padding: "1px 6px", borderRadius: 10, border: `1px solid ${C.note.border}` }}>fixed</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.message}</div>
                      {e.fixHint && tab === "new" && (
                        <div style={{ fontSize: 11, color: C.warning.fg, marginTop: 3, display: "flex", gap: 5 }}>
                          <Zap size={11} color={C.warning.mid} style={{ marginTop: 2, flexShrink: 0 }} />{e.fixHint}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
            {tabEntries.length > pageSize && (
              <PaginationBar
                total={tabEntries.length}
                page={safePage}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
                unit="issues"
              />
            )}
          </Card>

          <div style={{
            padding: "12px 16px", borderRadius: 10, marginBottom: 14,
            background: comp.classification === RUN_CLASS.IMPROVED
              ? C.note.bg
              : comp.classification === RUN_CLASS.REGRESSED
                ? C.error.bg
                : comp.classification === RUN_CLASS.MIXED
                  ? C.warning.bg
                  : "var(--bg-subtle)",
            border: `1px solid ${comp.classification === RUN_CLASS.IMPROVED
              ? C.note.border
              : comp.classification === RUN_CLASS.REGRESSED
                ? C.error.border
                : comp.classification === RUN_CLASS.MIXED
                  ? C.warning.border
                  : "var(--border-color)"}`,
            display: "flex", alignItems: "center", gap: 10,
          }}>
            {comp.classification === RUN_CLASS.IMPROVED ? <CheckCircle size={15} color={C.note.mid} /> :
              comp.classification === RUN_CLASS.REGRESSED ? <AlertCircle size={15} color={C.error.mid} /> :
                comp.classification === RUN_CLASS.MIXED ? <AlertTriangle size={15} color={C.warning.mid} /> :
                  <Minus size={15} color="var(--text-faint)" />}
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: comp.classification === RUN_CLASS.IMPROVED ? C.note.fg : comp.classification === RUN_CLASS.REGRESSED ? C.error.fg : comp.classification === RUN_CLASS.MIXED ? C.warning.fg : "var(--text-secondary)" }}>
                {comp.classification === RUN_CLASS.IMPROVED ? "Overall: IMPROVED - key metrics moved in the right direction." :
                  comp.classification === RUN_CLASS.REGRESSED ? "Overall: REGRESSED - key metrics got worse." :
                    comp.classification === RUN_CLASS.MIXED ? "Overall: MIXED - some metrics improved, others regressed." :
                      comp.classification === RUN_CLASS.INSUFFICIENT_DATA ? "Insufficient comparable data to classify this transition." :
                        "No measurable change between runs."}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 1 }}>
                {comp.summary.metricCounts.IMPROVED} metric{comp.summary.metricCounts.IMPROVED !== 1 ? "s" : ""} improved ·{" "}
                {comp.summary.metricCounts.REGRESSED} regressed · {diff.fixed.length} issue{diff.fixed.length !== 1 ? "s" : ""} fixed · {diff.newIssues.length} new introduced
              </div>
            </div>
          </div>

          {comp.metricChanges.some((m) => m.classification !== METRIC_CLASS.UNCHANGED) && (
            <Card style={{ marginBottom: 14 }}>
              <SectionTitle>What changed - metrics</SectionTitle>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {comp.metricChanges
                  .filter((m) => m.classification !== METRIC_CLASS.UNCHANGED)
                  .map((m) => {
                    const better = m.classification === METRIC_CLASS.IMPROVED;
                    const worse = m.classification === METRIC_CLASS.REGRESSED;
                    return (
                      <div
                        key={m.metric}
                        style={{
                          display: "flex", alignItems: "center", gap: 10, padding: "7px 12px", borderRadius: 8, flexWrap: "wrap",
                          background: better ? C.note.bg : worse ? C.error.bg : "var(--bg-subtle)",
                          border: `1px solid ${better ? C.note.border : worse ? C.error.border : "var(--border-color)"}`,
                        }}
                      >
                        <div style={{ width: 8, height: 8, borderRadius: "50%", background: better ? C.note.mid : worse ? C.error.mid : "#9ca3af", flexShrink: 0 }} />
                        <span style={{ fontFamily: "monospace", fontSize: 11, fontWeight: 700, color: better ? C.note.fg : worse ? C.error.fg : "var(--text-primary)", minWidth: 180 }}>{m.metric}</span>
                        <span style={{ fontSize: 11, color: better ? C.note.fg : worse ? C.error.fg : "var(--text-secondary)", fontFamily: "monospace" }}>
                          {m.baselineValue !== undefined ? m.baselineValue : "-"} -&gt; {m.candidateValue !== undefined ? m.candidateValue : "-"}
                        </span>
                        <span style={{ fontSize: 11, fontFamily: "monospace", fontWeight: 700, color: better ? C.note.mid : worse ? C.error.mid : "var(--text-muted)" }}>
                          {m.delta !== undefined ? (m.delta >= 0 ? "+" : "") + Number(Number(m.delta).toFixed(4)) : "-"}
                          {m.relativeDelta !== undefined ? ` (${(m.relativeDelta * 100).toFixed(1)}%)` : ""}
                        </span>
                        <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 800, color: better ? C.note.mid : worse ? C.error.mid : "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.6 }}>
                          {m.classification}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </Card>
          )}

          {comp.timingPathChanges.counts.persistent > 0 && (comp.timingPathChanges.counts.improved > 0 || comp.timingPathChanges.counts.regressed > 0) && (
            <Card style={{ marginBottom: 14 }}>
              <SectionTitle>What changed - timing paths (persistent)</SectionTitle>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {[
                  { k: "improved", label: `${comp.timingPathChanges.counts.improved} improved`, color: C.note.mid },
                  { k: "regressed", label: `${comp.timingPathChanges.counts.regressed} regressed`, color: C.error.mid },
                  { k: "unchanged", label: `${comp.timingPathChanges.counts.unchanged} unchanged`, color: "var(--text-muted)" },
                ].map((t) => (
                  <div key={t.k} style={{ fontSize: 11, fontWeight: 700, color: t.color, background: "var(--bg-subtle)", border: "1px solid var(--border-color)", borderRadius: 8, padding: "5px 12px" }}>
                    {t.label}
                  </div>
                ))}
                <div style={{ fontSize: 11, color: "var(--text-faint)", padding: "5px 2px" }}>
                  {comp.timingPathChanges.counts.new} new · {comp.timingPathChanges.counts.noLongerReported} no longer reported
                </div>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
