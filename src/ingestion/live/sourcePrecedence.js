// Metric source precedence (docs/regression-gates.md §8, docs/live-ingestion.md §6).
// Pure ESM.
//
// A normalized metric can be observed from several artifacts of different
// quality. When a lower-quality source is re-parsed later it must NOT overwrite
// the value already established by a higher-quality source. Precedence is
// explicit and based on the adapter/report contracts (src/adapters), never on
// arbitrary artifact ordering or "file got bigger" heuristics.
//
// Stage-aware promotion: a final-stage structured summary (OpenLane
// metrics.csv at signoff, or an artifact explicitly marked final) is the
// authoritative end-of-flow numbers and may correct earlier-stage reports.
// That is the only case where `metrics` outranks `qor_rpt`.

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
  final_summary: "final-summary",
  log: "log-derived",
  unknown: "unspecified",
};

/** Stages whose structured summary is a final, end-of-flow authority. */
export const FINAL_SUMMARY_STAGES = new Set(["signoff"]);

function isFinalSummary(type, opts = {}) {
  if (type === "final_summary") return true;
  return type === "metrics" && (opts.final === true || FINAL_SUMMARY_STAGES.has(String(opts.stage || "")));
}

export function sourceLevel(type, opts = {}) {
  if (isFinalSummary(type, opts)) return SOURCE_PRECEDENCE.signoff_rpt + 1;
  return SOURCE_PRECEDENCE[type] ?? SOURCE_PRECEDENCE.unknown;
}

export function sourceKind(type, opts = {}) {
  if (isFinalSummary(type, opts)) return SOURCE_KINDS.final_summary;
  return SOURCE_KINDS[type] ?? SOURCE_KINDS.unknown;
}

/** Newest source meta for a metric accepted from the given artifact. */
export function metricSourceMeta(sourceType, sourceArtifactId = null, opts = {}) {
  return {
    sourceType: sourceType || "unknown",
    sourceKind: sourceKind(sourceType, opts),
    sourceLevel: sourceLevel(sourceType, opts),
    sourceArtifactId: sourceArtifactId || null,
    ...(opts.stage ? { sourceStage: String(opts.stage) } : {}),
  };
}

/**
 * Metrics backed by a dedicated report are stronger evidence than a summary
 * CSV written in the same stage. A final summary may still correct an earlier
 * stage, but it never replaces same-stage path-derived timing or a dedicated
 * power report.
 */
export const PATH_DERIVED_TIMING_KEYS = new Set([
  "qor.wns", "qor.tns", "qor.nvp",
  "timing.holdWns", "timing.holdTns", "timing.holdNvp",
]);

export const DEDICATED_POWER_KEYS = new Set(["qor.dynamicPower", "qor.leakagePower"]);

function isDedicatedEvidenceFor(meta, metricKey) {
  if (!meta) return false;
  if (PATH_DERIVED_TIMING_KEYS.has(metricKey) && meta.sourceKind === SOURCE_KINDS.timing_rpt) return true;
  if (DEDICATED_POWER_KEYS.has(metricKey) && (meta.sourceKind === SOURCE_KINDS.qor_rpt || meta.sourceKind === SOURCE_KINDS.signoff_rpt)) return true;
  return false;
}

export function isFinalSummarySource(source = {}) {
  return sourceLevel(source.sourceType, source) > SOURCE_PRECEDENCE.signoff_rpt;
}

function sameStage(a, b) {
  const prevStage = a ? String(a) : null;
  const nextStage = b ? String(b) : null;
  return !prevStage || !nextStage || prevStage === nextStage;
}

function isFinalSummaryMeta(meta) {
  return !!meta && typeof meta.sourceLevel === "number" && meta.sourceLevel > SOURCE_PRECEDENCE.signoff_rpt;
}

export function finalSummaryIsBlockedByDedicatedEvidence(prevMeta, source, metricKey) {
  if (!prevMeta || !isFinalSummarySource(source)) return false;
  if (!isDedicatedEvidenceFor(prevMeta, metricKey)) return false;
  // Same stage (or unknown stage on one side): keep the dedicated evidence.
  return sameStage(prevMeta.sourceStage, source.stage);
}

/**
 * The symmetric case: a timing report parsed after a final summary (file order
 * is arbitrary) may reclaim a timing metric from that summary in the same
 * stage. Path-level evidence always wins over a same-stage summary.
 */
export function dedicatedEvidenceOverridesFinalSummary(prevMeta, source, metricKey) {
  if (!source || !isFinalSummaryMeta(prevMeta)) return false;
  const sourceKindNow = sourceKind(source.sourceType, source);
  const dedicated = PATH_DERIVED_TIMING_KEYS.has(metricKey)
    ? sourceKindNow === SOURCE_KINDS.timing_rpt
    : DEDICATED_POWER_KEYS.has(metricKey) && (sourceKindNow === SOURCE_KINDS.qor_rpt || sourceKindNow === SOURCE_KINDS.signoff_rpt);
  if (!dedicated) return false;
  return sameStage(prevMeta.sourceStage, source.stage);
}
