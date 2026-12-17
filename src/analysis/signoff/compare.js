// Cross-run signoff evidence comparison (docs/signoff-readiness.md §15-§16).
// Pure ESM. Reuses readiness evaluation; adds no new analysis.
//
// Key distinction (invariant, docs §28):
//   evidence loss (PASS → NOT_AVAILABLE) is NEVER classified as a regression.

import { EVIDENCE_STATUS, EVIDENCE_LIFECYCLE } from "./evidence.js";

export const TRANSITION = {
  UNCHANGED: "UNCHANGED",
  REGRESSED: "REGRESSED",       // PASS → FAIL (available evidence got worse)
  RESOLVED: "RESOLVED",         // FAIL → PASS
  EVIDENCE_LOST: "EVIDENCE_LOST", // available → NOT_AVAILABLE
  EVIDENCE_GAINED: "EVIDENCE_GAINED", // NOT_AVAILABLE → available
  STALE: "STALE",               // previous evidence's source artifact changed
  CHANGED: "CHANGED",           // FAIL ↔ NOT_EVALUATED / NOT_EVALUATED ↔ FAIL etc.
};

function transitionFor(prevStatus, currStatus) {
  const avail = new Set([EVIDENCE_STATUS.PASS, EVIDENCE_STATUS.FAIL, EVIDENCE_STATUS.WAIVED, EVIDENCE_STATUS.NOT_EVALUATED]);
  if (prevStatus === currStatus) return TRANSITION.UNCHANGED;
  if (prevStatus === EVIDENCE_STATUS.PASS && currStatus === EVIDENCE_STATUS.FAIL) return TRANSITION.REGRESSED;
  if (prevStatus === EVIDENCE_STATUS.FAIL && currStatus === EVIDENCE_STATUS.PASS) return TRANSITION.RESOLVED;
  if (avail.has(prevStatus) && currStatus === EVIDENCE_STATUS.NOT_AVAILABLE) return TRANSITION.EVIDENCE_LOST;
  if (prevStatus === EVIDENCE_STATUS.NOT_AVAILABLE && avail.has(currStatus)) return TRANSITION.EVIDENCE_GAINED;
  return TRANSITION.CHANGED;
}

function overallTransition(prevClass, currClass) {
  if (prevClass === currClass) return TRANSITION.UNCHANGED;
  if (prevClass === "READY" && currClass === "NOT_READY") return TRANSITION.REGRESSED;
  if (prevClass === "READY" && currClass === "INCOMPLETE") return TRANSITION.EVIDENCE_LOST;
  if (prevClass === "NOT_READY" && currClass === "INCOMPLETE") return TRANSITION.REGRESSED;
  if (prevClass === "INCOMPLETE" && currClass === "READY") return TRANSITION.EVIDENCE_GAINED;
  if (prevClass === "INCOMPLETE" && currClass === "NOT_READY") return TRANSITION.REGRESSED;
  if (prevClass === "NOT_READY" && currClass === "READY") return TRANSITION.RESOLVED;
  return TRANSITION.CHANGED;
}

/**
 * Compare two readiness reports (same evidence configuration required).
 *
 * @param {object} prev  earlier evaluateReadiness report
 * @param {object} curr  later   evaluateReadiness report (current)
 * @returns {object} { overall, transitions, summary }
 */
export function compareReadiness(prev, curr) {
  const prevChecks = new Map();
  const pDomains = (prev && prev.domains) || {};
  for (const domain of Object.keys(pDomains)) {
    for (const c of pDomains[domain].checks || []) prevChecks.set(`${domain}/${c.check}`, c);
  }

  const transitions = [];
  const cDomains = (curr && curr.domains) || {};
  for (const domain of Object.keys(cDomains)) {
    for (const c of cDomains[domain].checks || []) {
      const key = `${domain}/${c.check}`;
      const p = prevChecks.get(key) || null;
      if (!p) {
        transitions.push({ domain, check: c.check, transition: TRANSITION.EVIDENCE_GAINED, prevStatus: null, currStatus: c.status });
        continue;
      }
      let transition = transitionFor(p.status, c.status);
      if (transition === TRANSITION.UNCHANGED && p.status !== EVIDENCE_STATUS.NOT_AVAILABLE && p.artifactId) {
        const currArtifact = ((curr && curr.artifacts) || []).find((a) => a.id === p.artifactId);
        if (currArtifact && p.sha256 && currArtifact.sha256 && currArtifact.sha256 !== p.sha256) {
          transition = TRANSITION.STALE; // evidence captured from a changed artifact - re-analysis pending
        }
      }
      transitions.push({ domain, check: c.check, transition, prevStatus: p.status, currStatus: c.status });
    }
  }

  const summary = { total: transitions.length, unchanged: 0, regressed: 0, resolved: 0, evidenceLost: 0, evidenceGained: 0, stale: 0, changed: 0 };
  for (const t of transitions) {
    if (t.transition === TRANSITION.UNCHANGED) summary.unchanged += 1;
    else if (t.transition === TRANSITION.REGRESSED) summary.regressed += 1;
    else if (t.transition === TRANSITION.RESOLVED) summary.resolved += 1;
    else if (t.transition === TRANSITION.EVIDENCE_LOST) summary.evidenceLost += 1;
    else if (t.transition === TRANSITION.EVIDENCE_GAINED) summary.evidenceGained += 1;
    else if (t.transition === TRANSITION.STALE) summary.stale += 1;
    else summary.changed += 1;
  }

  return {
    prevRunId: prev && prev.runId,
    currRunId: curr && curr.runId,
    overall: {
      prev: prev ? prev.classification : null,
      curr: curr ? curr.classification : null,
      transition: prev && curr ? overallTransition(prev.classification, curr.classification) : null,
    },
    transitions,
    summary,
  };
}

export { EVIDENCE_LIFECYCLE };
