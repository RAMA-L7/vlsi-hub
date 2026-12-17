// Web Worker + chunked streaming parser - pure ESM.
//
// Runs inside a browser DedicatedWorkerGlobalScope via self.onmessage, and can
// also be imported directly as an async module by parseClient.js in Node or
// non-Worker environments. Uses streaming indexOf("\n") line iteration with
// periodic async yields so multi-MB EDA logs never block the main thread.

import { detectAdapter, inferType, parseArtifact, FIX_HINTS } from "../adapters/index.js";
import { inferCategory, issueStableKey } from "../adapters/contract.js";
import { detectLog, parseMessageLine } from "../adapters/log.js";
import { extractMetrics } from "../adapters/metrics.js";
import { decompressText, stripGzExtension } from "../ingestion/live/decompress.js";

function yieldToEventLoop() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function mergeFirstMatchMetrics(target, rawTarget, chunkText) {
  const { metrics, raw } = extractMetrics(chunkText);
  for (const [ns, vals] of Object.entries(metrics || {})) {
    if (!vals || typeof vals !== "object") continue;
    if (!target[ns]) target[ns] = {};
    for (const [k, v] of Object.entries(vals)) {
      if (target[ns][k] === undefined) target[ns][k] = v;
    }
  }
  for (const [k, v] of Object.entries(raw || {})) {
    if (rawTarget[k] === undefined) rawTarget[k] = v;
  }
}

/**
 * Streaming, chunked EDA log parser. Equivalent in output shape to
 * parseLogContent() while iterating lines via indexOf("\n") and yielding
 * every `chunkLines` lines.
 */
export async function parseLogStreaming({
  content,
  toolHint = null,
  artifactName = null,
  chunkLines = 2000,
  onProgress,
}) {
  const text = String(content || "");
  const totalChars = text.length;
  const warnings = [];
  const issues = [];
  const counts = {};
  const metrics = {};
  const raw = {};

  let tool = toolHint || null;
  let weakSignalConfidence = 0;

  let pos = 0;
  let lineIndex = 0;
  let chunkStartPos = 0;
  let linesInChunk = 0;

  while (pos <= totalChars) {
    const nl = text.indexOf("\n", pos);
    const hasNl = nl !== -1;
    const line = hasNl ? text.slice(pos, nl) : text.slice(pos);
    const lineNumber = lineIndex + 1;

    if (line.length > 0) {
      const parsed = parseMessageLine(line);
      if (parsed) {
        const stableKey = issueStableKey(parsed);
        counts[stableKey] = (counts[stableKey] || 0) + 1;
        issues.push({
          severity: parsed.severity,
          code: parsed.code || undefined,
          toolCode: parsed.code || undefined,
          message: parsed.message,
          lineNumber,
          category: inferCategory(parsed.code, parsed.message),
          fixHint: parsed.code ? FIX_HINTS[parsed.code] || undefined : undefined,
          occurrences: 1,
          stableKey,
          source: { line: lineNumber, artifact: artifactName },
        });
      }
    }

    lineIndex += 1;
    linesInChunk += 1;
    pos = hasNl ? nl + 1 : totalChars + 1;

    if (linesInChunk >= chunkLines || !hasNl) {
      const sliceEnd = hasNl ? nl + 1 : totalChars;
      const chunkText = text.slice(chunkStartPos, sliceEnd);
      if (!tool && chunkText) {
        const det = detectLog(chunkText);
        if (det.confidence >= 0.6) tool = det.tool;
        else if (det.confidence > weakSignalConfidence) weakSignalConfidence = det.confidence;
      }
      if (chunkText) {
        mergeFirstMatchMetrics(metrics, raw, chunkText);
      }
      chunkStartPos = sliceEnd;
      linesInChunk = 0;

      if (onProgress) {
        onProgress({
          file: artifactName,
          processedLines: lineIndex,
          processedChars: Math.min(sliceEnd, totalChars),
          totalChars,
          progress: totalChars > 0 ? Math.min(1, sliceEnd / totalChars) : 1,
          phase: hasNl ? "parsing" : "done",
        });
      }

      if (hasNl) {
        await yieldToEventLoop();
      }
    }
  }

  if (!tool && weakSignalConfidence > 0) {
    warnings.push(
      `tool not confidently detected (confidence ${weakSignalConfidence.toFixed(2)}) - treated as unknown`
    );
  }

  for (const issue of issues) {
    issue.occurrences = counts[issue.stableKey];
  }

  return { tool, toolVersion: null, metrics, raw, issues, warnings };
}

/**
 * Decompress (if .gz) and parse a single artifact asynchronously with chunked
 * yielding.
 */
export async function parseContentChunked({
  name = "artifact",
  type = null,
  content,
  toolHint = null,
  chunkLines = 2000,
  onProgress,
}) {
  const text = await decompressText(content, name);
  const effectiveName = stripGzExtension(name);
  const det = detectAdapter(text, effectiveName);
  const resolvedType = type || det.type || inferType(effectiveName) || "log";

  if (resolvedType === "log") {
    const parsed = await parseLogStreaming({
      content: text,
      toolHint: toolHint || det.tool || null,
      artifactName: name,
      chunkLines,
      onProgress,
    });
    return {
      name,
      type: resolvedType,
      text,
      parse: parsed,
      detectedTool: parsed.tool || det.tool || null,
    };
  }

  if (resolvedType === "timing_rpt" || resolvedType === "qor_rpt" || resolvedType === "signoff_rpt" || resolvedType === "sdc") {
    if (onProgress) {
      onProgress({
        file: name,
        processedLines: 0,
        processedChars: 0,
        totalChars: text.length,
        progress: 0,
        phase: "parsing",
      });
    }
    await yieldToEventLoop();
    const parsed = parseArtifact({
      type: resolvedType,
      content: text,
      toolHint: toolHint || det.tool || null,
      artifactName: name,
    });
    if (onProgress) {
      onProgress({
        file: name,
        processedLines: 1,
        processedChars: text.length,
        totalChars: text.length,
        progress: 1,
        phase: "done",
      });
    }
    return {
      name,
      type: resolvedType,
      text,
      parse: parsed,
      detectedTool: parsed.tool || det.tool || null,
    };
  }

  return {
    name,
    type: resolvedType,
    text,
    parse: null,
    detectedTool: det.tool || null,
  };
}

/**
 * Parse an array of EDA files chunked with overall progress reporting.
 *
 * @param {object} input
 *   { files: [{ name, content, type?, toolHint? }], toolHint?, chunkLines?, onProgress? }
 * @returns {Promise<{ results: Array, tool: string|null }>}
 */
export async function parseFilesChunked({
  files = [],
  toolHint = null,
  chunkLines = 2000,
  onProgress,
}) {
  if (!Array.isArray(files)) {
    throw new Error("files must be an array");
  }
  const results = [];
  let detectedTool = toolHint || null;

  for (let i = 0; i < files.length; i++) {
    const f = files[i] || {};
    const name = f.name || `artifact_${i}`;
    const res = await parseContentChunked({
      name,
      type: f.type || null,
      content: f.content,
      toolHint: f.toolHint || toolHint || null,
      chunkLines,
      onProgress: onProgress
        ? (fileProgress) => {
            const overall = (i + (fileProgress.progress ?? 0)) / Math.max(1, files.length);
            onProgress({
              ...fileProgress,
              fileIndex: i,
              totalFiles: files.length,
              overallProgress: Math.min(1, overall),
            });
          }
        : undefined,
    });
    if (!detectedTool && res.detectedTool) {
      detectedTool = res.detectedTool;
    }
    results.push(res);
    if (i < files.length - 1) {
      await yieldToEventLoop();
    }
  }

  return { results, tool: detectedTool };
}

const isWorkerScope =
  typeof WorkerGlobalScope !== "undefined" &&
  typeof self !== "undefined" &&
  self instanceof WorkerGlobalScope;

if (isWorkerScope) {
  self.onmessage = async (event) => {
    const { id, files, toolHint, chunkLines } = event.data || {};
    try {
      const result = await parseFilesChunked({
        files: files || [],
        toolHint,
        chunkLines,
        onProgress: (progress) => {
          self.postMessage({ id, type: "progress", progress });
        },
      });
      self.postMessage({ id, type: "done", result });
    } catch (err) {
      self.postMessage({
        id,
        type: "error",
        error: err && err.message ? err.message : String(err),
      });
    }
  };
}
