// Safe gate-driven workflow automation (docs/workflow-automation.md).
// Public surface: machine-readable workflow results, eligibility policy,
// final gate evaluation on completion, and safe/explicit baseline promotion
// with override + append-only audit. NO design modification - VLSI Hub
// automates workflow decisions, never EDA tool runs or RTL/physical input.

export {
  DEFAULT_POLICY,
  normalizePolicy,
  baselineEligibility,
} from "./baselinePolicy.js";
export {
  RUN_GATE_STATUS,
  RUN_GATE_STATUSES,
  WORKFLOW_ACTION,
  gateStatusOf,
} from "./actions.js";
export {
  appendAuditEvent,
  listAuditEvents,
  countAuditEvents,
  normalizeActor,
} from "./audit.js";

import { evaluateGate } from "../analysis/gates/index.js";
import { baselineEligibility, normalizePolicy } from "./baselinePolicy.js";
import { gateStatusOf } from "./actions.js";
import { appendAuditEvent, normalizeActor } from "./audit.js";
import { loadRun, updateRunGateStatus } from "../storage/runs.js";
import { getBaseline, setBaseline } from "../storage/baselines.js";
import { getGateConfig } from "../storage/targets.js";
import { listWaivers } from "../storage/waivers.js";
import { StorageError, ERROR_CODES } from "../storage/errors.js";

function policyOf(policy) {
  return normalizePolicy(policy);
}

/**
 * Compact, serializable gate evidence for a report - used in audit events and
 * the machine-readable result so a blocked promotion is always explainable.
 */
export function gateEvidenceOf(report) {
  if (!report) return undefined;
  const fail = (r) => {
    const row = {
      metric: r.metric,
      actual: r.actual,
    };
    if (r.operator !== undefined) row.operator = r.operator;
    if (r.expected !== undefined) row.expected = r.expected;
    if (r.baselineValue !== undefined) row.baselineValue = r.baselineValue;
    if (r.allowedRegression !== undefined) row.allowedRegression = r.allowedRegression;
    if (r.source) row.source = r.source;
    return row;
  };
  return {
    status: report.status,
    completeness: report.completeness,
    summary: report.summary,
    blockingFailures: Array.isArray(report.blockingFailures) ? report.blockingFailures.map(fail) : [],
    warnings: Array.isArray(report.warnings) ? report.warnings.map(fail) : [],
    waivedItems: Array.isArray(report.waivedItems)
      ? report.waivedItems.map((w) => ({
          metric: w.metric,
          waiverId: w.waiverId || null,
          waiverOwner: w.waiverOwner || null,
          waiverReason: w.waiverReason || null,
        }))
      : [],
    correlations: Array.isArray(report.correlations) ? report.correlations.map((c) => ({ type: c.type, strength: c.strength, label: c.label })) : [],
  };
}

/**
 * Machine-readable workflow result (§21). Pure and deterministic:
 * same inputs -> same result. NO storage access.
 *
 * @param {object} input { run, baselineRun, config, policy, waivers?, now? }
 * @returns {object} {
 *   runId, executionStatus, gateStatus, baselineRunId,
 *   baselineEligible, promotionAllowed, overrideRequired, reasons,
 *   report, policy
 * }
 */
export function evaluateWorkflow({ run, baselineRun, config, policy, waivers = [], now }) {
  const p = policyOf(policy);
  const report = evaluateGate({ run, baselineRun, config: config || {}, waivers, now });
  const gateStatus = gateStatusOf(report.status);
  const decision = baselineEligibility({
    executionStatus: run && run.status,
    gateStatus,
    policy: p,
  });
  return {
    runId: run ? run.id || null : null,
    executionStatus: run ? run.status || null : null,
    gateStatus,
    baselineRunId: baselineRun ? baselineRun.id || null : null,
    baselineEligible: decision.eligible,
    promotionAllowed: decision.promotionAllowed,
    overrideRequired: decision.overrideRequired,
    reasons: decision.reasons,
    report,
    policy: p,
  };
}

async function loadContext({ blockId, stage, runId, waivers }) {
  const run = await loadRun(runId);
  const baseline = await getBaseline(blockId, stage);
  const baselineRun = baseline ? await loadRun(baseline.runId).catch(() => null) : null;
  const config = await getGateConfig(blockId, stage);
  const resolvedWaivers = Array.isArray(waivers)
    ? waivers
    : await listWaivers({ blockId, stage }).catch(() => []);
  return { run, baselineRun, config, waivers: resolvedWaivers };
}

// Effective policy: an explicit caller policy wins; otherwise the operator's
// stored per-stage policy (config.policy) applies; otherwise conservative
// defaults. The stored policy is the authoritative operator configuration.
function effectivePolicy(policy, config) {
  if (policy !== undefined && policy !== null) return policyOf(policy);
  return policyOf((config && config.policy) || {});
}

/**
 * Final gate evaluation at run completion. Idempotent: re-running with the same
 * inputs re-evaluates (cheap, deterministic) but only persists + audits a
 * CHANGED gate status. A failed/aborted run is recorded as NOT_EVALUATED -
 * execution FAILED must never carry a gate PASS/FAIL verdict.
 *
 * When policy.autoPromotePassedRuns is explicitly true and the completed run
 * is PASS-eligible, promotion happens automatically through the same
 * eligibility + audit path.
 */
export async function finalizeRunGates({ blockId, stage, runId, policy, actor, waivers }) {
  const { run, baselineRun, config, waivers: resolvedWaivers } = await loadContext({ blockId, stage, runId, waivers });
  const p = effectivePolicy(policy, config);
  const who = normalizeActor(actor);

  if (run.status === "failed" || run.status === "aborted") {
    const want = "NOT_EVALUATED";
    let changed = false;
    if (run.gateStatus !== want) {
      await updateRunGateStatus(runId, want, { evaluatedAt: new Date().toISOString() });
      changed = true;
    }
    if (changed) {
      await appendAuditEvent({
        blockId, stage, runId,
        action: "RUN_GATE_EVALUATED",
        previousState: run.gateStatus || null,
        newState: want,
        reason: `execution ${run.status} - gates never reached a final evaluation`,
        actor: who,
        gateSummary: { status: want, completeness: "INCOMPLETE" },
      });
    }
    return {
      runId,
      executionStatus: run.status,
      gateStatus: want,
      baselineRunId: baselineRun ? baselineRun.id || null : null,
      baselineEligible: false,
      promotionAllowed: false,
      overrideRequired: false,
      reasons: [`Execution is ${run.status.toUpperCase()} - gates never reached a final evaluation.`],
    };
  }

  const wf = evaluateWorkflow({ run, baselineRun, config, policy: p, waivers: resolvedWaivers });

  if (run.gateStatus !== wf.gateStatus) {
    await updateRunGateStatus(runId, wf.gateStatus, { evaluatedAt: wf.report.timestamp });
    await appendAuditEvent({
      blockId, stage, runId,
      action: "RUN_GATE_EVALUATED",
      previousState: run.gateStatus || null,
      newState: wf.gateStatus,
      reason: wf.report.reason,
      actor: who,
      baselineRunId: wf.baselineRunId,
      gateSummary: gateEvidenceOf(wf.report),
    });
  }

  if (p.autoPromotePassedRuns && wf.gateStatus === "PASS" && wf.baselineEligible) {
    await promoteBaseline({
      blockId, stage, runId, policy: p,
      actor: "auto-policy",
      reason: "autoPromotePassedRuns policy enabled",
    });
  }

  return wf;
}

/**
 * Promote a run to baseline - the ONLY workflow action that mutates the
 * baseline. Safety contract (docs/workflow-automation.md §7):
 *
 *   - A live / incomplete / failed run is NEVER promotable (even with override).
 *   - An eligible run promotes via the safe path (BASELINE_PROMOTED).
 *   - A blocked run promotes ONLY with override=true + non-empty reason
 *     (BASELINE_OVERRIDE). Empty reason → rejected when requireOverrideReason.
 *   - The previous baseline is never deleted; it is preserved in history and
 *     every transition is appended to the audit log.
 *
 * @returns {Promise<object>} { promoted, alreadyBaseline?, ...workflowResult }
 *   plus the compact gate evidence in `gateSummary`.
 */
export async function promoteBaseline({ blockId, stage, runId, policy, reason, actor, override, waivers }) {
  const { run, baselineRun, config, waivers: resolvedWaivers } = await loadContext({ blockId, stage, runId, waivers });
  const p = effectivePolicy(policy, config);
  const wf = evaluateWorkflow({ run, baselineRun, config, policy: p, waivers: resolvedWaivers });
  const who = normalizeActor(actor);
  const trimmedReason = reason && String(reason).trim() ? String(reason).trim() : "";
  const evidence = gateEvidenceOf(wf.report);

  const previousState = { baselineRunId: baselineRun ? baselineRun.id || null : null };

  await appendAuditEvent({
    blockId, stage, runId,
    action: "BASELINE_PROMOTION_REQUESTED",
    previousState,
    reason: trimmedReason || "manual promotion",
    actor: who,
    baselineRunId: wf.baselineRunId,
  });

  if (previousState.baselineRunId === runId) {
    return { promoted: false, alreadyBaseline: true, ...wf, gateSummary: evidence };
  }

  if (run.status !== "completed") {
    await appendAuditEvent({
      blockId, stage, runId,
      action: "BASELINE_PROMOTION_BLOCKED",
      previousState,
      newState: previousState,
      reason: wf.reasons.join(" "),
      actor: who,
      baselineRunId: wf.baselineRunId,
      gateSummary: evidence,
    });
    return { promoted: false, ...wf, gateSummary: evidence };
  }

  if (wf.baselineEligible) {
    await setBaseline({
      blockId, stage, runId,
      reason: trimmedReason || "gates passed",
      actor: who,
      gateStatus: wf.gateStatus,
      promotionType: "promotion",
    });
    await appendAuditEvent({
      blockId, stage, runId,
      action: "BASELINE_PROMOTED",
      previousState,
      newState: { baselineRunId: runId },
      reason: trimmedReason || "gates passed",
      actor: who,
      baselineRunId: wf.baselineRunId,
      gateSummary: evidence,
    });
    return { promoted: true, ...wf, gateSummary: evidence };
  }

  // Blocked → override path.
  if (override) {
    if (p.requireOverrideReason && !trimmedReason) {
      await appendAuditEvent({
        blockId, stage, runId,
        action: "BASELINE_PROMOTION_BLOCKED",
        previousState,
        newState: previousState,
        reason: "override requested without a reason (requireOverrideReason)",
        actor: who,
        baselineRunId: wf.baselineRunId,
        gateSummary: evidence,
      });
      throw new StorageError(
        ERROR_CODES.VALIDATION,
        "A non-empty reason is required to override a blocked baseline promotion (policy.requireOverrideReason).",
        { operation: "promoteBaseline" }
      );
    }
    await setBaseline({
      blockId, stage, runId,
      reason: trimmedReason || "override",
      actor: who,
      gateStatus: wf.gateStatus,
      promotionType: "override",
    });
    await appendAuditEvent({
      blockId, stage, runId,
      action: "BASELINE_OVERRIDE",
      previousState,
      newState: { baselineRunId: runId },
      reason: trimmedReason,
      actor: who,
      baselineRunId: wf.baselineRunId,
      gateSummary: evidence,
    });
    return { promoted: true, override: true, ...wf, gateSummary: evidence };
  }

  await appendAuditEvent({
    blockId, stage, runId,
    action: "BASELINE_PROMOTION_BLOCKED",
    previousState,
    newState: previousState,
    reason: wf.reasons.join(" "),
    actor: who,
    baselineRunId: wf.baselineRunId,
    gateSummary: evidence,
  });
  return { promoted: false, ...wf, gateSummary: evidence };
}