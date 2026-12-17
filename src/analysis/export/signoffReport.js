// Tapeout Signoff & Regression Review Export Engine.
// Pure ESM, deterministic, browser-compatible. No React, no IndexedDB, no network.
//
//   buildSignoffPacket(...)     -> structured JSON signoff packet
//   formatSignoffMarkdown(pkt)  -> deterministic Markdown tapeout review
//   formatSignoffHtml(pkt)      -> self-contained printable HTML (XSS-safe, no external deps)

import { normalizeScenarioMetrics } from "../signoff/evidence.js";
import { normalizeScenario } from "../../adapters/contract.js";

function cleanStr(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

function normalizeActorValue(actor) {
  if (actor == null) return "local-user";
  if (typeof actor === "string") return cleanStr(actor) || "local-user";
  if (typeof actor === "object" && !Array.isArray(actor)) {
    const out = {};
    if (cleanStr(actor.id)) out.id = cleanStr(actor.id);
    if (cleanStr(actor.name)) out.name = cleanStr(actor.name);
    if (cleanStr(actor.role)) out.role = cleanStr(actor.role);
    return Object.keys(out).length ? out : "local-user";
  }
  return "local-user";
}

function actorLabel(actor) {
  if (!actor) return "local-user";
  if (typeof actor === "string") return actor;
  if (typeof actor === "object") {
    const base = actor.name || actor.id || "local-user";
    return actor.role ? `${base} (${actor.role})` : base;
  }
  return String(actor);
}

function normalizeArtifacts(run, readinessReport) {
  const runArts = Array.isArray(run && run.artifacts) ? run.artifacts : [];
  const snapArts = Array.isArray(readinessReport && readinessReport.artifacts) ? readinessReport.artifacts : [];
  const byId = new Map();

  for (const a of runArts) {
    if (!a || typeof a !== "object") continue;
    const id = a.id || a.artifactId || null;
    const row = {
      id,
      name: a.name || id || "(unnamed)",
      type: a.type || "unknown",
      sha256: a.sha256 || null,
      bytes: typeof a.bytes === "number" ? a.bytes : (typeof a.size === "number" ? a.size : null),
      tool: (a.meta && a.meta.tool) || (run && run.tool) || null,
      createdAt: a.createdAt || null,
    };
    byId.set(id || `${row.name}:${row.type}:${byId.size}`, row);
  }

  for (const s of snapArts) {
    if (!s || typeof s !== "object") continue;
    const id = s.id || null;
    if (id && byId.has(id)) {
      const existing = byId.get(id);
      if (!existing.sha256 && s.sha256) existing.sha256 = s.sha256;
    } else {
      byId.set(id || `snap:${byId.size}`, {
        id,
        name: s.name || id || "(unnamed)",
        type: s.type || "unknown",
        sha256: s.sha256 || null,
        bytes: null,
        tool: (run && run.tool) || null,
        createdAt: null,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) =>
    String(a.name || a.id || "").localeCompare(String(b.name || b.id || ""))
  );
}

function normalizeScenarioMatrix(run, readinessReport) {
  if (readinessReport && Array.isArray(readinessReport.scenarioMatrix) && readinessReport.scenarioMatrix.length) {
    return readinessReport.scenarioMatrix.map((entry) => ({
      scenario: entry.scenario,
      status: entry.status,
      checks: Array.isArray(entry.checks) ? entry.checks.map((c) => ({ ...c })) : [],
    }));
  }
  const fromMetrics = normalizeScenarioMetrics(run);
  if (fromMetrics.length) {
    return fromMetrics.map((e) => ({
      scenario: e.scenario,
      status: "REPORTED",
      metrics: e.metrics,
      checks: [],
    }));
  }
  const rawSc = Array.isArray(run && run.scenarios) ? run.scenarios : [];
  return rawSc
    .map((s) => normalizeScenario(s) || (typeof s === "string" ? { name: s } : s))
    .filter(Boolean)
    .map((scenario) => ({ scenario, status: "REPORTED", checks: [] }));
}

function collectUnifiedBlockers(gateReport, readinessReport) {
  const blockers = [];
  if (gateReport && Array.isArray(gateReport.blockingFailures)) {
    for (const f of gateReport.blockingFailures) {
      blockers.push({
        source: "gate",
        domain: f.type || "GATE",
        check: f.metric || f.id || "unknown",
        scenario: null,
        kind: "FAIL",
        message: f.explanation || f.reason || `${f.metric} failed`,
      });
    }
  }
  if (readinessReport && Array.isArray(readinessReport.blockers)) {
    for (const b of readinessReport.blockers) {
      blockers.push({
        source: "signoff",
        domain: b.domain || "SIGNOFF",
        check: b.check || "unknown",
        scenario: b.scenario || null,
        kind: b.kind || "FAIL",
        message: b.message || "",
      });
    }
  }
  return blockers;
}

function collectUnifiedWaivedItems(gateReport, readinessReport) {
  const items = [];
  const seen = new Set();

  if (gateReport && Array.isArray(gateReport.waivedItems)) {
    for (const w of gateReport.waivedItems) {
      const key = `gate:${w.id || w.metric}:${w.waiverId || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        source: "gate",
        kind: "metric",
        target: w.metric || w.id,
        waiverId: w.waiverId || null,
        waiverOwner: w.waiverOwner || null,
        waiverReason: w.waiverReason || null,
        waiverExpiresAt: w.waiverExpiresAt || null,
        originalStatus: w.originalStatus || "FAIL",
        detail: w.explanation || "",
      });
    }
  }

  if (readinessReport && Array.isArray(readinessReport.waivedItems)) {
    for (const w of readinessReport.waivedItems) {
      const key = `signoff:${w.kind}:${w.target}:${w.waiverId || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        source: "signoff",
        kind: w.kind || "check",
        target: w.target,
        domain: w.domain || null,
        check: w.check || null,
        scenario: w.scenario || null,
        waiverId: w.waiverId || null,
        waiverOwner: w.waiverOwner || null,
        waiverReason: w.waiverReason || null,
        waiverExpiresAt: w.waiverExpiresAt || null,
        originalStatus: w.originalStatus || null,
        detail: w.message || "",
      });
    }
  }

  return items;
}

function normalizeAuditTrail(auditEvents) {
  const list = Array.isArray(auditEvents) ? auditEvents.slice() : [];
  list.sort((a, b) => {
    if (a && b && a.id != null && b.id != null && a.id !== b.id) {
      return a.id < b.id ? -1 : 1;
    }
    return String((a && a.timestamp) || "").localeCompare(String((b && b.timestamp) || ""));
  });
  return list.map((e) => ({
    id: e.id ?? null,
    timestamp: e.timestamp || null,
    action: e.action || null,
    actor: normalizeActorValue(e.actor),
    reason: e.reason || null,
    previousState: e.previousState ?? null,
    newState: e.newState ?? null,
    runId: e.runId || null,
    baselineRunId: e.baselineRunId || null,
  }));
}

/**
 * Build a structured, serializable tapeout signoff & regression review packet.
 */
export function buildSignoffPacket({
  project = null,
  design = null,
  block = null,
  run = null,
  baselineRun = null,
  gateReport = null,
  readinessReport = null,
  comparison = null,
  waivers = [],
  auditEvents = [],
  generatedBy = "local-user",
  now,
} = {}) {
  const generatedAt = new Date(now != null ? now : Date.now()).toISOString();
  const stage = (run && run.stage) || (gateReport && gateReport.stage) || (readinessReport && readinessReport.stage) || null;
  const artifacts = normalizeArtifacts(run, readinessReport);
  const scenarioMatrix = normalizeScenarioMatrix(run, readinessReport);
  const blockers = collectUnifiedBlockers(gateReport, readinessReport);
  const waivedItems = collectUnifiedWaivedItems(gateReport, readinessReport);
  const auditTrail = normalizeAuditTrail(auditEvents);
  const normalizedWaivers = (Array.isArray(waivers) ? waivers : []).map((w) => ({
    id: w.id || null,
    kind: w.kind || null,
    target: w.target || null,
    status: w.status || "active",
    owner: w.owner || null,
    reason: w.reason || null,
    expiresAt: w.expiresAt || null,
    stage: w.stage || null,
    createdAt: w.createdAt || null,
  }));

  return {
    format: "vlsi-hub-signoff-packet",
    schemaVersion: 1,
    generatedAt,
    generatedBy: normalizeActorValue(generatedBy),
    context: {
      project: project ? { id: project.id || null, name: project.name || null, technologyNode: project.technologyNode || null } : null,
      design: design ? { id: design.id || null, name: design.name || null, technologyNode: design.technologyNode || null } : null,
      block: block ? { id: block.id || null, name: block.name || null } : null,
      stage,
    },
    run: run
      ? {
          id: run.id || null,
          stage: run.stage || null,
          tool: run.tool || null,
          toolVersion: run.toolVersion || null,
          status: run.status || null,
          gateStatus: run.gateStatus || (gateReport && gateReport.status) || null,
          startedAt: run.startedAt || null,
          createdAt: run.createdAt || null,
          durationSec: typeof run.durationSec === "number" ? run.durationSec : null,
          tags: Array.isArray(run.tags) ? run.tags.slice() : [],
          metrics: run.metrics || {},
        }
      : null,
    baselineRun: baselineRun
      ? {
          id: baselineRun.id || null,
          stage: baselineRun.stage || null,
          tool: baselineRun.tool || null,
          toolVersion: baselineRun.toolVersion || null,
          status: baselineRun.status || null,
          gateStatus: baselineRun.gateStatus || null,
          createdAt: baselineRun.createdAt || null,
        }
      : null,
    verdict: {
      gateStatus: (gateReport && gateReport.status) || (run && run.gateStatus) || null,
      gateReason: (gateReport && gateReport.reason) || null,
      readinessClass: (readinessReport && readinessReport.classification) || null,
      regressionClass: (comparison && (comparison.classification || (comparison.summary && comparison.summary.classification))) || null,
      blockerCount: blockers.length,
      waivedCount: waivedItems.length,
    },
    artifacts,
    scenarioMatrix,
    blockers,
    waivedItems,
    waivers: normalizedWaivers,
    gates: gateReport
      ? {
          status: gateReport.status,
          completeness: gateReport.completeness || null,
          reason: gateReport.reason || null,
          summary: gateReport.summary || null,
          blockingFailures: gateReport.blockingFailures || [],
          warnings: gateReport.warnings || [],
          waivedItems: gateReport.waivedItems || [],
          notEvaluated: gateReport.notEvaluated || [],
          targetResults: gateReport.targetResults || [],
          baselineResults: gateReport.baselineResults || [],
        }
      : null,
    readiness: readinessReport
      ? {
          classification: readinessReport.classification,
          policy: readinessReport.policy || null,
          domains: readinessReport.domains || {},
          blockers: readinessReport.blockers || [],
          waivedItems: readinessReport.waivedItems || [],
        }
      : null,
    comparison: comparison
      ? {
          classification: comparison.classification || (comparison.summary && comparison.summary.classification) || null,
          baseline: comparison.baseline || null,
          candidate: comparison.candidate || null,
          summary: comparison.summary || null,
          metricChanges: Array.isArray(comparison.metricChanges) ? comparison.metricChanges : [],
        }
      : null,
    auditTrail,
  };
}

function mdCell(v) {
  if (v == null || v === "") return "-";
  return String(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function fmtVal(v) {
  if (v === null || v === undefined || v === "") return "-";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/**
 * Format a signoff packet into a deterministic Markdown review document.
 */
export function formatSignoffMarkdown(packet) {
  if (!packet || typeof packet !== "object") return "# Tapeout Signoff & Regression Review\n\nNo signoff packet provided.\n";

  const ctx = packet.context || {};
  const v = packet.verdict || {};
  const lines = [];

  lines.push("# Tapeout Signoff & Regression Review");
  lines.push("");
  lines.push("## Executive Summary");
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Project | ${mdCell(ctx.project && ctx.project.name)} |`);
  lines.push(`| Design | ${mdCell(ctx.design && ctx.design.name)} |`);
  lines.push(`| Block | ${mdCell(ctx.block && ctx.block.name)} |`);
  lines.push(`| Stage | ${mdCell(ctx.stage)} |`);
  lines.push(`| Candidate Run | ${mdCell(packet.run && packet.run.id)} |`);
  lines.push(`| Baseline Run | ${mdCell(packet.baselineRun && packet.baselineRun.id)} |`);
  lines.push(`| Gate Verdict | ${mdCell(v.gateStatus)} |`);
  lines.push(`| Signoff Readiness | ${mdCell(v.readinessClass)} |`);
  lines.push(`| Regression Classification | ${mdCell(v.regressionClass)} |`);
  lines.push(`| Blockers | ${v.blockerCount ?? 0} |`);
  lines.push(`| Waived Items | ${v.waivedCount ?? 0} |`);
  lines.push(`| Generated At | ${mdCell(packet.generatedAt)} |`);
  lines.push(`| Generated By | ${mdCell(actorLabel(packet.generatedBy))} |`);
  lines.push("");

  lines.push("## Blockers");
  lines.push("");
  if (packet.blockers && packet.blockers.length) {
    lines.push("| Source | Domain | Check / Metric | Scenario | Kind | Message |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const b of packet.blockers) {
      lines.push(`| ${mdCell(b.source)} | ${mdCell(b.domain)} | ${mdCell(b.check)} | ${mdCell(b.scenario)} | ${mdCell(b.kind)} | ${mdCell(b.message)} |`);
    }
  } else {
    lines.push("None.");
  }
  lines.push("");

  lines.push("## Waived Items & Active Waivers");
  lines.push("");
  if (packet.waivedItems && packet.waivedItems.length) {
    lines.push("### Applied Waivers");
    lines.push("");
    lines.push("| Source | Kind | Target | Owner | Reason | Expires | Waiver ID |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const w of packet.waivedItems) {
      lines.push(`| ${mdCell(w.source)} | ${mdCell(w.kind)} | ${mdCell(w.target)} | ${mdCell(w.waiverOwner)} | ${mdCell(w.waiverReason)} | ${mdCell(w.waiverExpiresAt)} | ${mdCell(w.waiverId)} |`);
    }
    lines.push("");
  } else {
    lines.push("No applied waivers.");
    lines.push("");
  }
  if (packet.waivers && packet.waivers.length) {
    lines.push("### Waiver Registry");
    lines.push("");
    lines.push("| ID | Kind | Target | Status | Owner | Reason | Expires |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const w of packet.waivers) {
      lines.push(`| ${mdCell(w.id)} | ${mdCell(w.kind)} | ${mdCell(w.target)} | ${mdCell(w.status)} | ${mdCell(w.owner)} | ${mdCell(w.reason)} | ${mdCell(w.expiresAt)} |`);
    }
    lines.push("");
  }

  lines.push("## Engineering Gates");
  lines.push("");
  if (packet.gates) {
    const g = packet.gates;
    const s = g.summary || {};
    lines.push(`Status: **${mdCell(g.status)}** - ${mdCell(g.reason)}`);
    lines.push("");
    if (s.total != null) {
      lines.push(`Summary: ${s.total} total, ${s.passed || 0} passed, ${s.failed || 0} failed, ${s.waived || 0} waived, ${s.notEvaluated || 0} not evaluated.`);
      lines.push("");
    }
    const allGates = [...(g.targetResults || []), ...(g.baselineResults || [])];
    if (allGates.length) {
      lines.push("| Type | Metric | Status | Actual | Expected / Baseline | Explanation |");
      lines.push("| --- | --- | --- | --- | --- | --- |");
      for (const r of allGates) {
        const ref = r.type === "TARGET" ? `${r.operator || ""} ${fmtVal(r.expected)}`.trim() : `base ${fmtVal(r.baselineValue)} (delta ${fmtVal(r.delta)})`;
        lines.push(`| ${mdCell(r.type)} | ${mdCell(r.metric)} | ${mdCell(r.status)} | ${mdCell(fmtVal(r.actual))} | ${mdCell(ref)} | ${mdCell(r.explanation || r.reason)} |`);
      }
      lines.push("");
    }
  } else {
    lines.push("No gate report provided.");
    lines.push("");
  }

  lines.push("## Signoff Readiness Domains");
  lines.push("");
  if (packet.readiness && packet.readiness.domains) {
    lines.push("| Domain | Check | Required | Status | Value | Message |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const [domain, d] of Object.entries(packet.readiness.domains)) {
      for (const c of d.checks || []) {
        lines.push(`| ${mdCell(domain)} | ${mdCell(c.check)} | ${c.required ? "yes" : "no"} | ${mdCell(c.status)} | ${mdCell(fmtVal(c.value))} | ${mdCell(c.message)} |`);
      }
    }
    lines.push("");
  } else {
    lines.push("No readiness report provided.");
    lines.push("");
  }

  lines.push("## MCMM Scenario Matrix");
  lines.push("");
  if (packet.scenarioMatrix && packet.scenarioMatrix.length) {
    lines.push("| Scenario | Mode | Voltage (V) | Temp (C) | Status | Checks |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const row of packet.scenarioMatrix) {
      const sc = row.scenario || {};
      const chkSummary = (row.checks || []).map((c) => `${c.check}:${c.status}(${fmtVal(c.value)})`).join(", ");
      lines.push(`| ${mdCell(sc.name)} | ${mdCell(sc.mode)} | ${mdCell(fmtVal(sc.voltageC))} | ${mdCell(fmtVal(sc.temperatureC))} | ${mdCell(row.status)} | ${mdCell(chkSummary)} |`);
    }
  } else {
    lines.push("No scenarios reported.");
  }
  lines.push("");

  lines.push("## Baseline Comparison");
  lines.push("");
  if (packet.comparison) {
    const cmp = packet.comparison;
    lines.push(`Classification: **${mdCell(cmp.classification)}**`);
    lines.push("");
    if (cmp.metricChanges && cmp.metricChanges.length) {
      lines.push("| Metric | Baseline | Candidate | Delta | Classification |");
      lines.push("| --- | --- | --- | --- | --- |");
      for (const m of cmp.metricChanges) {
        lines.push(`| ${mdCell(m.metric)} | ${mdCell(fmtVal(m.baselineValue))} | ${mdCell(fmtVal(m.candidateValue))} | ${mdCell(fmtVal(m.delta))} | ${mdCell(m.classification)} |`);
      }
    }
  } else {
    lines.push("No baseline comparison provided.");
  }
  lines.push("");

  lines.push("## Artifact SHA-256 Provenance");
  lines.push("");
  if (packet.artifacts && packet.artifacts.length) {
    lines.push("| ID | Name | Type | Tool | SHA-256 |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const a of packet.artifacts) {
      lines.push(`| ${mdCell(a.id)} | ${mdCell(a.name)} | ${mdCell(a.type)} | ${mdCell(a.tool)} | ${mdCell(a.sha256)} |`);
    }
  } else {
    lines.push("No artifacts recorded.");
  }
  lines.push("");

  lines.push("## Workflow Audit Trail");
  lines.push("");
  if (packet.auditTrail && packet.auditTrail.length) {
    lines.push("| Timestamp | Action | Actor | Reason | New State |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const e of packet.auditTrail) {
      lines.push(`| ${mdCell(e.timestamp)} | ${mdCell(e.action)} | ${mdCell(actorLabel(e.actor))} | ${mdCell(e.reason)} | ${mdCell(fmtVal(e.newState))} |`);
    }
  } else {
    lines.push("No audit events recorded.");
  }
  lines.push("");

  return lines.join("\n");
}

/**
 * Strict XSS-safe HTML escaper for all dynamic text/attribute values.
 */
export function escapeHtml(value) {
  if (value == null) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function badgeClass(status) {
  const s = String(status || "").toUpperCase();
  if (s === "PASS" || s === "READY" || s === "IMPROVED" || s === "ACTIVE") return "badge-pass";
  if (s === "FAIL" || s === "NOT_READY" || s === "REGRESSED" || s === "REVOKED") return "badge-fail";
  if (s === "WAIVED") return "badge-waived";
  if (s === "INCOMPLETE" || s === "PASS_WITH_WARNINGS" || s === "EXPIRED") return "badge-warn";
  return "badge-neutral";
}

function badge(status) {
  const label = status == null || status === "" ? "-" : String(status);
  return `<span class="badge ${badgeClass(label)}">${escapeHtml(label)}</span>`;
}

function renderTable(headers, rows, emptyText) {
  if (!rows.length) return `<p class="muted">${escapeHtml(emptyText)}</p>`;
  const ths = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
  const trs = rows.map((cols) => `<tr>${cols.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("\n");
  return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
}

/**
 * Format a signoff packet into a self-contained, printable HTML report.
 * Zero external network dependencies; all user/EDA strings are HTML-escaped.
 */
export function formatSignoffHtml(packet) {
  const p = packet && typeof packet === "object" ? packet : {};
  const ctx = p.context || {};
  const v = p.verdict || {};

  const summaryRows = [
    ["Project", escapeHtml((ctx.project && ctx.project.name) || "-")],
    ["Design", escapeHtml((ctx.design && ctx.design.name) || "-")],
    ["Block", escapeHtml((ctx.block && ctx.block.name) || "-")],
    ["Stage", escapeHtml(ctx.stage || "-")],
    ["Candidate Run", `<code>${escapeHtml((p.run && p.run.id) || "-")}</code>`],
    ["Baseline Run", `<code>${escapeHtml((p.baselineRun && p.baselineRun.id) || "-")}</code>`],
    ["Gate Verdict", badge(v.gateStatus || "-")],
    ["Signoff Readiness", badge(v.readinessClass || "-")],
    ["Regression", badge(v.regressionClass || "-")],
    ["Blockers / Waived", `${Number(v.blockerCount || 0)} blocker(s) / ${Number(v.waivedCount || 0)} waived`],
    ["Generated At", escapeHtml(p.generatedAt || "-")],
    ["Generated By", escapeHtml(actorLabel(p.generatedBy))],
  ];

  const blockerRows = (p.blockers || []).map((b) => [
    escapeHtml(b.source || "-"),
    escapeHtml(b.domain || "-"),
    `<code>${escapeHtml(b.check || "-")}</code>`,
    escapeHtml(b.scenario || "-"),
    badge(b.kind || "FAIL"),
    escapeHtml(b.message || "-"),
  ]);

  const waivedRows = (p.waivedItems || []).map((w) => [
    escapeHtml(w.source || "-"),
    escapeHtml(w.kind || "-"),
    `<code>${escapeHtml(w.target || "-")}</code>`,
    escapeHtml(w.waiverOwner || "-"),
    escapeHtml(w.waiverReason || "-"),
    escapeHtml(w.waiverExpiresAt || "-"),
    `<code>${escapeHtml(w.waiverId || "-")}</code>`,
  ]);

  const gateRows = p.gates
    ? [...(p.gates.targetResults || []), ...(p.gates.baselineResults || [])].map((r) => [
        escapeHtml(r.type || "-"),
        `<code>${escapeHtml(r.metric || "-")}</code>`,
        badge(r.status),
        escapeHtml(fmtVal(r.actual)),
        escapeHtml(r.type === "TARGET" ? `${r.operator || ""} ${fmtVal(r.expected)}`.trim() : `base ${fmtVal(r.baselineValue)} (delta ${fmtVal(r.delta)})`),
        escapeHtml(r.explanation || r.reason || "-"),
      ])
    : [];

  const readinessRows = [];
  if (p.readiness && p.readiness.domains) {
    for (const [domain, d] of Object.entries(p.readiness.domains)) {
      for (const c of d.checks || []) {
        readinessRows.push([
          escapeHtml(domain),
          `<code>${escapeHtml(c.check || "-")}</code>`,
          c.required ? "required" : "optional",
          badge(c.status),
          escapeHtml(fmtVal(c.value)),
          escapeHtml(c.message || "-"),
        ]);
      }
    }
  }

  const scenarioRows = (p.scenarioMatrix || []).map((row) => {
    const sc = row.scenario || {};
    const chkText = (row.checks || []).map((c) => `${c.check}: ${c.status} (${fmtVal(c.value)})`).join("; ");
    return [
      `<code>${escapeHtml(sc.name || "-")}</code>`,
      escapeHtml(sc.mode || "-"),
      escapeHtml(fmtVal(sc.voltageC)),
      escapeHtml(fmtVal(sc.temperatureC)),
      badge(row.status),
      escapeHtml(chkText || "-"),
    ];
  });

  const comparisonRows = (p.comparison && Array.isArray(p.comparison.metricChanges) ? p.comparison.metricChanges : []).map((m) => [
    `<code>${escapeHtml(m.metric || "-")}</code>`,
    escapeHtml(fmtVal(m.baselineValue)),
    escapeHtml(fmtVal(m.candidateValue)),
    escapeHtml(fmtVal(m.delta)),
    badge(m.classification),
  ]);

  const artifactRows = (p.artifacts || []).map((a) => [
    `<code>${escapeHtml(a.id || "-")}</code>`,
    escapeHtml(a.name || "-"),
    escapeHtml(a.type || "-"),
    escapeHtml(a.tool || "-"),
    `<code class="hash">${escapeHtml(a.sha256 || "-")}</code>`,
  ]);

  const auditRows = (p.auditTrail || []).map((e) => [
    escapeHtml(e.timestamp || "-"),
    `<code>${escapeHtml(e.action || "-")}</code>`,
    escapeHtml(actorLabel(e.actor)),
    escapeHtml(e.reason || "-"),
    `<code>${escapeHtml(fmtVal(e.newState))}</code>`,
  ]);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tapeout Signoff Review - ${escapeHtml((p.run && p.run.id) || "Report")}</title>
<style>
  :root {
    --bg: #ffffff;
    --fg: #111827;
    --muted: #6b7280;
    --border: #d1d5db;
    --surface: #f9fafb;
    --pass-bg: #dcfce7;
    --pass-fg: #166534;
    --fail-bg: #fee2e2;
    --fail-fg: #991b1b;
    --warn-bg: #fef3c7;
    --warn-fg: #92400e;
    --waived-bg: #e0e7ff;
    --waived-fg: #3730a3;
    --neutral-bg: #f3f4f6;
    --neutral-fg: #374151;
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    margin: 0;
    padding: 24px;
    color: var(--fg);
    background: var(--bg);
    line-height: 1.45;
    font-size: 13px;
  }
  .container { max-width: 1080px; margin: 0 auto; }
  header { border-bottom: 2px solid var(--fg); padding-bottom: 12px; margin-bottom: 20px; }
  h1 { margin: 0 0 4px 0; font-size: 22px; }
  .subtitle { color: var(--muted); font-size: 12px; }
  h2 { margin: 24px 0 8px 0; font-size: 15px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12px; }
  th, td { text-align: left; padding: 6px 8px; border: 1px solid var(--border); vertical-align: top; }
  th { background: var(--surface); font-weight: 600; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
  .hash { word-break: break-all; }
  .muted { color: var(--muted); font-style: italic; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-weight: 600; font-size: 11px; }
  .badge-pass { background: var(--pass-bg); color: var(--pass-fg); }
  .badge-fail { background: var(--fail-bg); color: var(--fail-fg); }
  .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
  .badge-waived { background: var(--waived-bg); color: var(--waived-fg); }
  .badge-neutral { background: var(--neutral-bg); color: var(--neutral-fg); }
  @media print {
    body { padding: 0; font-size: 11px; }
    h2 { break-after: avoid; }
    tr { break-inside: avoid; }
  }
</style>
</head>
<body>
<div class="container">
  <header>
    <h1>Tapeout Signoff &amp; Regression Review</h1>
    <div class="subtitle">VLSI Hub Signoff Packet v${escapeHtml(String(p.schemaVersion || 1))} - Generated ${escapeHtml(p.generatedAt || "-")}</div>
  </header>

  <h2>Executive Summary</h2>
  ${renderTable(["Field", "Value"], summaryRows, "No summary available.")}

  <h2>Blockers</h2>
  ${renderTable(["Source", "Domain", "Check / Metric", "Scenario", "Kind", "Message"], blockerRows, "No blockers.")}

  <h2>Waived Items</h2>
  ${renderTable(["Source", "Kind", "Target", "Owner", "Reason", "Expires", "Waiver ID"], waivedRows, "No waived items.")}

  <h2>Engineering Gates</h2>
  ${renderTable(["Type", "Metric", "Status", "Actual", "Target / Baseline", "Explanation"], gateRows, "No gate results.")}

  <h2>Signoff Readiness Domains</h2>
  ${renderTable(["Domain", "Check", "Requirement", "Status", "Value", "Message"], readinessRows, "No readiness domains.")}

  <h2>MCMM Scenario Matrix</h2>
  ${renderTable(["Scenario", "Mode", "Voltage (V)", "Temp (C)", "Status", "Checks"], scenarioRows, "No scenarios reported.")}

  <h2>Baseline Comparison</h2>
  ${renderTable(["Metric", "Baseline", "Candidate", "Delta", "Classification"], comparisonRows, "No baseline comparison.")}

  <h2>Artifact SHA-256 Provenance</h2>
  ${renderTable(["ID", "Name", "Type", "Tool", "SHA-256"], artifactRows, "No artifacts recorded.")}

  <h2>Workflow Audit Trail</h2>
  ${renderTable(["Timestamp", "Action", "Actor", "Reason", "New State"], auditRows, "No audit events recorded.")}
</div>
</body>
</html>
`;
}
