// Per-domain evidence coverage (docs/signoff-readiness.md §11). Pure ESM.
//
// Coverage is DIFFERENT from readiness: it counts how much of the configured
// check space has evidence. It is reported per domain - there is deliberately
// no single global "signoff readiness percentage".

import { EVIDENCE_STATUS } from "./evidence.js";
import { DOMAIN_ORDER, DOMAIN_LABEL } from "./domains.js";

export function coverageOf(report, domain) {
  const d = report && report.domains && report.domains[domain];
  if (!d) return { domain, label: DOMAIN_LABEL[domain], evaluated: 0, total: 0, ratio: null };
  const total = d.checks.length;
  // "Evaluated" = checks backed by evidence (PASS/FAIL/NOT_EVALUATED).
  // NOT_AVAILABLE checks have no evidence and do NOT count as evaluated -
  // the gap stays visible.
  const evaluated = d.checks.filter((c) => c.status !== EVIDENCE_STATUS.NOT_AVAILABLE && c.status !== EVIDENCE_STATUS.NOT_EVALUATED).length;
  return {
    domain,
    label: DOMAIN_LABEL[domain],
    evaluated,
    total,
    ratio: total ? Math.round((evaluated / total) * 100) : null,
  };
}

/**
 * Per-domain coverage for every domain, in DOMAIN_ORDER.
 * `ratio` is a transparent count (evaluated/total checks) - not a score.
 */
export function coverageForAll(report) {
  return DOMAIN_ORDER.map((d) => coverageOf(report, d));
}
