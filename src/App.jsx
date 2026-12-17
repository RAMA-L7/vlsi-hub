import { useState, useCallback, useEffect, Component, lazy, Suspense } from "react";
import {
  Clock, Cpu, Activity, FileText, Zap, GitCompare, BarChart2,
  ShieldCheck, Database, Radio, FlaskConical, Microscope, BookOpen,
  Sun, Moon, Menu, X, Server,
} from "lucide-react";
import { parseLogText, parseTimingRpt } from "./adapters/compat.js";
import { ConnectionModal } from "./components/ui.jsx";
import {
  getConnectionConfig, setConnectionConfig, subscribeConnection,
  testRemoteConnection, resolveBlockContext, parseAndIngestFiles, deleteRun,
} from "./storage/dataSource.js";

const OverviewPage = lazy(() => import("./pages/OverviewPage.jsx"));
const LogAnalyzerPage = lazy(() => import("./pages/LogAnalyzerPage.jsx"));
const TimingViewerPage = lazy(() => import("./pages/TimingViewerPage.jsx"));
const RunComparisonPage = lazy(() => import("./pages/RunComparisonPage.jsx"));
const QoRTrendPage = lazy(() => import("./pages/QoRTrendPage.jsx"));
const FixesAdvisorPage = lazy(() => import("./pages/FixesAdvisorPage.jsx"));
const SDCToolsPage = lazy(() => import("./pages/SDCToolsPage.jsx"));
const WorkspacePage = lazy(() => import("./WorkspacePage.jsx"));
const ExperimentsPage = lazy(() => import("./ExperimentsPage.jsx"));
const SignoffCockpitPage = lazy(() => import("./SignoffCockpitPage.jsx"));
const LiveRunPage = lazy(() => import("./LiveRunPage.jsx"));
const DemoLabPage = lazy(() => import("./DemoLabPage.jsx"));
const StoryPage = lazy(() => import("./StoryPage.jsx"));
const ConstraintIntelligencePage = lazy(() => import("./ConstraintIntelligencePage.jsx"));

const NAV = [
  { id: "overview",    icon: <Activity size={16} />,     label: "Overview" },
  { id: "story",       icon: <BookOpen size={16} />,     label: "The Story" },
  { id: "demo",        icon: <FlaskConical size={16} />, label: "Real Silicon Lab" },
  { id: "workspace",   icon: <Database size={16} />,     label: "Workspace" },
  { id: "experiments", icon: <FlaskConical size={16} />, label: "Experiments" },
  { id: "signoff",     icon: <ShieldCheck size={16} />,  label: "Signoff" },
  { id: "live",        icon: <Radio size={16} />,        label: "Live Run" },
  { id: "logs",        icon: <FileText size={16} />,     label: "Log Analyzer" },
  { id: "timing",      icon: <Clock size={16} />,        label: "Timing Viewer" },
  { id: "compare",     icon: <GitCompare size={16} />,   label: "Run Comparison" },
  { id: "qor",         icon: <BarChart2 size={16} />,    label: "QoR Trends" },
  { id: "sdc",         icon: <ShieldCheck size={16} />,  label: "SDC Tools" },
  { id: "constraints", icon: <Microscope size={16} />,   label: "Constraint Intelligence" },
  { id: "advisor",     icon: <Zap size={16} />,          label: "Fixes Advisor" },
];

const WHATS_NEW = [
  "v0.11: Signoff Readiness Cockpit + Unified Run Store",
  "v0.10: Persistent Experiments + Physical-Design Intelligence",
  "v0.9: Constraint Intelligence - launch Rta (external tool)",
  "v0.8: Experiments page - grouped design-space analysis",
  "v0.7: Gate-driven workflow automation + audit",
  "v0.6: 20 improvements + Slack histogram in Timing",
];

function getInitialTheme() {
  try {
    return localStorage.getItem("vlsi_hub_theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function Sidebar({ active, setActive, theme, onToggleTheme, connection, onOpenConnection, mobileOpen, onCloseMobile }) {
  const [showChangelog, setShowChangelog] = useState(false);
  const isRemote = connection.mode === "remote";
  return (
    <aside className={`vlsi-sidebar${mobileOpen ? " is-open" : ""}`} aria-label="Main navigation">
      <div style={{ padding: "0 16px 16px", borderBottom: "1px solid var(--border-sidebar)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: "#1e3a5f", display: "flex", alignItems: "center", justifyContent: "center", border: "1px solid #2d5a8e" }}>
            <Cpu size={16} color="#378ADD" />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: "#f1f5f9", fontWeight: 700, fontSize: 14, letterSpacing: -0.2 }}>VLSI Hub</div>
            <button onClick={() => setShowChangelog((s) => !s)} style={{ color: "#64748b", fontSize: 9, background: "none", border: "none", cursor: "pointer", padding: 0 }}>
              open source · v0.11.0
            </button>
          </div>
          {mobileOpen && (
            <button onClick={onCloseMobile} aria-label="Close menu" style={{ border: "none", background: "none", color: "#94a3b8", cursor: "pointer", padding: 4 }}>
              <X size={16} />
            </button>
          )}
        </div>
        {showChangelog && (
          <div style={{ marginTop: 10, background: "#1e293b", borderRadius: 8, padding: "10px 12px" }}>
            <div style={{ fontSize: 9, fontWeight: 700, color: "#64748b", textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>What&apos;s new</div>
            {WHATS_NEW.map((w, i) => (
              <div key={i} style={{ fontSize: 10, color: "#94a3b8", marginBottom: 3, display: "flex", gap: 5 }}><span style={{ color: "#1D9E75" }}>+</span>{w}</div>
            ))}
          </div>
        )}
      </div>

      <div style={{ flex: 1, paddingTop: 10, overflowY: "auto" }}>
        <div style={{ fontSize: 9, fontWeight: 700, color: "#475569", textTransform: "uppercase", letterSpacing: 1.2, padding: "0 16px 6px" }}>Navigation</div>
        {NAV.map((n) => (
          <button
            key={n.id}
            className="vlsi-nav-btn"
            onClick={() => { setActive(n.id); onCloseMobile(); }}
            style={{
              width: "100%", display: "flex", alignItems: "center", gap: 9, padding: "8px 16px",
              border: "none", cursor: "pointer", textAlign: "left",
              background: active === n.id ? "var(--bg-sidebar-active)" : "transparent",
              color: active === n.id ? "#f1f5f9" : "#94a3b8",
              borderLeft: active === n.id ? "2px solid #378ADD" : "2px solid transparent",
              fontSize: 12.5, fontWeight: active === n.id ? 600 : 400, transition: "all 0.12s",
            }}
          >
            {n.icon}{n.label}
            {active === n.id && <div style={{ width: 5, height: 5, borderRadius: "50%", background: "#378ADD", marginLeft: "auto" }} />}
          </button>
        ))}
      </div>

      <div style={{ padding: "8px 10px 6px", display: "flex", flexDirection: "column", gap: 6 }}>
        <button
          onClick={onOpenConnection}
          title="Configure local or remote server connection"
          style={{
            display: "flex", alignItems: "center", gap: 7, padding: "7px 10px", borderRadius: 8,
            border: `1px solid ${isRemote ? "#1D9E75" : "#1e3a5f"}`, background: "var(--bg-sidebar-card)",
            color: "#cbd5e1", fontSize: 11, fontWeight: 600, cursor: "pointer",
          }}
        >
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: isRemote ? "#1D9E75" : "#378ADD", flexShrink: 0 }} />
          <Server size={12} color={isRemote ? "#1D9E75" : "#378ADD"} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {isRemote ? `Remote: ${connection.serverUrl.replace(/^https?:\/\//, "")}` : "Local IndexedDB"}
          </span>
        </button>
        <button
          onClick={onToggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 10px",
            borderRadius: 8, border: "1px solid #1e3a5f", background: "var(--bg-sidebar-card)",
            color: "#cbd5e1", fontSize: 11, fontWeight: 600, cursor: "pointer",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
            {theme === "dark" ? <Sun size={13} color="#EF9F27" /> : <Moon size={13} color="#93c5fd" />}
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </span>
          <span style={{ fontSize: 9, color: "#64748b", textTransform: "uppercase" }}>{theme}</span>
        </button>
      </div>

      <div style={{ margin: "4px 10px 0", background: "var(--bg-sidebar-card)", border: "1px solid var(--border-sidebar-card)", borderRadius: 10, padding: "10px 12px" }}>
        <div style={{ fontSize: 9, fontWeight: 700, color: "#475569", textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Supported tools</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 6px" }}>
          {["Design Compiler", "Genus", "PrimeTime", "ICC2", "Innovus"].map((t) => (
            <div key={t} style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <div style={{ width: 5, height: 5, borderRadius: "50%", background: "#1D9E75", flexShrink: 0 }} />
              <span style={{ fontSize: 9, color: "#64748b" }}>{t}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("[vlsi-hub] render crash:", error, info);
  }
  render() {
    if (this.state.error) {
      const msg = String(this.state.error?.stack || this.state.error?.message || this.state.error);
      return (
        <div style={{ maxWidth: 760, margin: "0 auto", background: "#FCEBEB", border: "1px solid #F09595", borderRadius: 12, padding: "18px 22px" }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#A32D2D", marginBottom: 6 }}>
            This page hit a rendering error - nothing is broken in your data.
          </div>
          <pre style={{ fontSize: 10.5, fontFamily: "monospace", color: "#7f1d1d", background: "#fff", border: "1px solid #F09595", borderRadius: 8, padding: "10px 12px", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 220, overflowY: "auto", margin: 0 }}>{msg}</pre>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button onClick={() => this.setState({ error: null })} style={{ padding: "7px 16px", borderRadius: 8, border: "none", background: "#0f172a", color: "#f8fafc", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>Try again</button>
            <button onClick={() => window.location.reload()} style={{ padding: "7px 16px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#fff", color: "#374151", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>Reload app</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [active, setActive] = useState("overview");
  const [theme, setTheme] = useState(getInitialTheme);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [connection, setConnection] = useState(getConnectionConfig);
  const [connOpen, setConnOpen] = useState(false);
  const [liveScenario, setLiveScenario] = useState(null);
  const [demoPreview, setDemoPreview] = useState(null);
  const [storeCtx, setStoreCtx] = useState({ projects: [], designs: [], blocks: [], project: null, design: null, block: null, runs: [] });
  const [activeRunId, setActiveRunId] = useState(null);
  const [signoffContext, setSignoffContext] = useState(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("vlsi_hub_theme", theme); } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => subscribeConnection(setConnection), []);

  const refreshContext = useCallback(async (opts = {}) => {
    const ctx = await resolveBlockContext({
      projectId: opts.projectId ?? storeCtx.project?.id,
      designId: opts.designId ?? storeCtx.design?.id,
      blockId: opts.blockId ?? storeCtx.block?.id,
    });
    setStoreCtx(ctx);
    setActiveRunId((prev) => {
      if (opts.selectRunId && ctx.runs.some((r) => r.id === opts.selectRunId)) return opts.selectRunId;
      if (!opts.resetRun && prev && ctx.runs.some((r) => r.id === prev)) return prev;
      return ctx.runs.length ? ctx.runs[ctx.runs.length - 1].id : null;
    });
    return ctx;
  }, [storeCtx.project?.id, storeCtx.design?.id, storeCtx.block?.id]);

  useEffect(() => {
    refreshContext({ resetRun: true }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.mode, connection.serverUrl]);

  useEffect(() => {
    const onWorkspaceChanged = (ev) => {
      const detail = (ev && ev.detail) || {};
      setDemoPreview(null);
      refreshContext({
        projectId: detail.projectId !== undefined ? detail.projectId : undefined,
        designId: detail.designId !== undefined ? detail.designId : undefined,
        blockId: detail.blockId !== undefined ? detail.blockId : undefined,
        selectRunId: detail.selectRunId,
        resetRun: detail.resetRun ?? true,
      }).catch(() => {});
    };
    window.addEventListener("vlsi-hub:workspace-changed", onWorkspaceChanged);
    return () => window.removeEventListener("vlsi-hub:workspace-changed", onWorkspaceChanged);
  }, [refreshContext]);

  const handleSelectProject = useCallback((projectId) => {
    setDemoPreview(null);
    refreshContext({ projectId, designId: null, blockId: null, resetRun: true }).catch(() => {});
  }, [refreshContext]);

  const handleSelectBlock = useCallback((blockId) => {
    setDemoPreview(null);
    refreshContext({ projectId: storeCtx.project?.id, designId: storeCtx.design?.id, blockId, resetRun: true }).catch(() => {});
  }, [refreshContext, storeCtx.project?.id, storeCtx.design?.id]);

  const handleUploadFiles = useCallback(async (files, opts = {}) => {
    const res = await parseAndIngestFiles({
      files, projectId: storeCtx.project?.id, designId: storeCtx.design?.id, blockId: storeCtx.block?.id, ...opts,
    });
    const newest = res.runs[res.runs.length - 1];
    setDemoPreview(null);
    await refreshContext({ projectId: res.target.projectId, designId: res.target.designId, blockId: res.target.blockId, selectRunId: newest?.id });
    return res;
  }, [storeCtx.project?.id, storeCtx.design?.id, storeCtx.block?.id, refreshContext]);

  const handleDeleteRun = useCallback(async (runId) => {
    await deleteRun(runId);
    await refreshContext({ resetRun: runId === activeRunId });
  }, [refreshContext, activeRunId]);

  const handleNavigate = useCallback((pageId) => {
    if (pageId === "signoff") setSignoffContext(null);
    setActive(pageId);
    if (["overview", "logs", "timing", "compare", "qor", "advisor"].includes(pageId)) {
      refreshContext().catch(() => {});
    }
  }, [refreshContext]);

  const handleSelectContextAndOpen = useCallback(async (pageId, ctxOpts = {}) => {
    setDemoPreview(null);
    await refreshContext({
      projectId: ctxOpts.projectId,
      designId: ctxOpts.designId,
      blockId: ctxOpts.blockId,
      selectRunId: ctxOpts.selectRunId,
      resetRun: !ctxOpts.selectRunId,
    }).catch(() => {});
    setActive(pageId);
  }, [refreshContext]);

  const activeRun = storeCtx.runs.find((r) => r.id === activeRunId) || storeCtx.runs[storeCtx.runs.length - 1] || null;
  const sharedProps = {
    projects: storeCtx.projects,
    selectedProjectId: storeCtx.project?.id || "",
    onSelectProject: handleSelectProject,
    designName: storeCtx.design?.name || "",
    blocks: storeCtx.blocks,
    selectedBlockId: storeCtx.block?.id || "",
    onSelectBlock: handleSelectBlock,
    runs: storeCtx.runs,
    activeRun,
    activeRunId: activeRun?.id || "",
    onSelectRun: (id) => { setDemoPreview(null); setActiveRunId(id || null); },
    onUploadFiles: handleUploadFiles,
    demoPreview,
    onClearDemoPreview: () => setDemoPreview(null),
  };

  return (
    <div className="vlsi-shell">
      <div className="vlsi-mobile-bar">
        <button onClick={() => setMobileOpen(true)} aria-label="Open navigation menu" style={{ border: "none", background: "none", color: "#f1f5f9", cursor: "pointer", display: "flex", alignItems: "center", gap: 8 }}>
          <Menu size={18} /><span style={{ fontWeight: 700, fontSize: 14 }}>VLSI Hub</span>
        </button>
        <button onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} aria-label="Toggle theme" style={{ border: "none", background: "none", color: "#cbd5e1", cursor: "pointer", padding: 4 }}>
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>

      <div className={`vlsi-sidebar-backdrop${mobileOpen ? " is-open" : ""}`} onClick={() => setMobileOpen(false)} />

      <Sidebar
        active={active}
        setActive={handleNavigate}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        connection={connection}
        onOpenConnection={() => setConnOpen(true)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />

      <main className="vlsi-main">
        <ErrorBoundary key={active}>
          <Suspense fallback={<div style={{ padding: "40px 20px", textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>Loading module...</div>}>
            {active === "overview" && <OverviewPage {...sharedProps} setActive={handleNavigate} />}
            {active === "story" && <StoryPage onOpen={handleNavigate} />}
            {active === "demo" && (
              <DemoLabPage
                onLive={(id) => { setLiveScenario(id); handleNavigate("live"); }}
                onAnalyze={(sc) => { setDemoPreview({ logData: parseLogText(sc.log, sc.filename) }); handleNavigate("logs"); }}
                onTiming={(sc) => { setDemoPreview({ timingData: parseTimingRpt(sc.timingReport, "timing.rpt") }); handleNavigate("timing"); }}
                onOpen={handleNavigate}
                onSelectAndOpen={handleSelectContextAndOpen}
              />
            )}
            {active === "workspace" && (
              <WorkspacePage
                onOpenSignoff={(ctx) => {
                  setSignoffContext(ctx ? { ...ctx, nonce: Date.now() } : null);
                  setActive("signoff");
                }}
              />
            )}
            {active === "experiments" && <ExperimentsPage />}
            {active === "signoff" && <SignoffCockpitPage initialContext={signoffContext} />}
            {active === "live" && <LiveRunPage liveScenarioId={liveScenario} />}
            {active === "logs" && <LogAnalyzerPage {...sharedProps} />}
            {active === "timing" && <TimingViewerPage {...sharedProps} />}
            {active === "compare" && <RunComparisonPage {...sharedProps} onDeleteRun={handleDeleteRun} />}
            {active === "qor" && <QoRTrendPage {...sharedProps} />}
            {active === "sdc" && <SDCToolsPage />}
            {active === "constraints" && <ConstraintIntelligencePage />}
            {active === "advisor" && <FixesAdvisorPage {...sharedProps} />}
          </Suspense>
        </ErrorBoundary>
      </main>

      <ConnectionModal
        key={connOpen ? "conn-open" : "conn-closed"}
        open={connOpen}
        onClose={() => setConnOpen(false)}
        config={connection}
        onSave={(cfg) => setConnectionConfig(cfg)}
        onTest={(cfg) => testRemoteConnection(cfg)}
      />
    </div>
  );
}
