// Top Governance Bar for WorkspacePage: displays current actor/RBAC identity
// and launches Waivers Manager, Stage Policy & Signoff Config, and Team Server & Webhooks.

import { UserCheck, ShieldAlert, Sliders, Server } from "lucide-react";

const ROLE_TONE = {
  admin:    { fg: "#7C2D12", bg: "#FFEDD5", border: "#FDBA74" },
  lead:     { fg: "#3730A3", bg: "#EEF2FF", border: "#A5B4FC" },
  engineer: { fg: "#0C447C", bg: "#E6F1FB", border: "#85B7EB" },
  viewer:   { fg: "#4B5563", bg: "#F3F4F6", border: "#D1D5DB" },
};

export default function GovernanceBar({
  actor,
  activeWaiverCount = 0,
  hasBlock = false,
  stage = null,
  onOpenWaivers,
  onOpenPolicy,
  onOpenServer,
}) {
  const role = (actor && actor.role) || "engineer";
  const tone = ROLE_TONE[role] || ROLE_TONE.engineer;
  const actorName = (actor && (actor.name || actor.id)) || "Local Engineer";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "8px 12px", borderRadius: 10, border: "1px solid var(--border-color)", background: "var(--bg-card)", marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--text-secondary)" }}>
        <UserCheck size={14} color={tone.fg} />
        <span style={{ fontWeight: 600 }}>{actorName}</span>
        <span style={{ fontSize: 9.5, fontWeight: 800, textTransform: "uppercase", color: tone.fg, background: tone.bg, border: `1px solid ${tone.border}`, borderRadius: 8, padding: "1px 7px" }}>
          {role}
        </span>
      </div>

      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
        <button
          onClick={onOpenWaivers}
          disabled={!hasBlock}
          title={hasBlock ? "Manage engineering waivers" : "Select a block first"}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 11px", borderRadius: 8,
            border: "1px solid #A5B4FC", background: hasBlock ? "#EEF2FF" : "#f3f4f6",
            color: hasBlock ? "#3730A3" : "#9ca3af", fontSize: 11, fontWeight: 600,
            cursor: hasBlock ? "pointer" : "default",
          }}
        >
          <ShieldAlert size={12} />
          Waivers
          <span style={{ fontSize: 10, fontWeight: 800, background: "var(--bg-card)", color: "var(--text-primary)", borderRadius: 10, padding: "0 6px" }}>
            {activeWaiverCount}
          </span>
        </button>

        <button
          onClick={onOpenPolicy}
          disabled={!hasBlock}
          title={hasBlock ? `Edit stage policy (${stage || "synthesis"})` : "Select a block first"}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 11px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: hasBlock ? "var(--btn-secondary-bg)" : "var(--bg-muted)",
            color: hasBlock ? "var(--btn-secondary-fg)" : "var(--text-faint)", fontSize: 11, fontWeight: 600,
            cursor: hasBlock ? "pointer" : "default",
          }}
        >
          <Sliders size={12} /> Stage Policy &amp; Signoff
        </button>

        <button
          onClick={onOpenServer}
          style={{
            display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 11px", borderRadius: 8,
            border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)", color: "var(--btn-secondary-fg)",
            fontSize: 11, fontWeight: 600, cursor: "pointer",
          }}
        >
          <Server size={12} /> Team Server &amp; Webhooks
        </button>
      </div>
    </div>
  );
}
