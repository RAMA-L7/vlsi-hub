// Live run session (docs/live-ingestion.md §2, §7–§9) - orchestrates the
// observation pipeline: tracker diff → read → parse → identity-merge → events →
// batched persistence. Runtime state only; the persisted Run stays the source
// of truth. Pure ESM (storage + adapters are the only deps; no browser APIs).

import { createArtifactTracker, CHANGE } from "./artifactTracker.js";
import {
  parseArtifactChange,
  resolveArtifactType,
  capabilityFor,
  CHANGE_KIND,
} from "./incrementalParser.js";
import {
  decodePlainText,
  decompressText,
  isGzipFilename,
  isGzipped,
} from "./decompress.js";
import { mergeRun, emptyRun } from "./liveRun.js";
import { createWatcher } from "./watcher.js";
import { newId } from "../../storage/ids.js";
import { persistRun, updateRunStatus, nextRunSequence } from "../../storage/runs.js";
import { persistArtifact, updateArtifactContent } from "../../storage/artifacts.js";
import { appendAuditEvent, finalizeRunGates } from "../../workflow/index.js";

export const WATCH_STATUS = {
  IDLE: "idle",
  ACTIVE: "active",
  PAUSED: "paused",
  STOPPED: "stopped",
  PERMISSION_LOST: "permission_lost",
  SOURCE_LOST: "source_lost",
  ERROR: "error",
};

export const EVENT = {
  ARTIFACT_DISCOVERED: "artifact_discovered",
  ARTIFACT_APPENDED: "artifact_appended",
  ARTIFACT_REWRITTEN: "artifact_rewritten",
  ARTIFACT_DELETED: "artifact_deleted",
  ARTIFACT_UNREADABLE: "artifact_unreadable",
  ARTIFACT_UNSUPPORTED: "artifact_unsupported",
  NEW_ISSUE: "new_issue",
  NEW_PATH: "new_path",
  METRIC_CHANGED: "metric_changed",
  STATUS: "status",
  ERROR: "error",
};

const TERMINAL = ["completed", "failed", "aborted"];

const textEncoder = new TextEncoder();

function toUint8Array(content) {
  if (content == null) return new Uint8Array(0);
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (ArrayBuffer.isView(content)) {
    return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  }
  return textEncoder.encode(String(content));
}

function bytesEqual(a, b) {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function tailSlice(bytes, maxLen = 256) {
  if (!bytes || bytes.byteLength === 0) return new Uint8Array(0);
  if (bytes.byteLength <= maxLen) return bytes.slice();
  return bytes.slice(bytes.byteLength - maxLen);
}

function combineTail(prevTail, deltaBytes, maxLen = 256) {
  if (!deltaBytes || deltaBytes.byteLength === 0) return prevTail || new Uint8Array(0);
  if (deltaBytes.byteLength >= maxLen) return tailSlice(deltaBytes, maxLen);
  const keepPrev = Math.min(prevTail ? prevTail.byteLength : 0, maxLen - deltaBytes.byteLength);
  const out = new Uint8Array(keepPrev + deltaBytes.byteLength);
  if (keepPrev > 0) {
    out.set(prevTail.subarray(prevTail.byteLength - keepPrev), 0);
  }
  out.set(deltaBytes, keepPrev);
  return out;
}

/**
 * @param {object} input
 *   { projectId, designId, blockId, stage, tool?, toolVersion?, startedAt?,
 *     source, opts? }
 *   opts: { persist=true, runId?, seq?, clock?, intervalMs?, initialRun? }
 */
export function createLiveSession({ projectId, designId, blockId, stage, tool, toolVersion, startedAt, source, opts = {} }) {
  const clock = opts.clock || Date.now;
  const persist = opts.persist !== false;
  const intervalMs = opts.intervalMs ?? 1500;
  const initialRun = opts.initialRun || null;

  const tracker = createArtifactTracker(clock);
  const artifactRefs = new Map(); // key -> { key, name, type, id?, persisted }
  const sourceMetricKeys = new Map(); // artifact key -> metricKeys accepted from it (source traceability)
  const events = [];
  let eventSeq = 0;
  const identity = {
    projectId,
    designId,
    blockId,
    stage: stage || "synthesis",
    tool: tool || "unknown",
    toolVersion,
    startedAt: startedAt || null,
  };
  let run = initialRun
    ? emptyRun({
        ...identity,
        id: initialRun.id,
        seq: initialRun.seq ?? null,
        status: initialRun.status || "running",
        metrics: initialRun.metrics || {},
        metricSources: initialRun.metricSources || {},
        issues: initialRun.issues || [],
        paths: initialRun.paths || [],
        clockDomains: initialRun.clockDomains || [],
        artifacts: initialRun.artifacts || [],
      })
    : emptyRun(identity);
  let runId = opts.runId || (initialRun ? initialRun.id : null);
  let seq = opts.seq ?? (initialRun ? initialRun.seq : null);
  let runStatus = run.status || "discovered";
  let watchStatus = WATCH_STATUS.IDLE;
  let watch = null;
  let persistedOnce = !!initialRun;
  let firstContentObserved = runStatus === "running" || runStatus === "completed";
  let lastError = null;

  function addEvent(kind, atMs, detail = {}) {
    eventSeq += 1;
    const ev = {
      id: `evt-${String(eventSeq).padStart(3, "0")}`,
      kind,
      time: new Date(atMs).toISOString(),
      t: atMs,
      ...detail,
    };
    events.push(ev);
    return ev;
  }

  // Keep the in-memory run's artifact refs current for live correlation /
  // investigation (which read artifacts from the run input).
  function refreshArtifacts() {
    run = {
      ...run,
      artifacts: [...artifactRefs.values()].map((r) => ({ id: r.id || null, key: r.key, name: r.name, type: r.type })),
    };
  }

  async function ensureRunId() {
    if (runId) return;
    if (!persist) throw new Error("session is in-memory (persist=false): cannot assign run id");
    const next = await nextRunSequence(projectId);
    runId = next.id;
    seq = next.seq;
  }

  function transitionStatus(nextStatus, atMs) {
    runStatus = nextStatus;
    run = { ...run, status: nextStatus };
    return addEvent(EVENT.STATUS, atMs, { status: nextStatus });
  }

  async function persistChanges(atMs) {
    if (!persist) return null;
    await ensureRunId();
    refreshArtifacts();
    run = { ...run, id: runId, seq, status: runStatus };
    const record = await persistRun(run);
    persistedOnce = true;
    for (const [key, ref] of artifactRefs) {
      if (ref.persisted) continue;
      const entry = tracker.get(key);
      if (!entry) continue;
      const content = new TextEncoder().encode(entry.text || "");
      let artifact;
      if (ref.id) {
        artifact = (await updateArtifactContent(ref.id, content, { tool: run.tool })).artifact;
      } else {
        artifact = (await persistArtifact({
          runId,
          name: ref.name,
          type: ref.type,
          content,
          meta: { tool: run.tool },
        })).artifact;
      }
      ref.id = artifact.id;
      ref.persisted = true;
      tracker.update({ key, sha256: artifact.sha256 });
      pinMetricSources(key, ref.id, ref.type);
    }
    return record;
  }

  // Point metricSources.sourceArtifactId at the persisted artifact id for every
  // metric this artifact contributed (first persist happens after the merge).
  function pinMetricSources(key, artifactId, type) {
    const keys = sourceMetricKeys.get(key) || [];
    if (!keys.length || !run.metricSources) return;
    let changed = false;
    for (const mk of keys) {
      const idx = mk.indexOf(".");
      if (idx < 0) continue;
      const ns = mk.slice(0, idx);
      const k = mk.slice(idx + 1);
      const meta = run.metricSources[ns] && run.metricSources[ns][k];
      if (meta && meta.sourceType === type && meta.sourceArtifactId == null) {
        meta.sourceArtifactId = artifactId;
        changed = true;
      }
    }
    if (changed) {
      run = { ...run, metricSources: { ...run.metricSources } };
    }
  }

  /** Process one observation cycle. Deterministic given the same snapshot. */
  async function processSnapshot(snapshot, observedAtMs = clock()) {
    if (TERMINAL.includes(runStatus)) {
      return { changes: [], events: [], run, terminal: true };
    }
    const diffs = tracker.diff(snapshot);
    const ordered = diffs.slice().sort((a, b) => String(a.key).localeCompare(String(b.key)));
    const changes = [];
    const newEvents = [];
    let dirty = false;

    for (const d of ordered) {
      if (d.kind === CHANGE.UNCHANGED) {
        changes.push({ key: d.key, name: d.name, kind: "unchanged" });
        continue;
      }
      if (d.kind === CHANGE.DELETED) {
        tracker.remove(d.key);
        changes.push({ key: d.key, name: d.name, kind: "deleted" });
        newEvents.push(addEvent(EVENT.ARTIFACT_DELETED, observedAtMs, { artifactKey: d.key, name: d.name }));
        continue;
      }

      const prev = d.prev ? tracker.get(d.key) : null;
      const prevText = prev ? prev.text || "" : "";

      let text;
      let type = prev ? prev.type : null;
      let parsed;
      let rawByteLength = 0;
      let isGzip = prev ? !!prev.isGzip : isGzipFilename(d.name);
      let nextTailBytes = null;

      try {
        const canTryDeltaRead = Boolean(
          prev &&
          capabilityFor(prev.type) === "APPEND_SAFE" &&
          !prev.isGzip &&
          prev.incState &&
          prev.lastParsedByteOffset > 0 &&
          prev.tailBytes &&
          prev.tailBytes.byteLength > 0 &&
          d.next.size > prev.lastParsedByteOffset
        );

        let handledDelta = false;
        if (canTryDeltaRead) {
          const overlapLen = prev.tailBytes.byteLength;
          const overlapStart = prev.lastParsedByteOffset - overlapLen;
          const raw = await source.read(d.key, { start: overlapStart });
          const bytes = toUint8Array(raw);
          const expectedSliceLen = d.next.size - overlapStart;

          if (bytes.byteLength === expectedSliceLen && bytesEqual(bytes.subarray(0, overlapLen), prev.tailBytes)) {
            const deltaBytes = bytes.subarray(overlapLen);
            const deltaText = decodePlainText(deltaBytes);
            const candidate = parseArtifactChange({
              name: d.name,
              type: prev.type,
              delta: deltaText,
              changeKind: CHANGE_KIND.APPEND,
              toolHint: tool,
              prevState: prev.incState,
            });
            if (!candidate.needsFullReparse) {
              parsed = candidate;
              type = prev.type;
              text = prevText + deltaText;
              rawByteLength = prev.lastParsedByteOffset + deltaBytes.byteLength;
              nextTailBytes = combineTail(prev.tailBytes, deltaBytes, 256);
              handledDelta = true;
            }
          }
        }

        if (!handledDelta) {
          const raw = await source.read(d.key, { start: 0 });
          const rawBytes = typeof raw === "string" ? null : toUint8Array(raw);
          isGzip = isGzipped(raw, d.name);
          text = await decompressText(raw, d.name);
          rawByteLength = rawBytes ? rawBytes.byteLength : textEncoder.encode(text).byteLength;
          if (!isGzip) {
            nextTailBytes = tailSlice(rawBytes || textEncoder.encode(text), 256);
          }
          type = prev ? prev.type : resolveArtifactType({ name: d.name, content: text, toolHint: tool });
          parsed = parseArtifactChange({
            name: d.name,
            type,
            content: text,
            toolHint: tool,
            prevText,
            isNew: !prev,
            prevState: prev ? prev.incState : null,
          });
        }
      } catch (err) {
        changes.push({ key: d.key, name: d.name, kind: "error", error: err && err.message ? err.message : String(err) });
        newEvents.push(addEvent(EVENT.ARTIFACT_UNREADABLE, observedAtMs, { artifactKey: d.key, name: d.name, message: err && err.message ? err.message : String(err) }));
        continue;
      }

      if (parsed.change === CHANGE_KIND.UNCHANGED) {
        changes.push({ key: d.key, name: d.name, kind: "unchanged" });
        continue;
      }

      if (parsed.parse) {
        const merged = mergeRun(run, parsed.parse, {
          source: { sourceType: type, sourceArtifactId: artifactRefs.get(d.key)?.id || null },
        });
        // Assign stable ids to NEW analysis rows so re-persists upsert the
        // same rows instead of churning ids (idempotent persistRun + stable ids).
        for (const i of merged.run.issues) if (!i.id) i.id = newId("iss");
        for (const p of merged.run.paths) if (!p.id) p.id = newId("path");
        for (const c of merged.run.clockDomains) if (!c.id) c.id = newId("clk");
        run = merged.run;
        // Record which metrics this artifact supplied so source provenance can
        // be pinned to the artifact id once it is persisted.
        for (const mk of merged.changed.metrics) {
          const keys = sourceMetricKeys.get(d.key) || [];
          if (!keys.includes(mk)) keys.push(mk);
          sourceMetricKeys.set(d.key, keys);
        }
        for (const sk of merged.changed.newIssues) newEvents.push(addEvent(EVENT.NEW_ISSUE, observedAtMs, { artifactKey: d.key, name: d.name, stableKey: sk }));
        for (const sk of merged.changed.newPaths) newEvents.push(addEvent(EVENT.NEW_PATH, observedAtMs, { artifactKey: d.key, name: d.name, stableKey: sk }));
        for (const mk of merged.changed.metrics) newEvents.push(addEvent(EVENT.METRIC_CHANGED, observedAtMs, { artifactKey: d.key, name: d.name, metric: mk }));
      } else {
        newEvents.push(addEvent(EVENT.ARTIFACT_UNSUPPORTED, observedAtMs, { artifactKey: d.key, name: d.name, type }));
      }

      if (!prev) {
        tracker.add({ key: d.key, name: d.name, type, size: d.next.size, lastModified: d.next.lastModified });
      }
      tracker.update({
        key: d.key,
        size: d.next.size,
        lastModified: d.next.lastModified,
        lastParsedOffset: d.next.size,
        lastParsedByteOffset: rawByteLength,
        isGzip,
        tailBytes: nextTailBytes,
        incState: parsed.state || null,
        change: parsed.change,
        text,
      });

      const existing = artifactRefs.get(d.key);
      if (existing) {
        existing.persisted = false;
        existing.type = type;
      } else {
        artifactRefs.set(d.key, { key: d.key, name: d.name, type, id: null, persisted: false });
      }

      const kindEvent = {
        [CHANGE_KIND.NEW]: EVENT.ARTIFACT_DISCOVERED,
        [CHANGE_KIND.APPEND]: EVENT.ARTIFACT_APPENDED,
        [CHANGE_KIND.REWRITE]: EVENT.ARTIFACT_REWRITTEN,
      }[parsed.change];
      if (kindEvent) newEvents.push(addEvent(kindEvent, observedAtMs, { artifactKey: d.key, name: d.name, type }));

      changes.push({ key: d.key, name: d.name, kind: parsed.change, type });
      dirty = true;
    }

    if (dirty && !TERMINAL.includes(runStatus)) {
      if (!firstContentObserved) {
        firstContentObserved = true;
        newEvents.push(transitionStatus("running", observedAtMs));
      }
      refreshArtifacts();
    }

    if (dirty && persist) {
      await persistChanges(observedAtMs);
    }

    return { changes, events: newEvents, run };
  }

  async function setTerminal(nextStatus) {
    if (TERMINAL.includes(runStatus)) return { run, runId };
    transitionStatus(nextStatus, clock());
    if (watch) watch.stop();
    watchStatus = WATCH_STATUS.STOPPED;
    if (persist) {
      await ensureRunId();
      refreshArtifacts();
      run = { ...run, id: runId, seq, status: runStatus };
      if (persistedOnce) await updateRunStatus(runId, runStatus);
      else {
        await persistRun(run);
        persistedOnce = true;
      }
      // Safe workflow automation (docs/workflow-automation.md §4): the lifecycle
      // event is audited, and a completed run gets its final gate evaluation +
      // persisted gateStatus. Never throws into the caller - workflow is
      // best-effort here and must not break the terminal transition.
      try {
        const action = {
          completed: "RUN_MARKED_COMPLETE",
          failed: "RUN_MARKED_FAILED",
          aborted: "RUN_MARKED_ABORTED",
        }[nextStatus];
        await appendAuditEvent({
          blockId, stage, runId,
          action,
          previousState: { status: "running" },
          newState: { status: nextStatus },
          actor: "live-session",
          reason: "explicit lifecycle action",
        });
        if (nextStatus === "completed" || nextStatus === "failed") {
          await finalizeRunGates({ blockId, stage, runId, actor: "live-session" });
        }
      } catch (e) {
        // workflow failure is isolated; the terminal transition already persisted.
      }
    }
    return { run, runId };
  }

  function onWatchError(err) {
    const code = err && err.code;
    if (code === "PERMISSION_LOST") watchStatus = WATCH_STATUS.PERMISSION_LOST;
    else if (code === "SOURCE_LOST") watchStatus = WATCH_STATUS.SOURCE_LOST;
    else watchStatus = WATCH_STATUS.ERROR;
    lastError = err;
    addEvent(EVENT.ERROR, clock(), { code: code || null, message: err && err.message ? err.message : String(err) });
  }

  const session = {
    projectId,
    designId,
    blockId,
    stage: stage || "synthesis",
    tool: tool || "unknown",

    get run() { return run; },
    get status() { return runStatus; },
    get watchStatus() { return watchStatus; },
    get runId() { return runId; },
    get seq() { return seq; },
    get events() { return events; },
    get artifacts() { return [...artifactRefs.values()]; },
    get tracker() { return tracker; },
    get lastError() { return lastError; },

    processSnapshot,
    onWatchError,

    start() {
      if (!watch) watch = createWatcher({ session, source, intervalMs, nowMs: clock });
      watch.start();
      watchStatus = WATCH_STATUS.ACTIVE;
      return watch;
    },
    pause() {
      if (watch) watch.stop();
      watchStatus = WATCH_STATUS.PAUSED;
    },
    resume() {
      if (TERMINAL.includes(runStatus)) return;
      if (!watch) watch = createWatcher({ session, source, intervalMs, nowMs: clock });
      watch.start();
      watchStatus = WATCH_STATUS.ACTIVE;
    },
    stopWatching() {
      if (watch) watch.stop();
      watchStatus = WATCH_STATUS.STOPPED;
    },

    async markComplete() { return setTerminal("completed"); },
    async markFailed() { return setTerminal("failed"); },
    async markCancelled() { return setTerminal("aborted"); },
  };

  return session;
}
