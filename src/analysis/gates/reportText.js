// Human-readable gate report text (docs/regression-gates.md §21). Pure ESM.

import { formatNumber, formatDelta } from "./gateResults.js";

export function formatGateText(report) {
  const L = [];
  L.push(`ENGINEERING GATES - ${report.status}`);
  L.push(`  run          ${report.runId || "(no run id)"}`);
  L.push(`  baseline     ${report.baselineRunId || "(none)"}`);
  L.push(`  stage        ${report.stage || "(unspecified)"}`);
  L.push(`  completeness ${report.completeness}`);
  const waivedPart = report.summary.waived ? `, ${report.summary.waived} waived` : "";
  L.push(`  summary      ${report.summary.total} gates - ${report.summary.passed} passed, ${report.summary.failed} failed${waivedPart}, ${report.summary.warnings} warned, ${report.summary.notEvaluated} not evaluated, ${report.summary.blockingFailures} blocking failure(s)`);
  L.push("");

  if (report.errors && report.errors.length) {
    L.push("CONFIGURATION ERRORS:");
    for (const e of report.errors) L.push(`  [${e.code}] ${e.message}`);
    L.push("");
  }

  if (report.targetResults && report.targetResults.length) {
    L.push("TARGET GATES:");
    for (const r of report.targetResults) {
      const src = r.source && r.source.sourceArtifactId ? ` (from ${r.source.sourceKind} ${r.source.sourceArtifactId})` : ` (from ${r.source ? r.source.sourceKind : "unknown"})`;
      const detail = r.status === "PASS" || r.status === "FAIL" || r.status === "WAIVED" ? r.explanation : r.reason;
      L.push(`  ${pad(r.status, 12)} ${pad(r.metric, 28)} ${r.operator} ${formatNumber(r.expected)}  actual=${formatNumber(r.actual)}  ${detail}${src}`);
    }
    L.push("");
  }

  if (report.baselineResults && report.baselineResults.length) {
    L.push("BASELINE GATES:");
    for (const r of report.baselineResults) {
      const src = r.source && r.source.sourceArtifactId ? ` (from ${r.source.sourceKind} ${r.source.sourceArtifactId})` : ` (from ${r.source ? r.source.sourceKind : "unknown"})`;
      const detail = r.status === "PASS" || r.status === "FAIL" || r.status === "WAIVED" ? r.explanation : r.reason;
      L.push(`  ${pad(r.status, 12)} ${pad(r.metric, 28)} base=${formatNumber(r.baselineValue)}  actual=${formatNumber(r.actual)}  delta=${formatDelta(r.delta)}  allowed=${formatNumber(r.allowedRegression)}  ${detail}${src}`);
    }
    L.push("");
  }

  if (report.waivedItems && report.waivedItems.length) {
    L.push("WAIVED ITEMS:");
    for (const w of report.waivedItems) {
      L.push(`  ${pad(w.metric || w.id, 28)} owner=${w.waiverOwner || "owner"}  reason=${w.waiverReason || ""}`);
    }
    L.push("");
  }

  if (report.correlations && report.correlations.length) {
    L.push("RELATED EVIDENCE (correlation engine):");
    for (const c of report.correlations) {
      L.push(`  ${pad(c.strength || "?", 10)} ${c.label} - ${c.explanation}`);
    }
    L.push("");
  }

  L.push(`VERDICT: ${report.status} - ${report.reason || ""}`);
  return L.join("\n");
}

function pad(s, n) {
  s = String(s == null ? "" : s);
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}