// VLSI Hub adapter contract - shared types, stable keys, category inference.
// Mirrors docs/run-model.md §7-§8 and docs/adapters.md §2.
//
// This module is pure ESM with no React/UI dependencies so it can run under
// the Node test runner and later be ported to a server unchanged.

export const STAGE_KINDS = [
  "rtl", "synthesis", "floorplan", "placement", "cts", "routing", "sta", "signoff",
];

export const ARTIFACT_TYPES = [
  "log", "timing_rpt", "qor_rpt", "sdc", "def", "netlist", "metrics", "signoff_rpt",
];

// An EDA message code looks like ELAB-302, DZ-HDL-134, IMPSP-1045, OPT-110.
// Requires at least one hyphen so prose words ("Cannot", "Error") never match.
// Inner group is non-capturing so regex consumers get stable capture indices.
export const CODE_RE = /[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+/;

export const SEV_ALIAS = {
  error: "error", errors: "error",
  warning: "warning", warn: "warning",
  information: "info", info: "info",
  note: "note", fatal: "error",
};

const LEAD_PAREN = new RegExp(`^\\((${CODE_RE.source})\\)\\s*:?\\s*(.*)$`);
const LEAD_BRACKET = new RegExp(`^\\[(${CODE_RE.source})\\]\\s*(.*)$`);
const LEAD_BARE = new RegExp(`^(${CODE_RE.source})\\s*:?\\s+(.*)$`);
const TRAIL_PAREN = new RegExp(`^(.*?)\\s*\\((${CODE_RE.source})\\)\\s*\\.?\\s*$`);
const TRAIL_BRACKET = new RegExp(`^(.*?)\\s*\\[(${CODE_RE.source})\\]\\s*\\.?\\s*$`);

export function toNumber(v) {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  const n = parseFloat(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Normalized signoff scenario (run-model §8, signoff-readiness.md §5).
 * Preserves whatever scenario/mode/corner/voltage/temperature information a
 * report carries - never invented, never collapsed. The `name` is always the
 * original token; mode/voltageC/temperatureC are only set when the token
 * actually encodes them.
 *
 * Recognized shapes (heuristic, deterministic):
 *   "ss_0p72V_125C"  → mode ss, voltageC 0.72, temperatureC 125
 *   "SS/0.72V/125C"  → mode ss, voltageC 0.72, temperatureC 125
 *   "ff_0p88V_-40C"  → mode ff, voltageC 0.88, temperatureC -40
 *   "func_ss_1v00"   → mode ss, voltageC 1.00
 *   "scenario_foo"   → name only
 *   {name, mode, corner, voltageC, temperatureC} → normalized (pass-through)
 */
const VOLT_RE = /([+-]?\d+(?:\.\d+)?(?:p\d+)?)\s*[vV](?=[_\-\s/]|$)/;
const TEMP_RE = /([+-]?\d+(?:\.\d+)?)\s*[cC]°?\s*$/;
const MODE_RE = /^(?:[^_/]*[_\-\s]*)?(ss|ff|tt|fs|sf|worst|best|typical)(?=[_\-\s/]|$)/i;
export function normalizeScenario(raw) {
  if (!raw) return null;
  if (typeof raw === "object") {
    const name = String(raw.name || "");
    if (!name) return null;
    return {
      name,
      mode: raw.mode || null,
      corner: raw.corner || null,
      voltageC: typeof raw.voltageC === "number" && Number.isFinite(raw.voltageC) ? raw.voltageC : null,
      temperatureC: typeof raw.temperatureC === "number" && Number.isFinite(raw.temperatureC) ? raw.temperatureC : null,
    };
  }
  const s = String(raw).trim();
  if (!s) return null;
  const out = { name: s, mode: null, corner: null, voltageC: null, temperatureC: null };
  const volt = VOLT_RE.exec(s);
  if (volt) out.voltageC = toNumber(volt[1].replace(/p/g, "."));
  const temp = TEMP_RE.exec(s);
  if (temp) out.temperatureC = toNumber(temp[1]);
  const mode = MODE_RE.exec(s);
  if (mode) out.mode = mode[1].toLowerCase();
  return out;
}

/**
 * Deterministic identity for a scenario (name, uppercased, punctuation-stripped).
 */
export function scenarioKey(scenario) {
  const s = scenario && scenario.name ? scenario.name : "";
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Normalized message for stable issue identity (run-model §7.1).
 * Lowercases, strips pin/cell instance suffixes, collapses numbers, and
 * ignores punctuation. Deterministic - never depends on timestamps, line
 * numbers, random IDs, or message ordering.
 */
const PIN_PATH_RE = /\b[A-Za-z0-9_\[\]]+\/[A-Za-z0-9_\[\]]+\b/g;
const NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;
export function normalizeMessage(msg) {
  return String(msg || "")
    .toLowerCase()
    .replace(/["'`]/g, "")
    .replace(PIN_PATH_RE, "<pin>")
    .replace(NUMBER_RE, "#")
    .replace(/[^a-z0-9_#<> ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Issue.stableKey (run-model §7.1).
 * code wins when present; otherwise a normalized message. Same underlying
 * issue must produce the same key across runs; genuinely different issues
 * must not collapse onto one key.
 */
export function issueStableKey(issue) {
  if (issue.code) return issue.code;
  return normalizeMessage(issue.message);
}

/**
 * TimingPath.stableKey (run-model §8).
 * "startpoint|endpoint|clock" plus the scenario/corner when the report names
 * one - the logical path, not the textual report. Uppercased so casing
 * differences between tools/report revisions do not fragment a tracked path.
 * Single-corner data (no scenario) keeps the original three-part key, so
 * existing identities remain backward compatible.
 */
export function timingPathStableKey(path) {
  const start = String(path.startpoint || "").toUpperCase();
  const end = String(path.endpoint || "").toUpperCase();
  const clk = String(path.clock || "").toUpperCase();
  const base = `${start}|${end}|${clk}`;
  const sc = path.scenario ? scenarioKey({ name: path.scenario }) : "";
  // setup is the historical default, so only a non-setup path type extends
  // the key. Legacy setup paths therefore keep their exact old identity.
  const pt = String(path.pathType || "").toLowerCase();
  const typeSuffix = pt && pt !== "setup" ? `|${pt.toUpperCase()}` : "";
  return `${base}${sc ? `|${sc}` : ""}${typeSuffix}`;
}

/**
 * Category inference (adapters.md §5): explicit code map → message keywords.
 */
export function inferCategory(code, message) {
  if (code) {
    if (/^(TIM|OPT-001)/.test(code)) return "timing";
    if (/^ELAB/.test(code)) return "elaboration";
    if (/^(UID|GEN)/.test(code)) return "netlist";
    if (/^(DRC|ROUTE)/.test(code)) return "physical";
    if (/^OPT/.test(code)) return "optimization";
  }
  const ml = String(message || "").toLowerCase();
  if (/timing|slack|setup|hold|wns|tns/.test(ml)) return "timing";
  if (/clock|cdc|domain/.test(ml)) return "clock";
  if (/undriven|unresolved|module|fanout/.test(ml)) return "netlist";
  return null;
}

/**
 * Hoist an EDA code out of a message fragment.
 * Code may appear at the start - (CODE) : / [CODE] / bare CODE - or trailing
 * - msg (CODE) / msg [CODE]. Returns { code, message }.
 */
export function hoistCode(rest) {
  let r = String(rest || "").trim();
  if (!r) return { code: null, message: "" };

  let m = LEAD_PAREN.exec(r);
  if (m) return { code: m[1], message: m[2].trim() };
  m = LEAD_BRACKET.exec(r);
  if (m) return { code: m[1], message: m[2].trim() };
  m = LEAD_BARE.exec(r);
  if (m) return { code: m[1], message: m[2].trim() };

  m = TRAIL_PAREN.exec(r);
  if (m) return { code: m[2], message: m[1].trim() };
  m = TRAIL_BRACKET.exec(r);
  if (m) return { code: m[2], message: m[1].trim() };

  return { code: null, message: r };
}

const SCENARIO_LINE_RE = /^\s*Scenario\s*(?:[:=]\s*|\s+(?=['"]))(['"]?)([^'"\r\n]+?)\1\s*$/i;
const CORNER_BANNER_RE = /^=+\s*([A-Za-z0-9_.\-]+(?:\s+[A-Za-z0-9_.\-]+){0,3}\s+Corner)\s*=+$/im;

/**
 * Extract a scenario name from a standalone Scenario banner line
 * (`Scenario : ss_0p72V_125C`, `Scenario 'func_ss'`, etc.) or an OpenSTA
 * corner banner (`=== Typical Corner ===`).
 * Returns null when the line is not a scenario banner (never fabricates).
 */
export function parseScenarioName(line) {
  const s = String(line || "");
  const m = SCENARIO_LINE_RE.exec(s);
  if (m) {
    const raw = m[2].trim();
    if (!raw || /\s{2,}/.test(raw) || raw.startsWith("/")) return null;
    return raw;
  }
  const cm = CORNER_BANNER_RE.exec(s.trim());
  if (cm) {
    const raw = cm[1].trim();
    if (!raw || /\s{2,}/.test(raw)) return null;
    return raw;
  }
  return null;
}

/**
 * Split report text into scenario sections keyed by scenario name.
 * Preserves appearance order and merges repeated sections for the same
 * scenarioKey. Returns [] when no scenario banners exist.
 */
export function splitScenarioSections(text) {
  const lines = String(text || "").split(/\r?\n/);
  const sections = [];
  const byKey = new Map();
  let current = null;

  for (const line of lines) {
    const name = parseScenarioName(line);
    if (name) {
      const scenario = normalizeScenario(name);
      if (!scenario) continue;
      const key = scenarioKey(scenario);
      if (byKey.has(key)) {
        current = byKey.get(key);
      } else {
        current = { name: scenario.name, scenario, lines: [] };
        byKey.set(key, current);
        sections.push(current);
      }
      continue;
    }
    if (current) current.lines.push(line);
  }

  return sections.map((s) => ({ ...s, text: s.lines.join("\n") }));
}