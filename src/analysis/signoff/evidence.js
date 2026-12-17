// Signoff evidence model (docs/signoff-readiness.md §3-§4, §6, §14).
// Pure ESM - no React, no IndexedDB, no AI. VLSI Hub never performs signoff;
// it represents signoff EVIDENCE produced by EDA tools (PrimeTime, Tempus,
// Innovus, ICC2, ...) and reports readiness against explicit configuration.
//
// Invariants (docs/signoff-readiness.md §28):
//   - missing evidence is NOT_AVAILABLE, never PASS and never 0
//   - every PASS/FAIL evidence item carries provenance when available
//   - scenario information is preserved, never collapsed

import { normalizeScenario, scenarioKey } from "../../adapters/contract.js";

export const EVIDENCE_STATUS = {
  PASS: "PASS",
  FAIL: "FAIL",
  WAIVED: "WAIVED",
  NOT_AVAILABLE: "NOT_AVAILABLE", // required evidence missing
  NOT_EVALUATED: "NOT_EVALUATED", // value exists but no configured policy (threshold/limit) or informational check
};

export const EVIDENCE_LIFECYCLE = {
  CURRENT: "CURRENT",
  STALE: "STALE",
  MISSING: "MISSING",
  SUPERSEDED: "SUPERSEDED",
  INVALID: "INVALID",
};

/**
 * Stable identity of an evidence item: domain/check [+ scenario].
 * Two items with the same key represent the same check across runs.
 */
export function evidenceKey(ev) {
  const base = `${ev.domain}/${ev.check}`;
  return ev.scenario ? `${base}@${scenarioKey(ev.scenario)}` : base;
}

const TYPE_NS = { timing: "timing_rpt", physical: "def", qor: "qor_rpt" };

/**
 * Provenance for one check (docs/signoff-readiness.md §14): the run-level
 * metricSources entry wins; otherwise the first artifact whose type matches
 * the metric namespace; otherwise the run itself (tool only). Returns null
 * only when there is truly nothing to point at.
 */
export function evidenceProvenance(run, metric) {
  const runWith = run || {};
  const artifacts = Array.isArray(runWith.artifacts) ? runWith.artifacts : [];
  const metricSources = (runWith.metricSources && runWith.metricSources[metric]) || null;

  if (metricSources && metricSources.artifactId) {
    const art = artifacts.find((a) => String(a.id || a.artifactId) === String(metricSources.artifactId));
    if (art) {
      return {
        tool: metricSources.tool || (art.meta && art.meta.tool) || runWith.tool || null,
        artifact: art.name || null,
        artifactId: art.id || art.artifactId || null,
        sha256: art.sha256 || null,
      };
    }
  }

  if (artifacts.length) {
    const ns = String(metric || "").split(".")[0];
    const match = TYPE_NS[ns]
      ? artifacts.find((a) => String(a.type || "") === TYPE_NS[ns]) || artifacts[0]
      : artifacts[0];
    if (match) {
      return {
        tool: (match.meta && match.meta.tool) || runWith.tool || null,
        artifact: match.name || null,
        artifactId: match.id || match.artifactId || null,
        sha256: match.sha256 || null,
      };
    }
  }

  return runWith.tool
    ? { tool: runWith.tool, artifact: null, artifactId: null, sha256: null }
    : null;
}

/**
 * Evidence lifecycle (docs/signoff-readiness.md §17), evaluated against the
 * CURRENT artifact set of a run:
 *   - run-derived evidence (no artifactId)      → CURRENT
 *   - artifact present, same sha256             → CURRENT
 *   - artifact present, different sha256        → SUPERSEDED (re-analysis needed)
 *   - artifact gone                             → MISSING
 *   - evidence references a sha256 the artifact set cannot confirm → INVALID
 * STALE is a comparison-time verdict: previous evidence whose source artifact
 * changed since it was captured (compareReadiness).
 */
export function lifecycleOf(evidence, currentArtifacts = []) {
  if (!evidence || !evidence.artifactId) return EVIDENCE_LIFECYCLE.CURRENT;
  const art = currentArtifacts.find((a) => String(a.id || a.artifactId) === String(evidence.artifactId));
  if (!art) return EVIDENCE_LIFECYCLE.MISSING;
  if (!evidence.sha256 || !art.sha256) return EVIDENCE_LIFECYCLE.INVALID;
  if (evidence.sha256 !== art.sha256) return EVIDENCE_LIFECYCLE.SUPERSEDED;
  return EVIDENCE_LIFECYCLE.CURRENT;
}

/**
 * Attach scenario information to an evidence item when the run carries any.
 * Multiple scenarios are preserved as a list - never merged into one value.
 */
export function withScenarios(evidence, scenarios = []) {
  const list = Array.isArray(scenarios) ? scenarios.filter(Boolean) : [];
  if (!list.length) return evidence;
  const normalized = list.map((s) => normalizeScenario(s) || s).map((s) => ({
    name: s.name,
    mode: s.mode || null,
    corner: s.corner || null,
    voltageC: s.voltageC ?? null,
    temperatureC: s.temperatureC ?? null,
  }));
  const scenario = normalized.length === 1 ? normalized[0] : null;
  return { ...evidence, scenario, scenarios: normalized };
}

function finiteNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function normalizeScenarioMetricBag(raw) {
  if (!raw || typeof raw !== "object") return {};
  const src = raw.metrics && typeof raw.metrics === "object" ? raw.metrics : raw;
  const qor = { ...(src.qor || {}) };
  const timing = { ...(src.timing || {}) };
  const physical = { ...(src.physical || {}) };
  const power = { ...(src.power || {}) };
  const signoff = { ...(src.signoff || {}) };

  if (finiteNum(qor.wns) === undefined && finiteNum(src.wns) !== undefined) qor.wns = src.wns;
  if (finiteNum(qor.tns) === undefined && finiteNum(src.tns) !== undefined) qor.tns = src.tns;
  if (finiteNum(qor.nvp) === undefined && finiteNum(src.nvp) !== undefined) qor.nvp = src.nvp;
  if (finiteNum(timing.holdWns) === undefined && finiteNum(src.holdWns) !== undefined) timing.holdWns = src.holdWns;
  if (finiteNum(timing.holdTns) === undefined && finiteNum(src.holdTns) !== undefined) timing.holdTns = src.holdTns;
  if (finiteNum(qor.dynamicPower) === undefined) {
    const dp = finiteNum(power.dynamicPower) ?? finiteNum(src.dynamicPower);
    if (dp !== undefined) qor.dynamicPower = dp;
  }
  if (finiteNum(qor.leakagePower) === undefined) {
    const lp = finiteNum(power.leakagePower) ?? finiteNum(src.leakagePower);
    if (lp !== undefined) qor.leakagePower = lp;
  }
  if (finiteNum(signoff.irDropMax) === undefined) {
    const ir = finiteNum(power.irDropMax) ?? finiteNum(src.irDropMax);
    if (ir !== undefined) signoff.irDropMax = ir;
  }

  return { qor, timing, physical, power, signoff };
}

/**
 * Normalize run.scenarioMetrics (object map or array) into
 * [{ scenario, metrics, hasPowerMetrics }] without inventing scenarios.
 */
export function normalizeScenarioMetrics(run) {
  const raw = run && run.scenarioMetrics;
  if (!raw) return [];
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const sc = normalizeScenario(item.scenario || item.name || item);
      if (!sc) continue;
      const metrics = normalizeScenarioMetricBag(item);
      entries.push({ scenario: sc, metrics });
    }
  } else if (typeof raw === "object") {
    for (const key of Object.keys(raw)) {
      const val = raw[key];
      if (!val || typeof val !== "object") continue;
      const sc = normalizeScenario(val.scenario || key);
      if (!sc) continue;
      const metrics = normalizeScenarioMetricBag(val);
      entries.push({ scenario: sc, metrics });
    }
  }

  return entries.map((e) => {
    const hasPowerMetrics = (
      finiteNum(e.metrics.qor && e.metrics.qor.dynamicPower) !== undefined ||
      finiteNum(e.metrics.qor && e.metrics.qor.leakagePower) !== undefined ||
      finiteNum(e.metrics.signoff && e.metrics.signoff.irDropMax) !== undefined
    );
    return { ...e, hasPowerMetrics };
  });
}
