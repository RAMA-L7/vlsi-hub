import { useMemo, useState } from "react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  LineChart, Line, CartesianGrid, Cell, ReferenceLine,
} from "recharts";
import {
  AlertTriangle, AlertCircle, Info, Clock, Activity,
  FileText, ChevronRight, Upload, X,
} from "lucide-react";
import {
  C, TOOL_LABEL, Badge, Card, StatCard, SectionTitle,
  PageHeader, DropZone, RunContextBar, ActionBtn, HierarchyBadge,
} from "../components/ui.jsx";
import { runToUiLog, runToUiTiming } from "../storage/dataSource.js";

export default function OverviewPage({
  projects = [],
  selectedProjectId,
  onSelectProject,
  designName = "",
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
  setActive,
}) {
  const [showUpload, setShowUpload] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [progressText, setProgressText] = useState("");

  const isPreview = !!(demoPreview?.logData || demoPreview?.timingData);
  const d = useMemo(
    () => demoPreview?.logData || runToUiLog(activeRun),
    [demoPreview, activeRun]
  );
  const t = useMemo(
    () => demoPreview?.timingData || runToUiTiming(activeRun),
    [demoPreview, activeRun]
  );

  // Compute QoR trend strictly from persisted runs in the selected block.
  const qorTrendData = useMemo(() => {
    const out = [];
    for (const r of runs) {
      const wns = r.metrics?.qor?.wns ?? r.metrics?.timing?.wns;
      if (typeof wns === "number" && !Number.isNaN(wns)) {
        const shortName = (r.filename || r.id || "run").replace(/\.\w+(\.gz)?$/i, "").slice(0, 14);
        out.push({
          id: r.id,
          run: r.id || shortName,
          label: shortName,
          wns,
        });
      }
    }
    return out;
  }, [runs]);

  const catData = useMemo(() => {
    if (!d || !d.entries) return [];
    const catCounts = {};
    d.entries
      .filter((e) => e.severity === "error" || e.severity === "warning")
      .forEach((e) => {
        const c = e.category || "other";
        catCounts[c] = (catCounts[c] || 0) + 1;
      });
    return Object.entries(catCounts)
      .map(([name, count]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), count }))
      .sort((a, b) => b.count - a.count);
  }, [d]);

  const catColors = ["#E24B4A", "#EF9F27", "#378ADD", "#7F77DD", "#639922", "#D85A30"];

  const handleUpload = async (files) => {
    setUploadError(null);
    setProgressText("");
    try {
      await onUploadFiles(files, {
        onProgress: (p) => {
          const pct = Math.round((p.overallProgress ?? p.progress ?? 0) * 100);
          setProgressText(`Parsing ${p.file || "file"} in worker (${pct}%)...`);
        },
      });
      setShowUpload(false);
    } catch (err) {
      setUploadError(err && err.message ? err.message : String(err));
    } finally {
      setProgressText("");
    }
  };

  const s = d?.summary || { errors: 0, warnings: 0, infos: 0, total: 0 };
  const wnsVal = t?.wns ?? d?.stats?.wns ?? null;
  const nvpVal = t?.nvp ?? d?.stats?.nvp ?? null;
  const clockDomains = t?.clock_domains || [];
  const activeBlock = blocks.find((b) => b.id === selectedBlockId) || blocks[0] || null;
  const blockLevelLabel = activeBlock ? (activeBlock.isTop ? "TOP LEVEL" : "BLOCK LEVEL") : "";
  const hierarchyLabel = [
    designName || null,
    activeBlock ? `${activeBlock.name} [${blockLevelLabel}]` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div>
      <PageHeader
        title="Overview"
        subtitle={
          isPreview
            ? `Ad-hoc log preview: ${d?.filename || t?.filename || "report"}`
            : d
              ? `${hierarchyLabel ? `${hierarchyLabel} · ` : ""}Run ${activeRun?.id || d.run_id}: ${d.filename} · ${TOOL_LABEL[d.tool] || d.tool}${d.stats?.date ? ` · ${d.stats.date}` : ""}${d.stats?.elapsed ? ` · ${d.stats.elapsed}` : ""}`
              : projects.length === 0
                ? "Workspace is empty - upload an EDA log or report below, or load Caravel Sky130 in Workspace"
                : `${hierarchyLabel ? `${hierarchyLabel} · ` : ""}No persisted runs in this block yet - upload an EDA log or report below`
        }
        actions={
          <>
            {activeBlock && !isPreview && <HierarchyBadge isTop={!!activeBlock.isTop} />}
            {isPreview && onClearDemoPreview && (
              <ActionBtn onClick={onClearDemoPreview} icon={<X size={12} />}>
                Exit Preview
              </ActionBtn>
            )}
            <ActionBtn
              variant="primary"
              onClick={() => setShowUpload((v) => !v)}
              icon={<Upload size={12} />}
            >
              {showUpload ? "Hide Upload" : "Ingest File"}
            </ActionBtn>
          </>
        }
      />

      <RunContextBar
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={onSelectProject}
        designName={designName}
        blocks={blocks}
        selectedBlockId={selectedBlockId}
        onSelectBlock={onSelectBlock}
        runs={runs}
        activeRunId={activeRunId}
        onSelectRun={onSelectRun}
      />

      {(showUpload || !d) && (
        <DropZone
          multiple
          onFiles={handleUpload}
          progressText={progressText}
          label="Drop .log, .rpt, .txt, or .gz files to parse in worker & persist to Run Store"
          hint="Ingested runs immediately update Overview, Log Analyzer, Timing Viewer, Workspace, Signoff, and Comparison"
        />
      )}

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
          <Info size={13} /> Viewing an ad-hoc log/report preview. Select any persisted run above or exit preview to inspect stored runs.
        </div>
      )}

      {!d ? (
        <Card style={{ textAlign: "center", padding: "36px 20px", color: "var(--text-muted)" }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", marginBottom: 6 }}>
            {projects.length === 0 ? "No silicon data loaded in local workspace" : "No runs available in the selected block"}
          </div>
          <div style={{ fontSize: 12 }}>
            Drop an OpenROAD, PrimeTime, Design Compiler, Genus, or Innovus log/report above, or open{" "}
            <button
              type="button"
              onClick={() => setActive("demo")}
              style={{ border: "none", background: "none", color: "#378ADD", fontWeight: 600, cursor: "pointer", padding: 0, textDecoration: "underline" }}
            >
              Real Silicon Lab
            </button>{" "}
            to load the Efabless Caravel Sky130 project.
          </div>
        </Card>
      ) : (
        <>
          <div className="vlsi-grid-4" style={{ marginBottom: 18 }}>
            <StatCard
              icon={<AlertCircle size={18} />}
              label="Errors"
              value={s.errors}
              color={C.error.mid}
              sub={s.errors > 0 ? "Needs attention" : "Clean"}
            />
            <StatCard
              icon={<AlertTriangle size={18} />}
              label="Warnings"
              value={s.warnings}
              color={C.warning.mid}
            />
            <StatCard
              icon={<Clock size={18} />}
              label="WNS (ns)"
              value={wnsVal != null ? wnsVal.toFixed(3) : "-"}
              color={wnsVal != null ? (wnsVal < 0 ? C.error.mid : C.note.mid) : "#6b7280"}
              sub={wnsVal == null ? "Not reported" : wnsVal < 0 ? "Setup violated" : "Timing met"}
            />
            <StatCard
              icon={<Activity size={18} />}
              label="Violating paths"
              value={nvpVal != null ? nvpVal : "-"}
              color={nvpVal != null && nvpVal > 0 ? C.error.mid : C.note.mid}
            />
          </div>

          <Card style={{ marginBottom: 14, padding: "12px 18px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.8 }}>
                Design stats
              </div>
              {[
                ["Cells", d.stats?.cells || "-"],
                ["Area", d.stats?.area ? d.stats.area + " um^2" : "-"],
                ["Nets", d.stats?.nets || "-"],
                ["TNS", d.stats?.tns != null ? d.stats.tns.toFixed(3) + " ns" : "-"],
                ["Elapsed", d.stats?.elapsed || "-"],
              ].map(([k, v]) => (
                <div key={k} style={{ fontSize: 13 }}>
                  <span style={{ color: "var(--text-faint)", marginRight: 4 }}>{k}</span>
                  <span style={{ fontFamily: "monospace", fontWeight: 700, color: "var(--text-secondary)" }}>{v}</span>
                </div>
              ))}
            </div>
          </Card>

          <div className="vlsi-grid-2" style={{ marginBottom: 14 }}>
            <Card>
              <SectionTitle>Issues by category (live)</SectionTitle>
              {catData.length > 0 ? (
                <ResponsiveContainer width="100%" height={165}>
                  <BarChart data={catData} barSize={28}>
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                    <Tooltip />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                      {catData.map((_, i) => <Cell key={i} fill={catColors[i % catColors.length]} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div style={{ color: "var(--text-faint)", fontSize: 12, padding: "28px 0", textAlign: "center" }}>
                  No categorized issues found in this run.
                </div>
              )}
            </Card>

            <Card>
              <SectionTitle>QoR trend - WNS ({qorTrendData.length} run{qorTrendData.length !== 1 ? "s" : ""})</SectionTitle>
              {qorTrendData.length >= 2 ? (
                <ResponsiveContainer width="100%" height={165}>
                  <LineChart data={qorTrendData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                    <XAxis dataKey="run" tick={{ fontSize: 9 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip formatter={(v) => [`${parseFloat(v).toFixed(3)} ns`, "WNS"]} />
                    <ReferenceLine y={0} stroke="var(--border-color)" strokeDasharray="4 2" />
                    <Line type="monotone" dataKey="wns" stroke="#378ADD" strokeWidth={2} dot={{ r: 3, fill: "#378ADD" }} />
                  </LineChart>
                </ResponsiveContainer>
              ) : qorTrendData.length === 1 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12, padding: "22px 10px", textAlign: "center", lineHeight: 1.5 }}>
                  <div>
                    Only 1 persisted run has WNS (<strong style={{ fontFamily: "monospace" }}>{qorTrendData[0].run}: {qorTrendData[0].wns.toFixed(3)} ns</strong>).
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 4 }}>
                    Ingest at least 2 runs in this block to render a WNS trend curve.
                  </div>
                </div>
              ) : (
                <div style={{ color: "var(--text-faint)", fontSize: 12, padding: "28px 10px", textAlign: "center" }}>
                  No persisted runs with WNS metrics in this block yet.
                </div>
              )}
            </Card>
          </div>

          <Card style={{ marginBottom: 14 }}>
            <SectionTitle>Clock domain health</SectionTitle>
            {clockDomains.length === 0 ? (
              <div style={{ color: "var(--text-faint)", fontSize: 12, padding: "12px 0" }}>
                No clock domain metrics recorded on this run. Upload a timing report (.rpt) to populate clock domain health.
              </div>
            ) : (
              <div className="vlsi-table-scroll">
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ borderBottom: "2px solid var(--border-subtle)" }}>
                      {["Clock", "Period (ns)", "WNS (ns)", "TNS (ns)", "Violations", "Status"].map((h) => (
                        <th key={h} style={{ textAlign: "left", padding: "5px 10px", fontSize: 10, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase" }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {clockDomains.map((cd) => (
                      <tr key={cd.name} style={{ borderBottom: "1px solid var(--border-row)" }}>
                        <td style={{ padding: "9px 10px", fontFamily: "monospace", fontWeight: 600, color: "var(--text-secondary)", fontSize: 11 }}>{cd.name}</td>
                        <td style={{ padding: "9px 10px", color: "var(--text-muted)" }}>{cd.period != null ? cd.period.toFixed(1) : "-"}</td>
                        <td style={{ padding: "9px 10px", fontWeight: 700, color: cd.wns != null && cd.wns < 0 ? C.error.mid : C.note.mid }}>
                          {cd.wns != null ? cd.wns.toFixed(3) : "-"}
                        </td>
                        <td style={{ padding: "9px 10px", color: cd.tns != null && cd.tns < 0 ? C.error.mid : "var(--text-muted)" }}>
                          {cd.tns != null ? cd.tns.toFixed(3) : "-"}
                        </td>
                        <td style={{ padding: "9px 10px", color: "var(--text-secondary)" }}>{cd.nvp ?? 0}</td>
                        <td style={{ padding: "9px 10px" }}>
                          <Badge sev={cd.nvp > 0 ? "error" : "note"} label={cd.nvp > 0 ? "Violated" : "Clean"} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="vlsi-grid-2">
            {[
              { label: "View log errors", page: "logs", icon: <FileText size={14} />, desc: `${s.errors} errors · ${s.warnings} warnings` },
              { label: "Inspect timing", page: "timing", icon: <Clock size={14} />, desc: `${nvpVal ?? 0} violations · WNS ${wnsVal != null ? wnsVal.toFixed(3) : "-"} ns` },
            ].map((b) => (
              <button
                key={b.page}
                onClick={() => setActive(b.page)}
                style={{
                  background: "var(--bg-card)", border: "1.5px solid var(--border-color)", borderRadius: 10,
                  padding: "12px 16px", cursor: "pointer", textAlign: "left",
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ color: "#378ADD" }}>{b.icon}</div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>{b.label}</div>
                    <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 1 }}>{b.desc}</div>
                  </div>
                </div>
                <ChevronRight size={14} color="var(--text-faint)" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
