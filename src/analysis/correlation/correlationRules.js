// Correlation rules - the "what appears related?" layer of VLSI Hub.
//
// Every rule is a pure function over a CorrelationContext (normalized runs +
// RunComparison). Rules consume comparison evidence ONLY (metric deltas, issue
// classes, persistent path deltas) and produce a Correlation or null.
//
// Discipline (docs/correlation.md):
//   • Correlation, not causation - never "X caused Y".
//   • Evidence is traceable to source artifacts where the run carries them.
//   • Strength (STRONG/MEDIUM/WEAK) follows the explicit thresholds below.
//   • Deterministic: same inputs ⇒ same rules, strength, evidence, ordering.
//
// Rule inventory (5–8 high-value, per Phase 4 contract):
//   A  TIMING_PHYSICAL_CORRELATION   timing regresses ↔ physical regresses
//   B  TIMING_PATH_CLUSTER           many regressed paths share a clock/group
//   C  NET_DELAY_CORRELATION          net delay grew ↔ slack regressed
//   D  LOGIC_DELAY_CORRELATION        logic delay grew ↔ slack regressed
//   E  NEW_ERROR_QOR_CORRELATION      new ERROR issues ↔ QoR regression
//   F  WARNING_CHANGE                 warning count/spike - observation only

import {
  regressedMetricChanges,
  metricsInNamespace,
  metricChangesByKey,
  hasMetricRegression,
  capMetricChanges,
} from "./correlateMetrics.js";
import { newIssuesBySeverity, severityTotals, capIssues } from "./correlateIssues.js";
import {
  regressedPersistentPaths,
  clusterRegressedPaths,
  delayAnalysis,
  capPaths,
  uniqueSorted,
} from "./correlateTiming.js";
import { regressedPhysicalMetrics, capPhysicalMetrics } from "./correlatePhysical.js";

export const STRENGTH = { STRONG: "STRONG", MEDIUM: "MEDIUM", WEAK: "WEAK" };
export const SEVERITY = { HIGH: "high", MEDIUM: "medium", LOW: "low" };

const STRENGTH_WEIGHT = { STRONG: 0, MEDIUM: 1, WEAK: 2 };
export function strengthRank(s) {
  return STRENGTH_WEIGHT[s] !== undefined ? STRENGTH_WEIGHT[s] : 2;
}
export function severityForStrength(s) {
  if (s === STRENGTH.STRONG) return SEVERITY.HIGH;
  if (s === STRENGTH.MEDIUM) return SEVERITY.MEDIUM;
  return SEVERITY.LOW;
}

// Transparent thresholds shared by the rules (documented in docs/correlation.md).
export const REGRESSED_PATH_FLOOR = 2; // min regressed persistent paths to count as a timing signal
export const MAX_EVIDENCE_PER_KIND = 5; // cap per evidence kind, deterministic slice
export const MAX_AFFECTED = 10; // cap on affected entities / endpoints listed

export const RULE_ORDER = [
  "TIMING_PHYSICAL_CORRELATION",
  "TIMING_PATH_CLUSTER",
  "NET_DELAY_CORRELATION",
  "LOGIC_DELAY_CORRELATION",
  "NEW_ERROR_QOR_CORRELATION",
  "WARNING_CHANGE",
];

export const RULE_META = {
  TIMING_PHYSICAL_CORRELATION: { label: "Timing ↔ Physical", domains: ["timing", "physical"] },
  TIMING_PATH_CLUSTER: { label: "Regressed timing path cluster", domains: ["timing"] },
  NET_DELAY_CORRELATION: { label: "Net delay ↔ slack regression", domains: ["timing"] },
  LOGIC_DELAY_CORRELATION: { label: "Logic delay ↔ slack regression", domains: ["timing"] },
  NEW_ERROR_QOR_CORRELATION: { label: "New errors ↔ QoR regression", domains: ["issues", "qor"] },
  WARNING_CHANGE: { label: "Warning change", domains: ["issues", "logs"] },
};

// ── small deterministic helpers ──────────────────────────────────────────────

function artifactList(run) {
  return Array.isArray(run && run.artifacts) ? run.artifacts : [];
}

function pickArtifact(artifacts, types, preferredId) {
  const pref = artifacts.find((a) => a.id === preferredId);
  if (pref) return pref;
  const byType = artifacts.filter((a) => types.includes(a.type));
  if (byType.length) {
    byType.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
    return byType[0];
  }
  return null;
}

function artifactRef(a) {
  if (!a) return null;
  return { id: a.id, name: a.name, type: a.type, runId: a.runId };
}

function pathArtifact(path, ctx) {
  return artifactRef(pickArtifact(ctx.candidateArtifacts, ["timing_rpt"], path && path.artifactId));
}

function issueArtifact(issue, ctx) {
  return artifactRef(pickArtifact(ctx.candidateArtifacts, ["log"], issue && issue.artifactId));
}

function metricArtifact(ctx) {
  return artifactRef(pickArtifact(ctx.candidateArtifacts, ["qor_rpt", "metrics", "log"]));
}

function mkEvidence(fields) {
  const ev = { domain: fields.domain, kind: fields.kind };
  if (fields.key !== undefined) ev.key = fields.key;
  if (fields.label !== undefined) ev.label = fields.label;
  if (fields.baselineValue !== undefined) ev.baselineValue = fields.baselineValue;
  if (fields.candidateValue !== undefined) ev.candidateValue = fields.candidateValue;
  if (fields.delta !== undefined) ev.delta = fields.delta;
  if (fields.stableKey !== undefined) ev.stableKey = fields.stableKey;
  if (fields.sourceArtifact) ev.sourceArtifact = fields.sourceArtifact;
  if (fields.explanation) ev.explanation = fields.explanation;
  return ev;
}

function fmtDelta(d) {
  if (typeof d !== "number") return "n/a";
  return `${d >= 0 ? "+" : ""}${d}`;
}

function mkCorrelation(ctx, type, strength, evidence, affectedEntities, explanation, hints) {
  const meta = RULE_META[type] || { label: type, domains: [] };
  return {
    type,
    label: meta.label,
    domains: meta.domains,
    severity: severityForStrength(strength),
    strength,
    evidence,
    affectedEntities: uniqueSorted(affectedEntities, MAX_AFFECTED),
    sourceRuns: [
      { ...(ctx.comp.baseline || {}), role: "baseline" },
      { ...(ctx.comp.candidate || {}), role: "candidate" },
    ],
    explanation,
    hints: hints || [],
  };
}

// ── Rule A: TIMING_PHYSICAL_CORRELATION ─────────────────────────────────────

function ruleTimingPhysical(ctx) {
  const { comp } = ctx;
  const physReg = regressedPhysicalMetrics(comp);
  if (!physReg.length) return null;

  const timingMetricReg = hasMetricRegression(comp.metricChanges, "qor.wns") ||
    hasMetricRegression(comp.metricChanges, "qor.tns") ||
    metricsInNamespace(regressedMetricChanges(comp), "timing").length > 0;
  const regPaths = regressedPersistentPaths(comp);
  const timingSignal = timingMetricReg || regPaths.length >= REGRESSED_PATH_FLOOR;
  if (!timingSignal) return null;

  const evidence = [];
  for (const m of capPhysicalMetrics(physReg, MAX_EVIDENCE_PER_KIND)) {
    evidence.push(mkEvidence({
      domain: "physical",
      kind: "metric",
      key: m.metric,
      label: m.label,
      baselineValue: m.baselineValue,
      candidateValue: m.candidateValue,
      delta: m.delta,
      sourceArtifact: metricArtifact(ctx),
      explanation: `Physical metric ${m.metric} regressed (${fmtDelta(m.delta)}).`,
    }));
  }
  const timingMetrics = capMetricChanges(
    regressedMetricChanges(comp).filter(
      (m) => m.metric.startsWith("timing.") || m.metric === "qor.wns" || m.metric === "qor.tns" || m.metric === "qor.nvp"
    ),
    Math.min(3, MAX_EVIDENCE_PER_KIND)
  );
  for (const m of timingMetrics) {
    evidence.push(mkEvidence({
      domain: "timing",
      kind: "metric",
      key: m.metric,
      label: m.label,
      baselineValue: m.baselineValue,
      candidateValue: m.candidateValue,
      delta: m.delta,
      sourceArtifact: metricArtifact(ctx),
      explanation: `Timing metric ${m.metric} regressed (${fmtDelta(m.delta)}).`,
    }));
  }
  for (const p of capPaths(regPaths, MAX_EVIDENCE_PER_KIND)) {
    evidence.push(mkEvidence({
      domain: "timing",
      kind: "path",
      key: p.stableKey,
      label: `${p.startpoint} → ${p.endpoint}`,
      baselineValue: p.baselineSlack,
      candidateValue: p.candidateSlack,
      delta: p.deltaSlack,
      stableKey: p.stableKey,
      sourceArtifact: pathArtifact(p, ctx),
      explanation: `Timing path slack regressed (${fmtDelta(p.deltaSlack)} ns) in the same transition as physical metrics.`,
    }));
  }

  let strength;
  if (physReg.length >= 2 && timingMetricReg && comp.classification === "REGRESSED") {
    strength = STRENGTH.STRONG;
  } else if (physReg.length >= 2 || timingMetricReg) {
    strength = STRENGTH.MEDIUM;
  } else {
    strength = STRENGTH.WEAK;
  }

  const affected = [
    ...physReg.map((m) => m.metric),
    ...timingMetrics.map((m) => m.metric),
    ...regPaths.map((p) => p.stableKey),
  ];

  const explanation =
    `Timing regression and physical-metric regression (${physReg.length} metric(s)) occurred in the same transition. ` +
    `This is a correlation - it does not prove that one caused the other.`;

  const hints = [
    {
      title: "Investigate the physical metrics that moved with timing",
      reason: `${physReg.length} physical metric(s) regressed in the same transition as the timing signal (${fmtDelta(physReg[0].delta)} on ${physReg[0].metric}).`,
      evidence: physReg.map((m) => `${m.metric} ${fmtDelta(m.delta)}`),
      sourceArtifact: metricArtifact(ctx),
    },
  ];

  return mkCorrelation(ctx, "TIMING_PHYSICAL_CORRELATION", strength, evidence, affected, explanation, hints);
}

// ── Rule B: TIMING_PATH_CLUSTER ──────────────────────────────────────────────

function ruleTimingPathCluster(ctx) {
  const { comp } = ctx;
  const regPaths = regressedPersistentPaths(comp);
  if (regPaths.length < REGRESSED_PATH_FLOOR) return null;

  const clusters = clusterRegressedPaths(regPaths);
  if (!clusters.length) return null;
  const cluster = clusters[0];
  if (cluster.members.length < 2) return null;
  const members = cluster.members;

  const clocks = uniqueSorted(members.map((p) => p.clock), 5);
  const endpoints = uniqueSorted(members.map((p) => p.endpoint), MAX_AFFECTED);
  const pathGroups = uniqueSorted(members.map((p) => p.pathGroup), 5);

  const evidence = [];
  evidence.push(mkEvidence({
    domain: "timing",
    kind: "cluster",
    key: cluster.key,
    label: `Regressed timing path cluster (${cluster.kind})`,
    explanation: `${members.length} of ${regPaths.length} regressed persistent paths share ${cluster.kind} "${cluster.key}".`,
  }));
  for (const p of capPaths(members, MAX_EVIDENCE_PER_KIND)) {
    evidence.push(mkEvidence({
      domain: "timing",
      kind: "path",
      key: p.stableKey,
      label: `${p.startpoint} → ${p.endpoint}`,
      baselineValue: p.baselineSlack,
      candidateValue: p.candidateSlack,
      delta: p.deltaSlack,
      stableKey: p.stableKey,
      sourceArtifact: pathArtifact(p, ctx),
      explanation: `Path regressed within ${cluster.kind} cluster "${cluster.key}" (${fmtDelta(p.deltaSlack)} ns).`,
    }));
  }

  const n = members.length;
  const strength = n >= 3 && comp.classification === "REGRESSED" ? STRENGTH.STRONG : STRENGTH.MEDIUM;

  const affected = [...clocks, ...endpoints, ...pathGroups, ...members.map((p) => p.stableKey)];

  const explanation =
    `${n} persistent timing paths on ${cluster.kind} "${cluster.key}" regressed together. ` +
    `The cluster is evidence of a shared area to investigate - not proof of a single cause.`;

  const hints = [
    {
      title: `Inspect the regressed paths on ${cluster.kind} "${cluster.key}"`,
      reason: `${n} of ${regPaths.length} regressed persistent paths share ${cluster.kind} "${cluster.key}" in this transition.`,
      evidence: capPaths(members, MAX_EVIDENCE_PER_KIND).map((p) => p.stableKey),
      sourceArtifact: pathArtifact(members[0], ctx),
    },
    {
      title: "Review the endpoints inside the cluster",
      reason: `Endpoints ${endpoints.join(", ")} fall inside the regressed ${cluster.kind} cluster and may share routing or placement context.`,
      evidence: endpoints,
      sourceArtifact: pathArtifact(members[0], ctx),
    },
  ];

  return mkCorrelation(ctx, "TIMING_PATH_CLUSTER", strength, evidence, affected, explanation, hints);
}

// ── Rules C/D: NET_DELAY / LOGIC_DELAY ───────────────────────────────────────

function delayRule(ctx, field, type) {
  const { comp } = ctx;
  const persistent = (comp.timingPathChanges && comp.timingPathChanges.persistent) || [];
  const ana = delayAnalysis(persistent, field);
  if (ana.anyCount === 0) return null;

  const hasSlackReg = ana.regressedCount > 0 || comp.classification === "REGRESSED";
  if (!hasSlackReg) return null;

  const capF = field.charAt(0).toUpperCase() + field.slice(1);
  const evidence = [];
  const mainItems = capPaths(ana.incRegressed.map((e) => e.path), MAX_EVIDENCE_PER_KIND);
  for (const p of mainItems) {
    const b = p[`baseline${capF}`];
    const c = p[`candidate${capF}`];
    evidence.push(mkEvidence({
      domain: "timing",
      kind: "path",
      key: p.stableKey,
      label: `${p.startpoint} → ${p.endpoint}`,
      baselineValue: b,
      candidateValue: c,
      delta: Math.round((c - b) * 1000) / 1000,
      stableKey: p.stableKey,
      sourceArtifact: pathArtifact(p, ctx),
      explanation: `${field} grew (${b} → ${c} ns) while slack regressed (${fmtDelta(p.deltaSlack)} ns).`,
    }));
  }
  evidence.push(mkEvidence({
    domain: "timing",
    kind: "summary",
    key: type,
    label: `${field} growth across persistent paths`,
    delta: ana.totalDeltaRegressed,
    explanation:
      ana.regressedCount > 0
        ? `${ana.regressedCount} regressed path(s) show increased ${field}; combined growth ${ana.totalDeltaRegressed} ns.`
        : `${ana.anyCount} persistent path(s) show increased ${field}; combined growth ${ana.totalDeltaAny} ns. This is an observation - slack did not confirm a regression on those paths.`,
  }));

  let strength;
  if (ana.regressedCount >= 2) strength = STRENGTH.STRONG;
  else if (ana.regressedCount === 1) strength = STRENGTH.MEDIUM;
  else strength = STRENGTH.WEAK;

  const affected = [...mainItems.map((p) => p.stableKey)];

  const explanation =
    ana.regressedCount > 0
      ? `${field} increased on ${ana.regressedCount} path(s) that also show slack regression. Correlates with the regression - it is not proof that ${field} caused it.`
      : `${field} increased on persistent path(s) without a confirmed slack regression. Observation only.`;

  const hints = [
    {
      title: `Trace ${field} on the regressed paths`,
      reason: `${ana.regressedCount} regressed path(s) show increased ${field} in this transition (combined +${ana.totalDeltaRegressed} ns).`,
      evidence: mainItems.map((p) => p.stableKey),
      sourceArtifact: mainItems[0] ? pathArtifact(mainItems[0], ctx) : metricArtifact(ctx),
    },
  ];

  return mkCorrelation(ctx, type, strength, evidence, affected, explanation, hints);
}

// ── Rule E: NEW_ERROR_QOR_CORRELATION ────────────────────────────────────────

function ruleNewErrorQor(ctx) {
  const { comp } = ctx;
  const newErrors = newIssuesBySeverity(comp, "error");
  if (!newErrors.length) return null;

  const qorReg = capMetricChanges(
    regressedMetricChanges(comp).filter((m) => m.metric.startsWith("qor.")),
    MAX_EVIDENCE_PER_KIND
  );
  const qorRegressed = qorReg.length > 0;
  const wnsRegressed = hasMetricRegression(comp.metricChanges, "qor.wns");
  const regPaths = regressedPersistentPaths(comp);
  const hasSignal = qorRegressed || regPaths.length >= REGRESSED_PATH_FLOOR || comp.classification === "REGRESSED";
  if (!hasSignal) return null;

  const evidence = [];
  for (const i of capIssues(newErrors, MAX_EVIDENCE_PER_KIND)) {
    evidence.push(mkEvidence({
      domain: "issues",
      kind: "issue",
      key: i.stableKey || i.code || i.message,
      label: `${i.code || ""} ${i.message}`.trim(),
      stableKey: i.stableKey,
      sourceArtifact: issueArtifact(i, ctx),
      explanation: `New ${i.severity} issue appeared in this transition (${i.code || "no code"}).`,
    }));
  }
  for (const m of qorReg) {
    evidence.push(mkEvidence({
      domain: "qor",
      kind: "metric",
      key: m.metric,
      label: m.label,
      baselineValue: m.baselineValue,
      candidateValue: m.candidateValue,
      delta: m.delta,
      sourceArtifact: metricArtifact(ctx),
      explanation: `QoR metric ${m.metric} regressed (${fmtDelta(m.delta)}) in the same transition as new error issue(s).`,
    }));
  }

  let strength;
  if (wnsRegressed && comp.classification === "REGRESSED") strength = STRENGTH.STRONG;
  else if (qorRegressed) strength = STRENGTH.MEDIUM;
  else strength = STRENGTH.WEAK;

  const affected = [
    ...newErrors.map((i) => i.stableKey || i.code || i.message),
    ...qorReg.map((m) => m.metric),
  ];

  const explanation =
    `${newErrors.length} new error issue(s) appeared in the same transition as a QoR regression. ` +
    `This is a coincidence to investigate - not proof that the errors caused the regression.`;

  const hints = [
    {
      title: "Inspect the new error issues",
      reason: `${newErrors.length} new error issue(s) appeared this transition, which also shows QoR regression.`,
      evidence: capIssues(newErrors, MAX_EVIDENCE_PER_KIND).map((i) => `${i.code || ""} ${i.message}`.trim()),
      sourceArtifact: issueArtifact(newErrors[0], ctx),
    },
    {
      title: "Check whether the new errors touch the regressed metrics' logic",
      reason: `Categories ${[...new Set(newErrors.map((i) => i.category).filter(Boolean))].join(", ") || "unknown"} coincide with the QoR changes - correlation only, to be confirmed in the log.`,
      evidence: capIssues(newErrors, MAX_EVIDENCE_PER_KIND).map((i) => i.stableKey || i.code || i.message),
      sourceArtifact: issueArtifact(newErrors[0], ctx),
    },
  ];

  return mkCorrelation(ctx, "NEW_ERROR_QOR_CORRELATION", strength, evidence, affected, explanation, hints);
}

// ── Rule F: WARNING_CHANGE ───────────────────────────────────────────────────

function ruleWarningChange(ctx) {
  const { comp, baseline, candidate } = ctx;
  const newWarnings = newIssuesBySeverity(comp, "warning");
  const baseTotals = severityTotals(baseline);
  const candTotals = severityTotals(candidate);
  const warningDelta = (candTotals.warning || 0) - (baseTotals.warning || 0);
  if (newWarnings.length === 0 && warningDelta <= 0) return null;

  const evidence = [];
  for (const i of capIssues(newWarnings, MAX_EVIDENCE_PER_KIND)) {
    evidence.push(mkEvidence({
      domain: "issues",
      kind: "issue",
      key: i.stableKey || i.code || i.message,
      label: `${i.code || ""} ${i.message}`.trim(),
      stableKey: i.stableKey,
      sourceArtifact: issueArtifact(i, ctx),
      explanation: `New warning issue appeared in this transition.`,
    }));
  }
  evidence.push(mkEvidence({
    domain: "issues",
    kind: "count",
    key: "warningCount",
    label: "Warning count",
    baselineValue: baseTotals.warning,
    candidateValue: candTotals.warning,
    delta: warningDelta,
    explanation: `Warning count ${warningDelta >= 0 ? "increased" : "decreased"} by ${Math.abs(warningDelta)} in this transition.`,
  }));

  const strength = newWarnings.length >= 3 || warningDelta >= 5 ? STRENGTH.MEDIUM : STRENGTH.WEAK;

  const affected = [
    ...newWarnings.map((i) => i.stableKey || i.code || i.message),
    "warningCount",
  ];

  const explanation =
    `Warning count changed (${baseTotals.warning} → ${candTotals.warning}) with ${newWarnings.length} new warning(s). ` +
    `This is an observation - warnings may or may not relate to other changes in this transition.`;

  const hints = [
    {
      title: "Review the new warnings",
      reason: `${newWarnings.length} new warning issue(s) appeared; total warning count ${warningDelta >= 0 ? "rose" : "fell"} by ${Math.abs(warningDelta)}.`,
      evidence: capIssues(newWarnings, MAX_EVIDENCE_PER_KIND).map((i) => `${i.code || ""} ${i.message}`.trim()),
      sourceArtifact: issueArtifact(newWarnings[0], ctx) || metricArtifact(ctx),
    },
  ];

  return mkCorrelation(ctx, "WARNING_CHANGE", strength, evidence, affected, explanation, hints);
}

// ── orchestration ────────────────────────────────────────────────────────────

const RULE_RUNNERS = {
  TIMING_PHYSICAL_CORRELATION: ruleTimingPhysical,
  TIMING_PATH_CLUSTER: ruleTimingPathCluster,
  NET_DELAY_CORRELATION: ruleNetDelay,
  LOGIC_DELAY_CORRELATION: ruleLogicDelay,
  NEW_ERROR_QOR_CORRELATION: ruleNewErrorQor,
  WARNING_CHANGE: ruleWarningChange,
};

function ruleNetDelay(ctx) {
  return delayRule(ctx, "netDelay", "NET_DELAY_CORRELATION");
}

function ruleLogicDelay(ctx) {
  return delayRule(ctx, "logicDelay", "LOGIC_DELAY_CORRELATION");
}

/**
 * Run every rule over a CorrelationContext. Returns deterministic, sorted
 * correlations (no ids yet - assigned by the orchestrator). Only correlations
 * with real evidence are returned; each correlation carries `hints` which
 * investigation.js ranks and ids.
 */
export function runRules(ctx) {
  const results = [];
  for (const type of RULE_ORDER) {
    const runner = RULE_RUNNERS[type];
    if (!runner) continue;
    const corr = runner(ctx);
    if (corr) results.push(corr);
  }
  results.sort((a, b) => {
    const sw = strengthRank(a.strength) - strengthRank(b.strength);
    if (sw !== 0) return sw;
    return String(a.type).localeCompare(String(b.type));
  });
  return results;
}