// Physical metric provenance (docs/physical-design-intelligence.md §7).
//
// Every finding identifies its source artifact. Preferred source types are
// per-metric (a congestion number belongs to a physical/qor report before a
// log); when the run carries explicit metricSources provenance (run-model §6.1,
// the Phase 5 source-precedence model), the recorded artifact wins.

import { PHYSICAL_METRIC_KEYS } from "./physicalMetrics.js";

// Metric key → preferred artifact source types, best first. The first present
// artifact wins. Never duplicates report contents - only the reference.
const METRIC_SOURCE_TYPES = {
  "physical.utilizationPct": ["physical_rpt", "qor_rpt", "log"],
  "physical.densityPct": ["physical_rpt", "qor_rpt", "log"],
  "physical.congestionPct": ["physical_rpt", "qor_rpt", "log"],
  "physical.peakCongestion": ["physical_rpt", "qor_rpt", "log"],
  "physical.wireLength": ["physical_rpt", "qor_rpt", "log"],
  "physical.antennaViolations": ["physical_rpt", "log"],
  "physical.drcViolations": ["physical_rpt", "qor_rpt", "log"],
  "physical.unconnectedPins": ["physical_rpt", "log"],
  "physical.clockSkew": ["timing_rpt", "physical_rpt", "qor_rpt", "log"],
  "physical.insertionDelay": ["timing_rpt", "physical_rpt", "qor_rpt", "log"],
  "physical.clockBuffers": ["physical_rpt", "qor_rpt", "log"],
  "physical.worstHoldSlack": ["timing_rpt", "qor_rpt", "log"],
  "physical.worstSetupSlack": ["timing_rpt", "qor_rpt", "log"],
};

export function isPhysicalMetricKey(key) {
  return PHYSICAL_METRIC_KEYS.includes(key);
}

/**
 * The source artifact of a physical metric for one run, or null.
 * Precedence: explicit metricSources artifactId → preferred type match by
 * artifact type → first artifact (best effort) → null.
 */
export function physicalSourceArtifact(run, key) {
  if (!run || !isPhysicalMetricKey(key)) return null;
  const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
  if (!artifacts.length) return null;

  const explicitId = run.metricSources && run.metricSources[key] && run.metricSources[key].artifactId;
  if (explicitId) {
    const explicit = artifacts.find((a) => a && a.id === explicitId);
    if (explicit) return explicit;
  }
  for (const type of METRIC_SOURCE_TYPES[key] || []) {
    const found = artifacts.find((a) => a && a.type === type);
    if (found) return found;
  }
  return artifacts.find((a) => a) || null;
}

/**
 * Provenance of one metric across the two runs of a comparison.
 * @returns {{ key, baseline: { runId, sourceArtifact }|null, candidate: { runId, sourceArtifact }|null }}
 */
export function physicalProvenance(baselineRun, candidateRun, key) {
  const ref = (run) => {
    if (!run) return null;
    const artifact = physicalSourceArtifact(run, key);
    return {
      runId: String(run.id ?? ""),
      sourceArtifact: artifact
        ? { id: artifact.id, name: artifact.name, type: artifact.type }
        : null,
    };
  };
  return { key, baseline: ref(baselineRun), candidate: ref(candidateRun) };
}