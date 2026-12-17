// Experiment group tags (docs/experiments.md §3).
// A run joins an experiment group through a tag carrying one of the known
// prefixes; the FIRST matching tag (in tag order) wins, so a run belongs to
// exactly one group and grouping is deterministic. Tags without a prefix are
// plain metadata and never group a run by themselves.
//
// Run.tags examples:
//   ["experiment:util70"]     → group "util70"
//   ["exp:fanout-128"]        → group "fanout-128"
//   ["group:phys-ct"]         → group "phys-ct"
//   ["baseline", "sweep"]     → ungrouped (no prefix)

export const GROUP_PREFIXES = ["experiment:", "exp:", "group:"];

/** Name of the experiment group a single tag denotes, or null. */
export function groupNameOfTag(tag) {
  if (typeof tag !== "string") return null;
  for (const prefix of GROUP_PREFIXES) {
    if (tag.startsWith(prefix)) {
      const name = tag.slice(prefix.length).trim();
      return name ? name : null;
    }
  }
  return null;
}

/** Group a run belongs to (first prefixed tag wins), or null when ungrouped. */
export function experimentGroupOf(run) {
  const tags = Array.isArray(run && run.tags) ? run.tags : [];
  for (const tag of tags) {
    const name = groupNameOfTag(tag);
    if (name) return name;
  }
  return null;
}

/**
 * Partition runs into experiment groups + ungrouped.
 * Deterministic: groups sorted by name; per-group run order is chronological
 * (startedAt ?? createdAt, tiebreak id) via orderRunIds.
 *
 * @param {Array<object>} runs
 * @returns {{ groups: Array<{name: string, runs: Array<object>}>, ungrouped: Array<object> }}
 */
export function groupRuns(runs) {
  const byName = new Map();
  const ungrouped = [];
  for (const run of runs) {
    const name = experimentGroupOf(run);
    if (name === null) {
      ungrouped.push(run);
      continue;
    }
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(run);
  }
  const groups = [...byName.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, runs: orderRuns(byName.get(name)) }));
  return { groups, ungrouped: orderRuns(ungrouped) };
}

/** Chronological run ordering (storage-free twin of storage/orderRuns). */
export function orderRuns(runs) {
  return [...runs].sort((a, b) => {
    const aTime = (a && (a.startedAt || a.createdAt)) || "";
    const bTime = (b && (b.startedAt || b.createdAt)) || "";
    if (aTime !== bTime) return aTime < bTime ? -1 : 1;
    return String((a && a.id) ?? "").localeCompare(String((b && b.id) ?? ""));
  });
}
