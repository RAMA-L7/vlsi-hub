// Gate result primitives (docs/regression-gates.md §9–§10).
// Pure ESM - shared by the evaluators, the classifier, and the CLI.

import { sourceLevel, sourceKind } from "../../ingestion/live/sourcePrecedence.js";
import { findMatchingWaiver, matchWaiversForRun, isWaiverActive } from "../signoff/waivers.js";

export const GATE_STATUS = {
  PASS: "PASS",
  FAIL: "FAIL",
  WAIVED: "WAIVED",
  NOT_EVALUATED: "NOT_EVALUATED",
};

export const GATE_TYPE = {
  TARGET: "TARGET",
  BASELINE: "BASELINE",
};

/**
 * Read a dotted metric key ("qor.wns") from the namespaced metrics model.
 * Missing / non-finite values return undefined (a gate never evaluates a
 * fabricated value, and never treats missing data as zero).
 */
export function metricValue(metrics, dottedKey) {
  if (!metrics || typeof metrics !== "object") return undefined;
  const idx = String(dottedKey).indexOf(".");
  if (idx < 0) return undefined;
  const ns = dottedKey.slice(0, idx);
  const name = dottedKey.slice(idx + 1);
  const group = metrics[ns];
  if (!group || typeof group !== "object") return undefined;
  const v = group[name];
  return typeof v === "number" && !Number.isNaN(v) ? v : undefined;
}

/**
 * Source provenance for a metric, for gate explanations (docs/regression-gates.md §8).
 * Live runs record metricSources on the run; static runs fall back to a
 * deterministic best-effort attribution from the run's artifacts (first
 * artifact of the highest-precedence type that could supply the metric).
 */
export function resolveMetricSource(run, dottedKey) {
  const idx = String(dottedKey).indexOf(".");
  const ns = idx >= 0 ? dottedKey.slice(0, idx) : dottedKey;
  const name = idx >= 0 ? dottedKey.slice(idx + 1) : null;
  const meta = run && run.metricSources;
  if (meta && name !== null && meta[ns] && meta[ns][name]) {
    return { ...meta[ns][name] };
  }
  const artifacts = Array.isArray(run && run.artifacts) ? run.artifacts : [];
  const wantType = ns === "qor" ? "qor_rpt" : ns === "timing" ? "timing_rpt" : ns === "physical" ? "physical_rpt" : null;
  if (wantType) {
    const exact = artifacts.filter((a) => a.type === wantType);
    if (exact.length) {
      return {
        sourceType: wantType,
        sourceKind: sourceKind(wantType),
        sourceLevel: sourceLevel(wantType),
        sourceArtifactId: exact[0].id || null,
      };
    }
  }
  const logs = artifacts.filter((a) => a.type === "log");
  if (logs.length) {
    return {
      sourceType: "log",
      sourceKind: sourceKind("log"),
      sourceLevel: sourceLevel("log"),
      sourceArtifactId: logs[0].id || null,
    };
  }
  if (artifacts.length) {
    return {
      sourceType: artifacts[0].type,
      sourceKind: sourceKind(artifacts[0].type),
      sourceLevel: sourceLevel(artifacts[0].type),
      sourceArtifactId: artifacts[0].id || null,
    };
  }
  return { sourceType: "unknown", sourceKind: sourceKind("unknown"), sourceLevel: sourceLevel("unknown"), sourceArtifactId: null };
}

export function formatDelta(n, digits = 3) {
  if (typeof n !== "number") return "n/a";
  const r = Math.round(n * 10 ** digits) / 10 ** digits;
  return `${r >= 0 ? "+" : ""}${r}`;
}

export function formatNumber(n, digits = 3) {
  if (typeof n !== "number" || Number.isNaN(n)) return "n/a";
  return String(Math.round(n * 10 ** digits) / 10 ** digits);
}

/**
 * Apply matching active waivers to failing gate results.
 * Passing and NOT_EVALUATED gates remain untouched.
 */
export function applyWaiversToGateResults(results, { waivers = [], run = null, now = Date.now() } = {}) {
  if (!Array.isArray(results) || !results.length) return results || [];
  if (!Array.isArray(waivers) || !waivers.length) return results;
  const active = run
    ? matchWaiversForRun({ waivers, run, now })
    : waivers.filter((w) => isWaiverActive(w, now));
  if (!active.length) return results;

  return results.map((r) => {
    if (!r || r.status !== GATE_STATUS.FAIL) return r;
    const w = findMatchingWaiver({
      waivers: active,
      kinds: ["metric", "check"],
      targets: [r.metric, r.id],
      now,
    });
    if (!w) return r;
    return {
      ...r,
      status: GATE_STATUS.WAIVED,
      originalStatus: GATE_STATUS.FAIL,
      waived: true,
      waiverId: w.id || null,
      waiverReason: w.reason || null,
      waiverOwner: w.owner || null,
      waiverExpiresAt: w.expiresAt || null,
      explanation: `${r.explanation} [WAIVED by ${w.owner || "owner"}: ${w.reason}]`,
    };
  });
}