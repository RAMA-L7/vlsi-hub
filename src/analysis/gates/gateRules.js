// Gate configuration rules (docs/regression-gates.md §12–§14).
// Pure ESM - normalizes target/baseline config and enforces structured errors.

import { metricDirection } from "../comparison/metricDirections.js";

export const OPERATORS = [">=", ">", "<=", "<", "==", "!="];

/** Structured gate-config error (docs/regression-gates.md §24). */
export class GateConfigError extends Error {
  constructor({ code = "GATE_CONFIG_INVALID", metric, operator, value, blocking, message }) {
    super(message || "invalid gate configuration");
    this.name = "GateConfigError";
    this.code = code;
    this.metric = metric;
    this.operator = operator;
    this.value = value;
    this.blocking = blocking;
  }
}

export function applyOperator(actual, operator, expected) {
  switch (operator) {
    case ">=":
      return actual >= expected;
    case ">":
      return actual > expected;
    case "<=":
      return actual <= expected;
    case "<":
      return actual < expected;
    case "==":
      return actual === expected;
    case "!=":
      return actual !== expected;
    default:
      throw new GateConfigError({ operator, message: `unsupported operator: ${String(operator)}` });
  }
}

/**
 * Default operator for a metric, derived from its documented direction
 * (metricDirections.js is the single source of truth - never guessed):
 *   higher-is-better → >=  (a floor: WNS >= -0.1)
 *   lower-is-better  → <=  (a ceiling: area <= 12000)
 * Metrics without a defined direction have NO default operator.
 */
export function defaultOperator(metric) {
  const { better } = metricDirection(metric);
  if (better === "higher") return ">=";
  if (better === "lower") return "<=";
  return null;
}

/**
 * Normalize a targets map into sorted gate entries.
 * Accepted entries: number (legacy → default operator + blocking) or
 * { operator, value, blocking }. Anything else is a structured error.
 *
 * @returns {{ entries: Array, errors: Array<GateConfigError> }}
 */
export function normalizeTargets(targets) {
  const entries = [];
  const errors = [];
  if (!targets || typeof targets !== "object") return { entries, errors };
  for (const metric of Object.keys(targets).sort()) {
    const spec = targets[metric];
    let operator;
    let value;
    let blocking;
    if (typeof spec === "number") {
      operator = defaultOperator(metric);
      value = spec;
      blocking = true;
      if (!operator) {
        errors.push(
          new GateConfigError({
            metric,
            value,
            code: "GATE_NO_OPERATOR",
            message: `no default operator for "${metric}" (no defined direction); specify { operator, value } explicitly`,
          })
        );
        continue;
      }
    } else if (spec && typeof spec === "object") {
      operator = spec.operator;
      value = spec.value;
      blocking = spec.blocking !== false;
      if (!OPERATORS.includes(operator)) {
        errors.push(
          new GateConfigError({
            metric,
            operator,
            value,
            code: "GATE_BAD_OPERATOR",
            message: `operator "${String(operator)}" invalid for "${metric}"; expected one of ${OPERATORS.join(", ")}`,
          })
        );
        continue;
      }
      if (typeof value !== "number" || Number.isNaN(value)) {
        errors.push(
          new GateConfigError({
            metric,
            operator,
            value,
            code: "GATE_BAD_VALUE",
            message: `target value for "${metric}" must be a finite number`,
          })
        );
        continue;
      }
    } else {
      errors.push(
        new GateConfigError({
          metric,
          value: spec,
          code: "GATE_BAD_ENTRY",
          message: `target entry for "${metric}" must be a number or { operator, value, blocking }`,
        })
      );
      continue;
    }
    entries.push({ metric, operator, value, blocking });
  }
  entries.sort((a, b) => a.metric.localeCompare(b.metric));
  return { entries, errors };
}

/**
 * Normalize baseline rules into sorted entries. Each rule is
 * { metric, allowedRegression (absolute units), blocking? }. Direction comes
 * from metricDirections.js; a metric without a defined direction cannot be
 * judged for regression (structured error - never guessed).
 *
 * @returns {{ entries: Array, errors: Array<GateConfigError> }}
 */
export function normalizeBaselineRules(rules) {
  const entries = [];
  const errors = [];
  if (!Array.isArray(rules)) return { entries, errors };
  for (const r of rules) {
    if (!r || typeof r !== "object" || typeof r.metric !== "string") {
      errors.push(new GateConfigError({ code: "GATE_BAD_RULE", message: "baseline rule must be { metric, allowedRegression, blocking }" }));
      continue;
    }
    const allowed = typeof r.allowedRegression === "number" && !Number.isNaN(r.allowedRegression) ? r.allowedRegression : undefined;
    if (allowed === undefined) {
      errors.push(
        new GateConfigError({
          metric: r.metric,
          code: "GATE_BAD_REGRESSION",
          message: `baseline rule for "${r.metric}" requires a numeric allowedRegression (absolute units)`,
        })
      );
      continue;
    }
    if (allowed < 0) {
      errors.push(
        new GateConfigError({
          metric: r.metric,
          code: "GATE_BAD_REGRESSION",
          message: `baseline rule for "${r.metric}" must have allowedRegression >= 0`,
        })
      );
      continue;
    }
    const { better } = metricDirection(r.metric);
    if (!better) {
      errors.push(
        new GateConfigError({
          metric: r.metric,
          code: "GATE_NO_DIRECTION",
          message: `no defined direction for "${r.metric}"; a baseline rule cannot judge regression`,
        })
      );
      continue;
    }
    entries.push({ metric: r.metric, allowedRegression: allowed, blocking: r.blocking !== false });
  }
  entries.sort((a, b) => a.metric.localeCompare(b.metric));
  return { entries, errors };
}