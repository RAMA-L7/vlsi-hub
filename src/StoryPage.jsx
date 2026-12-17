// The Story page (src/StoryPage.jsx) - why VLSI Hub exists, why engineers
// reach for it, and what every feature is for. A realistic narrative, not a
// feature list: the Friday-night signoff story every chip team has lived.

import {
  FileText, Clock, GitCompare, BarChart2, Database, ShieldCheck, Radio,
  FlaskConical, Microscope, Zap, Target, Activity, BookOpen, ArrowRight,
  CheckCircle, AlertCircle, TrendingUp, Fingerprint,
} from "lucide-react";

const C = {
  error:   { fg:"#A32D2D", bg:"#FCEBEB", border:"#F09595", mid:"#E24B4A" },
  warning: { fg:"#633806", bg:"#FAEEDA", border:"#FAC775", mid:"#EF9F27" },
  info:    { fg:"#0C447C", bg:"#E6F1FB", border:"#85B7EB", mid:"#378ADD" },
  note:    { fg:"#27500A", bg:"#EAF3DE", border:"#97C459", mid:"#639922" },
};

function Act({ index, title, children }) {
  return (
    <div style={{ marginBottom: 26 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
        <div style={{ width: 30, height: 30, borderRadius: 8, background: "#0f172a", color: "#f8fafc",
          display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 800 }}>
          {index}
        </div>
        <div style={{ fontSize: 17, fontWeight: 800, color: "#111" }}>{title}</div>
      </div>
      <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.75, maxWidth: 860 }}>{children}</div>
    </div>
  );
}

function P({ children }) {
  return <p style={{ margin: "0 0 12px" }}>{children}</p>;
}

function Feature({ icon, name, does, why, color = "#378ADD" }) {
  return (
    <div style={{ background: "#fff", borderRadius: 12, border: "1px solid #e5e7eb", padding: "16px 18px", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
        <div style={{ width: 32, height: 32, borderRadius: 9, background: color + "1a", color,
          display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{icon}</div>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: "#111" }}>{name}</div>
      </div>
      <div style={{ fontSize: 12, color: "#6b7280", lineHeight: 1.55 }}>
        <span style={{ fontWeight: 700, color: "#374151" }}>What it does. </span>{does}
      </div>
      <div style={{ fontSize: 12, color: "#374151", lineHeight: 1.55, background: "#f8fafc", border: "1px solid #eef2f7", borderRadius: 8, padding: "9px 11px", marginTop: "auto" }}>
        <span style={{ fontWeight: 700, color: "#378ADD" }}>Why engineers care. </span>{why}
      </div>
    </div>
  );
}

function Principle({ icon, title, body, color }) {
  return (
    <div style={{ background: "#fff", borderRadius: 12, border: "1px solid #e5e7eb", padding: "15px 17px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span style={{ color }}>{icon}</span>
        <span style={{ fontSize: 13, fontWeight: 800, color: "#111" }}>{title}</span>
      </div>
      <div style={{ fontSize: 12, color: "#6b7280", lineHeight: 1.6 }}>{body}</div>
    </div>
  );
}

export default function StoryPage({ onOpen }) {
  const features = [
    {
      icon: <FileText size={15}/>, name: "Log Analyzer", color: "#378ADD",
      does: "Parses DC, Genus, PrimeTime, ICC2, Innovus and open-source tool logs into structured issues: severity, tool code, line number, category, occurrence count and a fix hint. One parser engine, every tool.",
      why: "A 40 MB tool log buries the one line that matters. The analyzer makes the haystack searchable: the error is pinned to its line with its code, and repeated warnings are counted, not repeated.",
    },
    {
      icon: <Clock size={15}/>, name: "Timing Viewer", color: "#7F77DD",
      does: "Reads PrimeTime/Tempus reports into per-path data: startpoint, endpoint, clock domain, setup or hold, slack, logic vs net delay. Slack histograms and per-clock-domain WNS come from the same parse.",
      why: "\"The timing failed\" is not information. \"clk_core WNS -0.31 ns across 5 violating paths, worst path FF_AES_ROUND/Q to FF_AES_SBOX_IN/D\" is. Engineers stop hunting in the report and start fixing the path.",
    },
    {
      icon: <GitCompare size={15}/>, name: "Run Comparison", color: "#639922",
      does: "Compares any two runs: every metric delta with direction (improved/regressed/unchanged), which issues are new, fixed or persistent, and which timing paths appeared, disappeared or moved.",
      why: "Hand-diffing QoR spreadsheets is how regressions go unnoticed for a week. One click answers the question every meeting starts with: what changed between these two runs, exactly?",
    },
    {
      icon: <BarChart2 size={15}/>, name: "QoR Trends", color: "#EF9F27",
      does: "Plots WNS, TNS, NVP, area and utilization across every run of a block and stage, with your threshold line drawn on the chart.",
      why: "A trend line beats a stack of reports. You see whether the campaign is converging before the meeting ends, not after the tapeout slides are wrong.",
    },
    {
      icon: <Target size={15}/>, name: "Workspace + Engineering Gates", color: "#378ADD",
      does: "The workspace holds every run with its metrics, issues and artifacts. Targets are plain configuration (WNS >= 0, DRC = 0, area <= budget), and every run is judged against them: PASS, FAIL, INCOMPLETE or NOT_EVALUATED. Baselines are set with one deliberate click.",
      why: "A gate is a machine-checked opinion. Without one, \"it looks fine\" is an opinion too, and opinions disagree at 11 PM before tapeout. With one, the verdict is computed from the same evidence every engineer can open.",
    },
    {
      icon: <ShieldCheck size={15}/>, name: "Workflow Automation + Audit", color: "#1D9E75",
      does: "Promotion policy is explicit: auto-promotion only if you turn it on, warned runs only if allowed, failed gates always block. Every promotion, override, gate evaluation and lifecycle event lands in an audit trail.",
      why: "The post-mortem question is always who promoted that run and why. Here the answer is a written override reason in an audit event, not a shrug. Automation that can be explained is automation engineers trust.",
    },
    {
      icon: <Radio size={15}/>, name: "Live Run", color: "#E24B4A",
      does: "Watches a real directory (or a deterministic demo stream) and ingests artifacts as they grow: log appends, new metrics, new issues, status transitions. Missing metrics render as \"-\", never as fabricated numbers.",
      why: "When Innovus segfaults at 10:12, you know at 10:13, not when the batch job reports back. And when the run is still going, the tool says \"not observed yet\" instead of inventing a number.",
    },
    {
      icon: <FlaskConical size={15}/>, name: "Experiments", color: "#7F77DD",
      does: "Groups runs into experiments (utility 60/70/80, clock period sweeps), each with its own objective, baseline and status. Results are compared within the group, and the winner is evident from the metrics.",
      why: "Design-space exploration produces dozens of runs and one vague memory of what worked. An experiment names the question, keeps the runs together, and lets the data pick the winner.",
    },
    {
      icon: <Activity size={15}/>, name: "Signoff Readiness Cockpit", color: "#E24B4A",
      does: "Twelve explicit checks across timing, physical, power and constraints. Each check is PASS, FAIL or INCOMPLETE with provenance: which tool, which artifact, which SHA-256 hash supplied the value.",
      why: "Signoff is a checklist, and a checklist that cannot be faked is the whole job. INCOMPLETE is not a bug, it is the product being honest: it names exactly which evidence is missing, like antenna violations or IR drop.",
    },
    {
      icon: <Fingerprint size={15}/>, name: "Correlation", color: "#9333ea",
      does: "Links metrics and issues across runs with strength ratings and evidence lists, so a timing regression is tied to the physical or power change that caused it.",
      why: "Fixing the symptom without the cause is how the same problem comes back in three runs. Correlation gives the next step, backed by evidence both runs share.",
    },
    {
      icon: <Database size={15}/>, name: "Physical Design Intelligence", color: "#1D9E75",
      does: "Normalizes physical metrics (utilization, congestion, DRC, wire length, clock skew) the same way timing is handled, with per-metric classification and regression analysis.",
      why: "Physical problems hide in the last mile. Once they are metrics with comparisons, a congestion spike is found and explained like a timing violation, not argued about.",
    },
    {
      icon: <Microscope size={15}/>, name: "Constraint Intelligence + Fixes Advisor", color: "#0C447C",
      does: "Flags SDC problems (conflicting creates, unconstrained paths, impossible exceptions) and carries fix hints for the most common tool error codes.",
      why: "A wrong constraint poisons every run that follows it. Finding it on day one instead of week six is the cheapest timing fix in the flow.",
    },
    {
      icon: <BookOpen size={15}/>, name: "Demo Lab", color: "#639922",
      does: "Ten realistic EDA log scenarios spanning clean passes, timing fails, crashes, congestion, missing scenarios and power violations. Each can be live-streamed, ingested into the workspace, or opened in the analyzers.",
      why: "New engineers and new evaluations should not need a license or a full flow to learn the product. Demo Lab shows how every feature behaves on real log evidence, and the expected verdicts are verified by tests.",
    },
  ];

  const principles = [
    {
      icon: <Fingerprint size={16}/>, color: "#378ADD", title: "Evidence, not memory",
      body: "Every verdict traces back to an artifact with a content hash. If the number is not in the evidence, the product does not print it.",
    },
    {
      icon: <AlertCircle size={16}/>, color: "#E24B4A", title: "Never fabricate",
      body: "Missing data renders as \"-\" or NOT_AVAILABLE. A failed run gets no verdict. The product fails loudly on missing evidence instead of passing silently.",
    },
    {
      icon: <ShieldCheck size={16}/>, color: "#1D9E75", title: "Audited by default",
      body: "Gate evaluations, baseline promotions, overrides and live lifecycle events are all recorded. The audit trail answers what happened, when and why.",
    },
    {
      icon: <CheckCircle size={16}/>, color: "#639922", title: "Deterministic and tested",
      body: "Same log, same verdict, every time. 355 tests assert the engines, the storage and the Demo Lab scenarios against each other.",
    },
  ];

  return (
    <div>
      <div style={{ maxWidth: 920, margin: "0 auto" }}>
        {/* Hero */}
        <div style={{ background: "#0f172a", borderRadius: 16, padding: "30px 34px", marginBottom: 26, color: "#f1f5f9" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#378ADD", textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 8 }}>
            The Story
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5, lineHeight: 1.25 }}>
            Why a signoff tool that refuses to guess
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5, lineHeight: 1.25, color: "#378ADD" }}>
            is the one engineers trust at midnight
          </div>
          <p style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.7, margin: "14px 0 0", maxWidth: 720 }}>
            This is the story of a product built from a very common failure: a chip team, a tapeout
            deadline, and signoff decisions made from logs nobody can search, spreadsheets nobody
            updated and memory nobody trusts. Read it, then try it in Demo Lab.
          </p>
        </div>

        {/* Prologue */}
        <Act index={1} title="Prologue: Thursday, 9:47 PM">
          <P>
            The STA run for the evening posted at 9:30. Ankita, the physical design lead, opened the
            timing report the way she always did: scroll to the WNS line, check the number, close the
            file. The line said <strong>-0.31</strong>. Last week it said <strong>-0.05</strong>.
          </P>
          <P>
            The next hour was the familiar ritual. Who touched the constraints? Was the baseline run
            the one from Tuesday or the one from Wednesday? Which scenario was the good one, was it
            <span style={{ fontFamily: "monospace", fontSize: 12.5 }}> func_slow_max</span> or
            <span style={{ fontFamily: "monospace", fontSize: 12.5 }}> func_typ_max</span>? The answers
            lived in six spreadsheets, 40 GB of logs, three chat threads and one engineer who was on
            vacation. Meanwhile, the QA spreadsheet still said PASS, because it had been filled in by
            hand, and nobody had re-checked it.
          </P>
          <P style={{ marginBottom: 0 }}>
            None of this was caused by bad engineers. It was caused by a flow that produces enormous
            evidence and stores it in a form nobody can interrogate. This project exists to fix that:
            to make every run's verdict a computed, evidence-backed, auditable statement that any
            engineer can open and any signoff review can trust.
          </P>
        </Act>

        {/* Act II: features */}
        <Act index={2} title="How every feature earns its place">
          <P style={{ marginBottom: 16 }}>
            Each page exists because a real workflow step was failing. Here is what each one does and
            why engineers reach for it.
          </P>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0,1fr))", gap: 12 }}>
            {features.map((f) => <Feature key={f.name} {...f}/>)}
          </div>
        </Act>

        {/* Act III: principles */}
        <Act index={3} title="The four rules everything follows">
          <P style={{ marginBottom: 16 }}>
            The features change, but the rules do not. These are the reasons the product behaves the
            way it does, and why engineers can build workflows on top of it.
          </P>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 12 }}>
            {principles.map((p) => <Principle key={p.title} {...p}/>)}
          </div>
        </Act>

        {/* Epilogue */}
        <Act index={4} title="Epilogue: the morning after">
          <P>
            With the runs ingested, the workspace had both candidates side by side. The comparison
            flagged WNS regressing by 0.26 ns against the baseline, the timing viewer named the worst
            path and its clock domain, and the signoff cockpit listed exactly which scenario evidence
            was missing from the flow. The regression was found in minutes because the baseline was
            one click and the verdict was computed, not remembered.
          </P>
          <P>
            The override that promoted the bad run two weeks earlier was still in the audit trail,
            with the reason written down. The team fixed the constraint, re-ran, and watched the
            trend line come back. Nobody had to argue about what happened: the product had written
            it down as it happened.
          </P>
          <P style={{ marginBottom: 0 }}>
            That is the whole point. Signoff is a decision made from evidence. This product makes
            sure the evidence is structured, complete and honest, so the decision can be made by
            engineers instead of by spreadsheet archaeology.
          </P>
        </Act>

        {/* CTA */}
        <div style={{ background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 14, padding: "20px 24px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: "#111" }}>Stop reading. Try it.</div>
            <div style={{ fontSize: 12, color: "#6b7280", marginTop: 3 }}>
              Demo Lab has ten realistic log scenarios covering every outcome above, each verified
              against the real engines by tests. Live-stream one, add it to the workspace, and watch
              the gates, workflow and signoff react to the evidence.
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => onOpen("demo")}
              style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 16px", borderRadius: 9, border: "none",
                background: "#0f172a", color: "#f8fafc", fontSize: 12.5, fontWeight: 700, cursor: "pointer" }}>
              <BookOpen size={13}/> Open Demo Lab <ArrowRight size={13}/>
            </button>
            <button onClick={() => onOpen("workspace")}
              style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 16px", borderRadius: 9,
                border: "1px solid #e2e8f0", background: "#fff", color: "#374151", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>
              <Database size={13}/> Go to Workspace
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}