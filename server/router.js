// HTTP/REST + SSE Router for VLSI Hub Team Backend.
// Pure Node built-ins + existing pure-ESM domain engines (gates, workflow,
// experiments, signoff).

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { evaluateGate } from "../src/analysis/gates/index.js";
import { analyzeExperiments } from "../src/analysis/experiments/index.js";
import { evaluateWorkflow, gateEvidenceOf, normalizePolicy } from "../src/workflow/index.js";
import { StorageError, ERROR_CODES } from "../src/storage/errors.js";
import { WEBHOOK_EVENTS } from "./webhooks.js";

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function createSseHub({ heartbeatMs = 15000 } = {}) {
  const clients = new Set();
  const timer = heartbeatMs > 0
    ? setInterval(() => {
        for (const client of clients) {
          if (client.res.writableEnded || client.res.destroyed) {
            clients.delete(client);
            continue;
          }
          try {
            client.res.write(": heartbeat\n\n");
          } catch {
            clients.delete(client);
          }
        }
      }, heartbeatMs)
    : null;
  if (timer && typeof timer.unref === "function") timer.unref();

  function addClient(req, res, user, corsHeaders) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...corsHeaders,
    });
    const client = { req, res, user };
    clients.add(client);
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        timestamp: new Date().toISOString(),
        user: user ? { id: user.id, name: user.name, role: user.role } : null,
      })}\n\n`
    );
    req.on("close", () => {
      clients.delete(client);
    });
    return client;
  }

  function emit(eventType, data = {}) {
    const payload = `event: ${eventType}\ndata: ${JSON.stringify({
      type: eventType,
      timestamp: new Date().toISOString(),
      ...data,
    })}\n\n`;
    for (const client of clients) {
      if (client.res.writableEnded || client.res.destroyed) {
        clients.delete(client);
        continue;
      }
      try {
        client.res.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  function close() {
    if (timer) clearInterval(timer);
    for (const client of clients) {
      try {
        if (!client.res.writableEnded) client.res.end();
      } catch {
        // ignore close errors
      }
    }
    clients.clear();
  }

  function clientCount() {
    return clients.size;
  }

  return { addClient, emit, close, clientCount };
}

async function readJsonBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBodyBytes) {
        settled = true;
        // Let the router send a proper 413 response; drain (not destroy) the
        // rest of the body so the connection is not reset under the client.
        req.resume();
        reject(new HttpError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${maxBodyBytes} bytes limit`));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "INVALID_JSON", "Malformed JSON request body"));
      }
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Stream a request body to a file, enforcing a byte limit as data arrives so a
 * huge artifact is never buffered in memory. Appends when the file exists.
 */
async function streamRequestToFile(req, filePath, maxBytes) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const append = fs.existsSync(filePath);
  let total = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) {
        cb(new HttpError(413, "PAYLOAD_TOO_LARGE", `Artifact exceeds ${maxBytes} bytes per-file limit`));
        return;
      }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(req, limiter, fs.createWriteStream(filePath, { flags: append ? "a" : "w" }));
  } catch (err) {
    await fsp.unlink(filePath).catch(() => {});
    throw err;
  }
  return total;
}

function uploadTempDir(store) {
  return store && store.dataDir ? path.join(store.dataDir, "tmp") : path.join(os.tmpdir(), "vlsi-hub-uploads");
}

function sendJson(res, status, data, corsHeaders) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...corsHeaders,
  });
  res.end(body);
}

function mapError(err) {
  if (err instanceof HttpError) {
    return { status: err.status, code: err.code, message: err.message, details: err.details };
  }
  if (err instanceof StorageError) {
    if (err.code === ERROR_CODES.NOT_FOUND) {
      return { status: 404, code: err.code, message: err.message };
    }
    if (err.code === ERROR_CODES.VALIDATION) {
      return { status: 400, code: err.code, message: err.message };
    }
    return { status: 500, code: err.code, message: err.message };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: err && err.message ? err.message : "Internal server error",
  };
}

function queryObj(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) {
    if (v !== "") out[k] = v;
  }
  return out;
}

function actorFrom(user, bodyActor) {
  if (user && user.authMethod !== "local") {
    return user.name || user.id;
  }
  return bodyActor || (user && user.name) || "workspace";
}

export function createRouter({
  store,
  auth,
  webhooks,
  sse,
  corsOrigin = "*",
  maxBodyBytes = 25 * 1024 * 1024,
  maxFileBytes = 2 * 1024 * 1024 * 1024,
  version = "0.12.0",
} = {}) {
  const corsHeaders = {
    "Access-Control-Allow-Origin": corsOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Forwarded-User, X-Forwarded-Role, X-Forwarded-Email, X-Artifact-Name, X-Artifact-Type, X-Upload-Id, X-Chunk-Index, X-Chunk-Offset, X-Chunk-Final",
  };

  function requireRole(user, minRole) {
    if (!auth.hasRole(user, minRole)) {
      throw new HttpError(403, "FORBIDDEN", `Role "${minRole}" or higher is required (current: "${user ? user.role : "none"}")`);
    }
  }

  async function evaluateAndNotifyRun(run, { gateConfigOverride } = {}) {
    let gateReport = run.gateReport || null;
    let gateStatus = run.gateStatus || null;

    const config = gateConfigOverride || (run.blockId && run.stage
      ? await store.getGateConfig(run.blockId, run.stage)
      : null);

    if (run.status === "failed" || run.status === "aborted") {
      gateStatus = "NOT_EVALUATED";
      await store.updateRunGateStatus(run.id, gateStatus, { evaluatedAt: new Date().toISOString() });
      await store.appendAuditEvent({
        blockId: run.blockId,
        stage: run.stage,
        runId: run.id,
        action: "RUN_GATE_EVALUATED",
        previousState: run.gateStatus || null,
        newState: gateStatus,
        reason: `execution ${run.status} - gates never reached a final evaluation`,
        actor: run.actor || "auto",
        gateSummary: { status: gateStatus, completeness: "INCOMPLETE" },
      });
    } else if (config && run.status === "completed") {
      const baseline = run.blockId && run.stage
        ? await store.getBaseline(run.blockId, run.stage)
        : null;
      const baselineRun = baseline
        ? await store.getRunRecord(baseline.runId).catch(() => null)
        : null;
      const waivers = run.blockId && run.stage
        ? await store.listWaivers({ blockId: run.blockId, stage: run.stage, status: "active" })
        : [];
      gateReport = evaluateGate({ run, baselineRun, config, waivers });
      gateStatus = gateReport.status;
      await store.updateRunGateStatus(run.id, gateStatus, {
        evaluatedAt: gateReport.timestamp,
        gateReport,
      });
      await store.appendAuditEvent({
        blockId: run.blockId,
        stage: run.stage,
        runId: run.id,
        action: "RUN_GATE_EVALUATED",
        previousState: run.gateStatus || null,
        newState: gateStatus,
        reason: gateReport.reason,
        actor: run.actor || "auto",
        baselineRunId: gateReport.baselineRunId,
        gateSummary: gateEvidenceOf(gateReport),
      });
    }

    const updatedRun = await store.loadRun(run.id);

    if (gateStatus) {
      sse.emit("gate.evaluated", {
        runId: updatedRun.id,
        projectId: updatedRun.projectId,
        blockId: updatedRun.blockId,
        stage: updatedRun.stage,
        gateStatus,
      });
    }

    const webhookDeliveries = [];
    if (gateStatus === "FAIL") {
      const res = await webhooks.dispatch(WEBHOOK_EVENTS.GATE_FAIL, {
        projectId: updatedRun.projectId,
        designId: updatedRun.designId,
        blockId: updatedRun.blockId,
        stage: updatedRun.stage,
        runId: updatedRun.id,
        status: gateStatus,
        actor: updatedRun.actor,
        reason: (gateReport && gateReport.reason) || "Engineering gate failed",
      });
      webhookDeliveries.push(...res);
    }

    const signoffClass = updatedRun.signoffStatus || (updatedRun.signoffReport && updatedRun.signoffReport.classification);
    if (signoffClass === "NOT_READY") {
      const res = await webhooks.dispatch(WEBHOOK_EVENTS.SIGNOFF_NOT_READY, {
        projectId: updatedRun.projectId,
        designId: updatedRun.designId,
        blockId: updatedRun.blockId,
        stage: updatedRun.stage,
        runId: updatedRun.id,
        status: signoffClass,
        actor: updatedRun.actor,
        reason: "Signoff readiness classification is NOT_READY",
      });
      webhookDeliveries.push(...res);
    }

    return { run: updatedRun, gateReport, webhookDeliveries };
  }

  return async function handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;
    const query = queryObj(urlObj.searchParams);

    try {
      // Health check is readable without credentials so load balancers / probes work
      if (method === "GET" && pathname === "/api/health") {
        const stats = await store.getStats();
        return sendJson(res, 200, {
          ok: true,
          service: "vlsi-hub-server",
          version,
          authMode: auth.mode,
          rbacEnabled: auth.rbacEnabled,
          stats,
        }, corsHeaders);
      }

      const authResult = auth.authenticate(req, urlObj);
      if (!authResult.authenticated) {
        throw new HttpError(401, "UNAUTHORIZED", authResult.error || "Authentication required");
      }
      const user = authResult.user;

      if (method === "GET" && pathname === "/api/auth/me") {
        return sendJson(res, 200, {
          authenticated: true,
          mode: auth.mode,
          rbacEnabled: auth.rbacEnabled,
          user,
        }, corsHeaders);
      }

      // SSE live events stream
      if (method === "GET" && pathname === "/api/events") {
        requireRole(user, "viewer");
        sse.addClient(req, res, user, corsHeaders);
        return;
      }

      // ---- Projects ----
      if (pathname === "/api/projects") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { projects: await store.listProjects() }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          const project = await store.createProject(body);
          return sendJson(res, 201, { project }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
      if (projectMatch) {
        const id = decodeURIComponent(projectMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { project: await store.getProject(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 200, { project: await store.updateProject(id, body) }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "admin");
          await store.deleteProject(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Designs ----
      if (pathname === "/api/designs") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { designs: await store.listDesigns(query) }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 201, { design: await store.createDesign(body) }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const designMatch = /^\/api\/designs\/([^/]+)$/.exec(pathname);
      if (designMatch) {
        const id = decodeURIComponent(designMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { design: await store.getDesign(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 200, { design: await store.updateDesign(id, body) }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteDesign(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Blocks ----
      if (pathname === "/api/blocks") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { blocks: await store.listBlocks(query) }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 201, { block: await store.createBlock(body) }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const blockMatch = /^\/api\/blocks\/([^/]+)$/.exec(pathname);
      if (blockMatch) {
        const id = decodeURIComponent(blockMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { block: await store.getBlock(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 200, { block: await store.updateBlock(id, body) }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteBlock(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Runs ----
      if (pathname === "/api/runs/ingest") {
        if (method !== "POST") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        }
        requireRole(user, "engineer");
        const body = await readJsonBody(req, maxBodyBytes);
        const actor = actorFrom(user, body.actor);
        const result = await store.ingestRun({ ...body, actor });
        const evaluated = await evaluateAndNotifyRun(result.run, {
          gateConfigOverride: body.gateConfig,
        });
        sse.emit("run.ingested", {
          runId: evaluated.run.id,
          projectId: evaluated.run.projectId,
          designId: evaluated.run.designId,
          blockId: evaluated.run.blockId,
          stage: evaluated.run.stage,
          status: evaluated.run.status,
          gateStatus: evaluated.run.gateStatus || null,
          actor,
        });
        return sendJson(res, 201, {
          run: evaluated.run,
          priorRun: result.priorRun,
          artifacts: result.artifacts,
          gateReport: evaluated.gateReport,
          webhookDeliveries: evaluated.webhookDeliveries,
          seq: result.seq,
          id: result.id,
        }, corsHeaders);
      }

      // Metadata-only artifact registration (upload-cli --no-files, or
      // provenance sent before the payload chunks). Never creates a blob.
      const artifactRegisterMatch = /^\/api\/runs\/([^/]+)\/artifacts\/register$/.exec(pathname);
      if (artifactRegisterMatch) {
        if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        requireRole(user, "engineer");
        const runId = decodeURIComponent(artifactRegisterMatch[1]);
        await store.getRunRecord(runId);
        const body = await readJsonBody(req, maxBodyBytes);
        const list = Array.isArray(body.artifacts) ? body.artifacts : [];
        const registered = [];
        for (const meta of list) {
          if (!meta || !meta.name) continue;
          const { artifact, reused } = await store.registerArtifact({
            runId,
            name: meta.name,
            type: meta.type,
            sha256: meta.sha256,
            sizeBytes: meta.sizeBytes,
            meta: { source: "cli-manifest" },
          });
          registered.push({ ...artifact, reused });
        }
        return sendJson(res, 201, { registered: registered.length, artifacts: registered }, corsHeaders);
      }

      // Streamed artifact upload: the body is the artifact bytes (raw), never
      // base64-in-JSON. Chunks are appended in offset order and finalized into
      // a deduplicated blob. Per-file limit is independent of maxBodyBytes.
      const artifactUploadMatch = /^\/api\/runs\/([^/]+)\/artifacts$/.exec(pathname);
      if (artifactUploadMatch) {
        if (method !== "POST") throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        requireRole(user, "engineer");
        const runId = decodeURIComponent(artifactUploadMatch[1]);
        await store.getRunRecord(runId);

        const rawName = req.headers["x-artifact-name"];
        const name = rawName ? decodeURIComponent(String(rawName)) : "";
        if (!name) throw new HttpError(400, "VALIDATION", "X-Artifact-Name header is required");
        const type = req.headers["x-artifact-type"] ? String(req.headers["x-artifact-type"]) : "unknown";
        const uploadIdRaw = req.headers["x-upload-id"] ? String(req.headers["x-upload-id"]) : null;
        const chunkIndex = req.headers["x-chunk-index"] !== undefined ? Number(req.headers["x-chunk-index"]) : 0;
        const chunkOffset = req.headers["x-chunk-offset"] !== undefined ? Number(req.headers["x-chunk-offset"]) : 0;
        const final = req.headers["x-chunk-final"] === undefined ? true : String(req.headers["x-chunk-final"]) === "1";
        if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || !Number.isInteger(chunkOffset) || chunkOffset < 0) {
          throw new HttpError(400, "VALIDATION", "X-Chunk-Index and X-Chunk-Offset must be non-negative integers");
        }

        const key = crypto
          .createHash("sha256")
          .update(`${runId}|${name}|${uploadIdRaw || "single"}`)
          .digest("hex")
          .slice(0, 32);
        const partPath = path.join(uploadTempDir(store), `upload-${key}.part`);

        if (chunkIndex === 0) await fsp.rm(partPath, { force: true });
        const exists = fs.existsSync(partPath);
        const priorSize = exists ? (await fsp.stat(partPath)).size : 0;
        if (chunkIndex > 0 && !exists) {
          throw new HttpError(409, "UPLOAD_GAP", "Previous chunk is missing; restart the upload from chunk 0");
        }
        if (priorSize !== chunkOffset) {
          throw new HttpError(409, "UPLOAD_OFFSET_MISMATCH", `Expected chunk offset ${priorSize}, got ${chunkOffset}`, {
            expectedOffset: priorSize,
          });
        }
        if (priorSize >= maxFileBytes) {
          throw new HttpError(413, "PAYLOAD_TOO_LARGE", `Artifact exceeds ${maxFileBytes} bytes per-file limit`);
        }

        const written = await streamRequestToFile(req, partPath, maxFileBytes - priorSize);
        const receivedBytes = priorSize + written;

        if (!final) {
          return sendJson(res, 202, {
            uploadId: uploadIdRaw,
            chunkIndex,
            receivedBytes,
            nextOffset: receivedBytes,
          }, corsHeaders);
        }

        const { artifact, blobReused } = await store.persistArtifactFromFile({
          runId,
          name,
          type,
          filePath: partPath,
          meta: { source: "streamed-upload" },
        });
        return sendJson(res, 201, { artifact, blobReused }, corsHeaders);
      }

      if (pathname === "/api/runs") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { runs: await store.listRuns(query) }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          const actor = actorFrom(user, body.actor);
          const run = await store.persistRun({ ...body, actor });
          const evaluated = await evaluateAndNotifyRun(run);
          sse.emit("run.ingested", {
            runId: evaluated.run.id,
            projectId: evaluated.run.projectId,
            blockId: evaluated.run.blockId,
            stage: evaluated.run.stage,
            status: evaluated.run.status,
            gateStatus: evaluated.run.gateStatus || null,
            actor,
          });
          return sendJson(res, 201, { run: evaluated.run, gateReport: evaluated.gateReport }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const artifactContentMatch = /^\/api\/runs\/([^/]+)\/artifacts\/([^/]+)\/content$/.exec(pathname);
      if (artifactContentMatch) {
        if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        requireRole(user, "viewer");
        const runId = decodeURIComponent(artifactContentMatch[1]);
        const artifactId = decodeURIComponent(artifactContentMatch[2]);
        const { artifact, bytes } = await store.loadArtifactBytes(artifactId);
        if (artifact.runId !== runId) {
          throw new HttpError(404, "NOT_FOUND", `Artifact ${artifactId} does not belong to run ${runId}`);
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.byteLength,
          "X-Artifact-Sha256": artifact.sha256,
          ...corsHeaders,
        });
        res.end(bytes);
        return;
      }

      // Artifact content by artifact id (used by the unified data source; the
      // run-scoped route above stays for explicit run/artifact pairing).
      const artifactMatch = /^\/api\/artifacts\/([^/]+)\/content$/.exec(pathname);
      if (artifactMatch) {
        if (method !== "GET") throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        requireRole(user, "viewer");
        const artifactId = decodeURIComponent(artifactMatch[1]);
        const { artifact, bytes } = await store.loadArtifactBytes(artifactId);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.byteLength,
          "X-Artifact-Sha256": artifact.sha256,
          ...corsHeaders,
        });
        res.end(bytes);
        return;
      }

      const runMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
      if (runMatch) {
        const id = decodeURIComponent(runMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { run: await store.loadRun(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          const updated = await store.updateRun(id, body);
          const evaluated = body.status || body.metrics
            ? await evaluateAndNotifyRun(updated)
            : { run: await store.loadRun(updated.id), gateReport: null };
          return sendJson(res, 200, { run: evaluated.run, gateReport: evaluated.gateReport }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteRun(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Baselines ----
      if (pathname === "/api/baselines") {
        if (method === "GET") {
          requireRole(user, "viewer");
          if (query.blockId && query.stage) {
            const baseline = await store.getBaseline(query.blockId, query.stage);
            return sendJson(res, 200, { baseline }, corsHeaders);
          }
          return sendJson(res, 200, { baselines: await store.listBaselines(query) }, corsHeaders);
        }
        if (method === "POST" || method === "PUT") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          const actor = actorFrom(user, body.actor);
          const baseline = await store.setBaseline({ ...body, actor });
          sse.emit("baseline.updated", {
            blockId: baseline.blockId,
            stage: baseline.stage,
            runId: baseline.runId,
            actor,
          });
          return sendJson(res, 200, { baseline }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          if (!query.blockId || !query.stage) {
            throw new HttpError(400, "VALIDATION", "blockId and stage query parameters are required");
          }
          const cleared = await store.clearBaseline(query.blockId, query.stage);
          return sendJson(res, 200, { cleared, blockId: query.blockId, stage: query.stage }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Targets / Gate Configs ----
      if (pathname === "/api/targets") {
        if (method === "GET") {
          requireRole(user, "viewer");
          if (query.blockId && query.stage) {
            const target = await store.getGateConfig(query.blockId, query.stage);
            return sendJson(res, 200, { target, gateConfig: target }, corsHeaders);
          }
          return sendJson(res, 200, { targets: await store.listTargets(query) }, corsHeaders);
        }
        if (method === "POST" || method === "PUT") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          const target = await store.setGateConfig(body);
          return sendJson(res, 200, { target, gateConfig: target }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          if (!query.blockId || !query.stage) {
            throw new HttpError(400, "VALIDATION", "blockId and stage query parameters are required");
          }
          const cleared = await store.clearTargets(query.blockId, query.stage);
          return sendJson(res, 200, { cleared, blockId: query.blockId, stage: query.stage }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Waivers ----
      if (pathname === "/api/waivers") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { waivers: await store.listWaivers(query) }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          const actor = actorFrom(user, body.approvedBy || body.actor);
          const waiver = await store.createWaiver({ ...body, approvedBy: actor, actor });
          await store.appendAuditEvent({
            blockId: waiver.blockId,
            stage: waiver.stage,
            runId: waiver.runId,
            action: "WAIVER_CREATED",
            newState: { waiverId: waiver.id, metric: waiver.metric, code: waiver.code, check: waiver.check },
            reason: waiver.reason,
            actor,
          });
          sse.emit("waiver.created", { waiverId: waiver.id, metric: waiver.metric, actor });
          return sendJson(res, 201, { waiver }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const waiverMatch = /^\/api\/waivers\/([^/]+)$/.exec(pathname);
      if (waiverMatch) {
        const id = decodeURIComponent(waiverMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { waiver: await store.getWaiver(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          const prev = await store.getWaiver(id);
          const waiver = await store.updateWaiver(id, body);
          const actor = actorFrom(user, body.actor);
          await store.appendAuditEvent({
            blockId: waiver.blockId,
            stage: waiver.stage,
            runId: waiver.runId,
            action: "WAIVER_UPDATED",
            previousState: { status: prev.status },
            newState: { status: waiver.status },
            reason: body.reason || waiver.reason,
            actor,
          });
          sse.emit("waiver.updated", { waiverId: waiver.id, status: waiver.status, actor });
          return sendJson(res, 200, { waiver }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteWaiver(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Workflow: promote & audit ----
      if (pathname === "/api/workflow/promote") {
        if (method !== "POST") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        }
        requireRole(user, "lead");
        const body = await readJsonBody(req, maxBodyBytes);
        if (!body.runId) {
          throw new HttpError(400, "VALIDATION", "runId is required");
        }
        const run = await store.loadRun(body.runId);
        const blockId = body.blockId || run.blockId;
        const stage = body.stage || run.stage;
        if (!blockId || !stage) {
          throw new HttpError(400, "VALIDATION", "blockId and stage are required");
        }

        const baseline = await store.getBaseline(blockId, stage);
        const baselineRun = baseline
          ? await store.loadRun(baseline.runId).catch(() => null)
          : null;
        const config = await store.getGateConfig(blockId, stage);
        const p = normalizePolicy(
          body.policy !== undefined && body.policy !== null
            ? body.policy
            : (config && config.policy) || {}
        );
        const waivers = await store.listWaivers({ blockId, stage, status: "active" });
        const wf = evaluateWorkflow({ run, baselineRun, config, policy: p, waivers });
        const evidence = gateEvidenceOf(wf.report);
        const actor = actorFrom(user, body.actor);
        const trimmedReason = body.reason && String(body.reason).trim() ? String(body.reason).trim() : "";
        const previousState = { baselineRunId: baselineRun ? baselineRun.id : null };

        await store.appendAuditEvent({
          blockId,
          stage,
          runId: run.id,
          action: "BASELINE_PROMOTION_REQUESTED",
          previousState,
          reason: trimmedReason || "manual promotion",
          actor,
          baselineRunId: wf.baselineRunId,
        });

        if (previousState.baselineRunId === run.id) {
          return sendJson(res, 200, {
            promoted: false,
            alreadyBaseline: true,
            baseline,
            ...wf,
            gateSummary: evidence,
          }, corsHeaders);
        }

        if (run.status !== "completed") {
          await store.appendAuditEvent({
            blockId,
            stage,
            runId: run.id,
            action: "BASELINE_PROMOTION_BLOCKED",
            previousState,
            newState: previousState,
            reason: wf.reasons.join(" "),
            actor,
            baselineRunId: wf.baselineRunId,
            gateSummary: evidence,
          });
          return sendJson(res, 200, {
            promoted: false,
            ...wf,
            gateSummary: evidence,
          }, corsHeaders);
        }

        if (wf.baselineEligible) {
          const nextBaseline = await store.setBaseline({
            blockId,
            stage,
            runId: run.id,
            reason: trimmedReason || "gates passed",
            actor,
            gateStatus: wf.gateStatus,
            promotionType: "promotion",
          });
          await store.appendAuditEvent({
            blockId,
            stage,
            runId: run.id,
            action: "BASELINE_PROMOTED",
            previousState,
            newState: { baselineRunId: run.id },
            reason: trimmedReason || "gates passed",
            actor,
            baselineRunId: wf.baselineRunId,
            gateSummary: evidence,
          });
          sse.emit("baseline.promoted", {
            blockId,
            stage,
            runId: run.id,
            previousBaselineRunId: previousState.baselineRunId,
            actor,
          });
          return sendJson(res, 200, {
            promoted: true,
            baseline: nextBaseline,
            ...wf,
            gateSummary: evidence,
          }, corsHeaders);
        }

        if (body.override) {
          if (p.requireOverrideReason && !trimmedReason) {
            await store.appendAuditEvent({
              blockId,
              stage,
              runId: run.id,
              action: "BASELINE_PROMOTION_BLOCKED",
              previousState,
              newState: previousState,
              reason: "override requested without a reason (requireOverrideReason)",
              actor,
              baselineRunId: wf.baselineRunId,
              gateSummary: evidence,
            });
            throw new HttpError(
              400,
              "VALIDATION",
              "A non-empty reason is required to override a blocked baseline promotion (policy.requireOverrideReason)."
            );
          }

          const nextBaseline = await store.setBaseline({
            blockId,
            stage,
            runId: run.id,
            reason: trimmedReason || "override",
            actor,
            gateStatus: wf.gateStatus,
            promotionType: "override",
          });
          await store.appendAuditEvent({
            blockId,
            stage,
            runId: run.id,
            action: "BASELINE_OVERRIDE",
            previousState,
            newState: { baselineRunId: run.id },
            reason: trimmedReason || "override",
            actor,
            baselineRunId: wf.baselineRunId,
            gateSummary: evidence,
          });
          sse.emit("baseline.override", {
            blockId,
            stage,
            runId: run.id,
            previousBaselineRunId: previousState.baselineRunId,
            actor,
            reason: trimmedReason || "override",
          });
          const webhookDeliveries = await webhooks.dispatch(WEBHOOK_EVENTS.BASELINE_OVERRIDE, {
            projectId: run.projectId,
            designId: run.designId,
            blockId,
            stage,
            runId: run.id,
            previousBaselineRunId: previousState.baselineRunId,
            status: wf.gateStatus,
            actor,
            reason: trimmedReason || "override",
          });
          return sendJson(res, 200, {
            promoted: true,
            override: true,
            baseline: nextBaseline,
            webhookDeliveries,
            ...wf,
            gateSummary: evidence,
          }, corsHeaders);
        }

        await store.appendAuditEvent({
          blockId,
          stage,
          runId: run.id,
          action: "BASELINE_PROMOTION_BLOCKED",
          previousState,
          newState: previousState,
          reason: wf.reasons.join(" "),
          actor,
          baselineRunId: wf.baselineRunId,
          gateSummary: evidence,
        });
        return sendJson(res, 200, {
          promoted: false,
          ...wf,
          gateSummary: evidence,
        }, corsHeaders);
      }

      if (pathname === "/api/workflow/audit") {
        if (method !== "GET") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        }
        requireRole(user, "viewer");
        const events = await store.listAuditEvents(query);
        return sendJson(res, 200, { events }, corsHeaders);
      }

      // ---- Experiments ----
      if (pathname === "/api/experiments") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { experiments: await store.listExperiments(query) }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 201, { experiment: await store.createExperiment(body) }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const expMatch = /^\/api\/experiments\/([^/]+)$/.exec(pathname);
      if (expMatch) {
        const id = decodeURIComponent(expMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          const experiment = await store.getExperiment(id);
          if (query.includeRuns === "true") {
            const runs = [];
            const missingRunIds = [];
            for (const rid of experiment.runIds || []) {
              const r = await store.loadRun(rid).catch(() => null);
              if (r) runs.push(r);
              else missingRunIds.push(rid);
            }
            const baselineRun = experiment.baselineRunId
              ? await store.loadRun(experiment.baselineRunId).catch(() => null)
              : null;
            const analysis = analyzeExperiments({
              runs,
              baselineRun,
              groupName: experiment.name,
            });
            return sendJson(res, 200, { experiment, runs, missingRunIds, analysis }, corsHeaders);
          }
          return sendJson(res, 200, { experiment }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "engineer");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 200, { experiment: await store.updateExperiment(id, body) }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteExperiment(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      // ---- Webhooks ----
      if (pathname === "/api/webhooks/test") {
        if (method !== "POST") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        }
        requireRole(user, "lead");
        const body = await readJsonBody(req, maxBodyBytes);
        if (body.url) {
          const result = await webhooks.testWebhook(
            {
              id: "adhoc",
              url: body.url,
              format: body.format || "json",
              secret: body.secret,
              headers: body.headers,
              enabled: true,
            },
            body.payload || {}
          );
          return sendJson(res, 200, { results: [result] }, corsHeaders);
        }
        const results = await webhooks.dispatch(WEBHOOK_EVENTS.TEST, {
          actor: actorFrom(user, body.actor),
          status: "TEST",
          reason: "Test notification from VLSI Hub",
          ...(body.payload || {}),
        });
        return sendJson(res, 200, { results }, corsHeaders);
      }

      const webhookTestMatch = /^\/api\/webhooks\/([^/]+)\/test$/.exec(pathname);
      if (webhookTestMatch) {
        if (method !== "POST") {
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
        }
        requireRole(user, "lead");
        const id = decodeURIComponent(webhookTestMatch[1]);
        const webhook = await store.getWebhook(id);
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await webhooks.testWebhook(webhook, {
          actor: actorFrom(user, body.actor),
          ...(body.payload || {}),
        });
        return sendJson(res, 200, { result, results: [result] }, corsHeaders);
      }

      if (pathname === "/api/webhooks") {
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { webhooks: await store.listWebhooks() }, corsHeaders);
        }
        if (method === "POST") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 201, { webhook: await store.createWebhook(body) }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      const webhookMatch = /^\/api\/webhooks\/([^/]+)$/.exec(pathname);
      if (webhookMatch) {
        const id = decodeURIComponent(webhookMatch[1]);
        if (method === "GET") {
          requireRole(user, "viewer");
          return sendJson(res, 200, { webhook: await store.getWebhook(id) }, corsHeaders);
        }
        if (method === "PATCH") {
          requireRole(user, "lead");
          const body = await readJsonBody(req, maxBodyBytes);
          return sendJson(res, 200, { webhook: await store.updateWebhook(id, body) }, corsHeaders);
        }
        if (method === "DELETE") {
          requireRole(user, "lead");
          await store.deleteWebhook(id);
          return sendJson(res, 200, { deleted: true, id }, corsHeaders);
        }
        throw new HttpError(405, "METHOD_NOT_ALLOWED", `Method ${method} not allowed`);
      }

      throw new HttpError(404, "NOT_FOUND", `Route not found: ${method} ${pathname}`);
    } catch (err) {
      const mapped = mapError(err);
      if (!res.headersSent) {
        sendJson(res, mapped.status, {
          error: {
            code: mapped.code,
            message: mapped.message,
            ...(mapped.details !== undefined ? { details: mapped.details } : {}),
          },
        }, corsHeaders);
      }
    }
  };
}
