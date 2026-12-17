// upload-cli - Compute-farm / CI CLI to discover, decompress, parse, normalize,
// and optionally upload an EDA run directory to VLSI Hub.
//
// Usage:
//   node scripts/upload-cli.mjs --dir <run-dir> \
//       [--out run.json] \
//       [--server http://localhost:8787 --project proj_1 --design des_1 --block blk_1 --stage synthesis] \
//       [--token <tok>] [--tags exp:opt1,sweep] [--tool dc] [--id RUN_001] [--status completed]
//
// Exit codes:
//   0  success
//   3  usage / read / parse / upload error

import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectAdapter, parseArtifact, inferType } from "../src/adapters/index.js";
import { normalizeRun } from "../src/analysis/comparison/normalizeRun.js";
import { mergeRun, emptyRun } from "../src/ingestion/live/liveRun.js";
import { metricSourceMeta, sourceLevel } from "../src/ingestion/live/sourcePrecedence.js";

const SUPPORTED_EXTS = new Set([".log", ".rpt", ".txt", ".sdc", ".csv", ".errors", ".warnings", ".gz"]);
const INNER_EXTS = new Set([".log", ".rpt", ".txt", ".sdc", ".csv", ".errors", ".warnings"]);

function guessStage(tool) {
  const t = String(tool || "").toLowerCase();
  if (/openlane/i.test(t)) return "signoff";
  if (/dc|design_compiler|synthesis|yosys|genus/i.test(t)) return "synthesis";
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

function isSupportedFile(filename) {
  const lower = filename.toLowerCase();
  const ext = path.extname(lower);
  if (!SUPPORTED_EXTS.has(ext)) return false;
  if (ext === ".gz") {
    const inner = lower.slice(0, -3);
    const innerExt = path.extname(inner);
    return !innerExt || INNER_EXTS.has(innerExt);
  }
  return true;
}

/**
 * Recursively collect supported EDA artifact files up to maxDepth (default 4).
 */
export function collectRunFiles(rootDir, maxDepth = 4) {
  const resolvedRoot = path.resolve(rootDir);
  const found = [];

  function walk(dir, depth) {
    if (depth > maxDepth) return;
    const entries = readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isSupportedFile(entry.name)) continue;
      const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, "/");
      found.push({ fullPath, relPath, name: entry.name });
    }
  }

  walk(resolvedRoot, 1);
  found.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return found;
}

function readArtifactContent(fileEntry) {
  const rawBytes = readFileSync(fileEntry.fullPath);
  const isGzip = fileEntry.name.toLowerCase().endsWith(".gz");
  const bytes = isGzip ? zlib.gunzipSync(rawBytes) : rawBytes;
  const effectiveName = isGzip ? fileEntry.name.slice(0, -3) : fileEntry.name;
  const text = bytes.toString("utf8");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    text,
    sha256,
    sizeBytes: bytes.byteLength,
    effectiveName,
    relPath: fileEntry.relPath,
  };
}

/**
 * Discover, decompress, parse, and normalize an entire run directory into a
 * normalized Run JSON plus optional decompressed file payloads for upload.
 */
export function buildRunFromDir(dir, options = {}) {
  const stat = statSync(dir);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${dir}`);
  }

  const maxDepth = options.maxDepth ?? 4;
  const files = collectRunFiles(dir, maxDepth);
  if (!files.length) {
    throw new Error(`No supported EDA files (.log, .rpt, .txt, .sdc, .csv, .gz) found under ${dir}`);
  }

  let merged = emptyRun({
    id: options.id || null,
    projectId: options.projectId || null,
    designId: options.designId || null,
    blockId: options.blockId || null,
    stage: options.stage || null,
    tool: options.tool || "unknown",
    status: options.status || "completed",
    tags: Array.isArray(options.tags) ? options.tags : [],
    startedAt: options.startedAt || new Date().toISOString(),
  });

  let detectedTool = options.tool || null;
  const scenarios = [];
  const seenScenarios = new Set();
  const artifacts = [];
  const uploadFiles = [];
  let detectedDurationSec;

  for (const f of files) {
    const item = readArtifactContent(f);
    const det = detectAdapter(item.text, item.effectiveName);
    const type = det.type || inferType(item.effectiveName) || "log";
    const fileTool = options.tool || det.tool || undefined;
    if (!detectedTool && det.tool) detectedTool = det.tool;

    let parsed = null;
    try {
      parsed = parseArtifact({
        type,
        content: item.text,
        toolHint: fileTool,
        artifactName: item.effectiveName,
      });
    } catch {
      parsed = null;
    }

    if (!merged.filename) merged.filename = item.effectiveName;

    if (parsed) {
      if (detectedDurationSec === undefined && typeof parsed.durationSec === "number") {
        detectedDurationSec = parsed.durationSec;
      }
      const norm = normalizeRun(parsed, {
        filename: item.effectiveName,
        tool: fileTool || parsed.tool || "unknown",
      });
      if (norm) {
        const prevScMetrics = merged.scenarioMetrics;
        const fileStage = options.stage || merged.stage || guessStage(fileTool || det.tool || detectedTool || "");
        const res = mergeRun(merged, norm, {
          source: { sourceType: type, sourceArtifactId: item.relPath, stage: fileStage },
        });
        merged = res.run;
        mergeBooleanMetrics(merged, norm.metrics, type, item.relPath, fileStage);
        const combinedScMetrics = mergeScenarioMetrics(prevScMetrics, norm.scenarioMetrics);
        if (combinedScMetrics) merged.scenarioMetrics = combinedScMetrics;
      }
      const list = [];
      if (Array.isArray(parsed.scenarios)) list.push(...parsed.scenarios);
      if (parsed.scenario) list.push(parsed.scenario);
      for (const sc of list) {
        if (!sc || !sc.name) continue;
        const key = String(sc.name).toUpperCase();
        if (!seenScenarios.has(key)) {
          seenScenarios.add(key);
          scenarios.push(sc);
        }
      }
    }

    artifacts.push({
      id: `art_${item.sha256.slice(0, 12)}`,
      name: item.relPath,
      type,
      sha256: item.sha256,
      sizeBytes: item.sizeBytes,
    });

    uploadFiles.push({
      name: item.relPath,
      type,
      encoding: "base64",
      content: item.bytes.toString("base64"),
    });
  }

  const finalTool = detectedTool || merged.tool || "unknown";
  const finalStage = options.stage || merged.stage || guessStage(finalTool);

  const run = {
    ...merged,
    tool: finalTool,
    stage: finalStage,
    ...(detectedDurationSec !== undefined ? { durationSec: detectedDurationSec } : {}),
    artifacts,
  };
  if (scenarios.length) run.scenarios = scenarios;

  return { run, uploadFiles };
}

export const DEFAULT_MAX_REQUEST_BYTES = 8 * 1024 * 1024;
export const DEFAULT_UPLOAD_RETRIES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Split artifact metadata into JSON request batches under maxRequestBytes. */
export function chunkArtifactManifest(artifacts, maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  const limit = Math.max(1, Number(maxRequestBytes) || DEFAULT_MAX_REQUEST_BYTES);
  const batches = [];
  let current = [];
  for (const art of list) {
    const candidate = [...current, art];
    const size = Buffer.byteLength(JSON.stringify({ artifacts: candidate }), "utf8");
    if (current.length && size > limit) {
      batches.push(current);
      current = [art];
    } else {
      current = candidate;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Decode an upload file ({ name, type, content, encoding }) to bytes. */
export function decodeUploadFile(file) {
  if (!file) return Buffer.alloc(0);
  const content = file.content;
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) return Buffer.from(content);
  if (content instanceof ArrayBuffer) return Buffer.from(content);
  return Buffer.from(String(content ?? ""), file.encoding === "base64" ? "base64" : "utf8");
}

/**
 * Retry idempotent requests with exponential backoff. 429 and 5xx responses
 * (plus network errors) are retried; other 4xx responses are returned as-is.
 */
export async function fetchWithRetry(fetchImpl, url, init, { retries = DEFAULT_UPLOAD_RETRIES, baseDelayMs = 200, onRetry } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetchImpl(url, init);
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= retries) return res;
      const retryAfter = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : baseDelayMs * 2 ** attempt;
      if (onRetry) onRetry({ attempt: attempt + 1, status: res.status, delayMs });
      await sleep(delayMs);
      attempt += 1;
    } catch (err) {
      if (attempt >= retries) throw err;
      const delayMs = baseDelayMs * 2 ** attempt;
      if (onRetry) onRetry({ attempt: attempt + 1, error: err, delayMs });
      await sleep(delayMs);
      attempt += 1;
    }
  }
}

async function readJsonResponse(res, context) {
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json && json.error && json.error.message ? json.error.message : text || `HTTP ${res.status}`;
    const err = new Error(`${context} (${res.status}): ${msg}`);
    err.status = res.status;
    err.code = json && json.error ? json.error.code : undefined;
    err.details = json && json.error ? json.error.details : undefined;
    throw err;
  }
  return json;
}

/**
 * Upload a run: metadata first (always, so provenance survives --no-files),
 * then artifact bytes as chunked raw streams. Never one giant base64 JSON POST.
 */
export async function uploadRunToServer({
  serverUrl,
  token,
  run,
  files = [],
  includeFiles = true,
  maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES,
  retries = DEFAULT_UPLOAD_RETRIES,
  fetch: fetchImpl = globalThis.fetch,
  onProgress,
}) {
  const base = String(serverUrl).replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const progress = typeof onProgress === "function" ? onProgress : () => {};
  const retryOpts = { retries, onRetry: (ev) => progress({ phase: "retry", ...ev }) };

  const manifest = Array.isArray(run.artifacts) ? run.artifacts : [];
  const { artifacts: _manifest, ...runDoc } = run;
  const body = {
    projectId: run.projectId,
    designId: run.designId,
    blockId: run.blockId,
    stage: run.stage,
    tool: run.tool,
    status: run.status,
    tags: run.tags,
    startedAt: run.startedAt,
    id: run.id || undefined,
    run: runDoc,
    files: [],
    // Provenance is registered separately in bounded batches right after the
    // run record exists, so the ingest body itself stays small.
    metadataOnly: true,
  };

  const ingestRes = await fetchWithRetry(fetchImpl, `${base}/api/runs/ingest`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }, retryOpts);
  const ingestJson = await readJsonResponse(ingestRes, "Upload failed");
  const runId = ingestJson.id || (ingestJson.run && ingestJson.run.id);

  const registeredArtifacts = [];
  const batches = chunkArtifactManifest(manifest, maxRequestBytes);
  for (let i = 0; i < batches.length; i += 1) {
    const res = await fetchWithRetry(fetchImpl, `${base}/api/runs/${encodeURIComponent(runId)}/artifacts/register`, {
      method: "POST",
      headers,
      body: JSON.stringify({ artifacts: batches[i] }),
    }, retryOpts);
    const regJson = await readJsonResponse(res, "Artifact metadata upload failed");
    if (regJson && Array.isArray(regJson.artifacts)) registeredArtifacts.push(...regJson.artifacts);
    progress({ phase: "metadata", batch: i + 1, batches: batches.length, artifacts: batches[i].length });
  }

  const uploadedArtifacts = [];
  if (includeFiles && files.length) {
    const chunkSize = Math.max(1, Number(maxRequestBytes) || DEFAULT_MAX_REQUEST_BYTES);
    const totalBytes = files.reduce((sum, f) => sum + decodeUploadFile(f).length, 0);
    let sentBytes = 0;

    for (let fi = 0; fi < files.length; fi += 1) {
      const file = files[fi];
      const buf = decodeUploadFile(file);
      const uploadId = `${runId}|${file.name}|${buf.length}`;
      const chunks = Math.max(1, Math.ceil(buf.length / chunkSize));
      let offset = 0;
      let chunkIndex = 0;
      let done = false;

      while (!done) {
        const end = Math.min(buf.length, offset + chunkSize);
        const final = end >= buf.length;
        const chunk = buf.subarray(offset, end);
        const chunkHeaders = {
          "Content-Type": "application/octet-stream",
          "X-Artifact-Name": encodeURIComponent(file.name),
          "X-Artifact-Type": file.type || "unknown",
          "X-Upload-Id": uploadId,
          "X-Chunk-Index": String(chunkIndex),
          "X-Chunk-Offset": String(offset),
          "X-Chunk-Final": final ? "1" : "0",
        };
        if (token) chunkHeaders.Authorization = `Bearer ${token}`;

        const res = await fetchWithRetry(fetchImpl, `${base}/api/runs/${encodeURIComponent(runId)}/artifacts`, {
          method: "POST",
          headers: chunkHeaders,
          body: chunk,
        }, { retries, onRetry: (ev) => progress({ phase: "retry", file: file.name, ...ev }) });

        if (res.status === 409) {
          const errJson = await res.json().catch(() => null);
          const expected = errJson && errJson.error && errJson.error.details
            ? errJson.error.details.expectedOffset
            : undefined;
          if (Number.isInteger(expected) && expected > offset && expected <= buf.length) {
            // The server already stored part (or all) of this chunk before the
            // response was lost. Resume from its offset instead of duplicating.
            offset = expected;
            chunkIndex += 1;
            continue;
          }
        }

        const json = await readJsonResponse(res, `Artifact upload failed for ${file.name}`);
        if (final && json && json.artifact) uploadedArtifacts.push(json.artifact);
        offset = end;
        chunkIndex += 1;
        sentBytes += chunk.length;
        progress({
          phase: "file",
          file: file.name,
          fileIndex: fi + 1,
          files: files.length,
          chunkIndex,
          chunks,
          bytesSent: sentBytes,
          bytesTotal: totalBytes,
        });
        done = final;
      }
    }
  }

  // One record per artifact name: registered provenance, then payload-upgraded
  // records from the streamed uploads.
  const byName = new Map();
  for (const art of [...(ingestJson.artifacts || []), ...registeredArtifacts, ...uploadedArtifacts]) {
    if (art && art.name) byName.set(art.name, art);
  }
  return { ...ingestJson, runId, artifacts: [...byName.values()], uploadedArtifacts };
}

function parseCliArgs(argv) {
  const opt = {
    status: "completed",
    tags: [],
    includeFiles: true,
    json: true,
    maxRequestBytes: DEFAULT_MAX_REQUEST_BYTES,
    retries: DEFAULT_UPLOAD_RETRIES,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dir") opt.dir = argv[++i];
    else if (a === "--out") opt.out = argv[++i];
    else if (a === "--server") opt.server = argv[++i];
    else if (a === "--project") opt.projectId = argv[++i];
    else if (a === "--design") opt.designId = argv[++i];
    else if (a === "--block") opt.blockId = argv[++i];
    else if (a === "--stage") opt.stage = argv[++i];
    else if (a === "--tool") opt.tool = argv[++i];
    else if (a === "--id") opt.id = argv[++i];
    else if (a === "--status") opt.status = argv[++i];
    else if (a === "--token") opt.token = argv[++i];
    else if (a === "--tags") {
      opt.tags = String(argv[++i] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === "--no-files") opt.includeFiles = false;
    else if (a === "--include-files") opt.includeFiles = true;
    else if (a === "--max-request-bytes") opt.maxRequestBytes = Number(argv[++i]);
    else if (a === "--retries") opt.retries = Number(argv[++i]);
    else if (a === "--text") opt.json = false;
    else if (a === "--json") opt.json = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/upload-cli.mjs --dir <run-dir> [--out run.json] [--server url --project id --design id --block id --stage stage] [--token tok] [--tags a,b] [--tool name] [--id runId] [--status completed] [--no-files] [--max-request-bytes N] [--retries N]"
      );
      process.exit(0);
    } else {
      console.error(`[upload-cli] unknown argument: ${a}`);
      process.exit(3);
    }
  }
  return opt;
}

async function main() {
  const opt = parseCliArgs(process.argv.slice(2));
  if (!opt.dir) {
    console.error("[upload-cli] --dir <run-dir> is required");
    process.exit(3);
  }
  if (!opt.out && !opt.server) {
    console.error("[upload-cli] specify --out <run.json> and/or --server <url>");
    process.exit(3);
  }

  try {
    const resolvedDir = path.resolve(process.cwd(), opt.dir);
    const { run, uploadFiles } = buildRunFromDir(resolvedDir, {
      id: opt.id,
      projectId: opt.projectId,
      designId: opt.designId,
      blockId: opt.blockId,
      stage: opt.stage,
      tool: opt.tool,
      status: opt.status,
      tags: opt.tags,
    });

    let outPath = null;
    if (opt.out) {
      outPath = path.resolve(process.cwd(), opt.out);
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify(run, null, 2), "utf8");
    }

    let uploaded = null;
    if (opt.server) {
      if (!run.projectId) {
        console.error("[upload-cli] --project <id> is required when uploading to --server");
        process.exit(3);
      }
      const token = opt.token || process.env.VLSI_HUB_TOKEN || null;
      uploaded = await uploadRunToServer({
        serverUrl: opt.server,
        token,
        run,
        files: uploadFiles,
        includeFiles: opt.includeFiles,
        maxRequestBytes: opt.maxRequestBytes,
        retries: opt.retries,
        onProgress: (ev) => {
          if (ev.phase === "retry") {
            const why = ev.status ? `HTTP ${ev.status}` : (ev.error && ev.error.message) || "network error";
            process.stderr.write(`[upload-cli] retry ${ev.attempt} after ${why} in ${ev.delayMs}ms\n`);
          } else if (ev.phase === "metadata") {
            process.stderr.write(`[upload-cli] artifact metadata batch ${ev.batch}/${ev.batches} (${ev.artifacts} artifacts)\n`);
          } else if (ev.phase === "file") {
            process.stderr.write(`[upload-cli] ${ev.file} chunk ${ev.chunkIndex}/${ev.chunks} - ${ev.bytesSent}/${ev.bytesTotal} bytes\n`);
          }
        },
      });
    }

    if (opt.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            out: outPath,
            run: uploaded ? uploaded.run : run,
            artifacts: uploaded ? uploaded.artifacts : run.artifacts,
            gateReport: uploaded ? uploaded.gateReport : undefined,
          },
          null,
          2
        )
      );
    } else {
      const targetRun = uploaded ? uploaded.run : run;
      console.log(`Run ${targetRun.id || "(local)"} | tool=${targetRun.tool} | stage=${targetRun.stage} | artifacts=${(targetRun.artifacts || []).length}`);
      if (outPath) console.log(`Wrote ${outPath}`);
      if (uploaded) console.log(`Uploaded to ${opt.server} (id=${uploaded.id})`);
    }
    process.exit(0);
  } catch (err) {
    console.error(`[upload-cli] ${err && err.message ? err.message : String(err)}`);
    process.exit(3);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
