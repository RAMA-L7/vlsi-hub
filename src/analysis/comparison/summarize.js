// Deterministic textual/structured summary of a RunComparison. Pure - given the
// same comparison it always produces the same text. Answers "What changed?"
// with evidence; it never explains "why".

import { classifyRegression, RUN_CLASS } from "./classifyRegression.js";

export function buildSummary(comp) {
  const metricChanges = comp.metricChanges || [];
  const issueChanges = comp.issueChanges || { counts: { new: 0, fixed: 0, persistent: 0 } };
  const pathChanges = comp.timingPathChanges || { counts: {} };

  const metricCounts = { IMPROVED: 0, REGRESSED: 0, UNCHANGED: 0, NOT_AVAILABLE: 0 };
  for (const m of metricChanges) {
    if (metricCounts[m.classification] !== undefined) metricCounts[m.classification]++;
    else metricCounts[m.classification] = 0;
  }

  return {
    classification: classifyRegression(comp),
    metricCounts,
    issueCounts: {
      new: issueChanges.counts.new || 0,
      fixed: issueChanges.counts.fixed || 0,
      persistent: issueChanges.counts.persistent || 0,
    },
    issueBySeverity: issueChanges.bySeverity || { new: {}, fixed: {}, persistent: {} },
    pathCounts: {
      new: pathChanges.counts.new || 0,
      noLongerReported: pathChanges.counts.noLongerReported || 0,
      persistent: pathChanges.counts.persistent || 0,
      improved: pathChanges.counts.improved || 0,
      regressed: pathChanges.counts.regressed || 0,
      unchanged: pathChanges.counts.unchanged || 0,
    },
  };
}

const PAD = (s, n) => String(s).padEnd(n);

export function formatSummary(comp, opts = {}) {
  const s = buildSummary(comp);
  const baseName = (comp.baseline && (comp.baseline.filename || comp.baseline.run_id)) || "baseline";
  const candName = (comp.candidate && (comp.candidate.filename || comp.candidate.run_id)) || "candidate";
  const lines = [];

  lines.push(`Comparison: ${baseName} -> ${candName}`);
  lines.push(`Classification: ${s.classification}`);
  lines.push("");

  lines.push("Metrics:");
  if (comp.metricChanges && comp.metricChanges.length) {
    for (const m of comp.metricChanges) {
      const b = m.baselineValue === undefined ? "n/a" : String(m.baselineValue);
      const c = m.candidateValue === undefined ? "n/a" : String(m.candidateValue);
      const d = m.delta === undefined ? "n/a" : `${m.delta >= 0 ? "+" : ""}${m.delta}`;
      lines.push(`  ${PAD(m.metric, 30)} ${PAD(b, 10)} -> ${PAD(c, 10)} (${PAD(d, 10)}) ${m.classification}`);
    }
  } else {
    lines.push("  (no comparable metrics)");
  }

  const issues = comp.issueChanges || { counts: { new: 0, fixed: 0, persistent: 0 } };
  lines.push("");
  lines.push("Issues:");
  lines.push(`  ${issues.counts.new || 0} new, ${issues.counts.fixed || 0} fixed, ${issues.counts.persistent || 0} persistent`);

  const paths = comp.timingPathChanges || { counts: {} };
  lines.push("");
  lines.push("Timing paths:");
  lines.push(`  ${paths.counts.new || 0} new, ${paths.counts.noLongerReported || 0} no longer reported, ${paths.counts.persistent || 0} persistent (${paths.counts.improved || 0} improved, ${paths.counts.regressed || 0} regressed, ${paths.counts.unchanged || 0} unchanged)`);

  if (opts.detail) {
    if (issues.new && issues.new.length) {
      lines.push("");
      lines.push("New issues:");
      for (const i of issues.new) lines.push(`  [${i.severity}] ${i.code || ""} ${i.message}`.trim());
    }
    if (issues.fixed && issues.fixed.length) {
      lines.push("");
      lines.push("Fixed issues:");
      for (const i of issues.fixed) lines.push(`  [${i.severity}] ${i.code || ""} ${i.message}`.trim());
    }
  }

  return lines.join("\n");
}