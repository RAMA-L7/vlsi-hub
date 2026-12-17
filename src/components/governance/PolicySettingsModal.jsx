// Stage Policy & Signoff Config Editor + CI Config Export/Import modal.
// Edits engineering gate targets, baseline regression rules, workflow policy,
// and signoff readiness rules (requiredScenarios, physical thresholds, power limits)
// persisted via setGateConfig({ blockId, stage, targets, baselineRules, policy }).

import { useEffect, useRef, useState } from "react";
import { Sliders, Plus, Trash2, X, Download, Upload, AlertCircle } from "lucide-react";
import { OPERATORS } from "../../analysis/gates/index.js";
import { DEFAULT_POLICY, normalizePolicy } from "../../workflow/index.js";
import { DEFAULT_SIGNOFF_CONFIG } from "../../analysis/signoff/index.js";
import { downloadTextFile } from "./actorConnection.js";

const COMMON_TARGET_PRESETS = [
  { metric: "qor.wns", operator: ">=", value: 0, blocking: true },
  { metric: "qor.area", operator: "<=", value: 15000, blocking: true },
  { metric: "physical.drcViolations", operator: "==", value: 0, blocking: true },
  { metric: "timing.holdWns", operator: ">=", value: 0, blocking: true },
];

function toTargetRows(targets) {
  return Object.entries(targets || {}).map(([metric, spec], i) => {
    if (spec && typeof spec === "object") {
      return { id: i + 1, metric, operator: spec.operator || ">=", value: String(spec.value ?? ""), blocking: spec.blocking !== false };
    }
    return { id: i + 1, metric, operator: ">=", value: String(spec ?? ""), blocking: true };
  });
}

function toRuleRows(baselineRules) {
  return (Array.isArray(baselineRules) ? baselineRules : []).map((r, i) => ({
    id: i + 1,
    metric: r.metric || "",
    allowed: r.allowedRegression !== undefined ? String(r.allowedRegression) : "",
    blocking: r.blocking !== false,
  }));
}

function numOrEmpty(v) {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : "";
}

function parseOptionalNumber(raw, label) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new Error(`${label} must be a valid finite number.`);
  }
  return n;
}

export default function PolicySettingsModal({
  open,
  onClose,
  blockId,
  stage,
  gateConfig,
  waivers = [],
  onSave,
  onImportWaivers,
}) {
  const [tab, setTab] = useState("gates"); // "gates" | "workflow" | "signoff"
  const [targets, setTargets] = useState([]);
  const [rules, setRules] = useState([]);
  const [policy, setPolicy] = useState({ ...DEFAULT_POLICY });
  const [requiredScenariosText, setRequiredScenariosText] = useState("");
  const [onMissingRequired, setOnMissingRequired] = useState("INCOMPLETE");
  const [thresholds, setThresholds] = useState({ congestionPct: "", utilizationPct: "", wireLength: "", area: "" });
  const [limits, setLimits] = useState({ dynamicPower: "", leakagePower: "", irDropMax: "" });
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const hydrateFromConfig = (cfg) => {
    setTargets(toTargetRows(cfg && cfg.targets));
    setRules(toRuleRows(cfg && cfg.baselineRules));
    const p = normalizePolicy(cfg && cfg.policy);
    setPolicy(p);

    const signoff = (cfg && cfg.policy && cfg.policy.signoff) || {};
    const scList = (signoff.timing && signoff.timing.requiredScenarios) || DEFAULT_SIGNOFF_CONFIG.timing.requiredScenarios;
    setRequiredScenariosText(Array.isArray(scList) ? scList.join(", ") : "");
    setOnMissingRequired(
      (signoff.policy && signoff.policy.onMissingRequired) || DEFAULT_SIGNOFF_CONFIG.policy.onMissingRequired
    );
    const th = (signoff.physical && signoff.physical.thresholds) || {};
    setThresholds({
      congestionPct: numOrEmpty(th.congestionPct),
      utilizationPct: numOrEmpty(th.utilizationPct),
      wireLength: numOrEmpty(th.wireLength),
      area: numOrEmpty(th.area),
    });
    const lim = (signoff.power && signoff.power.limits) || {};
    setLimits({
      dynamicPower: numOrEmpty(lim.dynamicPower),
      leakagePower: numOrEmpty(lim.leakagePower),
      irDropMax: numOrEmpty(lim.irDropMax),
    });
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInfo(null);
    hydrateFromConfig(gateConfig);
  }, [open, gateConfig]);

  if (!open) return null;

  const buildPayload = () => {
    const outTargets = {};
    for (const t of targets) {
      const metric = (t.metric || "").trim();
      if (!metric) continue;
      if (t.value === "" || Number.isNaN(Number(t.value))) {
        throw new Error(`Target for "${metric}" needs a numeric value.`);
      }
      outTargets[metric] = { operator: t.operator, value: Number(t.value), blocking: t.blocking };
    }

    const outRules = [];
    for (const r of rules) {
      const metric = (r.metric || "").trim();
      if (!metric) continue;
      if (r.allowed === "" || Number.isNaN(Number(r.allowed)) || Number(r.allowed) < 0) {
        throw new Error(`Baseline rule for "${metric}" needs a non-negative numeric allowed regression.`);
      }
      outRules.push({ metric, allowedRegression: Number(r.allowed), blocking: r.blocking });
    }

    const requiredScenarios = requiredScenariosText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const nextThresholds = {};
    const cPct = parseOptionalNumber(thresholds.congestionPct, "Congestion threshold");
    const uPct = parseOptionalNumber(thresholds.utilizationPct, "Utilization threshold");
    const wl = parseOptionalNumber(thresholds.wireLength, "Wire length threshold");
    const area = parseOptionalNumber(thresholds.area, "Area threshold");
    if (cPct !== undefined) nextThresholds.congestionPct = cPct;
    if (uPct !== undefined) nextThresholds.utilizationPct = uPct;
    if (wl !== undefined) nextThresholds.wireLength = wl;
    if (area !== undefined) nextThresholds.area = area;

    const nextLimits = {};
    const dyn = parseOptionalNumber(limits.dynamicPower, "Dynamic power limit");
    const leak = parseOptionalNumber(limits.leakagePower, "Leakage power limit");
    const ir = parseOptionalNumber(limits.irDropMax, "IR drop limit");
    if (dyn !== undefined) nextLimits.dynamicPower = dyn;
    if (leak !== undefined) nextLimits.leakagePower = leak;
    if (ir !== undefined) nextLimits.irDropMax = ir;

    const signoff = {
      policy: { onMissingRequired },
      timing: { requiredScenarios },
      physical: { thresholds: nextThresholds },
      power: { limits: nextLimits },
    };

    return {
      targets: outTargets,
      baselineRules: outRules,
      policy: {
        ...policy,
        signoff,
      },
    };
  };

  const handleSave = async () => {
    setError(null);
    setInfo(null);
    let payload;
    try {
      payload = buildPayload();
    } catch (e) {
      setError(e.message || "Invalid policy configuration.");
      return;
    }
    setBusy(true);
    try {
      await onSave(payload);
      onClose();
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Failed to save stage policy.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportCiConfig = () => {
    setError(null);
    let payload;
    try {
      payload = buildPayload();
    } catch (e) {
      setError(e.message || "Fix validation errors before exporting.");
      return;
    }

    const gateConfigJson = {
      blockId: blockId || null,
      stage: stage || null,
      ...payload,
    };
    downloadTextFile(
      JSON.stringify(gateConfigJson, null, 2),
      `gate-config-${stage || "stage"}.json`,
      "application/json;charset=utf-8"
    );

    const cliWaivers = (waivers || []).map((w) => ({
      ...w,
      metric: w.kind === "metric" ? w.target : w.metric,
      approvedBy: w.owner || w.approvedBy || "local-user",
    }));
    downloadTextFile(
      JSON.stringify(cliWaivers, null, 2),
      `waivers-${stage || "stage"}.json`,
      "application/json;charset=utf-8"
    );
    setInfo("Exported gate-config JSON and waivers JSON for scripts/gate-cli.mjs.");
  };

  const handleImportFile = async (file) => {
    if (!file) return;
    setError(null);
    setInfo(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) || (parsed && Array.isArray(parsed.waivers))) {
        const list = Array.isArray(parsed) ? parsed : parsed.waivers;
        if (onImportWaivers) {
          const count = await onImportWaivers(list);
          setInfo(`Imported ${count} waiver(s) from ${file.name}.`);
        }
        return;
      }
      if (!parsed || typeof parsed !== "object") {
        throw new Error("Expected a gate-config JSON object or waivers JSON array.");
      }
      hydrateFromConfig({
        targets: parsed.targets || {},
        baselineRules: Array.isArray(parsed.baselineRules) ? parsed.baselineRules : [],
        policy: parsed.policy || {},
      });
      setInfo(`Loaded config from ${file.name}. Review and click Save Stage Policy to persist.`);
    } catch (e) {
      setError(`Import failed: ${e && e.message ? e.message : "Invalid JSON"}`);
    }
  };

  const addPreset = (preset) => {
    setTargets((prev) => {
      if (prev.some((r) => r.metric.trim() === preset.metric)) return prev;
      return [...prev, { id: Date.now() + Math.random(), ...preset, value: String(preset.value) }];
    });
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 65, display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ background: "#fff", borderRadius: 14, width: 660, maxWidth: "95vw", maxHeight: "88vh", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "16px 22px", borderBottom: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
          <Sliders size={16} color="#0f172a" />
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#111" }}>Stage Policy &amp; Signoff Config</div>
            <div style={{ fontSize: 11, color: "#6b7280" }}>
              Block: <span style={{ fontFamily: "monospace" }}>{blockId || "-"}</span> · Stage: <span style={{ fontFamily: "monospace" }}>{stage || "-"}</span>
            </div>
          </div>
          <button onClick={onClose} style={{ marginLeft: "auto", border: "none", background: "none", cursor: "pointer", color: "#9ca3af", padding: 4 }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: "10px 22px 0", borderBottom: "1px solid #e5e7eb", display: "flex", gap: 8 }}>
          {[
            ["gates", "Engineering Gates"],
            ["workflow", "Workflow Policy"],
            ["signoff", "Signoff Policy"],
          ].map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              style={{
                padding: "7px 12px", border: "none", background: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                color: tab === key ? "#0f172a" : "#6b7280",
                borderBottom: tab === key ? "2px solid #0f172a" : "2px solid transparent",
              }}>
              {label}
            </button>
          ))}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 22px" }}>
          {tab === "gates" && (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: "#9ca3af", textTransform: "uppercase" }}>Quick presets:</span>
                {COMMON_TARGET_PRESETS.map((p) => (
                  <button key={p.metric} onClick={() => addPreset(p)}
                    style={{ fontSize: 10, fontFamily: "monospace", padding: "2px 8px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#f9fafb", color: "#374151", cursor: "pointer" }}>
                    + {p.metric}
                  </button>
                ))}
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>Gate targets</div>
              {targets.length === 0 && <div style={{ fontSize: 11, color: "#9ca3af", marginBottom: 6 }}>No targets configured.</div>}
              {targets.map((t) => (
                <div key={t.id} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
                  <input value={t.metric} onChange={(e) => setTargets((rows) => rows.map((r) => r.id === t.id ? { ...r, metric: e.target.value } : r))}
                    placeholder="qor.wns"
                    style={{ flex: 1, minWidth: 150, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                  <select value={t.operator} onChange={(e) => setTargets((rows) => rows.map((r) => r.id === t.id ? { ...r, operator: e.target.value } : r))}
                    style={{ padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12 }}>
                    {OPERATORS.map((op) => <option key={op} value={op}>{op}</option>)}
                  </select>
                  <input value={t.value} onChange={(e) => setTargets((rows) => rows.map((r) => r.id === t.id ? { ...r, value: e.target.value } : r))}
                    placeholder="0" type="number" step="any"
                    style={{ width: 90, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#374151" }}>
                    <input type="checkbox" checked={t.blocking} onChange={(e) => setTargets((rows) => rows.map((r) => r.id === t.id ? { ...r, blocking: e.target.checked } : r))} />
                    blocking
                  </label>
                  <button onClick={() => setTargets((rows) => rows.filter((r) => r.id !== t.id))} style={{ border: "none", background: "none", cursor: "pointer", color: "#9ca3af" }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button onClick={() => setTargets((rows) => [...rows, { id: Date.now(), metric: "", operator: ">=", value: "", blocking: true }])}
                style={{ display: "flex", alignItems: "center", gap: 4, border: "1px dashed #d1d5db", background: "#fff", color: "#6b7280", fontSize: 11, fontWeight: 600, padding: "5px 10px", borderRadius: 8, cursor: "pointer", marginBottom: 14 }}>
                <Plus size={12} /> Add target
              </button>

              <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>Baseline regression rules</div>
              {rules.length === 0 && <div style={{ fontSize: 11, color: "#9ca3af", marginBottom: 6 }}>No baseline regression rules configured.</div>}
              {rules.map((r) => (
                <div key={r.id} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
                  <input value={r.metric} onChange={(e) => setRules((rows) => rows.map((x) => x.id === r.id ? { ...x, metric: e.target.value } : x))}
                    placeholder="qor.wns"
                    style={{ flex: 1, minWidth: 150, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                  <span style={{ fontSize: 11, color: "#6b7280" }}>allowed delta</span>
                  <input value={r.allowed} onChange={(e) => setRules((rows) => rows.map((x) => x.id === r.id ? { ...x, allowed: e.target.value } : x))}
                    placeholder="0.05" type="number" step="any" min="0"
                    style={{ width: 90, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#374151" }}>
                    <input type="checkbox" checked={r.blocking} onChange={(e) => setRules((rows) => rows.map((x) => x.id === r.id ? { ...x, blocking: e.target.checked } : x))} />
                    blocking
                  </label>
                  <button onClick={() => setRules((rows) => rows.filter((x) => x.id !== r.id))} style={{ border: "none", background: "none", cursor: "pointer", color: "#9ca3af" }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button onClick={() => setRules((rows) => [...rows, { id: Date.now(), metric: "", allowed: "", blocking: true }])}
                style={{ display: "flex", alignItems: "center", gap: 4, border: "1px dashed #d1d5db", background: "#fff", color: "#6b7280", fontSize: 11, fontWeight: 600, padding: "5px 10px", borderRadius: 8, cursor: "pointer" }}>
                <Plus size={12} /> Add baseline rule
              </button>
            </div>
          )}

          {tab === "workflow" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {[
                ["allowPassWithWarnings", "Allow baseline promotion on PASS_WITH_WARNINGS", "Permits promotion when non-blocking warnings or waived items exist."],
                ["requireOverrideReason", "Require reason for baseline override", "Enforces a non-empty justification before overriding a blocked promotion."],
                ["autoPromotePassedRuns", "Auto-promote PASS runs on finalization", "Automatically sets a completed run as stage baseline when all gates pass."],
                ["blockFailedGates", "Block promotion when blocking gates fail", "Requires explicit override when any blocking gate fails."],
                ["blockIncomplete", "Block promotion when gates are incomplete", "Prevents promotion for INCOMPLETE or NOT_EVALUATED runs."],
              ].map(([key, title, desc]) => (
                <label key={key} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 12px", border: "1px solid #e5e7eb", borderRadius: 9, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={!!policy[key]}
                    onChange={(e) => setPolicy((p) => ({ ...p, [key]: e.target.checked }))}
                    style={{ marginTop: 3 }}
                  />
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#111827" }}>{title}</div>
                    <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>{desc}</div>
                  </div>
                </label>
              ))}
            </div>
          )}

          {tab === "signoff" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#374151", marginBottom: 4 }}>Required MCMM Scenarios (comma-separated)</div>
                <input
                  value={requiredScenariosText}
                  onChange={(e) => setRequiredScenariosText(e.target.value)}
                  placeholder="func_tt_0p85_25c, func_ss_0p75_125c"
                  style={{ width: "100%", boxSizing: "border-box", padding: "7px 10px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }}
                />
                <div style={{ fontSize: 10, color: "#9ca3af", marginTop: 3 }}>
                  When non-empty, scenarioCoverage becomes a required Timing signoff check.
                </div>
              </div>

              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#374151", marginBottom: 4 }}>Missing Required Evidence Policy</div>
                <select value={onMissingRequired} onChange={(e) => setOnMissingRequired(e.target.value)}
                  style={{ width: 220, padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }}>
                  <option value="INCOMPLETE">INCOMPLETE (default)</option>
                  <option value="FAIL">FAIL (strict)</option>
                </select>
              </div>

              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>Physical Thresholds (optional max limits)</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {[
                    ["congestionPct", "Max Congestion (%)"],
                    ["utilizationPct", "Max Utilization (%)"],
                    ["wireLength", "Max Wire Length (um)"],
                    ["area", "Max Area (um^2)"],
                  ].map(([k, label]) => (
                    <div key={k}>
                      <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 2 }}>{label}</div>
                      <input type="number" step="any" value={thresholds[k]} onChange={(e) => setThresholds((prev) => ({ ...prev, [k]: e.target.value }))}
                        placeholder="unset"
                        style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>Power &amp; IR Limits (optional max limits)</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                  {[
                    ["dynamicPower", "Dynamic Power (mW)"],
                    ["leakagePower", "Leakage Power (uW)"],
                    ["irDropMax", "IR Drop Max (V)"],
                  ].map(([k, label]) => (
                    <div key={k}>
                      <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 2 }}>{label}</div>
                      <input type="number" step="any" value={limits[k]} onChange={(e) => setLimits((prev) => ({ ...prev, [k]: e.target.value }))}
                        placeholder="unset"
                        style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace" }} />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {info && (
            <div style={{ marginTop: 12, padding: "7px 10px", borderRadius: 8, fontSize: 11, background: "#E6F1FB", border: "1px solid #85B7EB", color: "#0C447C" }}>
              {info}
            </div>
          )}
          {error && (
            <div style={{ marginTop: 12, padding: "7px 10px", borderRadius: 8, fontSize: 11, background: "#FCEBEB", border: "1px solid #F09595", color: "#A32D2D", display: "flex", alignItems: "center", gap: 6 }}>
              <AlertCircle size={12} /> {error}
            </div>
          )}
        </div>

        <div style={{ padding: "12px 22px", borderTop: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button onClick={handleExportCiConfig}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "7px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#f8fafc", color: "#374151", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
            <Download size={12} /> Export CI Config JSON
          </button>
          <button onClick={() => fileRef.current && fileRef.current.click()}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "7px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#f8fafc", color: "#374151", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
            <Upload size={12} /> Import Config JSON
          </button>
          <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: "none" }}
            onChange={(e) => { handleImportFile(e.target.files[0]); e.target.value = ""; }} />

          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <button onClick={onClose}
              style={{ padding: "7px 14px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#f1f5f9", color: "#374151", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
              Cancel
            </button>
            <button onClick={handleSave} disabled={busy}
              style={{ padding: "7px 16px", borderRadius: 8, border: "none", background: busy ? "#e2e8f0" : "#0f172a", color: busy ? "#9ca3af" : "#f8fafc", fontSize: 12, fontWeight: 600, cursor: busy ? "default" : "pointer" }}>
              {busy ? "Saving..." : "Save stage policy"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
