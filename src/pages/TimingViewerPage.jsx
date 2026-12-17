import { useEffect, useMemo, useState } from "react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell, ReferenceLine,
} from "recharts";
import { Download, Info, TrendingDown, X, AlertCircle } from "lucide-react";
import {
  C, TOOL_LABEL, Badge, Card, SectionTitle, ActionBtn,
  PageHeader, DropZone, RunContextBar, PaginationBar,
} from "../components/ui.jsx";
import { runToUiTiming } from "../storage/dataSource.js";

export default function TimingViewerPage({
  projects = [],
  selectedProjectId,
  onSelectProject,
  blocks = [],
  selectedBlockId,
  onSelectBlock,
  runs = [],
  activeRun,
  activeRunId,
  onSelectRun,
  onUploadFiles,
  demoPreview,
  onClearDemoPreview,
}) {
  const [filter, setFilter] = useState("all");
  const [selectedPath, setSelectedPath] = useState(null);
  const [slackSort, setSlackSort] = useState("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [progressText, setProgressText] = useState("");
  const [uploadError, setUploadError] = useState(null);

  const isPreview = !!demoPreview?.timingData;
  const t = useMemo(
    () => demoPreview?.timingData || runToUiTiming(activeRun),
    [demoPreview, activeRun]
  );

  const allPaths = t?.paths || [];

  const paths = useMemo(() => {
    const base = filter === "violated"
      ? allPaths.filter((p) => p.violated)
      : filter === "met"
        ? allPaths.filter((p) => !p.violated)
        : allPaths;
    return [...base].sort((a, b) => (slackSort === "asc" ? a.slack - b.slack : b.slack - a.slack));
  }, [allPaths, filter, slackSort]);

  useEffect(() => {
    setPage(1);
    setSelectedPath(null);
  }, [filter, slackSort, activeRunId, isPreview]);

  const totalPages = Math.max(1, Math.ceil(paths.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visiblePaths = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return paths.slice(start, start + pageSize);
  }, [paths, safePage, pageSize]);

  const histData = useMemo(() => {
    const slacks = allPaths
      .map((p) => p.slack)
      .filter((s) => typeof s === "number" && !Number.isNaN(s));
    if (!slacks.length) return [];

    const minS = Math.min(...slacks);
    const maxS = Math.max(...slacks);
    if (minS >= -2 && maxS < 2) {
      const buckets = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5];
      const counts = new Array(buckets.length).fill(0);
      for (const s of slacks) {
        for (let i = 0; i < buckets.length; i++) {
          const lo = buckets[i];
          const hi = buckets[i + 1] ?? Infinity;
          if (s >= lo && s < hi) { counts[i] += 1; break; }
        }
      }
      return buckets
        .map((lo, i) => {
          const hi = buckets[i + 1] ?? 99;
          return {
            range: `${lo.toFixed(1)}->${hi === 99 ? "+" : hi.toFixed(1)}`,
            count: counts[i],
            violated: lo < 0,
          };
        })
        .filter((b) => b.count > 0);
    }

    const span = Math.max(maxS - minS, 0.5);
    const rawStep = span / 8;
    const stepChoices = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
    const step = stepChoices.find((c) => c >= rawStep) || Math.ceil(rawStep);
    const start = Math.floor(minS / step) * step;
    const end = Math.floor(maxS / step) * step + step;
    const bins = [];
    for (let lo = start; lo < end - 1e-9; lo += step) {
      const hi = lo + step;
      // Split across 0 cleanly when a bin straddles zero so negative paths stay separated
      if (lo < 0 && hi > 0) {
        bins.push({ lo, hi: 0, violated: true });
        bins.push({ lo: 0, hi, violated: false });
      } else {
        bins.push({ lo, hi, violated: lo < 0 });
      }
    }
    const counts = new Array(bins.length).fill(0);
    for (const s of slacks) {
      for (let i = 0; i < bins.length; i++) {
        const isLast = i === bins.length - 1;
        if (s >= bins[i].lo && (s < bins[i].hi || (isLast && s <= bins[i].hi))) {
          counts[i] += 1;
          break;
        }
      }
    }
    const prec = step < 1 ? 1 : 2;
    return bins
      .map((b, i) => ({
        range: `${Number(b.lo.toFixed(prec))}->${Number(b.hi.toFixed(prec))}`,
        count: counts[i],
        violated: b.violated,
      }))
      .filter((b) => b.count > 0);
  }, [allPaths]);

  const refZeroRange = useMemo(() => {
    const hasViol = histData.some((b) => b.violated);
    const firstMet = histData.find((b) => !b.violated);
    return hasViol && firstMet ? firstMet.range : null;
  }, [histData]);

  const domainChartData = useMemo(
    () => (t?.clock_domains || []).map((cd) => ({
      name: cd.name,
      wns: cd.wns != null ? parseFloat(cd.wns.toFixed(3)) : 0,
      period: cd.period ?? null,
      fill: cd.wns != null && cd.wns < 0 ? C.error.mid : C.note.mid,
    })),
    [t]
  );

  const scenarioStats = t?.scenario_metrics || [];
  const hasScenarioColumn = useMemo(() => (t?.paths || []).some((p) => p.scenario), [t]);

  const exportTimingCSV = () => {
    const hdr = ["Path ID", "Startpoint", "Endpoint", "Clock", "Slack (ns)", "Type", "Status", "Scenario"];
    const rows = paths.map((p) => [
      p.path_id,
      p.startpoint,
      p.endpoint,
      p.clock || "",
      p.slack.toFixed(4),
      p.path_type,
      p.violated ? "VIOLATED" : "MET",
      p.scenario || "",
    ]);
    const csv = [hdr, ...rows].map((r) => r.join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "timing-paths.csv";
    a.click();
  };

  const handleUpload = async (content, name) => {
    setUploadError(null);
    setProgressText("");
    try {
      await onUploadFiles([{ name, content }], {
        onProgress: (p) => {
          const pct = Math.round((p.overallProgress ?? p.progress ?? 0) * 100);
          setProgressText(`Parsing ${p.file || name} in worker (${pct}%)...`);
        },
      });
      setSelectedPath(null);
      setPage(1);
    } catch (err) {
      setUploadError(err && err.message ? err.message : String(err));
    } finally {
      setProgressText("");
    }
  };

  return (
    <div>
      <PageHeader
        title="Timing Viewer"
        subtitle={
          isPreview
            ? `Demo Lab preview: ${t?.filename || "timing.rpt"}`
            : t
              ? [
                  `${t.display_name || activeRun?.displayId || t.display_id || activeRun?.id || t.run_id}`,
                  `source ${t.filename}`,
                  TOOL_LABEL[t.tool] || t.tool,
                  t.clock_period != null ? `clock period ${t.clock_period} ns${t.clock_period_domain ? ` (${t.clock_period_domain})` : ""}` : null,
                  t.elapsed ? `elapsed ${t.elapsed}` : null,
                ].filter(Boolean).join(" · ")
              : "Upload a timing report (.rpt, .txt, .log, .gz) below"
        }
        actions={
          <>
            {isPreview && onClearDemoPreview && (
              <ActionBtn onClick={onClearDemoPreview} icon={<X size={12} />}>
                Exit Demo Preview
              </ActionBtn>
            )}
            {t && paths.length > 0 && (
              <ActionBtn onClick={exportTimingCSV} icon={<Download size={12} />}>
                Export CSV
              </ActionBtn>
            )}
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
        activeRunId={activeRunId}
        onSelectRun={onSelectRun}
      />

      <DropZone
        onFile={handleUpload}
        progressText={progressText}
        label="Drop your timing report (.rpt, .txt, .log, .gz) here or click to browse"
        accept=".rpt,.txt,.log,.gz"
        hint="Supports PrimeTime, Tempus, and OpenSTA reports - parsed in Web Worker & saved to Run Store"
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

      {isPreview && (
        <div style={{
          background: C.info.bg, border: `1px solid ${C.info.border}`, borderRadius: 8,
          padding: "8px 14px", fontSize: 12, color: C.info.fg, marginBottom: 14,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <Info size={13} /> Viewing Demo Lab timing report. Select a persisted run above or upload a file to persist.
        </div>
      )}

      {!t ? (
        <Card style={{ textAlign: "center", padding: "32px 20px", color: "var(--text-muted)" }}>
          No persisted runs in this block. Upload a timing report above.
        </Card>
      ) : (
        <>
          <div className="vlsi-grid-3" style={{ marginBottom: 16 }}>
            {[
              { label: "WNS", value: t.wns != null ? t.wns.toFixed(3) : "-", sub: "nanoseconds", color: t.wns != null && t.wns < 0 ? C.error.mid : C.note.mid },
              { label: "TNS", value: t.tns != null ? t.tns.toFixed(3) : "-", sub: "nanoseconds", color: t.tns != null && t.tns < 0 ? C.warning.mid : C.note.mid },
              { label: "Violating paths", value: t.nvp ?? 0, sub: `of ${allPaths.length.toLocaleString()} paths`, color: (t.nvp ?? 0) > 0 ? C.error.mid : C.note.mid },
            ].map((s) => (
              <Card key={s.label} style={{ textAlign: "center", padding: "14px" }}>
                <div style={{ fontSize: 9, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>{s.label}</div>
                <div style={{ fontSize: 26, fontWeight: 800, color: s.color, margin: "5px 0 2px", letterSpacing: -1 }}>{s.value}</div>
                <div style={{ fontSize: 9, color: "var(--text-faint)" }}>{s.sub}</div>
              </Card>
            ))}
          </div>

          {scenarioStats.length > 0 && (
            <Card style={{ marginBottom: 14, padding: 0, overflow: "hidden" }}>
              <div style={{ padding: "10px 14px" }}>
                <SectionTitle>Per-scenario timing - WNS is the minimum, TNS and NVP roll up</SectionTitle>
              </div>
              <div className="vlsi-table-scroll">
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
                  <thead style={{ background: "var(--bg-table-head)" }}>
                    <tr>
                      {["Scenario", "WNS (ns)", "TNS (ns)", "NVP", "Hold WNS", "Hold TNS", "Hold NVP"].map((h) => (
                        <th key={h} style={{ textAlign: "left", padding: "6px 12px", fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.4 }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {scenarioStats.map((s) => (
                      <tr key={s.name} style={{ borderTop: "1px solid var(--border-row)" }}>
                        <td style={{ padding: "6px 12px", fontFamily: "monospace", color: "#7F77DD" }}>{s.name}</td>
                        <td style={{ padding: "6px 12px", fontWeight: 700, color: s.wns != null && s.wns < 0 ? C.error.mid : C.note.mid }}>{s.wns != null ? s.wns.toFixed(3) : "-"}</td>
                        <td style={{ padding: "6px 12px", color: s.tns != null && s.tns < 0 ? C.warning.mid : "var(--text-secondary)" }}>{s.tns != null ? s.tns.toFixed(3) : "-"}</td>
                        <td style={{ padding: "6px 12px" }}>{s.nvp != null ? s.nvp : "-"}</td>
                        <td style={{ padding: "6px 12px" }}>{s.holdWns != null ? s.holdWns.toFixed(3) : "-"}</td>
                        <td style={{ padding: "6px 12px" }}>{s.holdTns != null ? s.holdTns.toFixed(3) : "-"}</td>
                        <td style={{ padding: "6px 12px" }}>{s.holdNvp != null ? s.holdNvp : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {histData.length > 0 && (
            <Card style={{ marginBottom: 14 }}>
              <SectionTitle>Slack distribution - path count per bucket (ns)</SectionTitle>
              <ResponsiveContainer width="100%" height={140}>
                <BarChart data={histData} barSize={36}>
                  <XAxis dataKey="range" tick={{ fontSize: 9 }} />
                  <YAxis tick={{ fontSize: 9 }} allowDecimals={false} />
                  <Tooltip formatter={(v) => [`${v} paths`, "Count"]} />
                  {refZeroRange && <ReferenceLine x={refZeroRange} stroke="var(--border-color)" strokeDasharray="4 2" />}
                  <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                    {histData.map((b, i) => <Cell key={i} fill={b.violated ? C.error.mid : C.note.mid} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <div style={{ display: "flex", gap: 16, marginTop: 6, fontSize: 11, color: "var(--text-muted)" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: C.error.mid, display: "inline-block" }} />Violated (slack &lt; 0)
                </span>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: C.note.mid, display: "inline-block" }} />Met (slack &gt;= 0)
                </span>
              </div>
            </Card>
          )}

          {domainChartData.length > 0 ? (
            <Card style={{ marginBottom: 14 }}>
              <SectionTitle>WNS per clock domain - red = violated, green = met</SectionTitle>
              <ResponsiveContainer width="100%" height={140}>
                <BarChart data={domainChartData} barSize={44}>
                  <XAxis dataKey="name" tick={{ fontSize: 11, fontFamily: "monospace" }} />
                  <YAxis tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(v, _n, item) => [`${parseFloat(v).toFixed(3)} ns${item?.payload?.period != null ? ` (period ${item.payload.period} ns)` : ""}`, "WNS"]} />
                  <Bar dataKey="wns" radius={[4, 4, 0, 0]}>
                    {domainChartData.map((d, i) => <Cell key={i} fill={d.fill} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </Card>
          ) : (
            <div style={{
              background: C.info.bg, border: `1px solid ${C.info.border}`, borderRadius: 8,
              padding: "10px 14px", fontSize: 12, color: C.info.fg, marginBottom: 14,
              display: "flex", alignItems: "center", gap: 8,
            }}>
              <Info size={13} /> No clock domain data found in this run. Clock domains are extracted from timing report Path Group labels.
            </div>
          )}

          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div style={{
              padding: "11px 14px", borderBottom: "1px solid var(--border-subtle)",
              display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
            }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", flex: 1 }}>
                Critical paths <span style={{ fontSize: 11, fontWeight: 400, color: "var(--text-faint)" }}>{paths.length.toLocaleString()} shown</span>
              </div>
              {["all", "violated", "met"].map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  style={{
                    padding: "3px 10px", borderRadius: 20, border: "1.5px solid",
                    borderColor: filter === f ? "#378ADD" : "var(--border-color)",
                    background: filter === f ? "var(--accent-primary-bg)" : "var(--bg-card)",
                    color: filter === f ? "var(--accent-primary-fg)" : "var(--text-muted)",
                    fontSize: 11, fontWeight: 600, cursor: "pointer", textTransform: "capitalize",
                  }}
                >
                  {f}
                </button>
              ))}
              <button
                onClick={() => setSlackSort((s) => (s === "asc" ? "desc" : "asc"))}
                style={{
                  display: "flex", alignItems: "center", gap: 4, padding: "3px 10px",
                  borderRadius: 8, border: "1px solid var(--border-color)",
                  background: "var(--bg-subtle)", fontSize: 11, color: "var(--text-secondary)", cursor: "pointer",
                }}
              >
                <TrendingDown size={11} /> Slack {slackSort === "asc" ? "▲" : "▼"}
              </button>
            </div>
            <div className="vlsi-table-scroll" style={{ maxHeight: 380, overflowY: "auto" }}>
              {visiblePaths.length === 0 ? (
                <div style={{ padding: 28, textAlign: "center", color: "var(--text-faint)", fontSize: 13 }}>
                  No paths match the current filter.
                </div>
              ) : (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, tableLayout: "fixed", minWidth: 620 }}>
                  <thead style={{ position: "sticky", top: 0, background: "var(--bg-table-head)", zIndex: 1 }}>
                    <tr>
                      {[["#", "48px"], ["Startpoint", "22%"], ["Endpoint", "22%"], ["Clock", "13%"], ...(hasScenarioColumn ? [["Scenario", "12%"]] : []), ["Slack", "10%"], ["Status", "12%"]].map(([h, w]) => (
                        <th
                          key={h}
                          style={{
                            padding: "7px 10px", textAlign: "left", fontSize: 9, fontWeight: 700,
                            color: "var(--text-muted)", textTransform: "uppercase",
                            borderBottom: "2px solid var(--border-subtle)", width: w,
                          }}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePaths.map((p, idx) => (
                      <tr
                        key={`${p.path_id}-${idx}`}
                        onClick={() => setSelectedPath(selectedPath?.path_id === p.path_id ? null : p)}
                        style={{
                          borderBottom: "1px solid var(--border-row)", cursor: "pointer",
                          background: selectedPath?.path_id === p.path_id ? "var(--bg-selected)" : "transparent",
                        }}
                      >
                        <td style={{ padding: "8px 10px", color: "var(--text-faint)", fontSize: 10 }}>{p.path_id}</td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 10, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.startpoint}</td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 10, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.endpoint}</td>
                        <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 10, color: "#7F77DD", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.clock || "-"}</td>
                        {hasScenarioColumn && (
                          <td style={{ padding: "8px 10px", fontFamily: "monospace", fontSize: 10, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.scenario || "-"}</td>
                        )}
                        <td style={{ padding: "8px 10px", fontWeight: 700, fontSize: 11, color: p.slack < 0 ? C.error.mid : C.note.mid }}>{p.slack.toFixed(3)}</td>
                        <td style={{ padding: "8px 10px" }}><Badge sev={p.violated ? "error" : "note"} label={p.violated ? "VIOLATED" : "MET"} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {paths.length > pageSize && (
              <PaginationBar
                total={paths.length}
                page={safePage}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
                unit="paths"
              />
            )}
          </Card>

          {selectedPath && (
            <Card style={{ marginTop: 12, borderLeft: `3px solid ${C.info.mid}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>Path #{selectedPath.path_id} detail</div>
                <button onClick={() => setSelectedPath(null)} aria-label="Close path detail" style={{ border: "none", background: "none", cursor: "pointer" }}>
                  <X size={14} color="var(--text-faint)" />
                </button>
              </div>
              <div className="vlsi-grid-2" style={{ gap: 7 }}>
                {[
                  ["Startpoint", selectedPath.startpoint],
                  ["Endpoint", selectedPath.endpoint],
                  ["Clock", selectedPath.clock || "-"],
                  ["Scenario", selectedPath.scenario || "-"],
                  ["Path type", selectedPath.path_type],
                  ["Slack", `${selectedPath.slack.toFixed(4)} ns`],
                  ["Status", selectedPath.violated ? "VIOLATED" : "MET"],
                  ...(selectedPath.logicDelay != null ? [["Logic delay", `${selectedPath.logicDelay.toFixed(3)} ns`]] : []),
                  ...(selectedPath.netDelay != null ? [["Net delay", `${selectedPath.netDelay.toFixed(3)} ns`]] : []),
                ].map(([k, v]) => (
                  <div key={k} style={{ background: "var(--bg-subtle)", borderRadius: 6, padding: "7px 11px" }}>
                    <div style={{ fontSize: 9, color: "var(--text-faint)", fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 2 }}>{k}</div>
                    <div style={{ fontFamily: "monospace", fontSize: 11, color: "var(--text-secondary)", wordBreak: "break-all" }}>{v}</div>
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
