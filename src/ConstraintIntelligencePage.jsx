// Constraint Intelligence page (docs/rta-integration.md §2) - the VLSI Hub
// entry point to Ṛta, an EXTERNAL specialized tool. This page only launches
// Ṛta in a new tab: no iframe, no API, no auth, no data sync, no duplicated
// SDC parsing. The URL comes from src/integrations/external-tools (overridable
// via VITE_RTA_URL).

import { ExternalLink, ShieldCheck, CheckCircle2, Info } from "lucide-react";

import { RTA } from "./integrations/external-tools/index.js";

const C = {
  info: { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note: { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
};

export default function ConstraintIntelligencePage() {
  return (
    <div>
      <div style={{ marginBottom:18 }}>
        <h1 style={{ fontSize:20, fontWeight:700, color:"#111", margin:0 }}>Constraint Intelligence</h1>
        <p style={{ fontSize:12, color:"#6b7280", marginTop:3, margin:"3px 0 0" }}>
          SDC constraint analysis via <strong>{RTA.fullName}</strong> - a separate, specialized tool.
        </p>
      </div>

      <div style={{ maxWidth:680 }}>
        {/* Landing card */}
        <div style={{ background:"#fff", borderRadius:14, border:"1px solid #e5e7eb", padding:"26px 28px", marginBottom:14 }}>
          <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:14 }}>
            <div style={{ width:44, height:44, borderRadius:12, background:"#1e3a5f", display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
              <ShieldCheck size={22} color="#378ADD"/>
            </div>
            <div>
              <div style={{ fontSize:17, fontWeight:800, color:"#111" }}>{RTA.fullName}</div>
              <div style={{ fontSize:10, fontWeight:700, color:C.info.fg, background:C.info.bg, border:`1px solid ${C.info.border}`, borderRadius:10, padding:"1px 8px", marginTop:3, display:"inline-block", textTransform:"uppercase", letterSpacing:0.6 }}>
                External specialized tool
              </div>
            </div>
          </div>

          <div style={{ fontSize:12, color:"#6b7280", lineHeight:1.6, marginBottom:16 }}>{RTA.description}</div>

          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:7, marginBottom:20 }}>
            {RTA.capabilities.map((c) => (
              <div key={c} style={{ display:"flex", alignItems:"center", gap:7, fontSize:12, color:"#374151" }}>
                <CheckCircle2 size={13} color={C.note.mid} style={{ flexShrink:0 }}/>
                {c}
              </div>
            ))}
          </div>

          <a href={RTA.url} target={RTA.target} rel={RTA.rel}
            style={{ display:"inline-flex", alignItems:"center", gap:8, padding:"11px 22px", borderRadius:9,
              background:"#0f172a", color:"#f8fafc", fontSize:13, fontWeight:700, textDecoration:"none",
              boxShadow:"0 1px 2px rgba(15,23,42,0.25)" }}>
            <ExternalLink size={14}/> Open {RTA.fullName}
          </a>

          <div style={{ fontSize:10.5, color:"#9ca3af", marginTop:10 }}>
            Opens in a new tab - your VLSI Hub workspace stays intact. Files and data never leave this app.
          </div>
        </div>

        {/* Boundary card */}
        <div style={{ background:"#fafbff", borderRadius:12, border:"1px solid #e8eaf2", padding:"16px 20px" }}>
          <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:8 }}>
            <Info size={13} color="#7F77DD"/>
            <span style={{ fontSize:11, fontWeight:700, color:"#374151" }}>How the two products work together</span>
          </div>
          <ul style={{ margin:0, paddingLeft:18, fontSize:11.5, color:"#6b7280", lineHeight:1.7 }}>
            <li><strong>VLSI Hub</strong> owns run intelligence - parsing, comparison, correlation, experiments, gates, live ingestion.</li>
            <li><strong>Ṛta</strong> owns constraint intelligence - SDC parsing, coverage, readiness, findings. No SDC logic is duplicated here.</li>
            <li><strong>Launch-only integration (V1).</strong> No API, no iframe, no authentication, no data synchronization between the two.</li>
            <li><strong>Configurable URL.</strong> This page reads one config source - set <span style={{ fontFamily:"monospace", fontSize:10.5 }}>VITE_RTA_URL</span> at build time to point at another deployment.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}