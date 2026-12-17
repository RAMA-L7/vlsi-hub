// Run ingestion (docs/persistence.md §8). Flow:
//   files → detectAdapter/parseArtifact → normalizeRun → hash artifacts →
//   persistRun + persistArtifact(s) → assign history/baseline linkage.
// The comparison engine stays pure; this module owns the bridge between file
// input, the adapter layer, and the storage layer.

import { detectAdapter, parseArtifact, inferType } from "../adapters/index.js";
import { normalizeRun } from "../analysis/comparison/normalizeRun.js";
import { mergeRun, emptyRun } from "../ingestion/live/liveRun.js";
import { metricSourceMeta, sourceLevel } from "../ingestion/live/sourcePrecedence.js";
import { persistRun, loadRun, listRunsByBlockStage } from "./runs.js";
import { persistArtifact } from "./artifacts.js";
import { orderRuns } from "./runs.js";
import { nextRunSequence } from "./runs.js";
import { StorageError, ERROR_CODES } from "./errors.js";
import { decompressText, stripGzExtension } from "../ingestion/live/decompress.js";

export const INGEST_STAGES = ["rtl", "synthesis", "floorplan", "placement", "cts", "routing", "sta", "signoff"];

function guessStage(tool) {
  const t = String(tool || "").toLowerCase();
  if (/openlane/i.test(t)) return "signoff";
  if (/dc|design_compiler|synthesis/i.test(t)) return "synthesis";
  if (/pt|primetime|opensta|tempus|sta|signoff/i.test(t)) return "sta";
  if (/cts|ccopt/i.test(t)) return "cts";
  if (/icc|innovus|openroad|apr|placement|route/i.test(t)) return "placement";
  if (/spyglass|verification|sim/i.test(t)) return "rtl";
  return "synthesis";
}

function mergeBooleanMetrics(merged, parsedMetrics, sourceType, sourceArtifactId, stage) {
  if (!parsedMetrics || typeof parsedMetrics !== "object") return;
  const opts = { stage };
  const newLevel = sourceLevel(sourceType, opts);
  for (const [ns, vals] of Object.entries(parsedMetrics)) {
    if (!vals || typeof vals !== "object") continue;
    for (const [k, v] of Object.entries(vals)) {
      if (typeof v !== "boolean") continue;
      const prevMeta = merged.metricSources && merged.metricSources[ns] && merged.metricSources[ns][k];
      if (prevMeta && newLevel < prevMeta.sourceLevel) continue;
      merged.metrics = merged.metrics || {};
      merged.metrics[ns] = merged.metrics[ns] || {};
      merged.metrics[ns][k] = v;
      merged.metricSources = merged.metricSources || {};
      merged.metricSources[ns] = merged.metricSources[ns] || {};
      merged.metricSources[ns][k] = metricSourceMeta(sourceType, sourceArtifactId, opts);
    }
  }
}

function mergeScenarioMetrics(existing, incoming) {
  if (!incoming || typeof incoming !== "object") return existing;
  const out = { ...(existing || {}) };
  for (const [name, entry] of Object.entries(incoming)) {
    if (!entry) continue;
    if (!out[name]) {
      const mCopy = {};
      if (entry.metrics) {
        for (const ns of ["qor", "timing", "physical", "signoff"]) {
          if (entry.metrics[ns]) mCopy[ns] = { ...entry.metrics[ns] };
        }
      }
      out[name] = { ...entry, metrics: mCopy };
      continue;
    }
    const prev = out[name];
    const mergedMetrics = { ...(prev.metrics || {}) };
    if (entry.metrics) {
      for (const ns of ["qor", "timing", "physical", "signoff"]) {
        if (entry.metrics[ns]) {
          mergedMetrics[ns] = { ...(mergedMetrics[ns] || {}), ...entry.metrics[ns] };
        }
      }
    }
    const next = { ...prev, ...entry, metrics: mergedMetrics };
    for (const k of ["wns", "tns", "nvp", "holdWns", "holdTns", "holdNvp", "dynamicPower", "leakagePower"]) {
      if (entry[k] === undefined && prev[k] !== undefined) next[k] = prev[k];
    }
    out[name] = next;
  }
  return out;
}

/**
 * Ingest one or more EDA files for a run. Builds a normalized Run from the
 * first parseable artifact, persists the run and every artifact (hashed),
 * links prior/current via seq, and marks a baseline automatically when the
 * block+stage has none.
 *
 * @param {object} input
 *   { projectId, designId, blockId, stage, tool?, toolVersion?, startedAt?,
 *     files: [{ name, content (bytes|string) }] }
 * @returns {Promise<{run, priorRun, artifacts: []}>}
 */
export async function ingestRun(input) {
  const { projectId, designId, blockId, files } = input;
  if (!projectId) throw new StorageError(ERROR_CODES.VALIDATION, "projectId is required", { operation: "ingestRun" });
  if (!files || !Array.isArray(files) || files.length === 0) {
    throw new StorageError(ERROR_CODES.VALIDATION, "At least one EDA file is required", { operation: "ingestRun" });
  }

  // 1. Parse and merge all artifacts into a single normalized Run.
  const parsed = [];
  let coreName = null;
  let tool = input.tool;
  let merged = emptyRun({
    id: input.id || null,
    filename: null,
    tool: input.tool || "unknown",
  });
  const scenarios = [];
  const seen = new Set();
  let durationSec = input.durationSec;

  for (const file of files) {
    const name = file.name || "artifact";
    const effectiveName = stripGzExtension(name);
    const text = await decompressText(file.content, name);
    const det = detectAdapter(text, effectiveName);
    const type = det.type || inferType(effectiveName) || "log";
    const fileTool = input.tool || det.tool || undefined;
    const artifact = parseArtifact({ type, content: text, toolHint: fileTool, artifactName: name });
    if (durationSec === undefined && artifact && typeof artifact.durationSec === "number") {
      durationSec = artifact.durationSec;
    }
    if (!tool && det.tool) tool = det.tool;
    parsed.push({ name, type, content: file.content ?? text, artifact });

    if (artifact && (artifact.metrics || artifact.issues || artifact.paths)) {
      if (!coreName) coreName = name;
      const norm = normalizeRun(artifact, {
        id: input.id,
        filename: name,
        tool: fileTool || artifact.tool || "unknown",
      });
      if (norm) {
        const prevScMetrics = merged.scenarioMetrics;
        const fileStage = input.stage || guessStage(fileTool || det.tool || tool);
        const res = mergeRun(merged, norm, {
          source: { sourceType: type, sourceArtifactId: name, stage: fileStage },
        });
        merged = res.run;
        mergeBooleanMetrics(merged, norm.metrics, type, name, fileStage);
        const combinedScMetrics = mergeScenarioMetrics(prevScMetrics, norm.scenarioMetrics);
        if (combinedScMetrics) merged.scenarioMetrics = combinedScMetrics;
      }
    }

    // Scenario preservation across multi-artifact ingests (signoff-readiness.md
    // §5): every parsed artifact may name a scenario (e.g. one timing report per
    // corner). All of them are collected into run.scenarios, deduped by name in
    // artifact order - never collapsed into one fake value.
    const list = [];
    if (artifact && Array.isArray(artifact.scenarios)) list.push(...artifact.scenarios);
    if (artifact && artifact.scenario) list.push(artifact.scenario);
    for (const sc of list) {
      if (!sc || !sc.name) continue;
      const key = String(sc.name).toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      scenarios.push(sc);
    }
  }

  // 2. Sequence id + ordering. Storage ids are project-scoped and globally
  // unique; displayId keeps the readable RUN_NNN label.
  const { seq, id, displayId } = input.id
    ? { seq: input.seq ?? 0, id: input.id, displayId: input.displayId }
    : await nextRunSequence(projectId);

  const stage = input.stage || guessStage(tool);

  // 3. Prior run for this block+stage (deterministic order).
  const priorList = orderRuns(await listRunsByBlockStage(blockId, stage)).filter(
    (r) => r.id !== id
  );
  const priorRun = priorList.length ? priorList[priorList.length - 1] : null;

  const run = {
    id,
    displayId,
    seq,
    projectId,
    designId,
    blockId,
    stage,
    tool: tool || "unknown",
    toolVersion: input.toolVersion,
    startedAt: input.startedAt,
    durationSec,
    status: input.status || "completed",
    tags: input.tags || [],
    notes: input.notes,
    metrics: merged.metrics,
    metricSources: merged.metricSources,
    issues: merged.issues,
    paths: merged.paths,
    clockDomains: merged.clockDomains,
    scenarios: scenarios.length ? scenarios : undefined,
    ...(merged.scenarioMetrics ? { scenarioMetrics: merged.scenarioMetrics } : {}),
    parentRunId: priorRun ? priorRun.id : undefined,
    filename: coreName || (files[0] && files[0].name),
  };

  // 4. Persist run + artifacts (hashed, deduped by content).
  const runRecord = await persistRun(run);
  const artifacts = [];
  for (const p of parsed) {
    const { artifact: a, blobReused } = await persistArtifact({
      runId: id,
      name: p.name,
      type: p.type,
      content: p.content,
      meta: { tool },
    });
    artifacts.push({ ...a, blobReused });
  }

  return { run: runRecord, priorRun, artifacts, seq, id };
}