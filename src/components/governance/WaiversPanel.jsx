// Waivers Manager Drawer/Modal - create, inspect (active/expired/revoked),
// and revoke engineering waivers for issues, checks, timing paths, and metrics.

import { useEffect, useMemo, useState } from "react";
import { ShieldAlert, Plus, X, Ban, CheckCircle, Clock, AlertCircle } from "lucide-react";
import { WAIVER_KINDS, isWaiverActive } from "../../storage/index.js";

const C = {
  active:  { fg: "#3730A3", bg: "#EEF2FF", border: "#A5B4FC" },
  expired: { fg: "#633806", bg: "#FAEEDA", border: "#FAC775" },
  revoked: { fg: "#6b7280", bg: "#f3f4f6", border: "#e5e7eb" },
  error:   { fg: "#A32D2D", bg: "#FCEBEB", border: "#F09595" },
};

function effectiveStatus(w, now = Date.now()) {
  if (!w) return "revoked";
  if (w.status === "revoked") return "revoked";
  return isWaiverActive(w, now) ? "active" : "expired";
}

function fmtDate(iso) {
  if (!iso) return "No expiry";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export default function WaiversPanel({
  open,
  onClose,
  projectId,
  blockId,
  stage,
  waivers = [],
  actor,
  prefill = null,
  onCreateWaiver,
  onRevokeWaiver,
}) {
  const defaultOwner = (actor && (actor.name || actor.id)) || "local-user";
  const [kind, setKind] = useState("metric");
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [owner, setOwner] = useState(defaultOwner);
  const [expiresAt, setExpiresAt] = useState("");
  const [scopeMode, setScopeMode] = useState("stage"); // "stage" | "block"
  const [filterTab, setFilterTab] = useState("active"); // "all" | "active" | "expired" | "revoked"
  const [revokeDraftId, setRevokeDraftId] = useState(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setOwner(defaultOwner);
    if (prefill) {
      setKind(WAIVER_KINDS.includes(prefill.kind) ? prefill.kind : "metric");
      setTarget(prefill.target || "");
      setReason(prefill.reason || "");
      if (prefill.stage === null) setScopeMode("block");
      else setScopeMode(stage ? "stage" : "block");
    }
  }, [open, prefill, defaultOwner, stage]);

  const categorized = useMemo(() => {
    const now = Date.now();
    return waivers.map((w) => ({ ...w, _effectiveStatus: effectiveStatus(w, now) }));
  }, [waivers]);

  const counts = useMemo(() => {
    const out = { all: categorized.length, active: 0, expired: 0, revoked: 0 };
    for (const w of categorized) out[w._effectiveStatus] += 1;
    return out;
  }, [categorized]);

  const visible = useMemo(() => {
    const list = filterTab === "all"
      ? categorized
      : categorized.filter((w) => w._effectiveStatus === filterTab);
    return [...list].reverse();
  }, [categorized, filterTab]);

  if (!open) return null;

  const submit = async (e) => {
    e.preventDefault();
    if (!target.trim()) {
      setError("Target is required (e.g. qor.wns, ELAB-302, TIMING/setup).");
      return;
    }
    if (!reason.trim()) {
      setError("Waiver reason is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreateWaiver({
        projectId,
        blockId,
        stage: scopeMode === "stage" ? stage : undefined,
        kind,
        target: target.trim(),
        reason: reason.trim(),
        owner: owner.trim() || defaultOwner,
        expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59.999Z`).toISOString() : undefined,
        createdBy: actor,
      });
      setTarget("");
      setReason("");
      setExpiresAt("");
      setFilterTab("active");
    } catch (err) {
      setError(err && err.message ? String(err.message) : "Failed to create waiver.");
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async (id) => {
    setBusy(true);
    setError(null);
    try {
      await onRevokeWaiver(id, { reason: revokeReason.trim() || "Revoked in workspace" });
      setRevokeDraftId(null);
      setRevokeReason("");
    } catch (err) {
      setError(err && err.message ? String(err.message) : "Failed to revoke waiver.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 65, display: "flex", justifyContent: "flex-end" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ width: 520, maxWidth: "95vw", height: "100%", background: "#fff", boxShadow: "-8px 0 30px rgba(15,23,42,0.15)", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
          <ShieldAlert size={16} color="#4F46E5" />
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#111" }}>Waivers Manager</div>
            <div style={{ fontSize: 11, color: "#6b7280" }}>
              Block: <span style={{ fontFamily: "monospace" }}>{blockId || "-"}</span>
              {stage ? <> · Stage: <span style={{ fontFamily: "monospace" }}>{stage}</span></> : ""}
            </div>
          </div>
          <button onClick={onClose} style={{ marginLeft: "auto", border: "none", background: "none", cursor: "pointer", color: "#9ca3af", padding: 4 }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: 16 }}>
          <form onSubmit={submit} style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "12px 14px", background: "#f9fafb" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#374151", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
              <Plus size={12} /> Create waiver
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "130px 1fr", gap: 8, marginBottom: 8 }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Kind</div>
                <select value={kind} onChange={(e) => setKind(e.target.value)}
                  style={{ width: "100%", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }}>
                  {WAIVER_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Target</div>
                <input value={target} onChange={(e) => setTarget(e.target.value)}
                  placeholder={kind === "metric" ? "qor.wns" : kind === "issue" ? "ELAB-302" : kind === "check" ? "TIMING/setup" : "FF_A/Q->FF_B/D"}
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace", background: "#fff" }} />
              </div>
            </div>

            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Engineering justification</div>
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
                placeholder="Explain why this violation/failure is accepted for this stage or block"
                style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "inherit", background: "#fff", resize: "vertical" }} />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 120px", gap: 8, marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Owner</div>
                <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="engineer"
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }} />
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Expires (optional)</div>
                <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)}
                  style={{ width: "100%", boxSizing: "border-box", padding: "5px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }} />
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Scope</div>
                <select value={scopeMode} onChange={(e) => setScopeMode(e.target.value)} disabled={!stage}
                  style={{ width: "100%", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }}>
                  {stage && <option value="stage">{stage}</option>}
                  <option value="block">All stages</option>
                </select>
              </div>
            </div>

            {error && (
              <div style={{ marginBottom: 8, padding: "6px 10px", borderRadius: 8, fontSize: 11, background: C.error.bg, border: `1px solid ${C.error.border}`, color: C.error.fg, display: "flex", alignItems: "center", gap: 6 }}>
                <AlertCircle size={12} /> {error}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="submit" disabled={busy}
                style={{ padding: "6px 14px", borderRadius: 8, border: "none", background: busy ? "#e2e8f0" : "#0f172a", color: busy ? "#9ca3af" : "#f8fafc", fontSize: 12, fontWeight: 600, cursor: busy ? "default" : "pointer" }}>
                {busy ? "Saving..." : "Add waiver"}
              </button>
            </div>
          </form>

          <div>
            <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
              {[
                ["active", `Active (${counts.active})`],
                ["expired", `Expired (${counts.expired})`],
                ["revoked", `Revoked (${counts.revoked})`],
                ["all", `All (${counts.all})`],
              ].map(([key, label]) => (
                <button key={key} onClick={() => setFilterTab(key)}
                  style={{
                    padding: "4px 10px", borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: "pointer",
                    border: `1px solid ${filterTab === key ? "#4F46E5" : "#e5e7eb"}`,
                    background: filterTab === key ? "#EEF2FF" : "#fff",
                    color: filterTab === key ? "#3730A3" : "#6b7280",
                  }}>
                  {label}
                </button>
              ))}
            </div>

            {visible.length === 0 ? (
              <div style={{ fontSize: 12, color: "#9ca3af", padding: "14px 4px" }}>No waivers in this category.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {visible.map((w) => {
                  const st = w._effectiveStatus;
                  const tone = C[st] || C.revoked;
                  return (
                    <div key={w.id} style={{ border: `1px solid ${tone.border}`, borderRadius: 9, padding: "10px 12px", background: "#fff" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 9, fontWeight: 800, textTransform: "uppercase", color: tone.fg, background: tone.bg, border: `1px solid ${tone.border}`, borderRadius: 8, padding: "1px 6px" }}>
                          {st}
                        </span>
                        <span style={{ fontSize: 9.5, fontWeight: 700, color: "#6b7280", background: "#f3f4f6", borderRadius: 6, padding: "1px 6px", textTransform: "uppercase" }}>
                          {w.kind}
                        </span>
                        <span style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 700, color: "#111827" }}>{w.target}</span>
                        <span style={{ fontSize: 10, color: "#9ca3af", marginLeft: "auto" }}>
                          {w.stage || "all stages"}
                        </span>
                      </div>

                      <div style={{ fontSize: 11.5, color: "#374151", marginTop: 5, lineHeight: 1.45 }}>{w.reason}</div>

                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 6, fontSize: 10, color: "#6b7280" }}>
                        <span><CheckCircle size={10} style={{ verticalAlign: "-1px", marginRight: 3 }} />Owner: <strong>{w.owner}</strong></span>
                        <span><Clock size={10} style={{ verticalAlign: "-1px", marginRight: 3 }} />{fmtDate(w.expiresAt)}</span>
                        <span style={{ fontFamily: "monospace", color: "#9ca3af" }}>{w.id}</span>
                        {st === "active" && (
                          <button
                            onClick={() => { setRevokeDraftId(w.id); setRevokeReason(""); }}
                            style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 6, border: "1px solid #F09595", background: "#FCEBEB", color: "#A32D2D", fontSize: 10, fontWeight: 600, cursor: "pointer" }}
                          >
                            <Ban size={10} /> Revoke
                          </button>
                        )}
                      </div>

                      {st === "revoked" && (
                        <div style={{ fontSize: 10, color: "#6b7280", marginTop: 4 }}>
                          Revoked {w.revokedAt ? `on ${fmtDate(w.revokedAt)}` : ""}{w.revokeReason ? ` - ${w.revokeReason}` : ""}
                        </div>
                      )}

                      {revokeDraftId === w.id && (
                        <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid #f3f4f6", display: "flex", gap: 6, alignItems: "center" }}>
                          <input value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)}
                            placeholder="Revoke reason (optional)"
                            style={{ flex: 1, padding: "4px 8px", border: "1px solid #e5e7eb", borderRadius: 6, fontSize: 11 }} />
                          <button onClick={() => confirmRevoke(w.id)} disabled={busy}
                            style={{ padding: "4px 10px", borderRadius: 6, border: "none", background: "#A32D2D", color: "#fff", fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
                            Confirm
                          </button>
                          <button onClick={() => setRevokeDraftId(null)}
                            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#fff", color: "#6b7280", fontSize: 10, cursor: "pointer" }}>
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
