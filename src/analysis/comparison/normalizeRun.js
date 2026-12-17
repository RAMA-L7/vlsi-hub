// normalizeRun - converts any adapter-shaped artifact result (core or legacy
// compat shape) into the normalized Run model the comparison engine consumes:
//   { id, filename, tool, metrics, issues, paths, clockDomains }
// The engine itself never touches tool-specific fields; this module is the only
// place that maps between adapter output and the Run model (docs/run-model.md).

import { issueStableKey, timingPathStableKey, normalizeScenario } from "../../adapters/contract.js";

function ensureIssueStableKeys(issues) {
  return (issues || []).map((i) => ({
    ...i,
    stableKey: i.stableKey || issueStableKey(i),
    code: i.code || i.toolCode,
    occurrences: typeof i.occurrences === "number" ? i.occurrences : 1,
  }));
}

function ensurePathStableKeys(paths) {
  return (paths || []).map((p) => ({
    ...p,
    stableKey: p.stableKey || timingPathStableKey(p),
  }));
}

/**
 * @param {object} artifact  result of an adapter (core or compat shape)
 * @param {object} [meta]    { id, filename, tool } overrides
 * @returns {object} normalized Run
 */
export function normalizeRun(artifact, meta = {}) {
  if (!artifact) return null;
  const run = {
    id: meta.id || artifact.run_id || artifact.id || null,
    filename: meta.filename || artifact.filename || null,
    tool: meta.tool || artifact.tool || null,
    metrics: artifact.metrics || {},
    issues: ensureIssueStableKeys(artifact.issues || artifact.entries),
    paths: ensurePathStableKeys(artifact.paths),
    clockDomains: artifact.clockDomains || artifact.clock_domains || [],
  };

  // Scenario preservation (signoff-readiness.md §5): a parse result may carry
  // a normalized scenario, a list of scenarios, and/or per-scenario metrics
  // (`scenarioMetrics`). Never fabricated when absent.
  if (artifact.scenarioMetrics && typeof artifact.scenarioMetrics === "object" && Object.keys(artifact.scenarioMetrics).length) {
    run.scenarioMetrics = artifact.scenarioMetrics;
  }

  if (Array.isArray(artifact.scenarios) && artifact.scenarios.length) {
    run.scenarios = artifact.scenarios;
  } else if (artifact.scenario) {
    run.scenarios = [artifact.scenario];
  } else if (run.scenarioMetrics) {
    const derived = Object.entries(run.scenarioMetrics)
      .map(([name, entry]) => (entry && entry.scenario) || normalizeScenario(name))
      .filter(Boolean);
    if (derived.length) run.scenarios = derived;
  }

  // Legacy compat log shape exposes qor-style stats at the top level.
  if (artifact.stats && (!run.metrics || Object.keys(run.metrics).length === 0)) {
    const qor = {};
    for (const k of ["wns", "tns", "nvp", "cells", "area", "nets"]) {
      const v = artifact.stats[k];
      if (typeof v === "number" && !Number.isNaN(v)) qor[k] = v;
      else if (typeof v === "string" && v.trim() !== "") {
        const n = parseFloat(v.replace(/,/g, ""));
        if (!Number.isNaN(n)) qor[k] = n;
      }
    }
    if (Object.keys(qor).length) run.metrics = { qor };
  }

  // Legacy compat timing shape: top-level wns/tns/nvp are the qor timing header.
  if (artifact.wns !== undefined && !(run.metrics.qor && run.metrics.qor.wns !== undefined)) {
    run.metrics = run.metrics || {};
    run.metrics.qor = { ...(run.metrics.qor || {}), wns: artifact.wns, tns: artifact.tns, nvp: artifact.nvp };
  }

  return run;
}

export function runName(run) {
  if (!run) return "unknown";
  return run.filename || run.id || run.tool || "unknown";
}