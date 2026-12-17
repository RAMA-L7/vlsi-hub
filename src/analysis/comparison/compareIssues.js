// Issue comparison across two runs, keyed by Issue.stableKey (docs/run-model.md
// §7.1). Identity is the stableKey, never line numbers, ordering, or array
// indexes. Result preserves severity/category and evidence for every issue.
//
// Terminology:
//   NEW        - in candidate only
//   FIXED      - in baseline only
//   PERSISTENT - present in both (same stableKey)

import { issueStableKey } from "../../adapters/contract.js";

export const ISSUE_CLASS = {
  NEW: "NEW",
  FIXED: "FIXED",
  PERSISTENT: "PERSISTENT",
};

export function issueKey(issue) {
  if (!issue) return null;
  if (issue.stableKey) return issue.stableKey;
  return issueStableKey(issue);
}

function pickEvidence(issue) {
  if (!issue) return null;
  return {
    severity: issue.severity,
    code: issue.code || issue.toolCode,
    category: issue.category,
    message: issue.message,
    occurrences: typeof issue.occurrences === "number" ? issue.occurrences : 1,
  };
}

/**
 * Compare issue lists across two runs.
 * @param {Array} baselineIssues  issues of the baseline run
 * @param {Array} candidateIssues issues of the candidate run
 * @returns {{
 *   new: Array, fixed: Array, persistent: Array,
 *   counts: { new, fixed, persistent },
 *   bySeverity: { new: {error,warning,info,note}, fixed: {…}, persistent: {…} }
 * }}
 */
export function compareIssues(baselineIssues, candidateIssues) {
  const base = baselineIssues || [];
  const cand = candidateIssues || [];

  const baseMap = new Map();
  for (const issue of base) {
    const key = issueKey(issue);
    if (key === null) continue;
    if (!baseMap.has(key)) baseMap.set(key, []);
    baseMap.get(key).push(issue);
  }
  const candMap = new Map();
  for (const issue of cand) {
    const key = issueKey(issue);
    if (key === null) continue;
    if (!candMap.has(key)) candMap.set(key, []);
    candMap.get(key).push(issue);
  }

  const newIssues = [];
  const fixedIssues = [];
  const persistent = [];

  for (const key of candMap.keys()) {
    if (!baseMap.has(key)) {
      for (const issue of candMap.get(key)) newIssues.push({ ...issue, class: ISSUE_CLASS.NEW });
    }
  }
  for (const key of baseMap.keys()) {
    if (!candMap.has(key)) {
      for (const issue of baseMap.get(key)) fixedIssues.push({ ...issue, class: ISSUE_CLASS.FIXED });
    }
  }
  for (const key of baseMap.keys()) {
    if (candMap.has(key)) {
      const baseGroup = baseMap.get(key);
      const candGroup = candMap.get(key);
      const baseEvidence = pickEvidence(baseGroup[0]);
      const candEvidence = pickEvidence(candGroup[0]);
      const baselineOccurrences = baseGroup.reduce((s, i) => s + (typeof i.occurrences === "number" ? i.occurrences : 1), 0);
      const candidateOccurrences = candGroup.reduce((s, i) => s + (typeof i.occurrences === "number" ? i.occurrences : 1), 0);
      persistent.push({
        stableKey: key,
        ...baseEvidence,
        class: ISSUE_CLASS.PERSISTENT,
        baselineOccurrences,
        candidateOccurrences,
        occurrencesDelta: candidateOccurrences - baselineOccurrences,
        baselineEvidence: baseEvidence,
        candidateEvidence: candEvidence,
      });
    }
  }

  // Deterministic ordering for the report.
  const sortBy = (arr) =>
    arr.sort((a, b) => {
      const sev = (s) => ({ error: 0, warning: 1, info: 2, note: 3 })[s] ?? 4;
      const aSev = sev(a.severity), bSev = sev(b.severity);
      if (aSev !== bSev) return aSev - bSev;
      return String(a.stableKey || a.code || a.message).localeCompare(String(b.stableKey || b.code || b.message));
    });
  sortBy(newIssues);
  sortBy(fixedIssues);
  sortBy(persistent);

  const sevCounts = (arr) => {
    const c = { error: 0, warning: 0, info: 0, note: 0 };
    for (const i of arr) {
      const s = i.severity;
      if (c[s] !== undefined) c[s]++;
      else c.other = (c.other || 0) + 1;
    }
    return c;
  };

  return {
    new: newIssues,
    fixed: fixedIssues,
    persistent,
    counts: {
      new: newIssues.length,
      fixed: fixedIssues.length,
      persistent: persistent.length,
    },
    bySeverity: {
      new: sevCounts(newIssues),
      fixed: sevCounts(fixedIssues),
      persistent: sevCounts(persistent),
    },
  };
}