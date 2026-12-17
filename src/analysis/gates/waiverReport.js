// Report-level waiver application (docs/regression-gates.md §15, workstream C).
// Pure ESM. Used by the CLI when a gate report was produced without waivers and
// waivers are supplied separately. The same classifyGate precedence as the
// engine is applied, so every entry point agrees on the verdict:
// a waived blocking failure yields PASS_WITH_WARNINGS, never a clean PASS.
//
// Promotion is a policy decision: baselineEligibility blocks
// PASS_WITH_WARNINGS unless allowPassWithWarnings is explicitly enabled.

import { GATE_STATUS } from "./gateResults.js";
import { classifyGate } from "./classifyGate.js";
import { findMatchingWaiver, matchWaiversForRun, isWaiverActive } from "../signoff/waivers.js";

function normalizeWaivers(waiversInput) {
  if (Array.isArray(waiversInput)) return waiversInput;
  if (waiversInput && Array.isArray(waiversInput.waivers)) return waiversInput.waivers;
  return [];
}

/**
 * Apply waivers to an existing GateReport and recompute its verdict with the
 * engine's classifier.
 *
 * @param {object} report GateReport from evaluateGate
 * @param {object} run    run the report belongs to (scope matching)
 * @param {Array|{waivers:Array}} waiversInput
 * @param {number|string|Date} [now]
 * @returns {object} a new report with WAIVED results and a consistent verdict
 */
export function applyWaiversToGateReport(report, run = {}, waiversInput, now) {
  const list = normalizeWaivers(waiversInput);
  const nowMs = now ? new Date(now).getTime() : Date.now();
  const hasRunScope = run && typeof run === "object" && Object.keys(run).length > 0;
  const activeWaivers = hasRunScope
    ? matchWaiversForRun({ waivers: list, run, now: nowMs })
    : list.filter((w) => isWaiverActive(w, nowMs));

  const waivedItems = [];
  const decorate = (r) => {
    if (!r) return r;
    const alreadyWaived = r.status === GATE_STATUS.WAIVED || r.waived === true;
    if (r.status !== GATE_STATUS.FAIL && !alreadyWaived) return r;
    const match = alreadyWaived
      ? null
      : findMatchingWaiver({
          waivers: activeWaivers,
          kinds: ["metric", "check"],
          targets: [r.metric, r.id],
          now: nowMs,
        });
    if (!alreadyWaived && !match) return r;
    const waiver = r.waiver || (match
      ? {
          id: match.id || null,
          reason: match.reason || "waived",
          approvedBy: match.approvedBy || match.owner || null,
          expiresAt: match.expiresAt || null,
        }
      : {});
    const item = {
      ...r,
      status: GATE_STATUS.WAIVED,
      originalStatus: r.originalStatus || GATE_STATUS.FAIL,
      waived: true,
      waiverId: r.waiverId || waiver.id || null,
      waiverReason: r.waiverReason || waiver.reason || null,
      waiverOwner: r.waiverOwner || waiver.approvedBy || null,
      waiverExpiresAt: r.waiverExpiresAt || waiver.expiresAt || null,
      waiver,
    };
    waivedItems.push(item);
    return item;
  };

  const targetResults = (report.targetResults || []).map(decorate);
  const baselineResults = (report.baselineResults || []).map(decorate);
  const allResults = [...targetResults, ...baselineResults];
  const classification = classifyGate({
    results: allResults,
    runCompleteness: { complete: report.completeness === "COMPLETE" },
  });

  return {
    ...report,
    status: classification.verdict,
    reason: classification.reason,
    summary: {
      total: allResults.length,
      passed: allResults.filter((r) => r.status === GATE_STATUS.PASS).length,
      failed: classification.blockingFailures.length + classification.warnings.length,
      warnings: classification.warnings.length,
      notEvaluated: classification.notEvaluated.length,
      blockingFailures: classification.blockingFailures.length,
      waived: waivedItems.length,
    },
    blockingFailures: classification.blockingFailures,
    warnings: classification.warnings,
    notEvaluated: classification.notEvaluated,
    waivedItems,
    // Backward-compatible alias used by the CLI text formatter.
    waivedFailures: waivedItems,
    targetResults,
    baselineResults,
  };
}
