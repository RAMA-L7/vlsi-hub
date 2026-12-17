// Physical-domain helpers for the correlation engine. Physical metrics live in
// the `physical.*` namespace (docs/run-model.md §6). All values come from the
// comparison engine's metricChanges - nothing is invented.

import {
  regressedMetricChanges,
  improvedMetricChanges,
  metricsInNamespace,
  capMetricChanges,
} from "./correlateMetrics.js";

export function regressedPhysicalMetrics(comp) {
  return metricsInNamespace(regressedMetricChanges(comp), "physical");
}

export function improvedPhysicalMetrics(comp) {
  return metricsInNamespace(improvedMetricChanges(comp), "physical");
}

export function capPhysicalMetrics(changes, n) {
  return capMetricChanges(changes, n);
}