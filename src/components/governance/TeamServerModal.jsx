// Team Server, RBAC Auth Identity, Run Sync & Outbound Webhooks Modal.
// Uses createRemoteClient from src/storage/remoteClient.js to verify
// /api/health & /api/auth/me, push a selected run, and manage/test-fire webhooks.

import { useEffect, useState } from "react";
import { Server, Wifi, UploadCloud, Bell, Plus, Trash2, Send, X, CheckCircle, AlertCircle } from "lucide-react";
import { createRemoteClient } from "../../storage/remoteClient.js";
import {
  RBAC_ROLES,
  loadConnectionConfig,
  saveConnectionConfig,
  normalizeActorIdentity,
} from "./actorConnection.js";

const WEBHOOK_EVENT_OPTIONS = [
  { id: "*", label: "All events (*)" },
  { id: "gate.fail", label: "gate.fail" },
  { id: "signoff.not_ready", label: "signoff.not_ready" },
  { id: "baseline.override", label: "baseline.override" },
];

export default function TeamServerModal({
  open,
  onClose,
  project,
  design,
  block,
  run,
  gateConfig,
  onActorChange,
}) {
  const [baseUrl, setBaseUrl] = useState("http://localhost:8787");
  const [token, setToken] = useState("");
  const [actorId, setActorId] = useState("local-user");
  const [actorName, setActorName] = useState("Local Engineer");
  const [actorRole, setActorRole] = useState("engineer");

  const [healthInfo, setHealthInfo] = useState(null);
  const [authInfo, setAuthInfo] = useState(null);
  const [webhooks, setWebhooks] = useState([]);
  const [whName, setWhName] = useState("");
  const [whUrl, setWhUrl] = useState("");
  const [whFormat, setWhFormat] = useState("slack");
  const [whEvent, setWhEvent] = useState("*");
  const [whSecret, setWhSecret] = useState("");

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    const cfg = loadConnectionConfig();
    setBaseUrl(cfg.baseUrl);
    setToken(cfg.token);
    setActorId(cfg.actor.id);
    setActorName(cfg.actor.name);
    setActorRole(cfg.actor.role);
    setError(null);
    setStatusMsg(null);
  }, [open]);

  if (!open) return null;

  const clientForForm = () => createRemoteClient({
    baseUrl: (baseUrl || "http://localhost:8787").trim(),
    token: token.trim() || undefined,
  });

  const persistForm = (overrideActor, authMethod = "local") => {
    const saved = saveConnectionConfig({
      baseUrl,
      token,
      actor: overrideActor || { id: actorId, name: actorName, role: actorRole },
      authMethod,
    });
    if (onActorChange) onActorChange(saved.actor);
    return saved;
  };

  const handleSaveSettings = () => {
    setError(null);
    const saved = persistForm(null, token.trim() ? "token" : "local");
    setStatusMsg(`Saved connection and identity (${saved.actor.name} · ${saved.actor.role}).`);
  };

  const handleTestConnectivity = async () => {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const client = clientForForm();
      const health = await client.health();
      setHealthInfo(health);
      const me = await client.authMe();
      setAuthInfo(me);
      if (me && me.user) {
        const syncedActor = normalizeActorIdentity(me.user);
        setActorId(syncedActor.id);
        setActorName(syncedActor.name);
        setActorRole(syncedActor.role);
        persistForm(syncedActor, me.user.authMethod || me.mode || "token");
      }
      const hooks = await client.listWebhooks().catch(() => []);
      setWebhooks(hooks);
      setStatusMsg(`Connected to ${health.service || "vlsi-hub-server"} v${health.version || "?"} (${me.mode} auth).`);
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Failed to connect to remote server.");
    } finally {
      setBusy(false);
    }
  };

  const handlePushRun = async () => {
    if (!run) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const client = clientForForm();
      if (project && project.id) {
        await client.getProject(project.id).catch(() =>
          client.createProject({
            id: project.id,
            name: project.name,
            description: project.description,
            technologyNode: project.technologyNode,
          })
        );
      }
      if (design && design.id && project && project.id) {
        await client.getDesign(design.id).catch(() =>
          client.createDesign({
            id: design.id,
            projectId: project.id,
            name: design.name,
            technologyNode: design.technologyNode,
            library: design.library,
          })
        );
      }
      if (block && block.id && design && design.id) {
        await client.getBlock(block.id).catch(() =>
          client.createBlock({
            id: block.id,
            designId: design.id,
            name: block.name,
            isTop: !!block.isTop,
          })
        );
      }
      if (gateConfig && block && block.id) {
        await client.setGateConfig({
          blockId: block.id,
          stage: run.stage || "synthesis",
          targets: gateConfig.targets || {},
          baselineRules: gateConfig.baselineRules || [],
          policy: gateConfig.policy,
        }).catch(() => {});
      }
      const pushed = await client.persistRun({
        ...run,
        actor: actorName.trim() || actorId.trim() || "local-user",
      });
      setStatusMsg(`Pushed run ${pushed.id || run.id} to ${client.baseUrl}.`);
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Failed to push run to remote server.");
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshWebhooks = async () => {
    setBusy(true);
    setError(null);
    try {
      const hooks = await clientForForm().listWebhooks();
      setWebhooks(hooks);
    } catch (e) {
      setError(e && e.message ? String(e.message) : "Failed to load webhooks.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWebhook = async (e) => {
    e.preventDefault();
    if (!whUrl.trim()) {
      setError("Webhook URL is required.");
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const created = await clientForForm().createWebhook({
        name: whName.trim() || undefined,
        url: whUrl.trim(),
        format: whFormat,
        events: [whEvent],
        secret: whSecret.trim() || undefined,
        enabled: true,
      });
      setWebhooks((prev) => [...prev, created]);
      setWhName("");
      setWhUrl("");
      setWhSecret("");
      setStatusMsg(`Added ${created.format} webhook "${created.name}".`);
    } catch (err) {
      setError(err && err.message ? String(err.message) : "Failed to create webhook.");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWebhook = async (id) => {
    setBusy(true);
    setError(null);
    try {
      await clientForForm().deleteWebhook(id);
      setWebhooks((prev) => prev.filter((w) => w.id !== id));
    } catch (err) {
      setError(err && err.message ? String(err.message) : "Failed to delete webhook.");
    } finally {
      setBusy(false);
    }
  };

  const handleTestWebhook = async (id) => {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await clientForForm().testWebhook(id || null, {
        actor: actorName.trim() || actorId.trim() || "local-user",
        payload: {
          projectId: project && project.id,
          blockId: block && block.id,
          stage: run && run.stage,
          runId: run && run.id,
        },
      });
      const list = Array.isArray(res && res.results) ? res.results : (res && res.result ? [res.result] : []);
      if (!list.length) {
        setStatusMsg("No enabled webhooks matched test dispatch.");
      } else {
        const okCount = list.filter((r) => r.ok).length;
        const firstErr = list.find((r) => !r.ok);
        setStatusMsg(
          firstErr
            ? `Webhook test: ${okCount}/${list.length} succeeded (failure: ${firstErr.error || `HTTP ${firstErr.status}`}).`
            : `Webhook test delivered (${okCount}/${list.length} ok).`
        );
      }
    } catch (err) {
      setError(err && err.message ? String(err.message) : "Webhook test failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 65, display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ background: "#fff", borderRadius: 14, width: 650, maxWidth: "95vw", maxHeight: "88vh", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "16px 22px", borderBottom: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
          <Server size={16} color="#0f172a" />
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#111" }}>Team Server, Auth &amp; Webhooks</div>
            <div style={{ fontSize: 11, color: "#6b7280" }}>Connect to the VLSI Hub Team Backend, sync runs, and configure outbound notifications.</div>
          </div>
          <button onClick={onClose} style={{ marginLeft: "auto", border: "none", background: "none", cursor: "pointer", color: "#9ca3af", padding: 4 }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 22px", display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Connection + Actor Identity */}
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "12px 14px", background: "#f9fafb" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#374151", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 8 }}>
              Server Connection &amp; Actor Identity
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Server URL</div>
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:8787"
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace", background: "#fff" }} />
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Bearer API Token (optional)</div>
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="vlsi_tok_..."
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace", background: "#fff" }} />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 130px", gap: 8, marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Actor Name</div>
                <input value={actorName} onChange={(e) => setActorName(e.target.value)} placeholder="Local Engineer"
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }} />
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>Actor ID</div>
                <input value={actorId} onChange={(e) => setActorId(e.target.value)} placeholder="local-user"
                  style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, fontFamily: "monospace", background: "#fff" }} />
              </div>
              <div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#6b7280", marginBottom: 3 }}>RBAC Role</div>
                <select value={actorRole} onChange={(e) => setActorRole(e.target.value)}
                  style={{ width: "100%", padding: "6px 8px", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 12, background: "#fff" }}>
                  {RBAC_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button onClick={handleSaveSettings} disabled={busy}
                style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid #e2e8f0", background: "#fff", color: "#374151", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
                Save Settings
              </button>
              <button onClick={handleTestConnectivity} disabled={busy}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8, border: "none", background: "#0f172a", color: "#f8fafc", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
                <Wifi size={12} /> Test /api/health &amp; /api/auth/me
              </button>
              {run && (
                <button onClick={handlePushRun} disabled={busy}
                  style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, padding: "6px 12px", borderRadius: 8, border: "1px solid #85B7EB", background: "#E6F1FB", color: "#0C447C", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
                  <UploadCloud size={12} /> Push Run ({run.id})
                </button>
              )}
            </div>

            {(healthInfo || authInfo) && (
              <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 8, background: "#fff", border: "1px solid #e5e7eb", fontSize: 11, color: "#374151", display: "flex", flexDirection: "column", gap: 3 }}>
                {healthInfo && (
                  <div>
                    <strong>Health:</strong> {healthInfo.ok ? "OK" : "DOWN"} · {healthInfo.service} v{healthInfo.version} · mode={healthInfo.authMode} · rbac={String(healthInfo.rbacEnabled)}
                    {healthInfo.stats ? ` · ${healthInfo.stats.runs ?? 0} runs, ${healthInfo.stats.waivers ?? 0} waivers` : ""}
                  </div>
                )}
                {authInfo && authInfo.user && (
                  <div>
                    <strong>Auth (/api/auth/me):</strong> {authInfo.user.name} (<span style={{ fontFamily: "monospace" }}>{authInfo.user.id}</span>) · role=<strong>{authInfo.user.role}</strong> · method={authInfo.user.authMethod}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Webhooks configuration */}
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "12px 14px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
              <Bell size={13} color="#374151" />
              <span style={{ fontSize: 11, fontWeight: 700, color: "#374151", textTransform: "uppercase", letterSpacing: 0.6 }}>
                Outbound Webhooks (Slack / Teams / JSON)
              </span>
              <button onClick={handleRefreshWebhooks} disabled={busy}
                style={{ marginLeft: "auto", padding: "3px 9px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#f9fafb", color: "#374151", fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
                Load Webhooks
              </button>
              <button onClick={() => handleTestWebhook(null)} disabled={busy}
                style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 9px", borderRadius: 6, border: "1px solid #FAC775", background: "#FAEEDA", color: "#633806", fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
                <Send size={10} /> Test-fire All
              </button>
            </div>

            <form onSubmit={handleCreateWebhook} style={{ display: "grid", gridTemplateColumns: "130px 1fr 90px 130px auto", gap: 6, alignItems: "center", marginBottom: 8 }}>
              <input value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="Name (e.g. #tapeout)"
                style={{ padding: "5px 8px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 11 }} />
              <input value={whUrl} onChange={(e) => setWhUrl(e.target.value)} placeholder="https://hooks.slack.com/services/..."
                style={{ padding: "5px 8px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 11, fontFamily: "monospace" }} />
              <select value={whFormat} onChange={(e) => setWhFormat(e.target.value)}
                style={{ padding: "5px 6px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 11, background: "#fff" }}>
                <option value="slack">slack</option>
                <option value="teams">teams</option>
                <option value="json">json</option>
              </select>
              <select value={whEvent} onChange={(e) => setWhEvent(e.target.value)}
                style={{ padding: "5px 6px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 11, background: "#fff" }}>
                {WEBHOOK_EVENT_OPTIONS.map((ev) => <option key={ev.id} value={ev.id}>{ev.label}</option>)}
              </select>
              <button type="submit" disabled={busy}
                style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "5px 10px", borderRadius: 7, border: "none", background: "#0f172a", color: "#fff", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
                <Plus size={11} /> Add
              </button>
            </form>

            <input value={whSecret} onChange={(e) => setWhSecret(e.target.value)} placeholder="Optional HMAC-SHA256 signing secret"
              style={{ width: "100%", boxSizing: "border-box", padding: "5px 8px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 11, fontFamily: "monospace", marginBottom: 10 }} />

            {webhooks.length === 0 ? (
              <div style={{ fontSize: 11, color: "#9ca3af" }}>No server webhooks loaded yet. Click Load Webhooks or add one above.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {webhooks.map((w) => (
                  <div key={w.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", borderRadius: 8, background: "#f9fafb", border: "1px solid #e5e7eb", fontSize: 11 }}>
                    <span style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", padding: "1px 6px", borderRadius: 6, background: "#E6F1FB", color: "#0C447C" }}>
                      {w.format || "json"}
                    </span>
                    <span style={{ fontWeight: 600, color: "#111827" }}>{w.name || w.id}</span>
                    <span style={{ fontFamily: "monospace", fontSize: 10, color: "#6b7280", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{w.url}</span>
                    <span style={{ fontSize: 10, color: "#6b7280" }}>{(w.events || ["*"]).join(",")}</span>
                    <button onClick={() => handleTestWebhook(w.id)} disabled={busy}
                      style={{ display: "inline-flex", alignItems: "center", gap: 3, padding: "2px 8px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#fff", color: "#374151", fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
                      <Send size={9} /> Test
                    </button>
                    <button onClick={() => handleDeleteWebhook(w.id)} disabled={busy} title="Delete webhook"
                      style={{ border: "none", background: "none", cursor: "pointer", color: "#9ca3af", padding: 2 }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {statusMsg && (
            <div style={{ padding: "7px 10px", borderRadius: 8, fontSize: 11, background: "#EAF3DE", border: "1px solid #97C459", color: "#27500A", display: "flex", alignItems: "center", gap: 6 }}>
              <CheckCircle size={12} /> {statusMsg}
            </div>
          )}
          {error && (
            <div style={{ padding: "7px 10px", borderRadius: 8, fontSize: 11, background: "#FCEBEB", border: "1px solid #F09595", color: "#A32D2D", display: "flex", alignItems: "center", gap: 6 }}>
              <AlertCircle size={12} /> {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
