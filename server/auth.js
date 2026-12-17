// Token + SSO header Auth & RBAC for VLSI Hub Team Backend.
// Pure Node built-ins (node:crypto).
//
// Roles (lowest to highest): viewer < engineer < lead < admin
//
// Modes:
//  - Local / dev mode (default when no tokens and no SSO configured, and
//    rbacEnabled !== true): anonymous requests act as local admin so zero-config
//    workstations work immediately.
//  - Token mode: Bearer <token> or X-API-Key <token> (or ?token= for EventSource)
//    verified via constant-time SHA-256 comparison.
//  - SSO reverse-proxy mode: honors X-Forwarded-User / X-Forwarded-Role ONLY
//    when sso.enabled === true (and optional trustedProxies matches).

import crypto from "node:crypto";

export const ROLES = ["viewer", "engineer", "lead", "admin"];
export const ROLE_LEVEL = {
  viewer: 1,
  engineer: 2,
  lead: 3,
  admin: 4,
};

function tokenDigest(tok) {
  return crypto.createHash("sha256").update(String(tok)).digest();
}

function normalizeRole(role, fallback = "viewer") {
  const r = String(role || "").trim().toLowerCase();
  return ROLES.includes(r) ? r : fallback;
}

function normalizeTokens(tokens) {
  const list = [];
  if (!tokens) return list;
  if (Array.isArray(tokens)) {
    for (const item of tokens) {
      if (!item || !item.token) continue;
      list.push({
        digest: tokenDigest(item.token),
        userId: String(item.userId || item.id || item.name || "user"),
        name: String(item.name || item.userId || "token-user"),
        email: item.email ? String(item.email) : undefined,
        role: normalizeRole(item.role, "engineer"),
      });
    }
    return list;
  }
  if (typeof tokens === "object") {
    for (const [tok, info] of Object.entries(tokens)) {
      if (!tok) continue;
      const entry = typeof info === "string" ? { role: info, name: info } : (info || {});
      list.push({
        digest: tokenDigest(tok),
        userId: String(entry.userId || entry.id || entry.name || "user"),
        name: String(entry.name || entry.userId || "token-user"),
        email: entry.email ? String(entry.email) : undefined,
        role: normalizeRole(entry.role, "engineer"),
      });
    }
  }
  return list;
}

function extractToken(req, urlObj) {
  const authHeader = req && req.headers && req.headers.authorization;
  if (typeof authHeader === "string") {
    const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (m && m[1]) return m[1].trim();
  }
  const apiKey = req && req.headers && req.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.trim()) {
    return apiKey.trim();
  }
  if (urlObj && urlObj.searchParams) {
    const qTok = urlObj.searchParams.get("token");
    if (qTok && qTok.trim()) return qTok.trim();
  }
  return null;
}

function headerValue(headers, name) {
  if (!headers) return null;
  const v = headers[String(name).toLowerCase()];
  if (Array.isArray(v)) return v[0] || null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function createAuth(config = {}) {
  const tokenEntries = normalizeTokens(config.tokens);
  const ssoCfg = config.sso && typeof config.sso === "object" ? config.sso : {};
  const ssoEnabled = !!ssoCfg.enabled;
  const userHeader = (ssoCfg.userHeader || "x-forwarded-user").toLowerCase();
  const roleHeader = (ssoCfg.roleHeader || "x-forwarded-role").toLowerCase();
  const emailHeader = (ssoCfg.emailHeader || "x-forwarded-email").toLowerCase();
  const defaultSsoRole = normalizeRole(ssoCfg.defaultRole, "viewer");
  const trustedProxies = Array.isArray(ssoCfg.trustedProxies) && ssoCfg.trustedProxies.length
    ? new Set(ssoCfg.trustedProxies.map(String))
    : null;

  const hasAuthMechanism = tokenEntries.length > 0 || ssoEnabled;
  const rbacEnabled = config.rbacEnabled !== undefined
    ? !!config.rbacEnabled
    : hasAuthMechanism;
  const mode = config.mode || (ssoEnabled ? "sso" : tokenEntries.length > 0 ? "token" : "local");
  const allowAnonymous = config.allowAnonymous !== undefined
    ? !!config.allowAnonymous
    : !rbacEnabled;

  function findTokenUser(rawToken) {
    const candidate = tokenDigest(rawToken);
    for (const entry of tokenEntries) {
      if (crypto.timingSafeEqual(candidate, entry.digest)) {
        return {
          id: entry.userId,
          name: entry.name,
          email: entry.email,
          role: entry.role,
          authMethod: "token",
        };
      }
    }
    return null;
  }

  function authenticate(req, urlObj) {
    const rawToken = extractToken(req, urlObj);
    if (rawToken) {
      const user = findTokenUser(rawToken);
      if (user) return { authenticated: true, user };
      return { authenticated: false, error: "Invalid API token" };
    }

    if (ssoEnabled) {
      const remoteAddr = req && req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : "";
      if (trustedProxies && !trustedProxies.has(remoteAddr)) {
        return { authenticated: false, error: "Untrusted proxy for SSO headers" };
      }
      const ssoUser = headerValue(req.headers, userHeader);
      if (ssoUser) {
        const ssoRoleRaw = headerValue(req.headers, roleHeader);
        const ssoEmail = headerValue(req.headers, emailHeader);
        return {
          authenticated: true,
          user: {
            id: ssoUser,
            name: ssoUser,
            email: ssoEmail || undefined,
            role: normalizeRole(ssoRoleRaw, defaultSsoRole),
            authMethod: "sso",
          },
        };
      }
    }

    if (allowAnonymous) {
      return {
        authenticated: true,
        user: {
          id: "local",
          name: "local-dev",
          role: rbacEnabled ? "viewer" : "admin",
          authMethod: "local",
        },
      };
    }

    return { authenticated: false, error: "Authentication required" };
  }

  function hasRole(user, minRole) {
    if (!rbacEnabled) return true;
    if (!user) return false;
    const have = ROLE_LEVEL[user.role] || 0;
    const need = ROLE_LEVEL[minRole] || 99;
    return have >= need;
  }

  return {
    mode,
    rbacEnabled,
    ssoEnabled,
    allowAnonymous,
    authenticate,
    hasRole,
  };
}
