// Signoff domains + explicit check configuration (docs/signoff-readiness.md
// §4, §12). Pure ESM - deterministic, no React, no AI.
//
// Required vs optional is EXPLICIT configuration - never inferred from the
// metric name. Count checks (drc, antenna, ...) have natural PASS/FAIL
// (0 vs > 0). Threshold/limit checks stay NOT_EVALUATED until the engineer
// configures a bound - the value is still reported.

export const DOMAIN_ORDER = ["TIMING", "PHYSICAL", "POWER", "CONSTRAINTS"];

export const DOMAIN_LABEL = {
  TIMING: "Timing",
  PHYSICAL: "Physical",
  POWER: "Power",
  CONSTRAINTS: "Constraints",
};

/**
 * Canonical check definitions per domain, in display order.
 * kind:
 *   count     - PASS iff value === 0 (no policy needed)
 *   slack     - PASS iff value >= 0 (ns)
 *   threshold - PASS iff value <= configured threshold; NOT_EVALUATED otherwise
 *   limit     - PASS iff value <= configured limit;    NOT_EVALUATED otherwise
 *   scenario  - scenario-coverage check (timing only)
 *   external  - evidence lives in an external tool (never fabricated here)
 */
export const CHECK_DEFS = {
  TIMING: {
    setup: { metric: "qor.wns", kind: "slack", unit: "ns" },
    hold: { metric: "timing.holdWns", kind: "slack", unit: "ns" },
    violatingPaths: { metric: "qor.nvp", kind: "count" },
    scenarioCoverage: { kind: "scenario" },
  },
  PHYSICAL: {
    drc: { metric: "physical.drcViolations", kind: "count" },
    antenna: { metric: "physical.antennaViolations", kind: "count" },
    congestion: { metric: "physical.congestionPct", kind: "threshold", thresholdKey: "congestionPct", unit: "%" },
    utilization: { metric: "physical.utilizationPct", kind: "threshold", thresholdKey: "utilizationPct", unit: "%" },
    wireLength: { metric: "physical.wireLength", kind: "threshold", thresholdKey: "wireLength", unit: "µm" },
    area: { metric: "qor.area", kind: "threshold", thresholdKey: "area", unit: "µm²" },
  },
  POWER: {
    dynamicPower: { metric: "qor.dynamicPower", kind: "limit", limitKey: "dynamicPower", unit: "mW" },
    leakagePower: { metric: "qor.leakagePower", kind: "limit", limitKey: "leakagePower", unit: "µW" },
    irDrop: { metric: "signoff.irDropMax", kind: "limit", limitKey: "irDropMax", unit: "V" },
  },
  CONSTRAINTS: {
    constraintHealth: { kind: "external", externalTool: "Ṛta" },
  },
};

/**
 * Default signoff configuration. Explicit and overridable; nothing is
 * inferred. The default reflects the current adapter evidence (docs/
 * signoff-evidence.md): DRC/antenna are required physical checks (antenna is
 * UNAVAILABLE today → INCOMPLETE until an adapter exists - honest), IR drop
 * is required power evidence (UNAVAILABLE today for the same reason), and no
 * threshold/limit policy is invented for congestion/utilization/wirelength/
 * area/power magnitudes.
 */
export const DEFAULT_SIGNOFF_CONFIG = {
  policy: { onMissingRequired: "INCOMPLETE" },
  timing: {
    required: ["setup", "hold"],
    optional: ["violatingPaths"],
    requiredScenarios: [],
  },
  physical: {
    required: ["drc", "antenna"],
    optional: ["congestion", "utilization", "wireLength", "area"],
    thresholds: {},
  },
  power: {
    required: ["irDrop"],
    optional: ["dynamicPower", "leakagePower"],
    limits: {},
  },
  constraints: {
    required: [],
    optional: [],
    externalTool: "Ṛta",
    status: "EXTERNAL",
  },
};

const DEFAULTS_AGAINST = { TIMING: "timing", PHYSICAL: "physical", POWER: "power", CONSTRAINTS: "constraints" };

/**
 * Deep-merge a user config over the defaults; validates check names against
 * CHECK_DEFS. Unknown checks produce errors (the caller decides whether to
 * fail) - deterministic, never silently ignored.
 */
export function normalizeConfig(config = {}) {
  const cfg = {
    policy: { ...DEFAULT_SIGNOFF_CONFIG.policy, ...((config && config.policy) || {}) },
    timing: { ...DEFAULT_SIGNOFF_CONFIG.timing, ...((config && config.timing) || {}) },
    physical: { ...DEFAULT_SIGNOFF_CONFIG.physical, ...((config && config.physical) || {}) },
    power: { ...DEFAULT_SIGNOFF_CONFIG.power, ...((config && config.power) || {}) },
    constraints: { ...DEFAULT_SIGNOFF_CONFIG.constraints, ...((config && config.constraints) || {}) },
  };

  cfg.timing.requiredScenarios = Array.isArray(cfg.timing.requiredScenarios) ? cfg.timing.requiredScenarios.slice() : [];
  cfg.physical.thresholds = { ...cfg.physical.thresholds };
  cfg.power.limits = { ...cfg.power.limits };

  // Scenario coverage is always visible: informational (optional) by default;
  // it becomes a REQUIRED check the moment requiredScenarios is configured.
  cfg.timing.optional = [...(cfg.timing.optional || []).filter((n) => n !== "scenarioCoverage")];
  if (cfg.timing.requiredScenarios.length) {
    cfg.timing.required = [...(cfg.timing.required || []).filter((n) => n !== "scenarioCoverage"), "scenarioCoverage"];
  } else {
    cfg.timing.optional.push("scenarioCoverage");
  }

  const errors = [];
  for (const domain of DOMAIN_ORDER) {
    const key = DEFAULTS_AGAINST[domain];
    const defs = CHECK_DEFS[domain];
    for (const group of ["required", "optional"]) {
      const list = Array.isArray(cfg[key][group]) ? cfg[key][group] : [];
      for (const name of list) {
        if (!defs[name]) errors.push(`unknown ${domain} check "${name}"`);
      }
    }
    const required = new Set(cfg[key].required || []);
    for (const name of cfg[key].optional || []) {
      if (required.has(name)) errors.push(`${domain} check "${name}" listed as both required and optional`);
    }
  }
  if (cfg.policy.onMissingRequired !== "INCOMPLETE" && cfg.policy.onMissingRequired !== "FAIL") {
    errors.push(`policy.onMissingRequired must be INCOMPLETE or FAIL, got "${cfg.policy.onMissingRequired}"`);
  }
  return { config: cfg, errors };
}

export function checkOrder(config) {
  return (domain) => {
    const key = DEFAULTS_AGAINST[domain];
    const defs = CHECK_DEFS[domain];
    const required = new Set((config[key] && config[key].required) || []);
    const names = [...((config[key] && config[key].required) || []), ...((config[key] && config[key].optional) || [])];
    const out = [];
    const seen = new Set();
    for (const name of names) {
      if (seen.has(name) || !defs[name]) continue;
      seen.add(name);
      out.push({ name, def: defs[name], required: required.has(name) });
    }
    return out;
  };
}

export function requiredNames(config) {
  return (domain) => {
    const key = DEFAULTS_AGAINST[domain];
    return [...(((config && config[key]) && config[key].required) || [])];
  };
}

const SCENARIO_CAPABLE_CHECKS = {
  TIMING: new Set(["setup", "hold"]),
  POWER: new Set(["dynamicPower", "leakagePower", "irDrop"]),
};

/**
 * Return configured checks that are evaluated per-scenario when
 * run.scenarioMetrics is present.
 */
export function scenarioCheckOrder(config) {
  const order = checkOrder(config);
  return (domain) => {
    const allowed = SCENARIO_CAPABLE_CHECKS[domain];
    if (!allowed) return [];
    return order(domain).filter((c) => allowed.has(c.name));
  };
}
