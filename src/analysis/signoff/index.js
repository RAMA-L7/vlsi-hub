// Signoff Readiness - public surface (docs/signoff-readiness.md).
// Pure ESM, deterministic, browser-compatible. No React, no IndexedDB, no AI.
//
// VLSI Hub is a signoff EVIDENCE and READINESS cockpit, not a golden signoff
// engine: it collects, normalizes, tracks, compares and reports evidence that
// EDA tools (PrimeTime, Tempus, Innovus, ICC2, Calibre, Voltus, ...) produced.

export { EVIDENCE_STATUS, EVIDENCE_LIFECYCLE, evidenceKey, evidenceProvenance, lifecycleOf, withScenarios, normalizeScenarioMetrics } from "./evidence.js";
export { DOMAIN_ORDER, DOMAIN_LABEL, CHECK_DEFS, DEFAULT_SIGNOFF_CONFIG, normalizeConfig, checkOrder, scenarioCheckOrder } from "./domains.js";
export { evaluateReadiness, READINESS_CLASS } from "./readiness.js";
export { WAIVER_KINDS, WAIVER_STATUSES, isWaiverActive, matchWaiversForRun, findMatchingWaiver } from "./waivers.js";
export { coverageOf, coverageForAll } from "./coverage.js";
export { compareReadiness, TRANSITION } from "./compare.js";
export { signoffGateContribution } from "./gates.js";
export { readinessByExperiment } from "./experiments.js";
export { normalizeScenario, scenarioKey } from "../../adapters/contract.js";

import { EVIDENCE_STATUS } from "./evidence.js";
import { DOMAIN_ORDER, DOMAIN_LABEL } from "./domains.js";

const STATUS_ICON = {
  [EVIDENCE_STATUS.PASS]: "✓",
  [EVIDENCE_STATUS.FAIL]: "✗",
  [EVIDENCE_STATUS.WAIVED]: "~",
  [EVIDENCE_STATUS.NOT_AVAILABLE]: "⚠",
  [EVIDENCE_STATUS.NOT_EVALUATED]: "?",
};

/**
 * Human-readable readiness report (mirrors formatGateText). Deterministic.
 */
export function formatReadinessText(report) {
  const lines = [];
  if (!report) return "No readiness report.";
  lines.push(`Signoff readiness: ${report.classification}`);
  if (report.runId) lines.push(`Run: ${report.runId}${report.stage ? ` · stage ${report.stage}` : ""}`);
  lines.push("");
  for (const domain of DOMAIN_ORDER) {
    const d = report.domains && report.domains[domain];
    if (!d) continue;
    lines.push(`${DOMAIN_LABEL[domain]}: ${d.status}`);
    for (const c of d.checks) {
      const tag = c.required ? "[required]" : "[optional]";
      const prov = c.sourceTool ? ` (${c.sourceTool}${c.sourceArtifact ? ` · ${c.sourceArtifact}` : ""})` : "";
      const scen = c.scenario ? ` @${c.scenario.name}` : "";
      lines.push(`  ${STATUS_ICON[c.status] || "?"} ${c.check}${scen} ${tag}${prov} - ${c.message}`);
    }
    lines.push("");
  }
  if (report.blockers.length) {
    lines.push(`Blockers (${report.blockers.length}):`);
    for (const b of report.blockers) lines.push(`  • ${b.domain}/${b.check}: ${b.message}`);
  } else {
    lines.push("Blockers: none");
  }
  if (report.waivedItems && report.waivedItems.length) {
    lines.push("");
    lines.push(`Waived (${report.waivedItems.length}):`);
    for (const w of report.waivedItems) {
      lines.push(`  ~ ${w.target}: ${w.waiverReason || ""} (owner: ${w.waiverOwner || "owner"})`);
    }
  }
  return lines.join("\n").trimEnd();
}
