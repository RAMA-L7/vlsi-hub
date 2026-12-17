// Ṛta external-tool configuration (docs/rta-integration.md).
// Pure ESM - no React, no browser globals, node-testable.
//
// Boundary (V1): Ṛta is an INDEPENDENT specialized product. VLSI Hub only
// launches it (new tab). No API, no iframe, no auth, no data sync, no
// duplicated SDC parsing. The URL is centralized HERE so the UI never
// hard-codes it; deployments may override via VITE_RTA_URL (Vite injects
// import.meta.env.VITE_* automatically - see index.js).

export const DEFAULT_RTA_URL =
  "https://rta-constraint-intelligence-294wudzqxdnhluyqk6eskp.streamlit.app/";

export const RTA_NAME = "Ṛta";
export const RTA_FULL_NAME = "Ṛta Constraint Intelligence";
export const RTA_DESCRIPTION =
  "Analyze SDC constraints with Ṛta - an external, specialized constraint-intelligence tool.";

// Landing-page capability checklist (display only; the engine lives in Ṛta).
export const RTA_CAPABILITIES = [
  "Constraint coverage",
  "Clock analysis",
  "Timing constraint checks",
  "Readiness analysis",
  "Constraint findings",
];

// Launch behavior: separate tab, never inherit opener access.
export const RTA_OPEN_TARGET = "_blank";
export const RTA_OPEN_REL = "noopener noreferrer";

/**
 * Resolve the Ṛta launch URL. Precedence: explicit (test/deployment override)
 * → envUrl (VITE_RTA_URL in the browser) → DEFAULT_RTA_URL. Blank/whitespace
 * values are ignored, so an empty env var never produces a dead link.
 *
 * @param {object} [opts]
 *   explicit: string   forced URL (tests, deployment configs)
 *   envUrl:   string   browser env override (import.meta.env.VITE_RTA_URL)
 * @returns {string}
 */
export function resolveRtaUrl({ explicit, envUrl } = {}) {
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  if (typeof envUrl === "string" && envUrl.trim()) return envUrl.trim();
  return DEFAULT_RTA_URL;
}