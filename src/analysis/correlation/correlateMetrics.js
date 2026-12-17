// Metric helpers for the correlation engine. Thin, deterministic accessors over
// a RunComparison's metricChanges - no fabrication, no AI, no direction guessing
// beyond what the comparison engine already classifies.

export function regressedMetricChanges(comp) {
  return (comp && comp.metricChanges ? comp.metricChanges : []).filter(
    (m) => m.classification === "REGRESSED"
  );
}

export function improvedMetricChanges(comp) {
  return (comp && comp.metricChanges ? comp.metricChanges : []).filter(
    (m) => m.classification === "IMPROVED"
  );
}

/** Metric changes whose namespaced key starts with `ns.` (e.g. "physical"). */
export function metricsInNamespace(changes, ns) {
  const prefix = `${ns}.`;
  return (changes || []).filter((m) => m.metric.startsWith(prefix));
}

export function metricChangesByKey(changes, key) {
  return (changes || []).find((m) => m.metric === key);
}

export function hasMetricRegression(changes, key) {
  const m = metricChangesByKey(changes, key);
  return !!m && m.classification === "REGRESSED";
}

/** Deterministic cap: sort by metric key, keep the first n. */
export function capMetricChanges(changes, n) {
  return [...changes]
    .sort((a, b) => String(a.metric).localeCompare(String(b.metric)))
    .slice(0, n);
}