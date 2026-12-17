// Editable target/baseline-rule rows for the gate configuration UI (workstream F).
// Pure ESM reducer helpers: the UI only renders rows and dispatches these
// functions, so row identity and persistence are unit-testable without React.
//
// Row identity is a monotonic counter, never Date.now(): two rows added in the
// same millisecond must stay distinct or editing one would edit both.
// rowsToTargets reports partially-filled rows as explicit errors instead of
// silently dropping them on save.

let _rowSeq = 0;

export function nextTargetRowId(prefix = "trow") {
  _rowSeq += 1;
  return `${prefix}_${_rowSeq}`;
}

/** Saved targets map -> editable rows. */
export function toTargetRows(targets) {
  return Object.entries(targets || {}).map(([metric, spec]) => {
    if (spec && typeof spec === "object") {
      return {
        id: nextTargetRowId(),
        metric,
        operator: spec.operator || ">=",
        value: String(spec.value ?? ""),
        blocking: spec.blocking !== false,
      };
    }
    return { id: nextTargetRowId(), metric, operator: ">=", value: String(spec ?? ""), blocking: true };
  });
}

export function addTargetRow(rows, preset = {}) {
  const row = {
    id: nextTargetRowId(),
    metric: "",
    operator: ">=",
    value: "",
    blocking: true,
    ...preset,
  };
  if (preset.value !== undefined) row.value = String(preset.value);
  // A preset for a metric that is already present is a no-op, not a duplicate.
  if (row.metric && rows.some((r) => String(r.metric || "").trim() === String(row.metric).trim())) {
    return rows;
  }
  return [...rows, row];
}

export function updateTargetRow(rows, id, patch) {
  return rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
}

export function removeTargetRow(rows, id) {
  return rows.filter((r) => r.id !== id);
}

/**
 * Editable rows -> persisted targets map.
 * Returns { targets, errors }. A row the user started filling in is never
 * silently discarded: incomplete rows produce an error the UI must show.
 */
export function rowsToTargets(rows) {
  const targets = {};
  const errors = [];
  for (const row of rows || []) {
    const metric = String(row.metric || "").trim();
    const hasValue = row.value !== "" && row.value !== null && row.value !== undefined;
    if (!metric && !hasValue) continue; // untouched blank row
    if (!metric) {
      errors.push({ rowId: row.id, message: "A target row has a value but no metric name." });
      continue;
    }
    if (!hasValue || Number.isNaN(Number(row.value))) {
      errors.push({ rowId: row.id, metric, message: `Target for "${metric}" needs a numeric value.` });
      continue;
    }
    targets[metric] = {
      operator: row.operator || ">=",
      value: Number(row.value),
      blocking: row.blocking !== false,
    };
  }
  return { targets, errors };
}

// ── Baseline regression rules ────────────────────────────────────────────────

export function toRuleRows(rules) {
  return (Array.isArray(rules) ? rules : []).map((r) => ({
    id: nextTargetRowId("rrow"),
    metric: r.metric || "",
    allowed: r.allowedRegression !== undefined ? String(r.allowedRegression) : "",
    blocking: r.blocking !== false,
  }));
}

export function addRuleRow(rows, preset = {}) {
  return [
    ...rows,
    { id: nextTargetRowId("rrow"), metric: "", allowed: "", blocking: true, ...preset },
  ];
}

export function updateRuleRow(rows, id, patch) {
  return rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
}

export function removeRuleRow(rows, id) {
  return rows.filter((r) => r.id !== id);
}

export function rowsToBaselineRules(rows) {
  const rules = [];
  const errors = [];
  for (const row of rows || []) {
    const metric = String(row.metric || "").trim();
    const hasAllowed = row.allowed !== "" && row.allowed !== null && row.allowed !== undefined;
    if (!metric && !hasAllowed) continue;
    if (!metric) {
      errors.push({ rowId: row.id, message: "A baseline rule row has an allowed regression but no metric name." });
      continue;
    }
    if (!hasAllowed || Number.isNaN(Number(row.allowed)) || Number(row.allowed) < 0) {
      errors.push({ rowId: row.id, metric, message: `Baseline rule for "${metric}" needs a non-negative numeric allowed regression.` });
      continue;
    }
    rules.push({ metric, allowedRegression: Number(row.allowed), blocking: row.blocking !== false });
  }
  return { rules, errors };
}
