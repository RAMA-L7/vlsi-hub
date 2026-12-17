// Metric source precedence (docs/regression-gates.md §8, docs/live-ingestion.md §6).
// Pure ESM.
//
// A normalized metric can be observed from several artifacts of different
// quality. When a lower-quality source is re-parsed later it must NOT overwrite
// the value already established by a higher-quality source. Precedence is
// explicit and based on the adapter/report contracts (src/adapters), never on
// arbitrary artifact ordering or "file got bigger" heuristics.

export const SOURCE_PRECEDENCE = {
  // Dedicated signoff report (Calibre/Pegasus/Voltus/RedHawk) - golden signoff authority.
  signoff_rpt: 7,
  // Dedicated QoR report - most authoritative for QoR summary metrics.
  qor_rpt: 6,
  // Dedicated timing report - authoritative for timing/path summary metrics.
  timing_rpt: 5,
  // Dedicated physical report - reserved for a future physical adapter.
  physical_rpt: 4,
  // Structured tool output (metrics dumps / JSON / CSV).
  metrics: 3,
  // Log-derived metric - a log line is real evidence but the weakest source.
  log: 2,
  // Anything without a defined adapter contract.
  unknown: 1,
};

export const SOURCE_KINDS = {
  signoff_rpt: "signoff-report",
  qor_rpt: "qor-report",
  timing_rpt: "timing-report",
  physical_rpt: "physical-report",
  metrics: "structured-output",
  log: "log-derived",
  unknown: "unspecified",
};

export function sourceLevel(type) {
  return SOURCE_PRECEDENCE[type] ?? SOURCE_PRECEDENCE.unknown;
}

export function sourceKind(type) {
  return SOURCE_KINDS[type] ?? SOURCE_KINDS.unknown;
}

/** Newest source meta for a metric accepted from the given artifact. */
export function metricSourceMeta(sourceType, sourceArtifactId = null) {
  return {
    sourceType: sourceType || "unknown",
    sourceKind: sourceKind(sourceType),
    sourceLevel: sourceLevel(sourceType),
    sourceArtifactId: sourceArtifactId || null,
  };
}