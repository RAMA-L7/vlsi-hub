// Physical â†” timing / issues correlation (docs/physical-design-intelligence.md Â§5).
//
// Builds on the existing correlation framework: regressed persistent paths,
// clock clustering, delay analysis and the comparison engine. Correlations
// are evidence-only:
//   â€¢ physical regression WITH timing regression â†’ PHYSTIMING correlation
//   â€¢ physical regression WITH new error issues       â†’ PHYSISSUES correlation
//   â€¢ no evidence on either side                      â†’ no correlation
// Never claims causality â€” the correlation text says so explicitly.

import { METRIC_CLASS } from "../comparison/compareMetrics.js";
import { compareRuns } from "../comparison/compareRuns.js";
import {
  regressedPersistentPaths,
  clusterRegressedPaths,
  delayAnalysis,
} from "../correlation/correlateTiming.js";
import { newIssuesBySeverity } from "../correlation/correlateIssues.js";
import { comparePhysicalMetrics } from "./comparePhysical.js";
import { physicalSourceArtifact } from "./provenance.js";
import { physicalVerdict } from "./physicalClassification.js";

export const PHYSTIMING_CORRELATION = "PHYSICAL_TIMING_CORRELATION";
export const PHYSISSUES_CORRELATION = "PHYSICAL_ISSUES_CORRELATION";

const TIMING_METRIC_KEYS = new Set(["qor.wns", "qor.tns", "qor.nvp", "timing.holdWns", "timing.holdTns", "timing.holdNvp"]);

function artifactRef(run, key) {
  const a = physicalSourceArtifact(run, key);
  return a ? { id: a.id, name: a.name, type: a.type, runId: a.runId } : null;
}

function evidenceFor(changes, run, keys) {
  const out = [];
  for (const m of (changes || []).filter((c) => keys.has(c.metric))) {
    out.push({
      domain: m.metric.startsWith("timing.") || m.metric.startsWith("qor.") ? "timing" : "physical",
      kind: "metric",
      key: m.metric,
      label: m.label,
      baselineValue: m.baselineValue,
      candidateValue: m.candidateValue,
      delta: m.delta,
      deltaPp: m.deltaPp,
      relativePct: m.relativePct,
      classification: m.classification,
      sourceArtifact: artifactRef(run, m.metric),
    });
  }
  return out;
}

/**
 * Correlate physical regressions with timing regressions between two runs.
 * @param {object} baselineRun
 * @param {object} candidateRun
 * @param {object} [opts] { stage?, comparison? } â€” comparison reused if given.
 * @returns {{
 *   correlations: Array,     // 0 or 1 correlation object
 *   timing: { wns, tns, regressedPathCount, affectedClocks },
 *   netDelay: object         // delayAnalysis("netDelay") summary
 * }}
 */
export function correlatePhysicalTiming(baselineRun, candidateRun, opts = {}) {
  const comp = opts.comparison || compareRuns(baselineRun, candidateRun);
  const changes = comparePhysicalMetrics(baselineRun, candidateRun, { stage: opts.stage });
  const verdict = physicalVerdict(changes);
  const physReg = verdict.regressed;

  const timingReg = (comp.metricChanges || []).filter(
    (m) => TIMING_METRIC_KEYS.has(m.metric) && m.classification === METRIC_CLASS.REGRESSED
  );
  const regPaths = regressedPersistentPaths(comp);
  const clusters = clusterRegressedPaths(regPaths);
  const netDelay = delayAnalysis((comp.timingPathChanges && comp.timingPathChanges.persistent) || [], "netDelay");

  const affectedClocks = clusters
    .filter((c) => c.kind === "clock")
    .map((c) => ({ clock: c.key, regressedPathCount: c.members.length }));

  const timingSignal = timingReg.length > 0 || regPaths.length > 0;
  const correlations = [];

  if (physReg.length > 0 && timingSignal) {
    const evidence = [
      ...evidenceFor(changes, candidateRun, new Set(physReg.map((m) => m.metric))),
      ...evidenceFor(comp.metricChanges, candidateRun, TIMING_METRIC_KEYS).filter((e) => e.classification === METRIC_CLASS.REGRESSED),
    ];
    for (const c of clusters.slice(0, 3)) {
      evidence.push({
        domain: "timing",
        kind: "cluster",
        key: c.key,
        label: `Regressed timing paths on ${c.kind} "${c.key}"`,
        count: c.members.length,
      });
    }
    const strength = physReg.length >= 2 && timingReg.length > 0 ? "STRONG" : physReg.length >= 2 || timingReg.length > 0 ? "MEDIUM" : "WEAK";

    correlations.push({
      type: PHYSTIMING_CORRELATION,
      label: "Physical â†” timing correlation",
      domains: ["physical", "timing"],
      severity: strength === "STRONG" ? "high" : strength === "MEDIUM" ? "medium" : "low",
      strength,
      evidence,
      affectedEntities: affectedClocks.map((c) => c.clock),
      explanation:
        `${physReg.length} physical metric(s) and ${timingReg.length} timing metric(s) moved in the same transition ` +
        `(${regPaths.length} regressed persistent path(s)). This is a correlation â€” it does not prove that one caused the other.`,
      sourceRuns: [
        { id: String((baselineRun && baselineRun.id) ?? ""), role: "baseline" },
        { id: String((candidateRun && candidateRun.id) ?? ""), role: "candidate" },
      ],
    });
  }

  return { correlations, timing: { regressedPathCount: regPaths.length, affectedClocks }, netDelay };
}

/**
 * Correlate physical regressions with new error issues (observation).
 * No physical regression OR no new errors â†’ no correlation.
 */
export function correlatePhysicalIssues(baselineRun, candidateRun, opts = {}) {
  const comp = opts.comparison || compareRuns(baselineRun, candidateRun);
  const changes = comparePhysicalMetrics(baselineRun, candidateRun, { stage: opts.stage });
  const verdict = physicalVerdict(changes);
  const physReg = verdict.regressed;
  const newErrors = newIssuesBySeverity(comp, "error");

  const correlations = [];
  if (physReg.length > 0 && newErrors.length > 0) {
    correlations.push({
      type: PHYSISSUES_CORRELATION,
      label: "Physical regression â†” new errors",
      domains: ["physical", "issues"],
      severity: newErrors.length >= 2 ? "medium" : "low",
      strength: newErrors.length >= 2 ? "MEDIUM" : "WEAK",
      evidence: [
        ...evidenceFor(changes, candidateRun, new Set(physReg.map((m) => m.metric))),
        ...newErrors.slice(0, 5).map((i) => ({
          domain: "issues",
          kind: "issue",
          key: i.stableKey || i.code || i.message,
          label: `${i.code || ""} ${i.message}`.trim(),
          classification: "REGRESSED",
          sourceArtifact: i.artifactId ? { id: i.artifactId, type: "log", runId: String((candidateRun && candidateRun.id) ?? "") } : null,
        })),
      ],
      affectedEntities: newErrors.slice(0, 5).map((i) => i.stableKey || i.code || i.message),
      explanation:
        `${physReg.length} physical metric(s) regressed in the same transition as ${newErrors.length} new error issue(s). ` +
        `Coincidence to investigate â€” not proof that the errors caused the regression.`,
      sourceRuns: [
        { id: String((baselineRun && baselineRun.id) ?? ""), role: "baseline" },
        { id: String((candidateRun && candidateRun.id) ?? ""), role: "candidate" },
      ],
    });
  }
  return { correlations };
}
