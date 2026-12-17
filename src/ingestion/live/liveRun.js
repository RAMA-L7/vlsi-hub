// Identity-based Run merge (docs/live-ingestion.md §6) - pure ESM.
//
// Merges a parse result into a normalized Run by stableKey - the SAME identity
// the comparison engine uses - so re-parsing growing content never creates
// duplicate issues, paths, or clock domains. All merges are deterministic and
// preserve existing ids (issue/path rows do not churn across live updates).
//
// Metric values additionally carry source provenance (metricSources) so a
// later lower-precedence source cannot overwrite an authoritative value
// (docs/regression-gates.md §8).

import {
  metricSourceMeta,
  sourceLevel,
  finalSummaryIsBlockedByDedicatedEvidence,
  dedicatedEvidenceOverridesFinalSummary,
} from "./sourcePrecedence.js";

/**
 * Merge issues by stableKey. Existing records keep their id and position;
 * new records are appended in parsed order. Fields come from the LATEST parse
 * (each artifact's parse is authoritative for its own content).
 */
function mergeIssues(existing, parsed, changed) {
  const byKey = new Map(existing.map((i) => [i.stableKey, i]));
  const out = [];
  const seen = new Set();
  for (const src of existing) {
    const key = src.stableKey;
    seen.add(key);
    const fresh = parsed.find((p) => p.stableKey === key);
    out.push(fresh ? { ...src, ...fresh } : src);
  }
  for (const p of parsed) {
    if (seen.has(p.stableKey)) continue;
    seen.add(p.stableKey);
    out.push({ ...p, id: p.id });
    changed.newIssues.push(p.stableKey);
  }
  return out;
}

/** Merge paths by stableKey (START|END|CLOCK). Updated paths keep id/position. */
function mergePaths(existing, parsed, changed) {
  const byKey = new Map(existing.map((p) => [p.stableKey, p]));
  const out = [];
  const seen = new Set();
  for (const src of existing) {
    const key = src.stableKey;
    seen.add(key);
    const fresh = parsed.find((p) => p.stableKey === key);
    if (fresh) {
      changed.updatedPaths.push(key);
      out.push({ ...src, ...fresh, id: src.id });
    } else {
      out.push(src);
    }
  }
  for (const p of parsed) {
    if (seen.has(p.stableKey)) continue;
    seen.add(p.stableKey);
    out.push({ ...p });
    changed.newPaths.push(p.stableKey);
  }
  return out;
}

/**
 * Namespaced metrics merge (docs/regression-gates.md §8).
 *
 * Accepts a parsed metric only when it is a finite number (missing/NaN/undefined
 * never writes - a metric is never fabricated or zeroed) and when its source has
 * precedence >= the source that established the existing value. A lower-precedence
 * source appearing later does NOT overwrite the authoritative value. When no
 * source is supplied (direct mergeRun callers) the incoming parse is treated as
 * highest-precedence, preserving last-write-wins semantics.
 *
 * Returns the merged metrics plus the per-metric source provenance (metricSources).
 */
function mergeMetrics(existing, parsed, changed, source, existingSources) {
  const out = { ...existing };
  const outSources = { ...(existingSources || {}) };
  const newLevel = source ? sourceLevel(source.sourceType, source) : Number.MAX_SAFE_INTEGER;
  for (const [ns, values] of Object.entries(parsed)) {
    if (!values || typeof values !== "object") continue;
    const prev = out[ns] || {};
    const prevSources = outSources[ns] || {};
    const next = { ...prev };
    const nextSources = { ...prevSources };
    for (const [k, v] of Object.entries(values)) {
      if (typeof v !== "number" || Number.isNaN(v)) continue;
      const prevMeta = prevSources[k];
      const metricKey = `${ns}.${k}`;
      const reclaim = dedicatedEvidenceOverridesFinalSummary(prevMeta, source || {}, metricKey);
      if (prevMeta && newLevel < prevMeta.sourceLevel && !reclaim) continue;
      if (finalSummaryIsBlockedByDedicatedEvidence(prevMeta, source || {}, metricKey)) continue;
      if (prev[k] !== v) changed.metrics.push(`${ns}.${k}`);
      next[k] = v;
      nextSources[k] = source
        ? metricSourceMeta(source.sourceType, source.sourceArtifactId || null, source)
        : { sourceType: "unknown", sourceKind: "unspecified", sourceLevel: newLevel, sourceArtifactId: null };
    }
    out[ns] = next;
    outSources[ns] = nextSources;
  }
  return { metrics: out, metricSources: outSources };
}

function mergeClockDomains(existing, parsed) {
  const byName = new Map(existing.map((c) => [c.name, c]));
  for (const cd of parsed) {
    const prev = byName.get(cd.name);
    if (prev) {
      byName.set(cd.name, { ...prev, ...cd });
    } else {
      byName.set(cd.name, { ...cd });
    }
  }
  return [...byName.values()];
}

/**
 * Merge a parse result into a normalized Run. Returns a NEW Run (immutable
 * update) plus the set of changed identities for event generation.
 *
 * @param {object} run     current normalized Run ({ metrics, metricSources, issues, paths, clockDomains })
 * @param {object} parse   { metrics, issues, paths, clockDomains } from parseArtifactChange
 * @param {object} [opts]  { source: { sourceType, sourceArtifactId } } - used for
 *                         metric source precedence; when omitted the parse is
 *                         treated as highest-precedence (last-write-wins).
 * @returns {{ run: object, changed: { newIssues, updatedPaths, newPaths, metrics } }}
 */
export function mergeRun(run, parse, opts) {
  const changed = { newIssues: [], newPaths: [], updatedPaths: [], metrics: [] };
  const issues = mergeIssues(run.issues || [], parse.issues || [], changed);
  const paths = mergePaths(run.paths || [], parse.paths || [], changed);
  const source = opts && opts.source ? { ...opts.source } : null;
  const { metrics, metricSources } = mergeMetrics(
    run.metrics || {},
    parse.metrics || {},
    changed,
    source,
    run.metricSources
  );
  const clockDomains = mergeClockDomains(run.clockDomains || [], parse.clockDomains || []);
  let scenarioMetrics = run.scenarioMetrics;
  if (parse.scenarioMetrics && typeof parse.scenarioMetrics === "object") {
    // Merge inside each scenario, never replace the whole entry: a second
    // artifact for the same corner contributes its metrics and must not wipe
    // the ones already recorded (workstream B).
    scenarioMetrics = { ...(run.scenarioMetrics || {}) };
    const scalarFields = ["wns", "tns", "nvp", "holdWns", "holdTns", "holdNvp", "dynamicPower", "leakagePower"];
    for (const [k, v] of Object.entries(parse.scenarioMetrics)) {
      const prev = scenarioMetrics[k];
      if (!prev) {
        scenarioMetrics[k] = { ...v };
        continue;
      }
      const mergedMetrics = { ...(prev.metrics || {}) };
      for (const [ns, vals] of Object.entries(v.metrics || {})) {
        mergedMetrics[ns] = { ...(mergedMetrics[ns] || {}), ...vals };
      }
      const next = { ...prev, ...v, metrics: mergedMetrics };
      for (const f of scalarFields) {
        if (v[f] === undefined && prev[f] !== undefined) next[f] = prev[f];
      }
      scenarioMetrics[k] = next;
    }
  }
  return {
    run: {
      ...run,
      metrics,
      metricSources,
      issues,
      paths,
      clockDomains,
      ...(scenarioMetrics ? { scenarioMetrics } : {}),
    },
    changed,
  };
}

/** Empty normalized Run with the given identity fields. */
export function emptyRun(identity = {}) {
  return {
    id: null,
    seq: null,
    projectId: null,
    designId: null,
    blockId: null,
    stage: null,
    tool: "unknown",
    toolVersion: null,
    startedAt: null,
    durationSec: undefined,
    status: "discovered",
    tags: [],
    notes: null,
    filename: null,
    metrics: {},
    metricSources: {},
    issues: [],
    paths: [],
    clockDomains: [],
    artifacts: [],
    ...identity,
  };
}
