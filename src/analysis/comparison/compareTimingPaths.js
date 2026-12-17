// Timing path comparison across two runs, keyed by TimingPath.stableKey
// (docs/run-model.md §8): "startpoint|endpoint|clock" uppercased. The logical
// path is the identity - line numbers, report ordering, slack magnitudes, and
// path indexes are never part of identity.
//
// Terminology (docs/cross-run-comparison.md):
//   NEW                - path reported in candidate only
//   NO_LONGER_REPORTED - path reported in baseline only. This is NOT "fixed":
//                        a path disappearing from a report does not prove the
//                        timing was repaired (report pruning, hold vs setup,
//                        different report scope). Evidence, not verdict.
//   PERSISTENT         - same logical path in both runs, with slack comparison
//                        classified IMPROVED | REGRESSED | UNCHANGED.

import { timingPathStableKey } from "../../adapters/contract.js";

export const PATH_CLASS = {
  NEW: "NEW",
  NO_LONGER_REPORTED: "NO_LONGER_REPORTED",
  PERSISTENT: "PERSISTENT",
};

export const PATH_SLACK_CLASS = {
  IMPROVED: "IMPROVED",
  REGRESSED: "REGRESSED",
  UNCHANGED: "UNCHANGED",
};

export const EPSILON = 1e-9;

export function pathKey(path) {
  if (!path) return null;
  if (path.stableKey) return path.stableKey;
  return timingPathStableKey(path);
}

function isFiniteNumber(v) {
  return typeof v === "number" && !Number.isNaN(v) && Number.isFinite(v);
}

function classifySlack(baselineSlack, candidateSlack) {
  if (!isFiniteNumber(baselineSlack) || !isFiniteNumber(candidateSlack)) {
    return { slackClass: null, deltaSlack: undefined };
  }
  const deltaSlack = Math.round((candidateSlack - baselineSlack) * 1000) / 1000;
  let slackClass;
  if (Math.abs(deltaSlack) <= EPSILON) slackClass = PATH_SLACK_CLASS.UNCHANGED;
  else slackClass = deltaSlack > 0 ? PATH_SLACK_CLASS.IMPROVED : PATH_SLACK_CLASS.REGRESSED;
  return { slackClass, deltaSlack };
}

/**
 * Compare timing path lists across two runs.
 * @param {Array} baselinePaths  paths of the baseline run
 * @param {Array} candidatePaths paths of the candidate run
 * @returns {{
 *   new: Array, noLongerReported: Array, persistent: Array,
 *   counts: { new, noLongerReported, persistent, improved, regressed, unchanged }
 * }}
 */
export function compareTimingPaths(baselinePaths, candidatePaths) {
  const base = baselinePaths || [];
  const cand = candidatePaths || [];

  const baseMap = new Map();
  for (const p of base) {
    const key = pathKey(p);
    if (key === null) continue;
    if (!baseMap.has(key)) baseMap.set(key, p);
  }
  const candMap = new Map();
  for (const p of cand) {
    const key = pathKey(p);
    if (key === null) continue;
    if (!candMap.has(key)) candMap.set(key, p);
  }

  const newPaths = [];
  const noLongerReported = [];
  const persistent = [];

  for (const [key, p] of candMap) {
    if (!baseMap.has(key)) {
      newPaths.push({ ...p, stableKey: key, class: PATH_CLASS.NEW });
    }
  }
  for (const [key, p] of baseMap) {
    if (!candMap.has(key)) {
      noLongerReported.push({ ...p, stableKey: key, class: PATH_CLASS.NO_LONGER_REPORTED });
    }
  }
  for (const [key, basePath] of baseMap) {
    const candPath = candMap.get(key);
    if (!candPath) continue;
    const { slackClass, deltaSlack } = classifySlack(basePath.slack, candPath.slack);
    const entry = {
      ...basePath,
      stableKey: key,
      class: PATH_CLASS.PERSISTENT,
      baselineSlack: isFiniteNumber(basePath.slack) ? basePath.slack : undefined,
      candidateSlack: isFiniteNumber(candPath.slack) ? candPath.slack : undefined,
      deltaSlack,
      slackClass,
      // Component evidence is only attached when both sides report it - never
      // fabricated from the difference of unrelated numbers.
      baselineLogicDelay: isFiniteNumber(basePath.logicDelay) ? basePath.logicDelay : undefined,
      candidateLogicDelay: isFiniteNumber(candPath.logicDelay) ? candPath.logicDelay : undefined,
      baselineNetDelay: isFiniteNumber(basePath.netDelay) ? basePath.netDelay : undefined,
      candidateNetDelay: isFiniteNumber(candPath.netDelay) ? candPath.netDelay : undefined,
      baselineArrival: isFiniteNumber(basePath.arrival) ? basePath.arrival : undefined,
      candidateArrival: isFiniteNumber(candPath.arrival) ? candPath.arrival : undefined,
      baselineRequired: isFiniteNumber(basePath.required) ? basePath.required : undefined,
      candidateRequired: isFiniteNumber(candPath.required) ? candPath.required : undefined,
      pathGroup: candPath.pathGroup || basePath.pathGroup || undefined,
      clock: candPath.clock || basePath.clock || undefined,
      startpoint: candPath.startpoint || basePath.startpoint || undefined,
      endpoint: candPath.endpoint || basePath.endpoint || undefined,
    };
    persistent.push(entry);
  }

  const sortBy = (arr) =>
    arr.sort((a, b) => {
      const s = (p) => (isFiniteNumber(p.slack) ? p.slack : Infinity);
      const aS = s(a), bS = s(b);
      if (aS !== bS) return aS - bS;
      return String(a.stableKey).localeCompare(String(b.stableKey));
    });
  sortBy(newPaths);
  sortBy(noLongerReported);
  sortBy(persistent);

  const counts = {
    new: newPaths.length,
    noLongerReported: noLongerReported.length,
    persistent: persistent.length,
    improved: persistent.filter((p) => p.slackClass === PATH_SLACK_CLASS.IMPROVED).length,
    regressed: persistent.filter((p) => p.slackClass === PATH_SLACK_CLASS.REGRESSED).length,
    unchanged: persistent.filter((p) => p.slackClass === PATH_SLACK_CLASS.UNCHANGED).length,
  };

  return { new: newPaths, noLongerReported, persistent, counts };
}