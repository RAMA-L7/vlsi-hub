// Timing path helpers for the correlation engine. Builds on the comparison
// engine's persistent-path deltas. Path identity stays stableKey-based;
// clustering groups regressed paths by clock (fallback: path group) only -
// physical regions are never invented.

import { PATH_SLACK_CLASS } from "../comparison/compareTimingPaths.js";

export function regressedPersistentPaths(comp) {
  return ((comp && comp.timingPathChanges && comp.timingPathChanges.persistent) || []).filter(
    (p) => p.slackClass === PATH_SLACK_CLASS.REGRESSED
  );
}

/**
 * Group regressed persistent paths into deterministic clusters. Primary key is
 * the clock; a path without a clock falls back to its path group. Returns
 * clusters sorted by size desc then key asc.
 */
export function clusterRegressedPaths(paths) {
  const map = new Map();
  for (const p of paths) {
    const key = p.clock || p.pathGroup || "unclustered";
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  const clusters = [];
  for (const [key, members] of map) {
    const byClock = members.every((p) => p.clock === key);
    const byGroup = members.every((p) => p.pathGroup === key);
    clusters.push({ key, members, kind: byClock ? "clock" : byGroup ? "pathGroup" : "mixed" });
  }
  clusters.sort((a, b) => {
    if (b.members.length !== a.members.length) return b.members.length - a.members.length;
    return String(a.key).localeCompare(String(b.key));
  });
  return clusters;
}

/**
 * Analyze one delay component ("netDelay" | "logicDelay") across persistent
 * paths. A path counts when BOTH runs report the component and it grew.
 *   incRegressed - component grew AND slack regressed
 *   incAny       - component grew on any persistent path (observation)
 * Deterministic; never fabricates a missing component.
 */
export function delayAnalysis(persistentPaths, field) {
  const capF = field.charAt(0).toUpperCase() + field.slice(1);
  const bKey = `baseline${capF}`;
  const cKey = `candidate${capF}`;
  const incRegressed = [];
  const incAny = [];
  for (const p of persistentPaths) {
    const b = p[bKey];
    const c = p[cKey];
    if (typeof b !== "number" || typeof c !== "number" || !(c - b > 0)) continue;
    const entry = { path: p, baseline: b, candidate: c, delta: Math.round((c - b) * 1000) / 1000 };
    incAny.push(entry);
    if (p.slackClass === PATH_SLACK_CLASS.REGRESSED) incRegressed.push(entry);
  }
  const round = (x) => Math.round(x * 1000) / 1000;
  return {
    incRegressed,
    incAny,
    regressedCount: incRegressed.length,
    anyCount: incAny.length,
    totalDeltaRegressed: round(incRegressed.reduce((s, e) => s + e.delta, 0)),
    totalDeltaAny: round(incAny.reduce((s, e) => s + e.delta, 0)),
  };
}

/** Deterministic cap: sort by stableKey, keep the first n. */
export function capPaths(paths, n) {
  return [...paths].sort((a, b) => String(a.stableKey || "").localeCompare(String(b.stableKey || ""))).slice(0, n);
}

export function uniqueSorted(values, n) {
  const set = new Set();
  for (const v of values) if (v) set.add(String(v));
  return [...set].sort().slice(0, n);
}

export { PATH_SLACK_CLASS };