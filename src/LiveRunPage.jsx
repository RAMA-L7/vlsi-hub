// Live Run page (docs/live-ingestion.md §2, §8, §10) - observe an active EDA
// run in real time via the File System Access API (Chromium), multi-file
// Web Worker upload (.log/.rpt/.gz), SSE remote stream, or a deterministic
// demo live stream. Never presents incomplete evidence as a final conclusion:
// missing metrics render as "-" (NOT_AVAILABLE), never as fabricated values.

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  FolderOpen, Play, Pause, Square, CheckCircle, XCircle, RefreshCw,
  Radio, FileText, Search, Activity, WifiOff, AlertTriangle, Info, Circle,
  GitCompare, Upload, Cpu, Wifi,
} from "lucide-react";

import {
  createProject, listProjects, createDesign, listDesignsByProject, listBlocksByDesign,
  getOrCreateTopBlock, loadRun, listRunsByBlock, getBaseline,
  getGateConfig, setGateConfig, nextRunSequence, persistRun, persistArtifact, newId,
} from "./storage/index.js";
import { createRemoteClient } from "./storage/remoteClient.js";
import { CARAVEL_PROJECT_NAME, ensureRealDataSeeded } from "./realData/caravelBootstrap.js";
import { RUN_CLASS, METRIC_CLASS } from "./analysis/comparison/index.js";
import { STRENGTH } from "./analysis/correlation/index.js";
import {
  createLiveSession, createBrowserSource, createFixtureSource,
  getDirectoryPickerSupport, isGzipFilename, emptyRun, mergeRun,
  WATCH_STATUS, EVENT, liveCompare, liveCorrelate,
} from "./ingestion/live/index.js";
import { parseInWorker } from "./workers/parseClient.js";
import VirtualTable from "./components/VirtualTable.jsx";
import GatePanel from "./GatePanel.jsx";
import { evaluateWorkflow } from "./workflow/index.js";
import { SCENARIOS, scenarioById } from "./demo/scenarios.js";
import { buildScenarioStream } from "./demo/streams.js";

const C = {
  error:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  warning: { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  info:    { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note:    { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
};
const STAGE_LABEL = { rtl:"RTL", synthesis:"Synthesis", floorplan:"Floorplan", placement:"Placement", cts:"CTS", routing:"Routing", sta:"STA", signoff:"Signoff" };
const STAGE_ORDER = ["rtl","synthesis","floorplan","placement","cts","routing","sta","signoff"];
const TOOL_LABEL = { design_compiler:"Design Compiler", genus:"Genus", primetime:"PrimeTime", icc2:"ICC2", innovus:"Innovus", openroad:"OpenROAD", opensta:"OpenSTA", yosys:"Yosys", unknown:"Unknown" };

function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  return isNaN(d) ? String(iso) : d.toLocaleTimeString(undefined, { hour:"2-digit", minute:"2-digit", second:"2-digit" });
}
function fmtNum(v, digits = 3) {
  return v === undefined || v === null || isNaN(v) ? "-" : Number(v).toFixed(digits);
}

function readRemoteConnection() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem("vlsi_hub_connection");
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed);
      const baseUrl = parsed.baseUrl || parsed.url || parsed.serverUrl || "";
      if (!baseUrl || typeof baseUrl !== "string") return null;
      return { baseUrl: baseUrl.trim(), token: parsed.token || parsed.apiToken || null };
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return { baseUrl: trimmed, token: null };
    }
    return null;
  } catch {
    return null;
  }
}

const WATCH_BADGE = {
  [WATCH_STATUS.ACTIVE]:          { label:"WATCHING",        c:C.info },
  [WATCH_STATUS.PAUSED]:          { label:"PAUSED",          c:C.warning },
  [WATCH_STATUS.STOPPED]:         { label:"STOPPED",         c:{ mid:"#9ca3af" } },
  [WATCH_STATUS.PERMISSION_LOST]: { label:"PERMISSION LOST", c:C.error },
  [WATCH_STATUS.SOURCE_LOST]:     { label:"SOURCE LOST",     c:C.error },
  [WATCH_STATUS.ERROR]:           { label:"ERROR",           c:C.error },
  [WATCH_STATUS.IDLE]:            { label:"IDLE",            c:{ mid:"#9ca3af" } },
};
const RUN_BADGE = {
  discovered: { label:"DISCOVERED", c:C.info },
  running:    { label:"RUNNING",    c:C.info },
  completed:  { label:"COMPLETED",  c:C.note },
  failed:     { label:"FAILED",     c:C.error },
  aborted:    { label:"ABORTED",    c:{ mid:"#9ca3af" } },
};
const EVENT_ICON = {
  [EVENT.ARTIFACT_DISCOVERED]: <FileText size={11}/>,
  [EVENT.ARTIFACT_APPENDED]:   <FileText size={11}/>,
  [EVENT.ARTIFACT_REWRITTEN]:  <RefreshCw size={11}/>,
  [EVENT.ARTIFACT_DELETED]:    <XCircle size={11}/>,
  [EVENT.ARTIFACT_UNREADABLE]: <AlertTriangle size={11}/>,
  [EVENT.ARTIFACT_UNSUPPORTED]:<AlertTriangle size={11}/>,
  [EVENT.NEW_ISSUE]:           <AlertTriangle size={11}/>,
  [EVENT.NEW_PATH]:            <Activity size={11}/>,
  [EVENT.METRIC_CHANGED]:      <Activity size={11}/>,
  [EVENT.STATUS]:              <Radio size={11}/>,
  [EVENT.ERROR]:               <XCircle size={11}/>,
};
const CHANGE_KIND_LABEL = { new:"NEW", append:"APPENDED", rewrite:"REWRITTEN", unchanged:"UNCHANGED", deleted:"DELETED", error:"ERROR" };
const CHANGE_KIND_COLOR = { new:C.info, append:C.note, rewrite:C.warning, unchanged:{ fg:"#9ca3af", bg:"#eef0f4" }, deleted:{ fg:"#9ca3af", bg:"#eef0f4" }, error:C.error };

export default function LiveRunPage({ liveScenarioId }) {
  const [projects, setProjects] = useState([]);
  const [designs, setDesigns] = useState({});
  const [blocks, setBlocks] = useState({});
  const [selProject, setSelProject] = useState(null);
  const [selDesign, setSelDesign] = useState(null);
  const [selBlock, setSelBlock] = useState(null);
  const [stage, setStage] = useState("placement");
  const [tool, setTool] = useState("innovus");
  const [booting, setBooting] = useState(true);

  const sessionRef = useRef(null);
  const watchRef = useRef(null);
  const demoRef = useRef(null);
  const changesRef = useRef({});
  const scenarioRef = useRef(null);
  const fileInputRef = useRef(null);
  const sseCloseRef = useRef(null);

  const [scenarioId, setScenarioId] = useState(liveScenarioId || (SCENARIOS[0] && SCENARIOS[0].id) || null);
  const [sessionKey, setSessionKey] = useState(0); // bump to re-arm the UI poll
  const [ui, setUi] = useState(null); // { run, watchStatus, status, events, error, artifacts }
  const [baselineRun, setBaselineRun] = useState(null);
  const [gateConfig, setGateConfigState] = useState(null);
  const [workerUpload, setWorkerUpload] = useState(null);

  const [remoteConn] = useState(() => readRemoteConnection());
  const [sseState, setSseState] = useState({ enabled: false, status: "disconnected", events: [], error: null });

  const dirSupport = useMemo(() => getDirectoryPickerSupport(), []);
  const capability = dirSupport.supported;

  const syncUi = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const w = watchRef.current;
    if (w && Array.isArray(w.state.changes)) {
      for (const ch of w.state.changes) changesRef.current[ch.key] = ch.kind;
    }
    const err = s.lastError ? (s.lastError.message || String(s.lastError)) : null;
    setUi({
      run: s.run,
      watchStatus: s.watchStatus,
      status: s.status,
      events: [...s.events],
      error: err,
      artifacts: s.artifacts,
    });
  }, []);

  // Boot: load projects (preferring real Caravel Sky130 if seeded).
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        await ensureRealDataSeeded().catch(() => {});
        const projs = await listProjects();
        if (!live) return;
        setProjects(projs);
        const preferred = projs.find((p) => p.name === CARAVEL_PROJECT_NAME) || projs[0];
        if (preferred) {
          setSelProject(preferred.id);
          const ds = await listDesignsByProject(preferred.id);
          setDesigns((s) => ({ ...s, [preferred.id]: ds }));
          if (ds.length) {
            setSelDesign(ds[0].id);
            const rawBs = await listBlocksByDesign(ds[0].id);
            const bs = [...rawBs].sort((a, b) => {
              if (!!a.isTop !== !!b.isTop) return a.isTop ? 1 : -1;
              return String(a.name || "").localeCompare(String(b.name || ""));
            });
            setBlocks((s) => ({ ...s, [ds[0].id]: bs }));
            if (bs.length) setSelBlock(bs[0].id);
          }
        }
      } catch (e) {
        // Surface below via booting flag; the setup panel still renders.
      } finally {
        if (live) setBooting(false);
      }
    })();
    return () => { live = false; };
  }, []);

  const ensureHierarchy = useCallback(async () => {
    let projectId = selProject;
    let designId = selDesign;
    let blockId = selBlock;
    if (!projectId) {
      let projs = await listProjects();
      if (!projs.length) {
        const created = await createProject({ name: "Workspace", description: "Local VLSI Hub project" });
        projs = [created];
        setProjects(projs);
      }
      projectId = (projs.find((p) => p.name === CARAVEL_PROJECT_NAME) || projs[0]).id;
      setSelProject(projectId);
    }
    let ds = designs[projectId];
    if (!ds || !ds.length) {
      ds = await listDesignsByProject(projectId);
      setDesigns((s) => ({ ...s, [projectId]: ds }));
    }
    if (!ds || !ds.length) {
      const nd = await createDesign({ projectId, name: "top_design" });
      ds = [nd];
      setDesigns((s) => ({ ...s, [projectId]: ds }));
      designId = nd.id;
    }
    if (!designId) designId = ds[0].id;
    let bs = blocks[designId];
    if (!bs || !bs.length) {
      bs = await listBlocksByDesign(designId);
      setBlocks((s) => ({ ...s, [designId]: bs }));
    }
    if (!bs || !bs.length) {
      const nb = await getOrCreateTopBlock(designId, "TOP");
      bs = [nb];
      setBlocks((s) => ({ ...s, [designId]: bs }));
      blockId = nb.id;
    }
    if (!blockId) blockId = bs[0].id;
    setSelDesign(designId);
    setSelBlock(blockId);
    return { projectId, designId, blockId };
  }, [selProject, selDesign, selBlock, designs, blocks]);

  // Find the latest RUNNING run for the selected block+stage to support
  // Reconnect (refresh survival via opts.initialRun).
  const findRunningRun = useCallback(async () => {
    if (!selBlock) return null;
    const runs = await listRunsByBlock(selBlock);
    const running = runs.filter((r) => r.status === "running" && r.stage === stage);
    if (!running.length) return null;
    const ordered = [...running].sort((a, b) => (b.startedAt || b.createdAt || "").localeCompare(a.startedAt || a.createdAt || ""));
    return loadRun(ordered[0].id);
  }, [selBlock, stage]);

  const loadBaseline = useCallback(async (blockId, s) => {
    try {
      const bl = await getBaseline(blockId, s);
      if (!bl) { setBaselineRun(null); return; }
      const run = await loadRun(bl.runId);
      setBaselineRun(run);
    } catch (e) {
      setBaselineRun(null);
    }
  }, []);

  const loadGateConfig = useCallback(async (blockId, s) => {
    try {
      setGateConfigState(await getGateConfig(blockId, s));
    } catch (e) {
      setGateConfigState(null);
    }
  }, []);

  const handleSaveGateConfig = async ({ targets, baselineRules }) => {
    if (!selBlock) return;
    await setGateConfig({ blockId: selBlock, stage, targets, baselineRules });
    setGateConfigState(await getGateConfig(selBlock, stage));
  };

  function stopDemoTimer() {
    if (demoRef.current) { clearInterval(demoRef.current); demoRef.current = null; }
  }

  const startLive = useCallback(async (source, demo = false, scenario = null) => {
    stopDemoTimer();
    const current = sessionRef.current;
    if (current) {
      try { current.stopWatching(); } catch (e) { /* ignore */ }
    }
    try {
      const { projectId, designId, blockId } = await ensureHierarchy();
      const running = await findRunningRun();
      const session = createLiveSession({
        projectId, designId, blockId, stage, tool,
        source,
        opts: { initialRun: running || undefined },
      });
      sessionRef.current = session;
      watchRef.current = session.start();
      scenarioRef.current = scenario;
      loadBaseline(blockId, stage);
      loadGateConfig(blockId, stage);
      setSessionKey((k) => k + 1);
      syncUi();
      if (demo) {
        demoRef.current = setInterval(() => {
          const w = watchRef.current;
          if (!w || !w.source) return;
          if (w.source.atEnd()) {
            stopDemoTimer();
            const sc = scenarioRef.current;
            if (sc && sc.expected && sc.expected.status && !["running", "discovered"].includes(sc.expected.status)) {
              // Realtime story arc: the final log line lands, then the run
              // transitions to its honest terminal state and gates evaluate.
              setTimeout(() => {
                const s = sessionRef.current;
                if (!s) return;
                const st = sc.expected.status;
                if (st === "completed") s.markComplete();
                else if (st === "failed") s.markFailed();
                else if (st === "aborted") s.markCancelled();
                syncUi();
              }, 1400);
            }
          } else {
            w.source.advance();
          }
        }, 1600);
      }
    } catch (e) {
      setUi({ run: null, watchStatus: WATCH_STATUS.ERROR, status: null, events: [], error: e && e.message ? e.message : String(e), artifacts: [] });
      setSessionKey((k) => k + 1);
    }
  }, [stage, tool, ensureHierarchy, findRunningRun, loadBaseline, loadGateConfig, syncUi]);

  const startScenario = useCallback((id) => {
    const sc = scenarioById(id);
    if (!sc) return;
    setScenarioId(id);
    startLive(createFixtureSource(buildScenarioStream(sc)), true, sc);
  }, [startLive]);

  // Demo Lab hand-off: auto-start the requested scenario stream on mount.
  const lastAutoRef = useRef(null);
  useEffect(() => {
    if (liveScenarioId && liveScenarioId !== lastAutoRef.current) {
      lastAutoRef.current = liveScenarioId;
      startScenario(liveScenarioId);
    }
  }, [liveScenarioId, startScenario]);

  // Poll the session for UI state while a live session exists.
  useEffect(() => {
    if (!sessionRef.current) return undefined;
    syncUi();
    const t = setInterval(syncUi, 900);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, syncUi]);

  // SSE Remote Server Stream cleanup on unmount.
  useEffect(() => () => {
    stopDemoTimer();
    if (sseCloseRef.current) {
      try { sseCloseRef.current(); } catch { /* ignore */ }
      sseCloseRef.current = null;
    }
  }, []);

  const pickDirectory = async () => {
    const handle = await window.showDirectoryPicker({ mode: "read" });
    const source = createBrowserSource(handle, { recursive: true, maxDepth: 3 });
    await startLive(source);
  };

  // Multi-file .log / .rpt / .gz Web Worker upload fallback
  const handleWorkerFiles = async (fileList) => {
    const picked = Array.from(fileList || []);
    if (!picked.length) return;

    stopDemoTimer();
    if (sessionRef.current) {
      try { sessionRef.current.stopWatching(); } catch { /* ignore */ }
      sessionRef.current = null;
    }

    const gzCount = picked.filter((f) => isGzipFilename(f.name)).length;
    setWorkerUpload({
      active: true,
      done: false,
      overallProgress: 0,
      file: picked[0].name,
      fileIndex: 0,
      totalFiles: picked.length,
      phase: gzCount > 0 ? "decompressing" : "parsing",
      gzCount,
      usedWorker: null,
      error: null,
    });

    try {
      const { projectId, designId, blockId } = await ensureHierarchy();
      const fileInputs = await Promise.all(
        picked.map(async (f) => ({
          name: f.webkitRelativePath || f.name,
          content: await f.arrayBuffer(),
        }))
      );

      const { results, tool: detectedTool, usedWorker } = await parseInWorker({
        files: fileInputs,
        toolHint: tool !== "unknown" ? tool : null,
        onProgress: (p) => {
          setWorkerUpload((prev) => (prev ? { ...prev, ...p } : prev));
        },
      });

      const resolvedTool = detectedTool || tool || "unknown";
      const { seq, id: runId } = await nextRunSequence(projectId);
      let built = emptyRun({
        id: runId,
        seq,
        projectId,
        designId,
        blockId,
        stage,
        tool: resolvedTool,
        status: "completed",
      });

      const events = [];
      let evtSeq = 0;
      const pushEvt = (kind, detail = {}) => {
        evtSeq += 1;
        events.push({
          id: `evt-${String(evtSeq).padStart(3, "0")}`,
          kind,
          time: new Date().toISOString(),
          t: Date.now(),
          ...detail,
        });
      };

      const scenarioList = [];
      const seenScenarios = new Set();
      let mergedScenarioMetrics = null;

      for (const res of results) {
        if (res.parse) {
          const merged = mergeRun(built, res.parse, {
            source: { sourceType: res.type || "log", sourceArtifactId: null },
          });
          for (const i of merged.run.issues) if (!i.id) i.id = newId("iss");
          for (const p of merged.run.paths) if (!p.id) p.id = newId("path");
          for (const c of merged.run.clockDomains) if (!c.id) c.id = newId("clk");
          built = merged.run;

          if (res.parse.scenarioMetrics && typeof res.parse.scenarioMetrics === "object") {
            mergedScenarioMetrics = { ...(mergedScenarioMetrics || {}), ...res.parse.scenarioMetrics };
          }
          const sc = res.parse.scenario || (Array.isArray(res.parse.scenarios) && res.parse.scenarios[0]);
          if (sc && sc.name && !seenScenarios.has(String(sc.name).toUpperCase())) {
            seenScenarios.add(String(sc.name).toUpperCase());
            scenarioList.push(sc);
          }
          for (const mk of merged.changed.metrics) {
            pushEvt(EVENT.METRIC_CHANGED, { name: res.name, metric: mk });
          }
        }
        pushEvt(EVENT.ARTIFACT_DISCOVERED, { name: res.name, type: res.type });
      }

      if (scenarioList.length) built.scenarios = scenarioList;
      if (mergedScenarioMetrics) built.scenarioMetrics = mergedScenarioMetrics;

      const artifactRefs = [];
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const rawBytes = fileInputs[i] ? fileInputs[i].content : (res.text || "");
        const { artifact } = await persistArtifact({
          runId,
          name: res.name,
          type: res.type,
          content: rawBytes,
          meta: { tool: resolvedTool },
        });
        artifactRefs.push({ key: res.name, name: res.name, type: res.type, id: artifact.id, persisted: true });
      }

      built.artifacts = artifactRefs.map((r) => ({ id: r.id, key: r.key, name: r.name, type: r.type }));
      const savedRun = await persistRun(built);
      pushEvt(EVENT.STATUS, { status: "completed" });

      loadBaseline(blockId, stage);
      loadGateConfig(blockId, stage);
      setUi({
        run: savedRun,
        watchStatus: WATCH_STATUS.STOPPED,
        status: savedRun.status,
        events,
        error: null,
        artifacts: artifactRefs,
      });
      setWorkerUpload({
        active: false,
        done: true,
        overallProgress: 1,
        file: null,
        fileIndex: results.length,
        totalFiles: results.length,
        phase: "done",
        gzCount,
        usedWorker,
        error: null,
      });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setWorkerUpload((prev) => (prev ? { ...prev, active: false, error: msg } : { active: false, error: msg }));
    }
  };

  const toggleSse = useCallback(() => {
    if (sseState.enabled) {
      if (sseCloseRef.current) {
        try { sseCloseRef.current(); } catch { /* ignore */ }
        sseCloseRef.current = null;
      }
      setSseState((prev) => ({ ...prev, enabled: false, status: "disconnected" }));
      return;
    }
    if (!remoteConn || !remoteConn.baseUrl) return;
    try {
      const client = createRemoteClient({
        baseUrl: remoteConn.baseUrl,
        token: remoteConn.token || undefined,
      });
      setSseState({ enabled: true, status: "connecting", events: [], error: null });
      const close = client.subscribeEvents(
        async (ev) => {
          const entry = {
            id: `sse-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            time: new Date().toISOString(),
            type: ev.type,
            data: ev.data,
          };
          setSseState((prev) => ({
            ...prev,
            status: "connected",
            events: [entry, ...prev.events].slice(0, 50),
          }));
          if (ev.type === "run.ingested" && ev.data) {
            const runObj = ev.data.run || (ev.data.runId ? await client.getRun(ev.data.runId).catch(() => null) : null);
            if (runObj && !sessionRef.current) {
              setUi((prevUi) => ({
                run: runObj,
                watchStatus: WATCH_STATUS.ACTIVE,
                status: runObj.status || "completed",
                events: prevUi ? prevUi.events : [],
                error: null,
                artifacts: runObj.artifacts || [],
              }));
            }
          }
        },
        {
          onOpen: () => setSseState((prev) => ({ ...prev, status: "connected", error: null })),
          onError: () => setSseState((prev) => ({ ...prev, status: "error", error: "SSE connection error or disconnected" })),
        }
      );
      sseCloseRef.current = close;
    } catch (e) {
      setSseState({
        enabled: false,
        status: "error",
        events: [],
        error: e && e.message ? e.message : String(e),
      });
    }
  }, [sseState.enabled, remoteConn]);

  const act = async (fn) => {
    const s = sessionRef.current;
    if (!s) return;
    try { await fn(s); syncUi(); } catch (e) { /* ignore */ }
  };

  const run = ui && ui.run;
  const qor = (run && run.metrics && run.metrics.qor) || {};
  const physical = (run && run.metrics && run.metrics.physical) || {};
  const timing = (run && run.metrics && run.metrics.timing) || {};
  const liveActive = !!sessionRef.current || !!(ui && ui.run);
  const hasWatcherSession = !!sessionRef.current;
  const terminal = run && ["completed", "failed", "aborted"].includes(run.status);

  const comp = baselineRun && run && baselineRun.id !== run.id ? liveCompare(baselineRun, run) : null;
  const corr = baselineRun && run && baselineRun.id !== run.id ? liveCorrelate(baselineRun, run) : null;

  const missingCount = baselineRun && run
    ? Object.keys(baselineRun.metrics || {}).reduce((n, ns) =>
        n + Object.keys(baselineRun.metrics[ns] || {}).filter((k) => (run.metrics && run.metrics[ns] && run.metrics[ns][k]) === undefined).length, 0)
    : 0;

  const artifactGzCount = useMemo(
    () => (ui && ui.artifacts ? ui.artifacts.filter((a) => isGzipFilename(a.name || a.key)).length : 0),
    [ui]
  );
  const artifactSubdirCount = useMemo(
    () => (ui && ui.artifacts ? ui.artifacts.filter((a) => a.key && String(a.key).includes("/")).length : 0),
    [ui]
  );

  const issueColumns = useMemo(() => [
    {
      key: "severity",
      label: "Severity",
      width: 90,
      render: (i) => (
        <span style={{
          fontWeight: 700, fontSize: 9, textTransform: "uppercase",
          color: C[i.severity]?.fg || "#6b7280",
          background: C[i.severity]?.bg || "#f3f4f6",
          padding: "2px 7px", borderRadius: 8,
        }}>
          {i.severity || "info"}
        </span>
      ),
    },
    {
      key: "code",
      label: "Code",
      width: 110,
      render: (i) => (
        <span style={{ fontFamily: "monospace", fontSize: 10.5, color: "#374151", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {i.code || "-"}
        </span>
      ),
    },
    {
      key: "message",
      label: "Message",
      minWidth: 260,
      render: (i) => (
        <span style={{ fontFamily: "monospace", fontSize: 11, color: "#374151", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={i.message}>
          {i.message}
        </span>
      ),
    },
    {
      key: "occurrences",
      label: "Count",
      width: 65,
      align: "right",
      render: (i) => <span style={{ fontFamily: "monospace", fontSize: 10.5, color: "#6b7280" }}>{i.occurrences ?? 1}</span>,
    },
  ], []);

  const pathColumns = useMemo(() => [
    {
      key: "startpoint",
      label: "Startpoint",
      minWidth: 160,
      render: (p) => <span style={{ fontFamily: "monospace", fontSize: 10.5, color: "#374151", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.startpoint}>{p.startpoint || "-"}</span>,
    },
    {
      key: "endpoint",
      label: "Endpoint",
      minWidth: 160,
      render: (p) => <span style={{ fontFamily: "monospace", fontSize: 10.5, color: "#374151", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.endpoint}>{p.endpoint || "-"}</span>,
    },
    {
      key: "clock",
      label: "Clock",
      width: 110,
      render: (p) => <span style={{ fontFamily: "monospace", fontSize: 10.5, color: "#6b7280" }}>{p.clock || "-"}</span>,
    },
    {
      key: "pathType",
      label: "Type",
      width: 75,
      render: (p) => <span style={{ fontSize: 10, color: "#6b7280", textTransform: "uppercase" }}>{p.pathType || p.path_type || "-"}</span>,
    },
    {
      key: "slack",
      label: "Slack",
      width: 85,
      align: "right",
      render: (p) => (
        <span style={{ fontFamily: "monospace", fontWeight: 700, color: typeof p.slack === "number" && p.slack < 0 ? C.error.mid : C.note.mid }}>
          {fmtNum(p.slack)}
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      width: 90,
      render: (p) => {
        const viol = p.violated || (typeof p.slack === "number" && p.slack < 0);
        return (
          <span style={{ fontSize: 9, fontWeight: 700, padding: "1px 6px", borderRadius: 8, color: viol ? C.error.fg : C.note.fg, background: viol ? C.error.bg : C.note.bg }}>
            {viol ? "VIOLATED" : "MET"}
          </span>
        );
      },
    },
  ], []);

  const artifactColumns = useMemo(() => [
    {
      key: "name",
      label: "Artifact",
      minWidth: 200,
      render: (a) => (
        <span style={{ fontFamily: "monospace", fontSize: 11, color: "#374151", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={a.key || a.name}>
          {a.key || a.name}
        </span>
      ),
    },
    {
      key: "type",
      label: "Type",
      width: 95,
      render: (a) => <span style={{ fontSize: 9.5, color: "#6b7280", background: "#eef0f4", padding: "1px 6px", borderRadius: 8 }}>{a.type}</span>,
    },
    {
      key: "gzip",
      label: "Compression",
      width: 110,
      render: (a) => isGzipFilename(a.name || a.key)
        ? <span style={{ fontSize: 9, fontWeight: 700, color: C.info.fg, background: C.info.bg, padding: "1px 6px", borderRadius: 8 }}>.gz decompressed</span>
        : <span style={{ fontSize: 9.5, color: "#9ca3af" }}>plain</span>,
    },
    {
      key: "persisted",
      label: "State",
      width: 85,
      render: (a) => <span style={{ fontSize: 9.5, color: "#9ca3af" }}>{a.id ? "persisted" : "pending"}</span>,
    },
  ], []);

  return (
    <div>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".log,.rpt,.txt,.sdc,.csv,.errors,.warnings,.def,.gz,.log.gz,.rpt.gz"
        style={{ display: "none" }}
        onChange={(e) => {
          handleWorkerFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:16, flexWrap:"wrap", gap:10 }}>
        <div>
          <h1 style={{ fontSize:20, fontWeight:700, color:"var(--text-primary)", margin:0 }}>Live Run</h1>
          <p style={{ fontSize:12, color:"var(--text-muted)", margin:"3px 0 0" }}>
            Observe an active EDA run and incrementally refresh the persisted Run, comparison and correlation.
          </p>
        </div>
        <div style={{ display:"flex", gap:7, alignItems:"center", flexWrap:"wrap" }}>
          <div style={{ display:"flex", alignItems:"center", gap:6 }}>
            <span style={{ fontSize:11, color:"#6b7280", fontWeight:600 }}>Demo scenario</span>
            <Sel
              value={SCENARIOS.map((s) => ({ id: s.id, label: `${TOOL_LABEL[s.tool] || s.tool} - ${s.title}` }))}
              selected={scenarioId || (SCENARIOS[0] && SCENARIOS[0].id) || ""}
              onChange={(id) => startScenario(id)}
              style={{ width:240, maxWidth:"100%" }}/>
            <button onClick={() => startScenario(scenarioId || (SCENARIOS[0] && SCENARIOS[0].id))}
              style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:8, border:"none",
                background:"var(--btn-primary-bg)", color:"var(--btn-primary-fg)", fontSize:11.5, fontWeight:600, cursor:"pointer", whiteSpace:"nowrap" }}>
              <Play size={12}/> Replay
            </button>
          </div>

          <button onClick={() => fileInputRef.current && fileInputRef.current.click()}
            style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 13px", borderRadius:8,
              border:"1px solid #c7d2fe", background:"#EEF2FF", color:"#3730A3", fontSize:12, fontWeight:600, cursor:"pointer" }}>
            <Upload size={13}/> Upload .log / .rpt / .gz
          </button>

          <button onClick={pickDirectory} disabled={!capability}
            title={capability ? "Watches directory recursively up to depth 3 with transparent .gz decompression" : dirSupport.fallbackHint}
            style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 14px", borderRadius:8,
              border: capability ? "1px solid #e2e8f0" : "1px solid #e5e7eb", background:"#f1f5f9",
              color: capability ? "#374151" : "#9ca3af", fontSize:12, fontWeight:600, cursor: capability ? "pointer" : "not-allowed" }}>
            <FolderOpen size={13}/> Watch directory...
          </button>

          {remoteConn && remoteConn.baseUrl && (
            <button onClick={toggleSse}
              style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 13px", borderRadius:8,
                border: sseState.enabled ? `1px solid ${C.note.border}` : "1px solid #e2e8f0",
                background: sseState.enabled ? C.note.bg : "#fff",
                color: sseState.enabled ? C.note.fg : "#374151",
                fontSize:12, fontWeight:600, cursor:"pointer" }}>
              <Wifi size={13}/>
              {sseState.enabled ? `SSE: ${sseState.status}` : "Connect Remote SSE"}
            </button>
          )}
        </div>
      </div>

      {capability ? (
        <div style={{ background:"#f8fafc", border:"1px solid #e2e8f0", borderRadius:8, padding:"7px 14px", fontSize:11, color:"#475569", marginBottom:14, display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
          <Info size={13} color="#378ADD"/>
          <span>
            Directory watching scans subdirectories recursively (up to depth 3) and decompresses <code>.gz</code> logs/reports transparently.
          </span>
        </div>
      ) : (
        <div style={{ background:C.warning.bg, border:`1px solid ${C.warning.border}`, borderRadius:8, padding:"10px 14px", fontSize:12, color:C.warning.fg, marginBottom:14, display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
          <WifiOff size={14} style={{ flexShrink:0 }}/>
          <div style={{ flex:1, minWidth:240 }}>
            <strong>Directory watching unavailable:</strong> {dirSupport.reason} {dirSupport.fallbackHint}
          </div>
          <button onClick={() => fileInputRef.current && fileInputRef.current.click()}
            style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"6px 12px", borderRadius:8,
              border:`1px solid ${C.warning.border}`, background:"#fff", color:C.warning.fg, fontSize:11.5, fontWeight:700, cursor:"pointer" }}>
            <Upload size={12}/> .log / .rpt / .gz Multi-File Worker Upload
          </button>
        </div>
      )}

      {workerUpload && (
        <div style={{ background:"#fff", border:"1px solid #c7d2fe", borderRadius:10, padding:"10px 14px", marginBottom:14 }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:11.5, color:"#3730A3", fontWeight:700 }}>
            <Cpu size={13}/>
            <span>
              {workerUpload.error
                ? `Worker upload failed: ${workerUpload.error}`
                : workerUpload.active
                  ? `Parsing ${workerUpload.fileIndex + 1}/${workerUpload.totalFiles}: ${workerUpload.file || ""} (${workerUpload.phase || "parsing"})`
                  : `Parsed ${workerUpload.totalFiles} file(s) via ${workerUpload.usedWorker ? "Web Worker" : "chunked fallback"}`}
            </span>
            {workerUpload.gzCount > 0 && (
              <span style={{ fontSize:10, background:C.info.bg, color:C.info.fg, padding:"1px 7px", borderRadius:8 }}>
                {workerUpload.gzCount} .gz {workerUpload.active ? "decompressing" : "decompressed"}
              </span>
            )}
            <span style={{ marginLeft:"auto", fontFamily:"monospace", fontSize:11 }}>
              {Math.round((workerUpload.overallProgress || 0) * 100)}%
            </span>
          </div>
          <div style={{ height:6, borderRadius:99, background:"#eef2ff", overflow:"hidden", marginTop:7 }}>
            <div style={{
              height:"100%",
              width:`${Math.round((workerUpload.overallProgress || 0) * 100)}%`,
              background: workerUpload.error ? C.error.mid : workerUpload.done ? C.note.mid : "#4F46E5",
              transition:"width 120ms linear",
            }}/>
          </div>
        </div>
      )}

      {sseState.enabled && (
        <div style={{ background:"#fff", border:`1px solid ${sseState.status === "error" ? C.error.border : C.info.border}`, borderRadius:10, padding:"10px 14px", marginBottom:14 }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:11.5, fontWeight:700, color:"#374151" }}>
            <Wifi size={13} color={sseState.status === "connected" ? C.note.mid : sseState.status === "error" ? C.error.mid : C.info.mid}/>
            <span>Remote Server Live Stream (SSE) - {remoteConn && remoteConn.baseUrl}</span>
            <span style={{ marginLeft:"auto", fontSize:10, textTransform:"uppercase", color: sseState.status === "connected" ? C.note.fg : sseState.status === "error" ? C.error.fg : C.info.fg }}>
              {sseState.status}
            </span>
          </div>
          {sseState.error && <div style={{ fontSize:11, color:C.error.fg, marginTop:4 }}>{sseState.error}</div>}
          {sseState.events.length > 0 && (
            <div style={{ marginTop:6, maxHeight:110, overflowY:"auto", fontSize:10.5, fontFamily:"monospace", color:"#4b5563" }}>
              {sseState.events.slice(0, 10).map((ev) => (
                <div key={ev.id} style={{ padding:"2px 0", borderBottom:"1px solid #f3f4f6" }}>
                  [{fmtTime(ev.time)}] <strong>{ev.type}</strong> {ev.data ? JSON.stringify(ev.data) : ""}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {booting ? (
        <div style={{ color:"#9ca3af", fontSize:12, padding:"40px 0", textAlign:"center" }}>Loading workspace...</div>
      ) : (
        <div style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"12px 16px", marginBottom:16, display:"flex", alignItems:"center", gap:12, flexWrap:"wrap" }}>
          <div style={{ fontSize:11, color:"#6b7280" }}>
            Project <Sel value={projects.map((p) => ({ id: p.id, label: p.name }))} selected={selProject} onChange={setSelProject} style={{ width:170 }}/>
          </div>
          <div style={{ fontSize:11, color:"#6b7280" }}>
            Design <Sel value={(designs[selProject] || []).map((d) => ({ id: d.id, label: d.name }))} selected={selDesign} onChange={setSelDesign} style={{ width:150 }}/>
          </div>
          <div style={{ fontSize:11, color:"#6b7280" }}>
            Block <Sel value={(blocks[selDesign] || []).map((b) => ({ id: b.id, label: `${b.name} ${b.isTop ? "[TOP]" : "[BLOCK]"}` }))} selected={selBlock} onChange={setSelBlock} style={{ width:210 }}/>
          </div>
          <div style={{ fontSize:11, color:"#6b7280" }}>
            Stage <Sel value={STAGE_ORDER.map((s) => ({ id: s, label: STAGE_LABEL[s] || s }))} selected={stage} onChange={setStage} style={{ width:120 }}/>
          </div>
          <div style={{ fontSize:11, color:"#6b7280" }}>
            Tool <Sel value={Object.keys(TOOL_LABEL).map((t) => ({ id: t, label: TOOL_LABEL[t] }))} selected={tool} onChange={setTool} style={{ width:150 }}/>
          </div>
        </div>
      )}

      {!liveActive && (
        <div style={{ background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:8, padding:"10px 14px", fontSize:12, color:C.info.fg, marginBottom:16, display:"flex", alignItems:"center", gap:8 }}>
          <Radio size={13}/> No live session yet - watch a directory, upload .log/.rpt/.gz files via Web Worker, or start the demo live stream. Observed evidence only: metrics you haven&apos;t seen yet render as &ldquo;-&rdquo;, never as fabricated values.
        </div>
      )}

      {ui && ui.error && (
        <div style={{ background:C.error.bg, border:`1px solid ${C.error.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.error.fg, marginBottom:14, display:"flex", alignItems:"center", gap:8 }}>
          <XCircle size={13}/> {ui.error}
          {(ui.watchStatus === WATCH_STATUS.PERMISSION_LOST || ui.watchStatus === WATCH_STATUS.SOURCE_LOST) && capability && (
            <button onClick={pickDirectory} style={{ marginLeft:"auto", fontSize:11, fontWeight:600, padding:"3px 10px", borderRadius:6, border:`1px solid ${C.error.border}`, background:"#fff", color:C.error.fg, cursor:"pointer" }}>
              <RefreshCw size={11} style={{ verticalAlign:"-2px", marginRight:3 }}/>Reconnect
            </button>
          )}
        </div>
      )}

      {liveActive && !baselineRun && (
        <div style={{ background:C.warning.bg, border:`1px solid ${C.warning.border}`, borderRadius:8, padding:"8px 14px", fontSize:12, color:C.warning.fg, marginBottom:16, display:"flex", alignItems:"center", gap:8 }}>
          <Info size={13}/> No baseline set for <strong>{STAGE_LABEL[stage] || stage}</strong> in this block - set one in Workspace (Run -&gt; <em>Set as baseline</em>) to see live comparison &amp; correlation.
        </div>
      )}

      {liveActive && (
        <>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(5,1fr)", gap:10, marginBottom:16 }}>
            <Stat label="Run" value={run ? run.id : "-"} sub={run ? `seq ${run.seq ?? "-"}` : ""} color="#111"/>
            <Stat label="Watch" value={WATCH_BADGE[ui.watchStatus]?.label || ui.watchStatus} color={(WATCH_BADGE[ui.watchStatus]?.c)?.mid || "#6b7280"} sub={ui.watchStatus === WATCH_STATUS.ACTIVE ? "polling (depth<=3)" : ""}/>
            <Stat label="Status" value={RUN_BADGE[ui.status]?.label || ui.status || "-"} color={(RUN_BADGE[ui.status]?.c)?.mid || "#6b7280"} sub={run ? `${STAGE_LABEL[run.stage] || run.stage} · ${TOOL_LABEL[run.tool] || run.tool}` : ""}/>
            <Stat label="Issues" value={run && run.issues ? run.issues.length : "-"} color="#378ADD" sub={run && run.issues ? `${run.issues.filter((i) => i.severity === "error").length} errors · ${run.issues.filter((i) => i.severity === "warning").length} warnings` : ""}/>
            <Stat label="Artifacts" value={ui.artifacts ? ui.artifacts.length : "-"} color="#7F77DD" sub={artifactGzCount > 0 ? `${artifactGzCount} .gz decompressed` : (ui.artifacts && ui.artifacts.some((a) => !a.id) ? "not persisted yet" : "")}/>
          </div>

          {hasWatcherSession && (
            <div style={{ display:"flex", gap:8, marginBottom:16, flexWrap:"wrap" }}>
              {terminal ? (
                <span style={{ fontSize:11, color:"#6b7280", alignSelf:"center" }}>Run is terminal - watching stopped. {WATCH_BADGE[ui.watchStatus]?.label}.</span>
              ) : (
                <>
                  {ui.watchStatus === WATCH_STATUS.ACTIVE || ui.watchStatus === WATCH_STATUS.STOPPED ? (
                    <button onClick={() => act((s) => s.pause())} style={ctrlBtn("#f1f5f9","#374151")}><Pause size={12}/> Pause</button>
                  ) : ui.watchStatus === WATCH_STATUS.PAUSED ? (
                    <button onClick={() => act((s) => s.resume())} style={ctrlBtn("#0f172a","#f8fafc")}><Play size={12}/> Resume</button>
                  ) : null}
                  <button onClick={() => { stopDemoTimer(); act((s) => s.stopWatching()); }} style={ctrlBtn("#f1f5f9","#374151")}><Square size={12}/> Stop watching</button>
                </>
              )}
              <span style={{ flex:1 }}/>
              {!terminal && (
                <>
                  <button onClick={() => act(async (s) => s.markComplete())} style={ctrlBtn("#EAF3DE","#27500A", "1px solid #97C459")}><CheckCircle size={12}/> Mark complete</button>
                  <button onClick={() => act(async (s) => s.markFailed())} style={ctrlBtn("#FCEBEB","#A32D2D", "1px solid #F09595")}><XCircle size={12}/> Mark failed</button>
                  <button onClick={() => act(async (s) => s.markCancelled())} style={ctrlBtn("#f1f5f9","#6b7280")}><Circle size={12}/> Mark cancelled</button>
                </>
              )}
            </div>
          )}

          {run && (
            <>
              <div style={{ marginBottom:14 }}>
                <GatePanel run={run} baselineRun={baselineRun} config={gateConfig} onSaveConfig={handleSaveGateConfig}/>
              </div>

              <LiveWorkflowHint run={run} baselineRun={baselineRun} config={gateConfig}/>

              <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:10, marginBottom:16 }}>
                <QorCard label="WNS" value={fmtNum(qor.wns)} color={qor.wns < 0 ? C.error.mid : C.note.mid} missing={qor.wns === undefined}/>
                <QorCard label="TNS" value={fmtNum(qor.tns)} color={qor.tns < 0 ? C.warning.mid : C.note.mid} missing={qor.tns === undefined}/>
                <QorCard label="NVP" value={qor.nvp ?? "-"} color={qor.nvp > 0 ? C.error.mid : C.note.mid} missing={qor.nvp === undefined}/>
                <QorCard label="Utilization" value={physical.utilizationPct != null ? `${physical.utilizationPct}%` : "-"} color="#378ADD" missing={physical.utilizationPct == null}/>
              </div>
              {timing.wns !== undefined && (
                <div style={{ fontSize:11, color:"#6b7280", marginBottom:14 }}>
                  timing report observed: WNS <strong style={{ color: timing.wns < 0 ? C.error.mid : C.note.mid, fontFamily:"monospace" }}>{fmtNum(timing.wns)}</strong>
                  {timing.tns !== undefined && <> · TNS <strong style={{ fontFamily:"monospace" }}>{fmtNum(timing.tns)}</strong></>}
                  {timing.nvp !== undefined && <> · NVP <strong style={{ fontFamily:"monospace" }}>{timing.nvp}</strong></>}
                </div>
              )}

              {comp && (
                <Card style={{ marginBottom:14 }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
                    <GitCompare size={13} color="#378ADD"/>
                    <span style={{ fontSize:12, fontWeight:600, color:"#374151" }}>Live vs baseline <span style={{ fontFamily:"monospace" }}>{baselineRun.id}</span></span>
                    <span style={{ marginLeft:"auto", fontSize:10, fontWeight:800, textTransform:"uppercase", letterSpacing:0.5, color: comp.classification === RUN_CLASS.REGRESSED ? C.error.mid : comp.classification === RUN_CLASS.IMPROVED ? C.note.mid : comp.classification === RUN_CLASS.MIXED ? C.warning.mid : "#9ca3af" }}>{comp.classification}</span>
                  </div>
                  <div style={{ display:"flex", flexDirection:"column", gap:3 }}>
                    {comp.metricChanges.map((m) => {
                      if (m.classification === METRIC_CLASS.UNCHANGED) return null;
                      const isNA = m.classification === "NOT_AVAILABLE";
                      return (
                        <div key={m.metric} style={{ display:"flex", alignItems:"center", gap:8, fontSize:11 }}>
                          <span style={{ fontFamily:"monospace", color:"#6b7280", width:160, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{m.metric}</span>
                          {isNA ? (
                            <span style={{ fontFamily:"monospace", color:"#9ca3af" }}>- (not observed yet)</span>
                          ) : (
                            <>
                              <span style={{ fontFamily:"monospace", color:"#374151" }}>{m.baselineValue} -&gt; {m.candidateValue}</span>
                              <span style={{ fontWeight:700, color: m.classification === METRIC_CLASS.REGRESSED ? C.error.mid : m.classification === METRIC_CLASS.IMPROVED ? C.note.mid : "#6b7280" }}>
                                {m.delta >= 0 ? "+" : ""}{m.delta}
                              </span>
                            </>
                          )}
                          <span style={{ marginLeft:"auto", fontSize:9, fontWeight:700, color: isNA ? "#9ca3af" : m.classification === METRIC_CLASS.REGRESSED ? C.error.mid : C.note.mid }}>{isNA ? "NOT_AVAILABLE" : m.classification}</span>
                        </div>
                      );
                    })}
                    {comp.metricChanges.filter((m) => m.classification !== METRIC_CLASS.UNCHANGED && m.classification !== "NOT_AVAILABLE").length === 0 && (
                      <div style={{ fontSize:11, color:"#9ca3af" }}>Only NOT_AVAILABLE deltas so far - observed metrics unchanged.</div>
                    )}
                  </div>
                  <div style={{ fontSize:10, color:"#6b7280", marginTop:6 }}>
                    {comp.issueChanges.new.length} new · {comp.issueChanges.fixed.length} fixed issues{missingCount > 0 ? ` · ${missingCount} baseline metrics not observed yet (shown as -)` : ""}
                  </div>
                </Card>
              )}

              {corr && corr.correlations.length > 0 && (
                <Card style={{ marginBottom:14 }}>
                  <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:8 }}>
                    <Search size={13} color="#7F77DD"/>
                    <span style={{ fontSize:12, fontWeight:600, color:"#374151" }}>Live correlations</span>
                    <span style={{ fontSize:9, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5 }}>evidence-based</span>
                  </div>
                  {corr.correlations.map((c) => (
                    <div key={c.id} style={{ padding:"7px 9px", border:"1px solid #eef0f4", borderRadius:8, background:"#fafaff", marginBottom:6 }}>
                      <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                        <Strength strength={c.strength}/>
                        <span style={{ fontSize:11, fontWeight:700, color:"#374151" }}>{c.label}</span>
                        <span style={{ fontSize:9, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.5 }}>{c.domains.join(" · ")}</span>
                      </div>
                      <div style={{ fontSize:10.5, color:"#6b7280", marginTop:2, lineHeight:1.45 }}>{c.explanation}</div>
                    </div>
                  ))}
                </Card>
              )}

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14, marginBottom:14 }}>
                <Card>
                  <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8, display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                    <span>Artifacts <span style={{ color:"#9ca3af" }}>({ui.artifacts ? ui.artifacts.length : 0})</span></span>
                    {artifactSubdirCount > 0 && (
                      <span style={{ fontSize:9, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
                        {artifactSubdirCount} in subdirs
                      </span>
                    )}
                    {artifactGzCount > 0 && (
                      <span style={{ fontSize:9, color:C.note.fg, background:C.note.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
                        {artifactGzCount} .gz decompressed
                      </span>
                    )}
                  </div>
                  {(!ui.artifacts || ui.artifacts.length === 0) && <div style={{ fontSize:11, color:"#9ca3af" }}>No artifacts discovered yet.</div>}
                  {ui.artifacts && ui.artifacts.length > 50 ? (
                    <VirtualTable
                      rows={ui.artifacts}
                      columns={artifactColumns}
                      rowHeight={34}
                      height={280}
                      getRowKey={(a, idx) => a.key || a.id || idx}
                      ariaLabel="Live run artifacts"
                    />
                  ) : (
                    <div style={{ display:"flex", flexDirection:"column", gap:4, maxHeight:280, overflowY:"auto" }}>
                      {(ui.artifacts || []).map((a) => (
                        <div key={a.key || a.name} style={{ display:"flex", alignItems:"center", gap:7, padding:"5px 9px", borderRadius:6, background:"#f9fafb", border:"1px solid #e5e7eb", fontSize:11 }}>
                          <FileText size={12} color="#378ADD"/>
                          <span style={{ fontFamily:"monospace", color:"#374151", flex:1, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }} title={a.key || a.name}>
                            {a.key || a.name}
                          </span>
                          <span style={{ fontSize:9, color:"#6b7280", background:"#eef0f4", padding:"1px 6px", borderRadius:8 }}>{a.type}</span>
                          {isGzipFilename(a.name || a.key) && (
                            <span style={{ fontSize:9, fontWeight:700, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8 }}>.gz</span>
                          )}
                          {changesRef.current[a.key] && (
                            <span style={{ fontSize:9, fontWeight:800, color:(CHANGE_KIND_COLOR[changesRef.current[a.key]] || { fg:"#6b7280", bg:"#eef0f4" }).fg, background:(CHANGE_KIND_COLOR[changesRef.current[a.key]] || { fg:"#6b7280", bg:"#eef0f4" }).bg, padding:"1px 6px", borderRadius:8 }}>
                              {CHANGE_KIND_LABEL[changesRef.current[a.key]] || changesRef.current[a.key]}
                            </span>
                          )}
                          {a.id
                            ? <span style={{ fontSize:9, color:"#9ca3af" }}>persisted</span>
                            : <span style={{ fontSize:9, color:"#9ca3af" }}>pending</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card>
                  <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8 }}>
                    Observed events <span style={{ color:"#9ca3af" }}>(last {Math.min(ui.events ? ui.events.length : 0, 20)})</span>
                  </div>
                  {(!ui.events || ui.events.length === 0) && <div style={{ fontSize:11, color:"#9ca3af" }}>No events yet - waiting for the first observation cycle.</div>}
                  <div style={{ display:"flex", flexDirection:"column", gap:2, maxHeight:280, overflowY:"auto" }}>
                    {[...(ui.events || [])].slice(-20).reverse().map((e) => (
                      <div key={e.id} style={{ display:"flex", alignItems:"center", gap:7, fontSize:10.5, color:"#374151", padding:"3px 4px", borderBottom:"1px solid #f9fafb" }}>
                        <span style={{ color:"#7F77DD", flexShrink:0 }}>{EVENT_ICON[e.kind] || <Info size={11}/>}</span>
                        <span style={{ fontFamily:"monospace", fontSize:9, color:"#9ca3af", flexShrink:0 }}>{fmtTime(e.time)}</span>
                        <span style={{ flex:1, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                          {e.kind.replace(/_/g, " ")}
                          {e.stableKey && <span style={{ fontFamily:"monospace", color:"#6b7280" }}> {e.stableKey}</span>}
                          {e.name && <span style={{ fontFamily:"monospace", color:"#6b7280" }}> {e.name}</span>}
                          {e.metric && <span style={{ fontFamily:"monospace", color:"#6b7280" }}> {e.metric}</span>}
                          {e.status && <span style={{ color:"#378ADD" }}> -&gt; {e.status}</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>

              {run.issues && run.issues.length > 0 && (
                <Card style={{ marginBottom:14 }}>
                  <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8, display:"flex", alignItems:"center", gap:8 }}>
                    <span>Issues <span style={{ color:"#9ca3af" }}>({run.issues.length})</span></span>
                    {run.issues.length > 50 && (
                      <span style={{ fontSize:9, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
                        virtualized
                      </span>
                    )}
                  </div>
                  {run.issues.length > 50 ? (
                    <VirtualTable
                      rows={run.issues}
                      columns={issueColumns}
                      rowHeight={38}
                      height={340}
                      getRowKey={(item, idx) => item.id || item.stableKey || idx}
                      ariaLabel="Live run issues"
                    />
                  ) : (
                    <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid #f3f4f6", borderRadius:8 }}>
                      {run.issues.map((i, idx) => (
                        <div key={i.id || idx} style={{ display:"flex", alignItems:"flex-start", gap:7, padding:"6px 10px", borderBottom:"1px solid #f9fafb", fontSize:11 }}>
                          <span style={{ fontWeight:700, fontSize:9, color:C[i.severity]?.fg || "#6b7280", background:C[i.severity]?.bg || "#f3f4f6", padding:"1px 6px", borderRadius:8, flexShrink:0, textTransform:"uppercase" }}>{i.severity || "info"}</span>
                          <span style={{ fontFamily:"monospace", color:"#374151", wordBreak:"break-word", flex:1 }}>{i.message}</span>
                          {i.code && <span style={{ fontFamily:"monospace", fontSize:9, color:"#6b7280", background:"#f3f4f6", padding:"1px 5px", borderRadius:4 }}>{i.code}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              )}

              {run.paths && run.paths.length > 0 && (
                <Card style={{ marginBottom:14 }}>
                  <div style={{ fontSize:11, fontWeight:700, color:"#6b7280", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8, display:"flex", alignItems:"center", gap:8 }}>
                    <span>Timing Paths <span style={{ color:"#9ca3af" }}>({run.paths.length})</span></span>
                    {run.paths.length > 50 && (
                      <span style={{ fontSize:9, color:C.info.fg, background:C.info.bg, padding:"1px 6px", borderRadius:8, textTransform:"none" }}>
                        virtualized
                      </span>
                    )}
                  </div>
                  {run.paths.length > 50 ? (
                    <VirtualTable
                      rows={run.paths}
                      columns={pathColumns}
                      rowHeight={36}
                      height={340}
                      getRowKey={(p, idx) => p.id || p.stableKey || idx}
                      ariaLabel="Live run timing paths"
                    />
                  ) : (
                    <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid #f3f4f6", borderRadius:8 }}>
                      <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                        <thead>
                          <tr style={{ background:"#f9fafb", borderBottom:"1px solid #e5e7eb" }}>
                            <th style={{ textAlign:"left", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Startpoint</th>
                            <th style={{ textAlign:"left", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Endpoint</th>
                            <th style={{ textAlign:"left", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Clock</th>
                            <th style={{ textAlign:"left", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Type</th>
                            <th style={{ textAlign:"right", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Slack</th>
                            <th style={{ textAlign:"left", padding:"5px 8px", fontSize:10, color:"#6b7280" }}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {run.paths.map((p, idx) => {
                            const viol = p.violated || (typeof p.slack === "number" && p.slack < 0);
                            return (
                              <tr key={p.id || idx} style={{ borderBottom:"1px solid #f9fafb" }}>
                                <td style={{ padding:"5px 8px", fontFamily:"monospace", color:"#374151" }}>{p.startpoint || "-"}</td>
                                <td style={{ padding:"5px 8px", fontFamily:"monospace", color:"#374151" }}>{p.endpoint || "-"}</td>
                                <td style={{ padding:"5px 8px", fontFamily:"monospace", color:"#6b7280" }}>{p.clock || "-"}</td>
                                <td style={{ padding:"5px 8px", fontSize:10, color:"#6b7280", textTransform:"uppercase" }}>{p.pathType || p.path_type || "-"}</td>
                                <td style={{ padding:"5px 8px", textAlign:"right", fontFamily:"monospace", fontWeight:700, color: typeof p.slack === "number" && p.slack < 0 ? C.error.mid : C.note.mid }}>{fmtNum(p.slack)}</td>
                                <td style={{ padding:"5px 8px" }}>
                                  <span style={{ fontSize:9, fontWeight:700, padding:"1px 6px", borderRadius:8, color: viol ? C.error.fg : C.note.fg, background: viol ? C.error.bg : C.note.bg }}>
                                    {viol ? "VIOLATED" : "MET"}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              )}

              <div style={{ fontSize:10, color:"#9ca3af", marginTop:12 }}>
                Correlations are evidence, not proof of causation. Live data is observed evidence only - a metric never appears until its artifact is actually seen, and correlation fires only on evidence present in both runs.
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// -- small local helpers ------------------------------------------------------

function Sel({ value, selected, onChange, style = {} }) {
  return (
    <select value={selected || ""} onChange={(e) => onChange(e.target.value || null)}
      style={{ marginLeft:4, padding:"4px 8px", border:"1px solid #e5e7eb", borderRadius:6, fontSize:11, color:"#374151", background:"#fafafa", ...style }}>
      {value.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
    </select>
  );
}

function Stat({ label, value, sub, color = "#374151" }) {
  return (
    <div style={{ background:"#fff", borderRadius:10, border:"1px solid #e5e7eb", padding:"11px 14px" }}>
      <div style={{ fontSize:9, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.8 }}>{label}</div>
      <div style={{ fontSize:17, fontWeight:800, color, marginTop:3, fontFamily:"monospace" }}>{value}</div>
      {sub && <div style={{ fontSize:9, color:"#9ca3af", marginTop:2 }}>{sub}</div>}
    </div>
  );
}

function QorCard({ label, value, color, missing }) {
  return (
    <div style={{ background:"#fff", borderRadius:10, border:"1px solid #e5e7eb", padding:"11px 14px" }}>
      <div style={{ fontSize:9, fontWeight:700, color:"#9ca3af", textTransform:"uppercase", letterSpacing:0.8 }}>{label}</div>
      <div style={{ fontSize:20, fontWeight:800, color: missing ? "#cbd5e1" : color, marginTop:3, fontFamily:"monospace" }}>{value}</div>
      {missing && <div style={{ fontSize:9, color:"#9ca3af", marginTop:1 }}>not observed yet - shown as -, not 0</div>}
    </div>
  );
}

// Live baseline-eligibility hint (docs/workflow-automation.md §4, §10). Read-only:
// a live run can never be promoted here; this only surfaces the current
// eligibility the same deterministic workflow engine will finalize on completion.
function LiveWorkflowHint({ run, baselineRun, config }) {
  const wf = useMemo(() => evaluateWorkflow({ run, baselineRun, config, policy: config && config.policy }), [run, baselineRun, config]);
  const terminal = ["completed", "failed", "aborted"].includes(run.status);
  const active = run.status === "running" || run.status === "discovered";
  const color = wf.baselineEligible ? C.note : active ? C.info : C.warning;

  return (
    <div style={{ borderRadius:10, border:`1px solid ${color.border}`, background:`${color.bg}88`, padding:"9px 12px", fontSize:11, color:"#374151", marginBottom:16 }}>
      <span style={{ fontWeight:700, color:color.mid, marginRight:6 }}>Baseline:</span>
      {terminal
        ? (wf.baselineEligible
            ? <span>gate {wf.gateStatus} -&gt; <strong style={{ color:C.note.mid }}>eligible for baseline</strong> (promote from the Workspace run detail).</span>
            : <span>gate {wf.gateStatus} -&gt; <strong style={{ color:C.warning.mid }}>not eligible</strong> - {wf.reasons.join(" ")}</span>)
        : <span><strong style={{ color:C.info.mid }}>live run</strong> - gate verdict and eligibility update as data arrives; promotion is only possible after completion.</span>}
    </div>
  );
}

function Card({ children, style = {} }) {
  return <div style={{ background:"#fff", borderRadius:12, border:"1px solid #e5e7eb", padding:"16px 18px", ...style }}>{children}</div>;
}

function ctrlBtn(bg, color, border = "1px solid #e2e8f0") {
  return { display:"flex", alignItems:"center", gap:6, padding:"7px 12px", borderRadius:8, border, background:bg, color, fontSize:11, fontWeight:600, cursor:"pointer" };
}

function Strength({ strength }) {
  const s = strength === STRENGTH.STRONG ? C.error : strength === STRENGTH.MEDIUM ? C.warning : C.note;
  return (
    <span style={{ fontSize:9, fontWeight:800, letterSpacing:0.4, color:s.fg, background:s.bg, border:`1px solid ${s.border}`, padding:"1px 6px", borderRadius:8 }}>
      {strength}
    </span>
  );
}
