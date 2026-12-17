// Shared connection, actor/RBAC identity, and file-download helpers for governance UI.
// Reads/persists `vlsi_hub_connection` in localStorage safely (tolerant of SSR/tests).

export const CONNECTION_STORAGE_KEY = "vlsi_hub_connection";

export const DEFAULT_ACTOR = {
  id: "local-user",
  name: "Local Engineer",
  role: "engineer",
};

export const RBAC_ROLES = ["viewer", "engineer", "lead", "admin"];

export function normalizeActorIdentity(actor, fallback = DEFAULT_ACTOR) {
  if (!actor) return { ...fallback };
  if (typeof actor === "string") {
    const s = actor.trim();
    if (!s) return { ...fallback };
    return { id: s, name: s, role: fallback.role || "engineer" };
  }
  if (typeof actor === "object") {
    const id = actor.id != null && String(actor.id).trim() ? String(actor.id).trim() : fallback.id;
    const name = actor.name != null && String(actor.name).trim() ? String(actor.name).trim() : id;
    const rawRole = actor.role != null ? String(actor.role).trim().toLowerCase() : "";
    const role = RBAC_ROLES.includes(rawRole) ? rawRole : (fallback.role || "engineer");
    return { id, name, role };
  }
  return { ...fallback };
}

export function loadConnectionConfig() {
  const defaults = {
    baseUrl: "http://localhost:8787",
    token: "",
    actor: { ...DEFAULT_ACTOR },
    authMethod: "local",
  };
  try {
    if (typeof localStorage === "undefined") return defaults;
    const raw = localStorage.getItem(CONNECTION_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return defaults;
    const url = parsed.baseUrl || parsed.serverUrl || defaults.baseUrl;
    const actorSource = parsed.actor || parsed.user || (parsed.actorName || parsed.actorRole
      ? { id: parsed.actorName || "local-user", name: parsed.actorName || "local-user", role: parsed.actorRole || "engineer" }
      : null);
    return {
      mode: parsed.mode === "remote" ? "remote" : "local",
      baseUrl: typeof url === "string" && url.trim() ? url.trim() : defaults.baseUrl,
      serverUrl: typeof url === "string" && url.trim() ? url.trim() : defaults.baseUrl,
      token: typeof parsed.token === "string" ? parsed.token : "",
      actor: normalizeActorIdentity(actorSource, DEFAULT_ACTOR),
      authMethod: typeof parsed.authMethod === "string" ? parsed.authMethod : "local",
    };
  } catch {
    return defaults;
  }
}

export function saveConnectionConfig(config) {
  const prev = loadConnectionConfig();
  const url = config && (config.baseUrl || config.serverUrl)
    ? String(config.baseUrl || config.serverUrl).trim()
    : prev.baseUrl || "http://localhost:8787";
  const actor = normalizeActorIdentity(config && config.actor, DEFAULT_ACTOR);
  const next = {
    mode: (config && config.mode) || prev.mode || "local",
    baseUrl: url,
    serverUrl: url,
    token: config && config.token !== undefined ? String(config.token) : prev.token,
    actor,
    actorName: actor.name || actor.id,
    actorRole: actor.role,
    authMethod: config && config.authMethod ? String(config.authMethod) : (prev.authMethod || "local"),
  };
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CONNECTION_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota/security errors in restricted environments
  }
  return next;
}

export function getCurrentActor() {
  return loadConnectionConfig().actor;
}

export function formatActorLabel(actor) {
  if (!actor) return "local-user";
  if (typeof actor === "string") return actor;
  if (typeof actor === "object") {
    const base = actor.name || actor.id || "local-user";
    return actor.role ? `${base} (${actor.role})` : base;
  }
  return String(actor);
}

export function downloadTextFile(content, filename, mimeType = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
