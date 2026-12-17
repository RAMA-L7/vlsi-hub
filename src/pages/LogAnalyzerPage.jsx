import { useEffect, useMemo, useState } from "react";
import { Search, X, Download, Zap, ChevronRight, AlertCircle, Info } from "lucide-react";
import {
  C, TOOL_LABEL, Badge, Card, CopyBtn, ActionBtn, PageHeader,
  DropZone, RunBanner, RunContextBar, PaginationBar,
} from "../components/ui.jsx";
import { runToUiLog } from "../storage/dataSource.js";

function exportCSV(entries, filename) {
  const hdr = ["Line", "Severity", "Code", "Category", "Message", "Fix Hint"];
  const rows = entries.map((e) => [
    e.line_number,
    e.severity,
    e.code || "",
    e.category || "",
    `"${String(e.message || "").replace(/"/g, '""')}"`,
    `"${String(e.fix_hint || "").replace(/"/g, '""')}"`,
  ]);
  const csv = [hdr, ...rows].map((r) => r.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (filename || "run").replace(/\.\w+(\.gz)?$/i, "") + "-issues.csv";
  a.click();
}

export default function LogAnalyzerPage({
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
  const [search, setSearch] = useState("");
  const [sevFilter, setSevFilter] = useState("all");
  const [catFilter, setCatFilter] = useState("all");
  const [expandedId, setExpandedId] = useState(null);
  const [groupMode, setGroupMode] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [progressText, setProgressText] = useState("");
  const [uploadError, setUploadError] = useState(null);

  const isPreview = !!demoPreview?.logData;
  const data = useMemo(
    () => demoPreview?.logData || runToUiLog(activeRun),
    [demoPreview, activeRun]
  );

  const entries = data?.entries || [];

  const cats = useMemo(
    () => ["all", ...Array.from(new Set(entries.map((e) => e.category).filter(Boolean)))],
    [entries]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (sevFilter !== "all" && e.severity !== sevFilter) return false;
      if (catFilter !== "all" && e.category !== catFilter) return false;
      if (q) {
        const msg = (e.message || "").toLowerCase();
        const code = (e.code || "").toLowerCase();
        if (!msg.includes(q) && !code.includes(q)) return false;
      }
      return true;
    });
  }, [entries, sevFilter, catFilter, search]);

  const grouped = useMemo(() => {
    if (!groupMode) {
      return filtered.map((e) => ({ ...e, count: e.occurrences || 1, isGroup: false }));
    }
    const map = {};
    for (const e of filtered) {
      const key = e.group_key || e.code || e.message;
      if (!map[key]) map[key] = { ...e, count: 0, isGroup: true };
      map[key].count += 1;
    }
    return Object.values(map).sort((a, b) => b.count - a.count);
  }, [filtered, groupMode]);

  useEffect(() => {
    setPage(1);
    setExpandedId(null);
  }, [search, sevFilter, catFilter, groupMode, activeRunId, isPreview]);

  const totalPages = Math.max(1, Math.ceil(grouped.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return grouped.slice(start, start + pageSize);
  }, [grouped, safePage, pageSize]);

  const withHints = useMemo(() => filtered.filter((e) => e.fix_hint).length, [filtered]);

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
      setSearch("");
      setSevFilter("all");
      setCatFilter("all");
      setExpandedId(null);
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
        title="Log Analyzer"
        subtitle={
          isPreview
            ? `Demo Lab preview: ${data?.filename || "log"}`
            : data
              ? `${data.display_name || activeRun?.displayId || data.run_id} · source ${data.filename} · ${TOOL_LABEL[data.tool] || data.tool}${data.stats?.elapsed ? ` · ${data.stats.elapsed}` : ""}`
              : "Upload a log or report file below to parse and persist into Run Store"
        }
        actions={
          <>
            {isPreview && onClearDemoPreview && (
              <ActionBtn onClick={onClearDemoPreview} icon={<X size={12} />}>
                Exit Demo Preview
              </ActionBtn>
            )}
            <button
              onClick={() => setGroupMode((g) => !g)}
              style={{
                padding: "6px 12px", borderRadius: 8,
                border: `1.5px solid ${groupMode ? "#378ADD" : "var(--btn-secondary-border)"}`,
                background: groupMode ? "var(--accent-primary-bg)" : "var(--btn-secondary-bg)",
                color: groupMode ? "var(--accent-primary-fg)" : "var(--btn-secondary-fg)",
                fontSize: 11, fontWeight: 600, cursor: "pointer",
              }}
            >
              {groupMode ? "Grouped" : "Group by code"}
            </button>
            {data && (
              <ActionBtn onClick={() => exportCSV(filtered, data.filename)} icon={<Download size={12} />}>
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
        accept=".log,.rpt,.txt,.gz"
        label="Drop your log file (.log, .rpt, .txt, .gz) here or click to browse"
        hint="Parsed off the main thread in Web Worker and persisted to IndexedDB"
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
          <Info size={13} /> Viewing Demo Lab scenario log. Select a persisted run above or upload a file to persist.
        </div>
      )}

      <RunBanner data={data} />

      {withHints > 0 && (
        <div style={{
          display: "flex", alignItems: "center", gap: 7, marginBottom: 12,
          background: C.warning.bg, border: `1px solid ${C.warning.border}`,
          borderRadius: 8, padding: "7px 13px", fontSize: 12, color: C.warning.fg,
        }}>
          <Zap size={12} /> <strong>{withHints} entries</strong> have fix suggestions - click any row to expand.
        </div>
      )}

      <div style={{ display: "flex", gap: 7, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {[
            { sev: "all", label: `All (${entries.length})` },
            { sev: "error", label: `Errors (${data?.summary.errors ?? 0})` },
            { sev: "warning", label: `Warnings (${data?.summary.warnings ?? 0})` },
            { sev: "info", label: `Info (${data?.summary.infos ?? 0})` },
          ].map((f) => (
            <button
              key={f.sev}
              onClick={() => setSevFilter(f.sev)}
              style={{
                padding: "4px 11px", borderRadius: 20, border: "1.5px solid",
                borderColor: sevFilter === f.sev ? (C[f.sev]?.mid || "#378ADD") : "var(--border-color)",
                background: sevFilter === f.sev ? (C[f.sev]?.bg || "var(--accent-primary-bg)") : "var(--bg-card)",
                color: sevFilter === f.sev ? (C[f.sev]?.fg || "var(--accent-primary-fg)") : "var(--text-muted)",
                fontSize: 11, fontWeight: 600, cursor: "pointer",
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        {cats.length > 1 && (
          <select
            aria-label="Filter by category"
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            style={{
              padding: "4px 10px", borderRadius: 8, border: "1px solid var(--border-color)",
              fontSize: 11, color: "var(--text-secondary)", background: "var(--bg-card)", cursor: "pointer",
            }}
          >
            {cats.map((c) => (
              <option key={c} value={c}>
                {c === "all" ? "All categories" : c.charAt(0).toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
        )}

        <div style={{
          flex: 1, display: "flex", alignItems: "center", gap: 7,
          background: "var(--bg-subtle)", border: "1px solid var(--border-color)",
          borderRadius: 8, padding: "4px 10px", minWidth: 160,
        }}>
          <Search size={12} color="var(--text-faint)" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search messages or codes..."
            style={{
              border: "none", background: "transparent", outline: "none",
              fontSize: 11, flex: 1, color: "var(--text-secondary)",
            }}
          />
          {search && (
            <button onClick={() => setSearch("")} aria-label="Clear search" style={{ border: "none", background: "none", cursor: "pointer", padding: 0 }}>
              <X size={10} color="var(--text-faint)" />
            </button>
          )}
        </div>
      </div>

      <div style={{ fontSize: 11, color: "var(--text-faint)", marginBottom: 8 }}>
        Showing <strong style={{ color: "var(--text-secondary)" }}>{grouped.length.toLocaleString()}</strong>{" "}
        {groupMode ? "groups" : "entries"} of{" "}
        <strong style={{ color: "var(--text-secondary)" }}>{entries.length.toLocaleString()}</strong> total
        {sevFilter !== "all" && ` · ${sevFilter}s`}
        {catFilter !== "all" && ` · ${catFilter}`}
        {search && ` · "${search}"`}
      </div>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ maxHeight: 540, overflowY: "auto" }}>
          {visibleRows.length === 0 && (
            <div style={{ padding: 32, textAlign: "center", color: "var(--text-faint)", fontSize: 13 }}>
              {data ? "No entries match your filters." : "No run loaded. Upload a log file above."}
            </div>
          )}
          {visibleRows.map((e, idx) => {
            const rowKey = `${e.id || "row"}-${(safePage - 1) * pageSize + idx}`;
            const isOpen = expandedId === rowKey;
            return (
              <div
                key={rowKey}
                style={{
                  borderBottom: "1px solid var(--border-subtle)",
                  background: isOpen ? "var(--bg-hover)" : "var(--bg-card)",
                }}
              >
                <div
                  onClick={() => setExpandedId(isOpen ? null : rowKey)}
                  style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 14px", cursor: "pointer" }}
                >
                  <div style={{ marginTop: 1, flexShrink: 0 }}><Badge sev={e.severity} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 2, flexWrap: "wrap" }}>
                      {e.code && (
                        <span style={{
                          fontFamily: "monospace", fontSize: 11, fontWeight: 700,
                          background: "var(--bg-code)", color: "var(--text-secondary)",
                          padding: "1px 6px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 2,
                        }}>
                          {e.code}<CopyBtn text={e.code} />
                        </span>
                      )}
                      {e.count > 1 && (
                        <span style={{
                          fontSize: 10, background: "#e0e7ff", color: "#3730a3",
                          padding: "1px 7px", borderRadius: 20, fontWeight: 700,
                        }}>
                          x{e.count}
                        </span>
                      )}
                      {e.category && (
                        <span style={{ fontSize: 9, color: "var(--text-faint)", textTransform: "uppercase" }}>{e.category}</span>
                      )}
                      {e.fix_hint && (
                        <span style={{
                          fontSize: 9, color: C.warning.fg, background: C.warning.bg,
                          padding: "1px 6px", borderRadius: 10, border: `1px solid ${C.warning.border}`,
                        }}>
                          has fix
                        </span>
                      )}
                      <span style={{ fontSize: 9, color: "var(--text-faint)", marginLeft: "auto" }}>L{e.line_number}</span>
                    </div>
                    <div style={{
                      fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5,
                      overflow: "hidden",
                      textOverflow: isOpen ? "unset" : "ellipsis",
                      whiteSpace: isOpen ? "normal" : "nowrap",
                      wordBreak: isOpen ? "break-word" : "normal",
                    }}>
                      {e.message}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                    <CopyBtn text={e.message} />
                    <ChevronRight
                      size={12}
                      color="var(--text-faint)"
                      style={{ transform: isOpen ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}
                    />
                  </div>
                </div>
                {isOpen && (
                  <div style={{ margin: "0 14px 12px", display: "flex", flexDirection: "column", gap: 7 }}>
                    <div style={{
                      fontFamily: "monospace", fontSize: 11, color: "var(--text-secondary)",
                      background: "var(--bg-subtle)", borderRadius: 6, padding: "8px 12px",
                      wordBreak: "break-all", lineHeight: 1.6, userSelect: "all",
                    }}>
                      {e.message}
                    </div>
                    <div style={{ fontSize: 10, color: "var(--text-faint)" }}>
                      Line <span style={{ fontFamily: "monospace", fontWeight: 600, color: "var(--text-muted)" }}>{e.line_number}</span>
                      <CopyBtn text={`Line ${e.line_number}: ${e.message}`} />
                    </div>
                    {e.fix_hint ? (
                      <div style={{
                        display: "flex", gap: 8, background: C.warning.bg,
                        border: `1px solid ${C.warning.border}`, borderRadius: 8, padding: "10px 14px",
                      }}>
                        <Zap size={13} color={C.warning.mid} style={{ marginTop: 2, flexShrink: 0 }} />
                        <div>
                          <div style={{
                            fontSize: 9, fontWeight: 700, color: C.warning.fg,
                            marginBottom: 3, textTransform: "uppercase", letterSpacing: 0.5,
                          }}>
                            Fix suggestion
                          </div>
                          <div style={{ fontSize: 12, color: C.warning.fg, lineHeight: 1.6 }}>{e.fix_hint}</div>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 11, color: "var(--text-faint)", fontStyle: "italic" }}>
                        No specific fix hint. Check EDA tool documentation for this message.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {grouped.length > pageSize && (
          <PaginationBar
            total={grouped.length}
            page={safePage}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
            unit={groupMode ? "groups" : "issues"}
          />
        )}
      </Card>
    </div>
  );
}
