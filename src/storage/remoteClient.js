// Browser-compatible Remote Storage Client for VLSI Hub Team Backend.
// Pure ESM, zero Node dependencies. Wraps fetch + EventSource.

export class RemoteClientError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "RemoteClientError";
    this.status = status;
    this.code = code || "REMOTE_ERROR";
    if (details !== undefined) this.details = details;
  }
}

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

const DEFAULT_SSE_EVENTS = [
  "connected",
  "run.ingested",
  "gate.evaluated",
  "baseline.promoted",
  "baseline.override",
  "baseline.updated",
  "waiver.created",
  "waiver.updated",
];

/**
 * Create a client for the VLSI Hub Team Backend API.
 *
 * @param {object} config
 * @param {string} config.baseUrl  Base server URL, e.g. "http://localhost:8787"
 * @param {string} [config.token]  Bearer API token
 * @param {Function} [config.fetch]  Optional fetch implementation (defaults to globalThis.fetch)
 * @param {Function} [config.EventSource]  Optional EventSource constructor
 */
export function createRemoteClient({
  baseUrl,
  token,
  fetch: customFetch,
  EventSource: customEventSource,
} = {}) {
  if (!baseUrl || typeof baseUrl !== "string") {
    throw new Error("createRemoteClient requires baseUrl");
  }
  const root = baseUrl.replace(/\/+$/, "");
  const fetchFn = customFetch || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("fetch is unavailable in this environment");
  }

  let authToken = token || null;

  function setToken(nextToken) {
    authToken = nextToken || null;
  }

  async function request(method, path, { body, query, headers = {} } = {}) {
    const url = `${root}${path}${query ? buildQuery(query) : ""}`;
    const reqHeaders = { ...headers };
    if (authToken) reqHeaders.Authorization = `Bearer ${authToken}`;
    const init = { method, headers: reqHeaders };
    if (body !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const res = await fetchFn(url, init);
    const contentType = res.headers && typeof res.headers.get === "function"
      ? (res.headers.get("content-type") || "")
      : "";
    const isJson = contentType.includes("application/json");
    const data = isJson ? await res.json().catch(() => null) : await res.text().catch(() => null);

    if (!res.ok) {
      const errObj = data && data.error ? data.error : {};
      throw new RemoteClientError(
        res.status,
        errObj.code || `HTTP_${res.status}`,
        errObj.message || (typeof data === "string" && data) || `Request failed with status ${res.status}`,
        data
      );
    }
    return data;
  }

  return {
    baseUrl: root,
    setToken,

    // Health & Auth
    health() {
      return request("GET", "/api/health");
    },
    authMe() {
      return request("GET", "/api/auth/me");
    },

    // Projects
    async listProjects() {
      const res = await request("GET", "/api/projects");
      return res.projects || [];
    },
    async createProject(data) {
      const res = await request("POST", "/api/projects", { body: data });
      return res.project;
    },
    async getProject(id) {
      const res = await request("GET", `/api/projects/${encodeURIComponent(id)}`);
      return res.project;
    },
    async updateProject(id, patch) {
      const res = await request("PATCH", `/api/projects/${encodeURIComponent(id)}`, { body: patch });
      return res.project;
    },
    deleteProject(id) {
      return request("DELETE", `/api/projects/${encodeURIComponent(id)}`);
    },

    // Designs
    async listDesigns(projectId) {
      const res = await request("GET", "/api/designs", { query: { projectId } });
      return res.designs || [];
    },
    async createDesign(data) {
      const res = await request("POST", "/api/designs", { body: data });
      return res.design;
    },
    async getDesign(id) {
      const res = await request("GET", `/api/designs/${encodeURIComponent(id)}`);
      return res.design;
    },
    async updateDesign(id, patch) {
      const res = await request("PATCH", `/api/designs/${encodeURIComponent(id)}`, { body: patch });
      return res.design;
    },
    deleteDesign(id) {
      return request("DELETE", `/api/designs/${encodeURIComponent(id)}`);
    },

    // Blocks
    async listBlocks(designId) {
      const res = await request("GET", "/api/blocks", { query: { designId } });
      return res.blocks || [];
    },
    async createBlock(data) {
      const res = await request("POST", "/api/blocks", { body: data });
      return res.block;
    },
    async getBlock(id) {
      const res = await request("GET", `/api/blocks/${encodeURIComponent(id)}`);
      return res.block;
    },
    async updateBlock(id, patch) {
      const res = await request("PATCH", `/api/blocks/${encodeURIComponent(id)}`, { body: patch });
      return res.block;
    },
    deleteBlock(id) {
      return request("DELETE", `/api/blocks/${encodeURIComponent(id)}`);
    },

    // Runs & Ingestion
    async listRuns(filter = {}) {
      const res = await request("GET", "/api/runs", { query: filter });
      return res.runs || [];
    },
    async getRun(id) {
      const res = await request("GET", `/api/runs/${encodeURIComponent(id)}`);
      return res.run;
    },
    async persistRun(run) {
      const res = await request("POST", "/api/runs", { body: run });
      return res.run;
    },
    ingestRun(payload) {
      return request("POST", "/api/runs/ingest", { body: payload });
    },
    async updateRun(id, patch) {
      const res = await request("PATCH", `/api/runs/${encodeURIComponent(id)}`, { body: patch });
      return res.run;
    },
    deleteRun(id) {
      return request("DELETE", `/api/runs/${encodeURIComponent(id)}`);
    },
    async updateRunTags(id, tags) {
      const res = await request("PATCH", `/api/runs/${encodeURIComponent(id)}`, { body: { tags } });
      return res.run;
    },
    async listArtifactsByRun(runId) {
      const res = await request("GET", `/api/runs/${encodeURIComponent(runId)}`);
      return (res.run && res.run.artifacts) || [];
    },
    async loadArtifactBytes(id) {
      const url = `${root}/api/artifacts/${encodeURIComponent(id)}/content`;
      const headers = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetchFn(url, { headers });
      if (!res.ok) {
        throw new RemoteClientError(res.status, `HTTP_${res.status}`, `Artifact content request failed (${res.status})`);
      }
      const buf = await res.arrayBuffer();
      const sha256 = res.headers && typeof res.headers.get === "function" ? res.headers.get("x-artifact-sha256") : null;
      return { artifact: { id, sha256 }, bytes: new Uint8Array(buf) };
    },

    // Baselines
    async listBaselines(blockId) {
      const res = await request("GET", "/api/baselines", { query: { blockId } });
      return res.baselines || [];
    },
    async getBaseline(blockId, stage) {
      const res = await request("GET", "/api/baselines", { query: { blockId, stage } });
      return res.baseline || null;
    },
    async setBaseline(data) {
      const res = await request("PUT", "/api/baselines", { body: data });
      return res.baseline;
    },
    clearBaseline(blockId, stage) {
      return request("DELETE", "/api/baselines", { query: { blockId, stage } });
    },

    // Targets / Gate Configs
    async listTargets(blockId) {
      const res = await request("GET", "/api/targets", { query: { blockId } });
      return res.targets || [];
    },
    async getTargets(blockId, stage) {
      const res = await request("GET", "/api/targets", { query: { blockId, stage } });
      return res.target || null;
    },
    async getGateConfig(blockId, stage) {
      const res = await request("GET", "/api/targets", { query: { blockId, stage } });
      return res.gateConfig || res.target || null;
    },
    async setGateConfig(data) {
      const res = await request("PUT", "/api/targets", { body: data });
      return res.gateConfig || res.target;
    },
    clearTargets(blockId, stage) {
      return request("DELETE", "/api/targets", { query: { blockId, stage } });
    },

    // Waivers
    async listWaivers(filter = {}) {
      const res = await request("GET", "/api/waivers", { query: filter });
      return res.waivers || [];
    },
    async createWaiver(data) {
      const res = await request("POST", "/api/waivers", { body: data });
      return res.waiver;
    },
    async getWaiver(id) {
      const res = await request("GET", `/api/waivers/${encodeURIComponent(id)}`);
      return res.waiver;
    },
    async updateWaiver(id, patch) {
      const res = await request("PATCH", `/api/waivers/${encodeURIComponent(id)}`, { body: patch });
      return res.waiver;
    },
    async revokeWaiver(id, { revokedBy, reason } = {}) {
      const res = await request("PATCH", `/api/waivers/${encodeURIComponent(id)}`, {
        body: { status: "revoked", revokedBy, reason },
      });
      return res.waiver;
    },
    deleteWaiver(id) {
      return request("DELETE", `/api/waivers/${encodeURIComponent(id)}`);
    },

    // Workflow & Audit
    promoteBaseline(data) {
      return request("POST", "/api/workflow/promote", { body: data });
    },
    async listAuditEvents(filter = {}) {
      const res = await request("GET", "/api/workflow/audit", { query: filter });
      return res.events || [];
    },

    // Experiments
    async listExperiments(filter = {}) {
      const res = await request("GET", "/api/experiments", { query: filter });
      return res.experiments || [];
    },
    async createExperiment(data) {
      const res = await request("POST", "/api/experiments", { body: data });
      return res.experiment;
    },
    getExperiment(id, { includeRuns = false } = {}) {
      return request("GET", `/api/experiments/${encodeURIComponent(id)}`, {
        query: includeRuns ? { includeRuns: "true" } : undefined,
      });
    },
    async updateExperiment(id, patch) {
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: patch });
      return res.experiment;
    },
    deleteExperiment(id) {
      return request("DELETE", `/api/experiments/${encodeURIComponent(id)}`);
    },
    async addExperimentRuns(id, runIds) {
      const { experiment } = await request("GET", `/api/experiments/${encodeURIComponent(id)}`);
      const merged = [...(experiment.runIds || []), ...(Array.isArray(runIds) ? runIds : [runIds])];
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: { runIds: merged } });
      return res.experiment;
    },
    async removeExperimentRun(id, runId) {
      const { experiment } = await request("GET", `/api/experiments/${encodeURIComponent(id)}`);
      const filtered = (experiment.runIds || []).filter((r) => r !== String(runId));
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: { runIds: filtered } });
      return res.experiment;
    },
    async setExperimentBaseline(id, runId) {
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: { baselineRunId: runId || null } });
      return res.experiment;
    },
    async setExperimentStatus(id, status) {
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: { status } });
      return res.experiment;
    },
    async setExperimentObjective(id, objective) {
      const res = await request("PATCH", `/api/experiments/${encodeURIComponent(id)}`, { body: { objective } });
      return res.experiment;
    },
    async loadExperimentRuns(id) {
      const res = await request("GET", `/api/experiments/${encodeURIComponent(id)}`, { query: { includeRuns: "true" } });
      return { experiment: res.experiment, runs: res.runs || [], missingRunIds: res.missingRunIds || [] };
    },

    // Webhooks
    async listWebhooks() {
      const res = await request("GET", "/api/webhooks");
      return res.webhooks || [];
    },
    async createWebhook(data) {
      const res = await request("POST", "/api/webhooks", { body: data });
      return res.webhook;
    },
    async updateWebhook(id, patch) {
      const res = await request("PATCH", `/api/webhooks/${encodeURIComponent(id)}`, { body: patch });
      return res.webhook;
    },
    deleteWebhook(id) {
      return request("DELETE", `/api/webhooks/${encodeURIComponent(id)}`);
    },
    testWebhook(id, payload = {}) {
      if (id) {
        return request("POST", `/api/webhooks/${encodeURIComponent(id)}/test`, { body: payload });
      }
      return request("POST", "/api/webhooks/test", { body: payload });
    },

    // SSE Live Subscription
    subscribeEvents(onEvent, { eventTypes = DEFAULT_SSE_EVENTS, onError, onOpen } = {}) {
      const ES = customEventSource || globalThis.EventSource;
      if (typeof ES !== "function") {
        throw new Error("EventSource is unavailable in this environment");
      }
      const query = authToken ? buildQuery({ token: authToken }) : "";
      const es = new ES(`${root}/api/events${query}`);

      const handle = (type, ev) => {
        if (typeof onEvent !== "function") return;
        let parsed = ev.data;
        try {
          parsed = JSON.parse(ev.data);
        } catch {
          // keep raw string
        }
        onEvent({ type, data: parsed, rawEvent: ev });
      };

      for (const type of eventTypes) {
        es.addEventListener(type, (ev) => handle(type, ev));
      }
      es.onmessage = (ev) => handle("message", ev);
      if (typeof onOpen === "function") es.onopen = onOpen;
      if (typeof onError === "function") es.onerror = onError;

      return () => es.close();
    },
  };
}
