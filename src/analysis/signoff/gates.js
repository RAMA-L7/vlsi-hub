// Signoff evidence → gate contribution (docs/signoff-readiness.md §22).
// Pure ESM. Bridges the signoff readiness model onto the existing gate engine
// ONLY through explicit configuration.
//
// Missing required evidence maps to gate status NOT_EVALUATED by default
// (policy.onMissingRequired: "INCOMPLETE"). It becomes FAIL only when the
// policy explicitly says so - NOT_AVAILABLE is never silently converted.

import { EVIDENCE_STATUS } from "./evidence.js";
import { DOMAIN_ORDER, DOMAIN_LABEL } from "./domains.js";

/**
 * @param {object} readiness  evaluateReadiness report
 * @param {object} policy     { onMissingRequired: "INCOMPLETE" | "FAIL" }
 * @returns {object} { results, summary }
 *   results: [{ domain, check, status, blocking, reason }]
 *   status values match gate engine vocabulary: PASS / FAIL / NOT_EVALUATED
 */
export function signoffGateContribution(readiness, policy = {}) {
  const onMissing = policy.onMissingRequired || (readiness && readiness.policy) || "INCOMPLETE";
  const results = [];
  for (const domain of DOMAIN_ORDER) {
    const d = readiness && readiness.domains && readiness.domains[domain];
    if (!d || d.external) continue;
    for (const c of d.checks) {
      if (!c.required) continue;
      let status = c.status;
      if (status === EVIDENCE_STATUS.NOT_AVAILABLE) {
        status = onMissing === "FAIL" ? "FAIL" : "NOT_EVALUATED";
      }
      results.push({
        domain: DOMAIN_LABEL[domain],
        check: c.check,
        metric: c.metric || null,
        status,
        blocking: true,
        required: true,
        waived: Boolean(c.waived),
        waiverId: c.waiverId || undefined,
        waiverReason: c.waiverReason || undefined,
        waiverOwner: c.waiverOwner || undefined,
        reason: status === "NOT_EVALUATED" && c.status === EVIDENCE_STATUS.NOT_AVAILABLE
          ? `missing required evidence (${c.message}) - policy maps NOT_AVAILABLE → NOT_EVALUATED`
          : c.message,
      });
    }
  }
  return {
    results,
    summary: {
      total: results.length,
      passed: results.filter((r) => r.status === "PASS").length,
      failed: results.filter((r) => r.status === "FAIL").length,
      waived: results.filter((r) => r.status === "WAIVED").length,
      notEvaluated: results.filter((r) => r.status === "NOT_EVALUATED").length,
    },
    policy: { onMissingRequired: onMissing },
  };
}
