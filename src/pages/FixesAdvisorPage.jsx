import { useEffect, useMemo, useState } from "react";
import {
  Zap, Activity, FileText, Clock, AlertTriangle, CheckCircle, AlertCircle, Info, X,
} from "lucide-react";
import {
  C, TOOL_LABEL, Card, SectionTitle, PageHeader, DropZone, RunContextBar,
  PaginationBar, ActionBtn,
} from "../components/ui.jsx";
import { runToUiLog } from "../storage/dataSource.js";

const GENERAL_FIXES = [
  { title: "Run compile_ultra -retime", desc: "Enables retiming during optimization - often resolves 20-30% of setup violations automatically.", icon: <Zap size={14} /> },
  { title: "Check set_max_fanout constraints", desc: "High fanout nets are a common cause of timing failures. Set set_max_fanout 20 in your SDC for critical signals.", icon: <Activity size={14} /> },
  { title: "Verify all .db files are loaded", desc: "Missing library files cause ELAB errors. Check set_link_library and set_target_library include all required .db paths.", icon: <FileText size={14} /> },
  { title: "Use set_false_path for async crossings", desc: "CDC violations can be suppressed with correct set_false_path or set_clock_groups -asynchronous in your SDC.", icon: <Clock size={14} /> },
  { title: "Check for latches in RTL", desc: "GEN-042 latch inference usually means a missing else branch in a combinational always block. Use always_ff.", icon: <AlertTriangle size={14} /> },
  { title: "Review DRC rule deck version", desc: "DRC failures from wrong node rule deck. Confirm your signoff deck matches the foundry PDK version in your flow.", icon: <CheckCircle size={14} /> },
];

export default function FixesAdvisorPage({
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
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [progressText, setProgressText] = useState("");
  const [uploadError, setUploadError] = useState(null);

  const isPreview = !!demoPreview?.logData;
  const data = useMemo(
    () => demoPreview?.logData || runToUiLog(activeRun),
    [demoPreview, activeRun]
  );

  const fixes = useMemo(() => {
    if (!data || !data.entries) return [];
    const grouped = {};
    for (const e of data.entries) {
      if (!e.fix_hint) continue;
      const key = e.group_key || e.code || e.message;
      if (!grouped[key]) grouped[key] = { ...e, count: 0 };
      grouped[key].count += e.occurrences || 1;
    }
    return Object.values(grouped).sort((a, b) => b.count - a.count);
  }, [data]);

  useEffect(() => {
    setPage(1);
  }, [activeRunId, isPreview]);

  const totalPages = Math.max(1, Math.ceil(fixes.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleFixes = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return fixes.slice(start, start + pageSize);
  }, [fixes, safePage, pageSize]);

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
    } catch (err) {
      setUploadError(err && err.message ? err.message : String(err));
    } finally {
      setProgressText("");
    }
  };

  return (
    <div>
      <PageHeader
        title="Fixes Advisor"
        subtitle={
          isPreview
            ? `Demo Lab preview: ${data?.filename || "log"}`
            : data
              ? `${data.display_name || activeRun?.displayId || data.run_id} · source ${data.filename} (${TOOL_LABEL[data.tool] || data.tool}) · ${fixes.length} fixable issue group${fixes.length !== 1 ? "s" : ""}`
              : "Select or upload a run to inspect actionable EDA fix suggestions"
        }
        actions={
          isPreview && onClearDemoPreview ? (
            <ActionBtn onClick={onClearDemoPreview} icon={<X size={12} />}>
              Exit Demo Preview
            </ActionBtn>
          ) : null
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

      {!data && (
        <DropZone
          onFile={handleUpload}
          progressText={progressText}
          accept=".log,.rpt,.txt,.gz"
          label="Drop an EDA log file (.log, .rpt, .txt, .gz) to analyze fix hints"
          hint="Parsed in Web Worker and persisted to IndexedDB"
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
          <Info size={13} /> Viewing Demo Lab scenario fixes. Select a persisted run above to inspect stored runs.
        </div>
      )}

      {fixes.length > 0 ? (
        <>
          <SectionTitle>Your run&apos;s fixable issues ({fixes.length})</SectionTitle>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
            {visibleFixes.map((e, i) => (
              <Card key={`${e.code || "fix"}-${i}`} style={{ padding: "12px 16px", borderLeft: `3px solid ${C.warning.mid}` }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  <Zap size={14} color={C.warning.mid} style={{ marginTop: 2, flexShrink: 0 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
                      {e.code && (
                        <span style={{ fontFamily: "monospace", fontSize: 11, fontWeight: 700, background: "var(--bg-code)", color: "var(--text-secondary)", padding: "1px 6px", borderRadius: 4 }}>
                          {e.code}
                        </span>
                      )}
                      <span style={{ fontSize: 10, background: "#e0e7ff", color: "#3730a3", padding: "1px 7px", borderRadius: 20, fontWeight: 700 }}>
                        x{e.count} occurrence{e.count !== 1 ? "s" : ""}
                      </span>
                      {e.category && <span style={{ fontSize: 9, color: "var(--text-faint)", textTransform: "uppercase" }}>{e.category}</span>}
                    </div>
                    <div style={{ fontSize: 12, color: C.warning.fg, lineHeight: 1.6 }}>{e.fix_hint}</div>
                  </div>
                </div>
              </Card>
            ))}
          </div>
          {fixes.length > pageSize && (
            <Card style={{ padding: 0, overflow: "hidden", marginBottom: 20 }}>
              <PaginationBar
                total={fixes.length}
                page={safePage}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
                unit="fix groups"
              />
            </Card>
          )}
        </>
      ) : data ? (
        <div style={{
          background: C.note.bg, border: `1px solid ${C.note.border}`, borderRadius: 8,
          padding: "10px 14px", fontSize: 12, color: C.note.fg, marginBottom: 18,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <CheckCircle size={14} /> No known error/warning fix patterns matched in this run.
        </div>
      ) : null}

      <SectionTitle>General best practices</SectionTitle>
      <div className="vlsi-grid-2" style={{ gap: 10 }}>
        {GENERAL_FIXES.map((f, i) => (
          <Card key={i} style={{ padding: "12px 16px" }}>
            <div style={{ display: "flex", gap: 10 }}>
              <div style={{ color: "#378ADD", flexShrink: 0, marginTop: 1 }}>{f.icon}</div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 3 }}>{f.title}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.5 }}>{f.desc}</div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
