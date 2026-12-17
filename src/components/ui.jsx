import { useState, useCallback, useRef } from "react";
import {
  Upload, AlertTriangle, AlertCircle, Info, CheckCircle,
  Copy, ChevronDown, ChevronUp, TrendingUp, TrendingDown, Minus,
  ChevronLeft, ChevronRight, Database, X, Server,
} from "lucide-react";

// Design tokens
export const C = {
  error:   { fg: "#A32D2D", bg: "#FCEBEB", border: "#F09595", mid: "#E24B4A" },
  warning: { fg: "#633806", bg: "#FAEEDA", border: "#FAC775", mid: "#EF9F27" },
  info:    { fg: "#0C447C", bg: "#E6F1FB", border: "#85B7EB", mid: "#378ADD" },
  note:    { fg: "#27500A", bg: "#EAF3DE", border: "#97C459", mid: "#639922" },
};

export const TOOL_LABEL = {
  design_compiler: "Design Compiler",
  dc: "Design Compiler",
  genus: "Genus",
  primetime: "PrimeTime",
  pt: "PrimeTime",
  icc2: "ICC2",
  innovus: "Innovus",
  tempus: "Tempus",
  yosys: "Yosys",
  openroad: "OpenROAD",
  opensta: "OpenSTA",
  calibre: "Calibre",
  pegasus: "Pegasus",
  voltus: "Voltus",
  redhawk: "RedHawk",
  unknown: "Unknown",
};

export const SEV_ICON = {
  error: <AlertCircle size={13} />,
  warning: <AlertTriangle size={13} />,
  info: <Info size={13} />,
  note: <CheckCircle size={13} />,
};

export const RUN_COLORS = [
  "#378ADD", "#7F77DD", "#E24B4A", "#639922",
  "#EF9F27", "#D85A30", "#1D9E75", "#9333ea",
];

// Shared UI components
export function Badge({ sev, label }) {
  const c = C[sev] || C.info;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4,
      padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 600,
      background: c.bg, color: c.fg, border: `1px solid ${c.border}`, whiteSpace: "nowrap",
    }}>
      {SEV_ICON[sev]}{label || sev}
    </span>
  );
}

export function Card({ children, style = {} }) {
  return (
    <div style={{
      background: "var(--bg-card)",
      borderRadius: 12,
      border: "1px solid var(--border-color)",
      boxShadow: "var(--shadow-card)",
      padding: "18px 22px",
      ...style,
    }}>
      {children}
    </div>
  );
}

export function StatCard({ icon, label, value, sub, color = "#378ADD" }) {
  return (
    <Card style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 18px" }}>
      <div style={{
        width: 42, height: 42, borderRadius: 10, background: color + "1a",
        display: "flex", alignItems: "center", justifyContent: "center", color, flexShrink: 0,
      }}>
        {icon}
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 22, fontWeight: 700, color: "var(--text-primary)", lineHeight: 1.1 }}>{value}</div>
        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>{label}</div>
        {sub && <div style={{ fontSize: 10, color, marginTop: 1, fontWeight: 600 }}>{sub}</div>}
      </div>
    </Card>
  );
}

export function SectionTitle({ children, style = {} }) {
  return (
    <div style={{
      fontSize: 11, fontWeight: 700, color: "var(--text-muted)",
      textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10, ...style,
    }}>
      {children}
    </div>
  );
}

export function CopyBtn({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        try { navigator.clipboard.writeText(text); } catch { /* ignore */ }
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      title="Copy"
      aria-label="Copy to clipboard"
      style={{
        border: "none", background: "none", cursor: "pointer", padding: "2px 4px",
        color: copied ? C.note.mid : "var(--text-faint)", display: "inline-flex", alignItems: "center",
      }}
    >
      {copied ? <CheckCircle size={11} /> : <Copy size={11} />}
    </button>
  );
}

export function ActionBtn({ onClick, children, icon, variant = "secondary", disabled = false }) {
  const isPrimary = variant === "primary";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 14px",
        background: isPrimary ? "var(--btn-primary-bg)" : "var(--btn-secondary-bg)",
        border: isPrimary ? "none" : "1px solid var(--btn-secondary-border)",
        borderRadius: 8, fontSize: 12, fontWeight: 600,
        color: isPrimary ? "var(--btn-primary-fg)" : "var(--btn-secondary-fg)",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
      }}
    >
      {icon}{children}
    </button>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div style={{
      display: "flex", alignItems: "flex-start", justifyContent: "space-between",
      marginBottom: 18, gap: 12, flexWrap: "wrap",
    }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, color: "var(--text-primary)", margin: 0 }}>{title}</h1>
        {subtitle && <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "3px 0 0" }}>{subtitle}</p>}
      </div>
      {actions && <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>{actions}</div>}
    </div>
  );
}

async function readBrowserFile(file) {
  const isGz = /\.gz$/i.test(file.name || "");
  if (isGz) {
    if (typeof file.arrayBuffer === "function") {
      return new Uint8Array(await file.arrayBuffer());
    }
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = (e) => resolve(new Uint8Array(e.target.result));
      r.onerror = () => reject(r.error || new Error("Failed to read file"));
      r.readAsArrayBuffer(file);
    });
  }
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = (e) => resolve(e.target.result);
    r.onerror = () => reject(r.error || new Error("Failed to read file"));
    r.readAsText(file);
  });
}

export function DropZone({
  onFile,
  onFiles,
  multiple = false,
  label = "Drop your EDA file here or click to browse",
  accept = ".log,.rpt,.txt,.csv,.sdc,.errors,.warnings,.gz",
  hint = "Supports DC, Genus, PrimeTime, Tempus, ICC2, Innovus, OpenLane (.log, .rpt, .txt, .csv, .sdc, .errors, .warnings, .gz)",
  progressText = "",
}) {
  const [drag, setDrag] = useState(false);
  const [loading, setLoading] = useState(false);
  const ref = useRef();

  const handleFileList = useCallback(async (fileList) => {
    const list = Array.from(fileList || []).filter(Boolean);
    if (!list.length) return;
    setLoading(true);
    try {
      if (onFiles) {
        const prepared = [];
        for (const f of list) {
          prepared.push({ name: f.name, content: await readBrowserFile(f) });
        }
        await onFiles(prepared);
      } else if (onFile) {
        const f = list[0];
        const content = await readBrowserFile(f);
        await onFile(content, f.name, f);
      }
    } finally {
      setLoading(false);
    }
  }, [onFile, onFiles]);

  return (
    <div
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !loading) ref.current?.click(); }}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); handleFileList(e.dataTransfer.files); }}
      onClick={() => !loading && ref.current?.click()}
      style={{
        border: `2px dashed ${drag ? "#378ADD" : "var(--border-strong)"}`,
        borderRadius: 12, padding: "20px 18px", textAlign: "center",
        cursor: loading ? "wait" : "pointer",
        background: drag ? "var(--accent-primary-bg)" : "var(--bg-subtle)",
        transition: "all 0.2s", marginBottom: 16,
      }}
    >
      {loading ? (
        <div style={{ color: "#378ADD", fontSize: 13, fontWeight: 600 }}>
          {progressText || "Parsing and persisting in worker..."}
        </div>
      ) : (
        <>
          <Upload size={20} color={drag ? "#378ADD" : "var(--text-faint)"} style={{ margin: "0 auto 6px", display: "block" }} />
          <div style={{ fontSize: 13, fontWeight: 600, color: drag ? "#378ADD" : "var(--text-secondary)" }}>{label}</div>
          <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 4 }}>{hint}</div>
        </>
      )}
      <input
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        style={{ display: "none" }}
        onChange={(e) => {
          handleFileList(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}

export function RunBanner({ data }) {
  if (!data) return null;
  const { errors, warnings } = data.summary || { errors: 0, warnings: 0 };
  const clean = errors === 0;
  const c = clean ? C.note : C.error;
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 9, padding: "9px 14px", borderRadius: 8,
      background: c.bg, border: `1px solid ${c.border}`, color: c.fg, fontSize: 12, fontWeight: 500, marginBottom: 16,
    }}>
      {clean ? <CheckCircle size={15} /> : <AlertCircle size={15} />}
      {clean
        ? `Clean run - no errors. ${warnings} warning${warnings !== 1 ? "s" : ""} to review.`
        : `${errors} error${errors !== 1 ? "s" : ""} found · ${warnings} warning${warnings !== 1 ? "s" : ""}. See Fixes Advisor for solutions.`}
    </div>
  );
}

export function HierarchyBadge({ isTop, compact = false }) {
  const style = isTop
    ? { bg: "#E0E7FF", fg: "#3730A3", border: "#A5B4FC", label: compact ? "TOP" : "TOP LEVEL" }
    : { bg: "#CCFBF1", fg: "#0F766E", border: "#5EEAD4", label: compact ? "BLOCK" : "BLOCK LEVEL" };
  return (
    <span style={{
      display: "inline-flex", alignItems: "center",
      padding: compact ? "1px 6px" : "2px 8px", borderRadius: 20,
      fontSize: compact ? 9.5 : 10, fontWeight: 700, letterSpacing: 0.4,
      background: style.bg, color: style.fg, border: `1px solid ${style.border}`,
      whiteSpace: "nowrap",
    }}>
      {style.label}
    </span>
  );
}

export function RunContextBar({
  projects = [],
  selectedProjectId,
  onSelectProject,
  designName = "",
  blocks = [],
  selectedBlockId,
  onSelectBlock,
  runs = [],
  activeRunId,
  onSelectRun,
  extraRight = null,
}) {
  if (!projects.length && !runs.length) return null;
  const activeBlock = blocks.find((b) => b.id === selectedBlockId) || blocks[0] || null;
  return (
    <Card style={{ padding: "10px 14px", marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.6 }}>
          <Database size={13} color="#378ADD" /> Run Store
        </div>
        {projects.length > 0 && onSelectProject && (
          <select
            aria-label="Select project"
            value={selectedProjectId || ""}
            onChange={(e) => onSelectProject(e.target.value)}
            style={{
              padding: "4px 8px", borderRadius: 7, border: "1px solid var(--border-color)",
              background: "var(--bg-input)", color: "var(--text-secondary)", fontSize: 11.5,
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
        {designName && (
          <span style={{
            fontSize: 11, fontWeight: 600, fontFamily: "monospace",
            color: "var(--text-secondary)", background: "var(--bg-subtle)",
            border: "1px solid var(--border-color)", borderRadius: 7, padding: "3px 8px",
          }}>
            {designName}
          </span>
        )}
        {blocks.length > 0 && onSelectBlock && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <select
              aria-label="Select block"
              value={selectedBlockId || ""}
              onChange={(e) => onSelectBlock(e.target.value)}
              style={{
                padding: "4px 8px", borderRadius: 7, border: "1px solid var(--border-color)",
                background: "var(--bg-input)", color: "var(--text-secondary)", fontSize: 11.5,
              }}
            >
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} {b.isTop ? "[TOP LEVEL]" : "[BLOCK LEVEL]"}
                </option>
              ))}
            </select>
            {activeBlock && <HierarchyBadge isTop={!!activeBlock.isTop} />}
          </div>
        )}
        {blocks.length > 1 && onSelectBlock && (
          <div
            role="group"
            aria-label="Quick switch block level vs top level"
            style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}
          >
            {blocks.map((b) => {
              const isSel = b.id === (activeBlock && activeBlock.id);
              const accent = b.isTop
                ? { bg: "#E0E7FF", fg: "#3730A3", border: "#818CF8" }
                : { bg: "#CCFBF1", fg: "#0F766E", border: "#2DD4BF" };
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onSelectBlock(b.id)}
                  style={{
                    display: "inline-flex", alignItems: "center", gap: 5,
                    padding: "3px 9px", borderRadius: 999, fontSize: 11, fontWeight: isSel ? 700 : 500,
                    cursor: "pointer",
                    border: `1.5px solid ${isSel ? accent.border : "var(--border-color)"}`,
                    background: isSel ? accent.bg : "var(--bg-subtle)",
                    color: isSel ? accent.fg : "var(--text-muted)",
                    fontFamily: "monospace",
                  }}
                >
                  <span style={{ fontSize: 9.5, fontWeight: 800 }}>
                    {b.isTop ? "TOP" : "BLOCK"}
                  </span>
                  <span>{b.name}</span>
                </button>
              );
            })}
          </div>
        )}
        {onSelectRun && (
          <select
            aria-label="Select active run"
            value={activeRunId || ""}
            onChange={(e) => onSelectRun(e.target.value)}
            style={{
              padding: "4px 8px", borderRadius: 7, border: "1px solid var(--border-color)",
              background: "var(--bg-input)", color: "var(--text-primary)", fontSize: 11.5, fontFamily: "monospace", minWidth: 180,
            }}
          >
            {runs.length === 0 && <option value="">No persisted runs</option>}
            {[...runs].reverse().map((r) => (
              <option key={r.id} value={r.id}>
                {r.displayId || r.id} - {r.stage || "run"} ({TOOL_LABEL[r.tool] || r.tool || "unknown"})
              </option>
            ))}
          </select>
        )}
        <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
          {runs.length} persisted run{runs.length !== 1 ? "s" : ""}
        </span>
        {extraRight && <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>{extraRight}</div>}
      </div>
    </Card>
  );
}

export function PaginationBar({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  unit = "rows",
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);

  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      gap: 10, flexWrap: "wrap", padding: "9px 14px",
      borderTop: "1px solid var(--border-subtle)", background: "var(--bg-subtle)",
      fontSize: 11, color: "var(--text-muted)",
    }}>
      <div>
        Showing <strong style={{ color: "var(--text-primary)" }}>{start}-{end}</strong> of{" "}
        <strong style={{ color: "var(--text-primary)" }}>{total.toLocaleString()}</strong> {unit}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {onPageSizeChange && (
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            style={{
              padding: "3px 7px", borderRadius: 6, border: "1px solid var(--border-color)",
              background: "var(--bg-card)", color: "var(--text-secondary)", fontSize: 11,
            }}
          >
            {[50, 100, 250, 500].map((sz) => (
              <option key={sz} value={sz}>{sz} / page</option>
            ))}
          </select>
        )}
        <button
          disabled={safePage <= 1}
          onClick={() => onPageChange(1)}
          style={pageBtnStyle(safePage <= 1)}
        >
          First
        </button>
        <button
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Previous page"
          style={pageBtnStyle(safePage <= 1)}
        >
          <ChevronLeft size={12} />
        </button>
        <span style={{ fontFamily: "monospace", fontSize: 11, padding: "0 4px", color: "var(--text-secondary)" }}>
          {safePage} / {totalPages}
        </span>
        <button
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Next page"
          style={pageBtnStyle(safePage >= totalPages)}
        >
          <ChevronRight size={12} />
        </button>
        <button
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(totalPages)}
          style={pageBtnStyle(safePage >= totalPages)}
        >
          Last
        </button>
      </div>
    </div>
  );
}

function pageBtnStyle(disabled) {
  return {
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    padding: "3px 8px", borderRadius: 6, border: "1px solid var(--border-color)",
    background: "var(--bg-card)", color: disabled ? "var(--text-faint)" : "var(--text-secondary)",
    fontSize: 11, fontWeight: 600, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1,
  };
}

export function DeltaBadge({ delta, invert = false }) {
  if (delta === 0) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 12, fontWeight: 700, color: "var(--text-muted)" }}>
        <Minus size={12} />0
      </span>
    );
  }
  const worse = invert ? delta < 0 : delta > 0;
  const color = worse ? C.error.mid : C.note.mid;
  const Icon = worse ? TrendingUp : TrendingDown;
  const sign = delta > 0 ? "+" : "";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 12, fontWeight: 700, color }}>
      <Icon size={12} />{sign}{delta}
    </span>
  );
}

export function DeltaFloat({ delta, invert = false, unit = "" }) {
  if (delta === 0 || isNaN(delta)) {
    return <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-muted)" }}>-</span>;
  }
  const worse = invert ? delta > 0 : delta < 0;
  const color = worse ? C.error.mid : C.note.mid;
  const sign = delta > 0 ? "+" : "";
  return <span style={{ fontSize: 12, fontWeight: 700, color }}>{sign}{delta.toFixed(3)}{unit}</span>;
}

// SDC Tools UI helpers
export function ST({ children, style = {} }) {
  return (
    <div style={{
      fontSize: 11, fontWeight: 700, color: "var(--text-muted)",
      textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8, ...style,
    }}>
      {children}
    </div>
  );
}

export function SDCSev({ sev, label }) {
  const c = C[sev] || C.info;
  const Icon = sev === "error" ? AlertCircle : sev === "warning" ? AlertTriangle : sev === "note" ? CheckCircle : Info;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 20,
      fontSize: 11, fontWeight: 600, background: c.bg, color: c.fg, border: `1px solid ${c.border}`, whiteSpace: "nowrap",
    }}>
      <Icon size={11} />{label}
    </span>
  );
}

export function Inp({ value, onChange, placeholder, type = "text", style = {} }) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      type={type}
      style={{
        width: "100%", padding: "6px 10px", border: "1px solid var(--border-color)", borderRadius: 8,
        fontSize: 12, color: "var(--text-secondary)", outline: "none", fontFamily: "monospace",
        background: "var(--bg-input)", boxSizing: "border-box", ...style,
      }}
    />
  );
}

export function Chk({ checked, onChange, label }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", cursor: "pointer", userSelect: "none" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ cursor: "pointer" }} />
      {label}
    </label>
  );
}

export function Sel({ value, onChange, children, style = {} }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{
        width: "100%", padding: "6px 10px", border: "1px solid var(--border-color)", borderRadius: 8,
        fontSize: 12, color: "var(--text-secondary)", background: "var(--bg-input)", boxSizing: "border-box", ...style,
      }}
    >
      {children}
    </select>
  );
}

export function FField({ label, hint, children }) {
  return (
    <div style={{ marginBottom: 10 }}>
      {label && <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 4 }}>{label}</div>}
      {children}
      {hint && <div style={{ fontSize: 10, color: "var(--text-faint)", marginTop: 3 }}>{hint}</div>}
    </div>
  );
}

export function ColSec({ label, badge, open, onToggle, children }) {
  return (
    <Card style={{ marginBottom: 10, padding: "12px 16px" }}>
      <button
        onClick={onToggle}
        style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          width: "100%", background: "none", border: "none", cursor: "pointer", padding: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <ST style={{ margin: 0 }}>{label}</ST>
          {badge > 0 && (
            <span style={{
              fontSize: 10, background: C.info.bg, color: C.info.fg,
              padding: "1px 7px", borderRadius: 20, fontWeight: 700,
            }}>
              {badge}
            </span>
          )}
        </div>
        {open ? <ChevronUp size={14} color="var(--text-faint)" /> : <ChevronDown size={14} color="var(--text-faint)" />}
      </button>
      {open && <div style={{ marginTop: 12 }}>{children}</div>}
    </Card>
  );
}

export function InfoBox({ sev = "info", children }) {
  const c = C[sev] || C.info;
  const Icon = sev === "warning" ? AlertTriangle : sev === "error" ? AlertCircle : Info;
  return (
    <div style={{
      background: c.bg, border: `1px solid ${c.border}`, borderRadius: 6,
      padding: "6px 10px", marginBottom: 8, fontSize: 11, color: c.fg,
      display: "flex", alignItems: "flex-start", gap: 6,
    }}>
      <Icon size={12} style={{ marginTop: 1, flexShrink: 0 }} />
      <div>{children}</div>
    </div>
  );
}

export function sdcDownload(content, filename) {
  const uri = "data:text/plain;charset=utf-8," + encodeURIComponent(content);
  const a = document.createElement("a");
  a.setAttribute("href", uri);
  a.setAttribute("download", filename);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function ConnectionModal({ open, onClose, config, onSave, onTest }) {
  const [draft, setDraft] = useState(config);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTest(draft);
      const userLabel = res?.auth?.user?.name ? ` as ${res.auth.user.name} (${res.auth.user.role})` : "";
      setTestResult({ ok: true, msg: `Connected to server${userLabel}` });
    } catch (err) {
      setTestResult({ ok: false, msg: err && err.message ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Data Source Connection"
      style={{
        position: "fixed", inset: 0, background: "rgba(15, 23, 42, 0.55)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, padding: 16,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 440, background: "var(--bg-card)",
          borderRadius: 14, border: "1px solid var(--border-color)",
          boxShadow: "var(--shadow-modal)", padding: "20px 22px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 700, color: "var(--text-primary)" }}>
            <Server size={16} color="#378ADD" /> Run Store Connection
          </div>
          <button onClick={onClose} aria-label="Close" style={{ border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)" }}>
            <X size={16} />
          </button>
        </div>

        <FField label="Storage Mode">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {[
              { id: "local", label: "Local IndexedDB" },
              { id: "remote", label: "Remote Team Server" },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => setDraft((d) => ({ ...d, mode: m.id }))}
                style={{
                  padding: "8px 10px", borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: "pointer",
                  border: `1.5px solid ${draft.mode === m.id ? "#378ADD" : "var(--border-color)"}`,
                  background: draft.mode === m.id ? "var(--accent-primary-bg)" : "var(--bg-subtle)",
                  color: draft.mode === m.id ? "var(--accent-primary-fg)" : "var(--text-secondary)",
                }}
              >
                {m.label}
              </button>
            ))}
          </div>
        </FField>

        {draft.mode === "remote" && (
          <>
            <FField label="Server URL" hint="e.g. http://localhost:8787">
              <Inp
                value={draft.serverUrl}
                onChange={(v) => setDraft((d) => ({ ...d, serverUrl: v }))}
                placeholder="http://localhost:8787"
              />
            </FField>
            <FField label="API Token" hint="Optional Bearer token when auth is enabled">
              <Inp
                type="password"
                value={draft.token}
                onChange={(v) => setDraft((d) => ({ ...d, token: v }))}
                placeholder="Bearer token"
              />
            </FField>
          </>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <FField label="Actor Name">
            <Inp
              value={draft.actorName}
              onChange={(v) => setDraft((d) => ({ ...d, actorName: v }))}
              placeholder="local-user"
            />
          </FField>
          <FField label="Actor Role">
            <Sel value={draft.actorRole} onChange={(v) => setDraft((d) => ({ ...d, actorRole: v }))}>
              <option value="viewer">viewer</option>
              <option value="engineer">engineer</option>
              <option value="lead">lead</option>
              <option value="admin">admin</option>
            </Sel>
          </FField>
        </div>

        {testResult && (
          <div style={{
            padding: "8px 10px", borderRadius: 8, marginBottom: 12, fontSize: 11.5,
            background: testResult.ok ? C.note.bg : C.error.bg,
            color: testResult.ok ? C.note.fg : C.error.fg,
            border: `1px solid ${testResult.ok ? C.note.border : C.error.border}`,
          }}>
            {testResult.msg}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
          {draft.mode === "remote" && (
            <ActionBtn onClick={handleTest} disabled={testing}>
              {testing ? "Testing..." : "Test Connection"}
            </ActionBtn>
          )}
          <ActionBtn onClick={onClose}>Cancel</ActionBtn>
          <ActionBtn variant="primary" onClick={() => { onSave(draft); onClose(); }}>
            Save
          </ActionBtn>
        </div>
      </div>
    </div>
  );
}

