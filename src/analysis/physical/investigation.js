// Physical investigation hints (docs/physical-design-intelligence.md §6).
//
// Deterministic, evidence-backed hints. Every hint has a REASON derived from
// measured changes (or the absence of evidence) - there are no generic
// "optimize placement" strings. Hints never propose automatic fixes.

import { METRIC_CLASS } from "../comparison/compareMetrics.js";
import { physicalSourceArtifact } from "./provenance.js";

const round = (x, digits = 4) => (typeof x === "number" && !Number.isNaN(x) ? Math.round(x * 10 ** digits) / 10 ** digits : undefined);

function fmt(v) {
  return v === undefined ? "n/a" : `${v >= 0 ? "+" : ""}${round(v)}`;
}

/**
 * Build ranked physical investigation hints from a physical comparison.
 * @param {object} input
 *   changes:      comparePhysicalMetrics() output
 *   affectedClocks: [{ clock, regressedPathCount }] from correlatePhysicalTiming
 *   netDelay:     delayAnalysis("netDelay") summary
 *   baselineRun / candidateRun: for provenance
 * @returns {Array} [{ id, priority, domain, title, reason, evidence, sourceArtifact }]
 */
export function physicalInvestigation({ changes, affectedClocks = [], netDelay = null, baselineRun, candidateRun }) {
  const hints = [];
  const list = changes || [];

  const regressed = list.filter((c) => c.classification === METRIC_CLASS.REGRESSED);
  const improved = list.filter((c) => c.classification === METRIC_CLASS.IMPROVED);

  const congestion = list.find((c) => c.metric === "physical.congestionPct" && c.classification === METRIC_CLASS.REGRESSED);
  const wire = list.find((c) => c.metric === "physical.wireLength" && c.classification === METRIC_CLASS.REGRESSED);
  const drc = list.find((c) => c.metric === "physical.drcViolations" && c.classification === METRIC_CLASS.REGRESSED);
  const util = list.find((c) => c.metric === "physical.utilizationPct" && c.classification === METRIC_CLASS.REGRESSED);

  if (congestion) {
    hints.push({
      domain: "physical",
      title: "Investigate congestion in the affected stage",
      reason: `Congestion regressed by ${fmt(congestion.deltaPp)} percentage point(s) (${fmt(congestion.relativePct)}% relative) - ${fmt(congestion.delta)} on ${congestion.metric}.`,
      evidence: [`${congestion.metric}: ${congestion.baselineValue} → ${congestion.candidateValue}`],
      sourceArtifact: physicalSourceArtifact(candidateRun, congestion.metric),
    });
  }
  if (util) {
    hints.push({
      domain: "physical",
      title: "Check utilization-driven placement pressure",
      reason: `Utilization regressed by ${fmt(util.deltaPp)} percentage point(s) - higher utilization can tighten placement and raise congestion; verify the change is intended.`,
      evidence: [`${util.metric}: ${util.baselineValue} → ${util.candidateValue}`],
      sourceArtifact: physicalSourceArtifact(candidateRun, util.metric),
    });
  }
  if (wire) {
    hints.push({
      domain: "physical",
      title: "Trace high-delay nets behind the wirelength increase",
      reason: `Total wirelength regressed by ${fmt(wire.delta)} µm (${fmt(wire.relativePct)}% relative) - correlates with, but does not prove, routing-driven timing impact.`,
      evidence: [`${wire.metric}: ${wire.baselineValue} → ${wire.candidateValue}`],
      sourceArtifact: physicalSourceArtifact(candidateRun, wire.metric),
    });
  }
  if (drc) {
    hints.push({
      domain: "physical",
      title: "Review the new DRC violations",
      reason: `DRC violations grew from ${drc.baselineValue} to ${drc.candidateValue} (${fmt(drc.delta)}).`,
      evidence: [`${drc.metric}: ${drc.baselineValue} → ${drc.candidateValue}`],
      sourceArtifact: physicalSourceArtifact(candidateRun, drc.metric),
    });
  }
  for (const c of affectedClocks.slice(0, 3)) {
    hints.push({
      domain: "timing",
      title: `Inspect the regressed paths on clock "${c.clock}"`,
      reason: `${c.regressedPathCount} regressed persistent path(s) share clock "${c.clock}" in the same transition as the physical change.`,
      evidence: [c.clock],
      sourceArtifact: null,
    });
  }
  if (netDelay && netDelay.regressedCount > 0) {
    hints.push({
      domain: "timing",
      title: "Check net-delay growth on regressed paths",
      reason: `Net delay grew on ${netDelay.regressedCount} regressed path(s) (combined ${fmt(netDelay.totalDeltaRegressed)} ns) alongside the physical change.`,
      evidence: [`combined net-delay growth ${fmt(netDelay.totalDeltaRegressed)} ns`],
      sourceArtifact: null,
    });
  }
  if (!regressed.length && improved.length) {
    hints.push({
      domain: "physical",
      title: "Confirm the physical improvement is expected",
      reason: `${improved.length} physical metric(s) improved (${improved.map((m) => m.metric).join(", ")}); verify no tradeoff hides in other metrics.`,
      evidence: improved.map((m) => `${m.metric}: ${m.baselineValue} → ${m.candidateValue}`),
      sourceArtifact: physicalSourceArtifact(candidateRun, improved[0].metric),
    });
  }

  const priorityOf = (t) =>
    /congestion/i.test(t) ? 1
    : /utilization/i.test(t) ? 2
    : /wirelength/i.test(t) ? 3
    : /DRC/i.test(t) ? 4
    : 99;
  hints.sort((a, b) => {
    const pa = priorityOf(a.title);
    const pb = priorityOf(b.title);
    if (pa !== pb) return pa - pb;
    return String(a.title).localeCompare(String(b.title));
  });
  return hints.map((h, i) => ({ id: `phys-inv-${String(i + 1).padStart(2, "0")}`, priority: i + 1, ...h }));
}