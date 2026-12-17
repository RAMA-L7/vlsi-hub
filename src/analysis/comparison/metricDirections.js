// Single source of truth for which direction of change is "better" per metric.
// Keys match the canonical namespaced model from docs/run-model.md §6 and
// src/adapters/metrics.js. Anything not listed here is treated as unknown
// direction (higher/lower not defined) and classified conservatively.

export const METRIC_DIRECTIONS = {
  // qor.*  - slack/quality of results
  "qor.wns":            { better: "higher", label: "WNS" },
  "qor.tns":            { better: "higher", label: "TNS" },
  "qor.nvp":            { better: "lower",  label: "NVP" },
  "qor.area":           { better: "lower",  label: "Area" },
  "qor.cells":          { better: "lower",  label: "Cells" },
  "qor.nets":           { better: "lower",  label: "Nets" },
  "qor.dynamicPower":   { better: "lower",  label: "Dynamic Power" },
  "qor.leakagePower":   { better: "lower",  label: "Leakage Power" },
  "qor.maxFanout":      { better: "lower",  label: "Max Fanout" },

  // physical.*  - P&R quality
  "physical.utilizationPct":   { better: "lower",  label: "Utilization" },
  "physical.congestionPct":    { better: "lower",  label: "Congestion" },
  "physical.drcViolations":    { better: "lower",  label: "DRC Violations" },
  "physical.wireLength":       { better: "lower",  label: "Wire Length" },
  "physical.clockSkew":        { better: "lower",  label: "Clock Skew" },
  "physical.insertionDelay":   { better: "lower",  label: "Insertion Delay" },
  "physical.clockBuffers":     { better: "lower",  label: "Clock Buffers" },
  "physical.worstHoldSlack":   { better: "higher", label: "Worst Hold Slack" },
  "physical.worstSetupSlack":  { better: "higher", label: "Worst Setup Slack" },

  // timing.*  - hold/transparency quality
  "timing.holdWns":               { better: "higher", label: "Hold WNS" },
  "timing.holdTns":               { better: "higher", label: "Hold TNS" },
  "timing.holdNvp":               { better: "lower",  label: "Hold NVP" },
  "timing.minTransitionViolations": { better: "lower", label: "Min Transition Violations" },
  "timing.minCapViolations":      { better: "lower",  label: "Min Cap Violations" },
};

export function metricDirection(key) {
  const entry = METRIC_DIRECTIONS[key];
  if (!entry) return { better: null, label: key };
  return { better: entry.better, label: entry.label };
}

export function isHigherBetter(key) {
  return METRIC_DIRECTIONS[key]?.better === "higher";
}

export function isLowerBetter(key) {
  return METRIC_DIRECTIONS[key]?.better === "lower";
}