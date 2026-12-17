// Physical-metric registry + stage relevance (docs/physical-design-intelligence.md).
//
// Only metrics already defined by the normalized Run model (docs/run-model.md
// §6) are listed here - nothing is invented. Units and directions come from
// the comparison engine's metricDirections.js (single source of truth).
//
// Stage awareness: a metric is "relevant" to a stage based on where it is
// meaningfully produced (floorplan/placement → utilization+congestion; CTS →
// clock; routing → wirelength+congestion+DRC; signoff → DRC). Relevance is a
// label for interpretation - it is never a score.

import { metricDirection } from "../comparison/metricDirections.js";
import { metricValue } from "../experiments/metrics.js";

// All physical.* keys documented in run-model.md §6 (physical namespace).
// Kept sorted so flattened output is deterministic.
export const PHYSICAL_METRIC_KEYS = [
  "physical.antennaViolations",
  "physical.clockBuffers",
  "physical.clockSkew",
  "physical.congestionPct",
  "physical.densityPct",
  "physical.drcViolations",
  "physical.insertionDelay",
  "physical.peakCongestion",
  "physical.unconnectedPins",
  "physical.utilizationPct",
  "physical.wireLength",
  "physical.worstHoldSlack",
  "physical.worstSetupSlack",
];

// Percentage metrics (0..100 semantics). Their raw delta IS a delta in
// percentage points - reported separately from any relative percentage change.
export const PERCENTAGE_METRICS = new Set([
  "physical.utilizationPct",
  "physical.congestionPct",
  "physical.densityPct",
]);

export const PHYSICAL_UNITS = {
  "physical.utilizationPct": "%",
  "physical.congestionPct": "%",
  "physical.densityPct": "%",
  "physical.wireLength": "µm",
  "physical.peakCongestion": "overflow",
  "physical.antennaViolations": "count",
  "physical.drcViolations": "count",
  "physical.unconnectedPins": "count",
  "physical.clockBuffers": "count",
  "physical.clockSkew": "ns",
  "physical.insertionDelay": "ns",
  "physical.worstHoldSlack": "ns",
  "physical.worstSetupSlack": "ns",
};

/** Static registry entry per physical metric key. */
export const PHYSICAL_METRICS = PHYSICAL_METRIC_KEYS.map((key) => {
  const { label, better } = metricDirection(key);
  return { key, label, better, unit: PHYSICAL_UNITS[key] || "" };
});

/**
 * Stage → metrics that carry physical-design meaning at that stage. A metric
 * can be relevant to several stages; metrics not listed for a stage are still
 * reported (evidence is never dropped), just flagged as not stage-relevant.
 */
export const STAGE_PHYSICAL_METRICS = {
  floorplan: ["physical.utilizationPct", "physical.densityPct"],
  placement: ["physical.utilizationPct", "physical.congestionPct", "physical.wireLength"],
  cts: ["physical.clockSkew", "physical.insertionDelay", "physical.clockBuffers"],
  routing: ["physical.congestionPct", "physical.peakCongestion", "physical.wireLength", "physical.drcViolations", "physical.antennaViolations"],
  signoff: ["physical.drcViolations"],
};

/** Whether a physical metric is stage-relevant. Unknown stages: false. */
export function relevantForStage(key, stage) {
  if (!STAGE_PHYSICAL_METRICS[stage]) return false;
  return STAGE_PHYSICAL_METRICS[stage].includes(key);
}

/** Read one physical metric value from a run (undefined when absent - never 0). */
export function physicalMetricValue(run, key) {
  return metricValue(run, key);
}

/** All defined physical metrics of a run: [{ key, value }], sorted by key. */
export function physicalMetricsOf(run) {
  const out = [];
  for (const key of PHYSICAL_METRIC_KEYS) {
    const value = physicalMetricValue(run, key);
    if (value !== undefined) out.push({ key, value });
  }
  return out;
}

export function isPercentageMetric(key) {
  return PERCENTAGE_METRICS.has(key);
}

export function physicalUnit(key) {
  return PHYSICAL_UNITS[key] || "";
}