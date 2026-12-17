// Readiness evaluation (docs/signoff-readiness.md §9-§10). Pure ESM.
//
// Evaluates how much signoff EVIDENCE a run carries and classifies overall
// readiness from explicit configuration. This module does not perform any
// signoff analysis - it consumes normalized run data.
//
// Classification rules (explicit, deterministic):
//   any required check FAIL              → NOT_READY
//   required evidence missing            → INCOMPLETE
//   all required checks PASS             → READY
//   no checks configured / evaluated     → NOT_EVALUATED
//
// Missing evidence NEVER becomes PASS and NEVER becomes 0.

import {
  EVIDENCE_STATUS,
  evidenceProvenance,
  lifecycleOf,
  withScenarios,
  normalizeScenarioMetrics,
} from "./evidence.js";
import {
  DOMAIN_ORDER,
  CHECK_DEFS,
  normalizeConfig,
  checkOrder,
  scenarioCheckOrder,
  requiredNames,
} from "./domains.js";
import {
  matchWaiversForRun,
  findMatchingWaiver,
} from "./waivers.js";
import { normalizeScenario, scenarioKey } from "../../adapters/contract.js";
import { metricValue } from "../experiments/metrics.js";

const CLASS = { READY: "READY", NOT_READY: "NOT_READY", INCOMPLETE: "INCOMPLETE", NOT_EVALUATED: "NOT_EVALUATED" };

function checkStatus(def, value, domainCfg) {
  const { kind } = def;
  if (value === undefined || value === null || Number.isNaN(value)) {
    return { status: EVIDENCE_STATUS.NOT_AVAILABLE, value: null };
  }
  if (kind === "count") {
    return value === 0
      ? { status: EVIDENCE_STATUS.PASS, value }
      : { status: EVIDENCE_STATUS.FAIL, value };
  }
  if (kind === "slack") {
    return value >= 0
      ? { status: EVIDENCE_STATUS.PASS, value }
      : { status: EVIDENCE_STATUS.FAIL, value };
  }
  if (kind === "threshold") {
    const max = domainCfg.thresholds && domainCfg.thresholds[def.thresholdKey];
    if (typeof max === "number" && Number.isFinite(max)) {
      return value <= max ? { status: EVIDENCE_STATUS.PASS, value } : { status: EVIDENCE_STATUS.FAIL, value };
    }
    return { status: EVIDENCE_STATUS.NOT_EVALUATED, value }; // reported, no policy
  }
  if (kind === "limit") {
    const max = domainCfg.limits && domainCfg.limits[def.limitKey];
    if (typeof max === "number" && Number.isFinite(max)) {
      return value <= max ? { status: EVIDENCE_STATUS.PASS, value } : { status: EVIDENCE_STATUS.FAIL, value };
    }
    return { status: EVIDENCE_STATUS.NOT_EVALUATED, value }; // reported, no policy
  }
  return { status: EVIDENCE_STATUS.NOT_EVALUATED, value };
}

function checkMessage(def, status, value, domainCfg) {
  const unit = def.unit ? ` ${def.unit}` : "";
  if (status === EVIDENCE_STATUS.NOT_AVAILABLE) {
    return `no ${def.metric} evidence in this run`;
  }
  if (status === EVIDENCE_STATUS.NOT_EVALUATED) {
    const bound = def.kind === "threshold"
      ? (domainCfg.thresholds && domainCfg.thresholds[def.thresholdKey])
      : def.kind === "limit"
        ? (domainCfg.limits && domainCfg.limits[def.limitKey])
        : null;
    return bound
      ? `reported ${value}${unit}, bound not configured`
      : `reported ${value}${unit}, no bound configured`;
  }
  if (def.kind === "count") {
    return status === EVIDENCE_STATUS.PASS
      ? `0 violations`
      : `${value} violation${value === 1 ? "" : "s"}`;
  }
  if (def.kind === "slack") {
    return status === EVIDENCE_STATUS.PASS
      ? `WNS ${value}${unit} met`
      : `WNS ${value}${unit} violated`;
  }
  const bound = def.kind === "threshold"
    ? (domainCfg.thresholds && domainCfg.thresholds[def.thresholdKey])
    : (domainCfg.limits && domainCfg.limits[def.limitKey]);
  return status === EVIDENCE_STATUS.PASS
    ? `${value}${unit} ≤ ${bound}${unit}`
    : `${value}${unit} > ${bound}${unit}`;
}

function applyWaiverToCheck(item, { domain, name, scenarioName = null, activeWaivers, now }) {
  if (!activeWaivers || !activeWaivers.length) return item;
  if (item.status !== EVIDENCE_STATUS.FAIL && item.status !== EVIDENCE_STATUS.NOT_AVAILABLE) {
    return item;
  }
  const kinds = item.status === EVIDENCE_STATUS.FAIL ? ["check", "metric"] : ["check"];
  const targets = [];
  if (scenarioName) {
    const sKey = scenarioKey({ name: scenarioName });
    targets.push(`${domain}/${name}@${scenarioName}`, `${name}@${scenarioName}`, `${domain}/${name}@${sKey}`);
  }
  targets.push(`${domain}/${name}`, `${domain}.${name}`, name);
  if (item.status === EVIDENCE_STATUS.FAIL && item.metric) {
    targets.push(item.metric);
  }
  const w = findMatchingWaiver({ waivers: activeWaivers, kinds, targets, now });
  if (!w) return item;
  return {
    ...item,
    originalStatus: item.status,
    status: EVIDENCE_STATUS.WAIVED,
    waived: true,
    waiverId: w.id || null,
    waiverReason: w.reason || null,
    waiverOwner: w.owner || null,
    waiverExpiresAt: w.expiresAt || null,
    message: `${item.message} [WAIVED by ${w.owner || "owner"}: ${w.reason}]`,
  };
}

function evaluateCheck({ domain, name, def, run, scenarios, artifacts, domainCfg, required, activeWaivers, now }) {
  const item = { domain, check: name, required, metric: def.metric || null, status: EVIDENCE_STATUS.NOT_EVALUATED, value: null, message: "", sourceTool: null, sourceArtifact: null, artifactId: null, sha256: null, lifecycle: null };

  if (def.kind === "external") {
    item.status = EVIDENCE_STATUS.NOT_EVALUATED;
    item.message = `${def.externalTool || "external"} - no constraint evidence imported programmatically`;
    item.sourceTool = null;
    return item;
  }

  if (def.kind === "scenario") {
    const requiredSc = (domainCfg.requiredScenarios || []).map(String);
    const reported = (scenarios || []).map((s) => (s && s.name) || null).filter(Boolean);
    item.scenarios = (scenarios || []).slice();
    item.reportedScenarios = reported;
    if (!requiredSc.length) {
      item.status = EVIDENCE_STATUS.NOT_EVALUATED;
      item.message = reported.length ? `${reported.length} scenario${reported.length === 1 ? "" : "s"} reported: ${reported.join(", ")}` : "no scenario information in evidence";
      return item;
    }
    const missing = requiredSc.filter((scName) => !reported.includes(scName));
    item.requiredScenarios = requiredSc;
    if (!missing.length) {
      item.status = EVIDENCE_STATUS.PASS;
      item.message = `all ${requiredSc.length} required scenario${requiredSc.length === 1 ? "" : "s"} reported`;
    } else {
      item.status = EVIDENCE_STATUS.NOT_AVAILABLE;
      item.missingScenarios = missing;
      item.message = `${missing.length} required scenario${missing.length === 1 ? "" : "s"} missing: ${missing.join(", ")}`;
    }
    return applyWaiverToCheck(item, { domain, name, activeWaivers, now });
  }

  const value = metricValue(run, def.metric);
  const { status, value: v } = checkStatus(def, value, domainCfg);
  item.status = status;
  item.value = v === null ? null : v;
  item.message = checkMessage(def, status, v, domainCfg);

  const prov = evidenceProvenance(run, def.metric);
  if (prov) {
    item.sourceTool = prov.tool;
    item.sourceArtifact = prov.artifact;
    item.artifactId = prov.artifactId;
    item.sha256 = prov.sha256;
    if (item.status !== EVIDENCE_STATUS.NOT_AVAILABLE) {
      item.lifecycle = lifecycleOf(item, artifacts);
    }
  }
  const withSc = withScenarios(item, scenarios);
  return applyWaiverToCheck(withSc, { domain, name, activeWaivers, now });
}

function evaluateScenarioDomainChecks({ domain, run, scenarioEntries, domainCfg, cfg, activeWaivers, now }) {
  if (!scenarioEntries.length) return [];
  const defs = scenarioCheckOrder(cfg)(domain);
  if (!defs.length) return [];
  const out = [];
  for (const entry of scenarioEntries) {
    const { scenario, metrics, hasPowerMetrics } = entry;
    for (const { name, def, required } of defs) {
      const value = metricValue({ metrics }, def.metric);
      const { status, value: v } = checkStatus(def, value, domainCfg);
      const hasRunLevelIrDrop = def.metric === "signoff.irDropMax" && metricValue(run, "signoff.irDropMax") !== undefined;
      const applicable = (hasRunLevelIrDrop && status === EVIDENCE_STATUS.NOT_AVAILABLE)
        ? false
        : (domain !== "POWER" || hasPowerMetrics || status !== EVIDENCE_STATUS.NOT_AVAILABLE);
      const raw = {
        domain,
        check: name,
        required,
        metric: def.metric || null,
        scenario,
        scenarioName: scenario.name,
        status,
        value: v === null ? null : v,
        message: checkMessage(def, status, v, domainCfg),
        applicable,
        sourceTool: run.tool || null,
      };
      out.push(applyWaiverToCheck(raw, { domain, name, scenarioName: scenario.name, activeWaivers, now }));
    }
  }
  return out;
}

function domainStatus(checks, scenarioChecks = []) {
  const required = checks.filter((c) => c.required);
  const reqSc = scenarioChecks.filter((c) => c.required && c.applicable !== false);
  const allReq = [...required, ...reqSc];

  if (allReq.some((c) => c.status === EVIDENCE_STATUS.FAIL)) return "FAIL";
  // NOT_AVAILABLE (missing evidence) and NOT_EVALUATED (no configured policy)
  // are both "cannot confirm" for a required check.
  if (allReq.some((c) => c.status === EVIDENCE_STATUS.NOT_AVAILABLE || c.status === EVIDENCE_STATUS.NOT_EVALUATED)) return "INCOMPLETE";
  if (allReq.length && allReq.every((c) => c.status === EVIDENCE_STATUS.PASS || c.status === EVIDENCE_STATUS.WAIVED)) return "PASS";
  if ([...checks, ...scenarioChecks].some((c) => c.status !== EVIDENCE_STATUS.NOT_EVALUATED)) return "PASS"; // informational only
  return "NOT_EVALUATED";
}

function evaluateDomain(domain, run, cfg, metrics, scenarios, scenarioEntries, artifacts, activeWaivers, now) {
  const key = { TIMING: "timing", PHYSICAL: "physical", POWER: "power", CONSTRAINTS: "constraints" }[domain];
  const domainCfg = cfg[key];

  if (domain === "CONSTRAINTS") {
    const checks = checkOrder(cfg)(domain).map(({ name, def, required }) => ({
      domain, check: name, required, metric: null, status: EVIDENCE_STATUS.NOT_EVALUATED,
      value: null, message: `${domainCfg.externalTool || "external"} - external tool, not imported`, sourceTool: null,
      sourceArtifact: null, artifactId: null, sha256: null, lifecycle: null,
      external: true, externalTool: domainCfg.externalTool,
    }));
    return {
      status: domainCfg.status || "EXTERNAL",
      external: true,
      externalTool: domainCfg.externalTool,
      checks,
      scenarioChecks: [],
      requiredCount: 0,
      evaluatedCount: 0,
      waivedCount: 0,
      blocking: false,
    };
  }

  const checks = checkOrder(cfg)(domain).map(({ name, def, required }) =>
    evaluateCheck({ domain, name, def, run, scenarios, artifacts, domainCfg, required, activeWaivers, now })
  );
  const scenarioChecks = evaluateScenarioDomainChecks({ domain, run, scenarioEntries, domainCfg, cfg, activeWaivers, now });
  const required = requiredNames(cfg)(domain).length;
  const evaluated = checks.filter((c) => c.status !== EVIDENCE_STATUS.NOT_EVALUATED).length;
  const waivedCount = checks.filter((c) => c.status === EVIDENCE_STATUS.WAIVED).length +
    scenarioChecks.filter((c) => c.status === EVIDENCE_STATUS.WAIVED).length;

  return {
    status: domainStatus(checks, scenarioChecks),
    external: false,
    checks,
    scenarioChecks,
    requiredCount: required,
    evaluatedCount: evaluated,
    waivedCount,
    blocking: true,
  };
}

function collectBlockers(domains) {
  const blockers = [];
  for (const domain of DOMAIN_ORDER) {
    const d = domains[domain];
    if (d.external) continue;
    for (const c of d.checks) {
      if (!c.required) continue;
      if (c.status === EVIDENCE_STATUS.FAIL) {
        blockers.push({ domain, check: c.check, kind: "FAIL", message: c.message });
      } else if (c.status === EVIDENCE_STATUS.NOT_AVAILABLE) {
        blockers.push({ domain, check: c.check, kind: "MISSING", message: c.message });
      }
    }
    for (const sc of d.scenarioChecks || []) {
      if (!sc.required || sc.applicable === false) continue;
      if (sc.status === EVIDENCE_STATUS.FAIL) {
        blockers.push({ domain, check: sc.check, scenario: sc.scenarioName, kind: "FAIL", message: `[${sc.scenarioName}] ${sc.message}` });
      } else if (sc.status === EVIDENCE_STATUS.NOT_AVAILABLE) {
        blockers.push({ domain, check: sc.check, scenario: sc.scenarioName, kind: "MISSING", message: `[${sc.scenarioName}] ${sc.message}` });
      }
    }
  }
  return blockers;
}

function collectWaivedItems(domains, run, activeWaivers, now) {
  const waived = [];
  for (const domain of DOMAIN_ORDER) {
    const d = domains[domain];
    if (!d) continue;
    for (const c of d.checks || []) {
      if (c.status !== EVIDENCE_STATUS.WAIVED) continue;
      waived.push({
        kind: "check",
        domain,
        check: c.check,
        metric: c.metric || null,
        target: c.metric || `${domain}/${c.check}`,
        originalStatus: c.originalStatus || null,
        value: c.value ?? null,
        waiverId: c.waiverId || null,
        waiverReason: c.waiverReason || null,
        waiverOwner: c.waiverOwner || null,
        waiverExpiresAt: c.waiverExpiresAt || null,
      });
    }
    for (const sc of d.scenarioChecks || []) {
      if (sc.status !== EVIDENCE_STATUS.WAIVED) continue;
      waived.push({
        kind: "scenarioCheck",
        domain,
        check: sc.check,
        scenario: sc.scenarioName,
        metric: sc.metric || null,
        target: `${domain}/${sc.check}@${sc.scenarioName}`,
        originalStatus: sc.originalStatus || null,
        value: sc.value ?? null,
        waiverId: sc.waiverId || null,
        waiverReason: sc.waiverReason || null,
        waiverOwner: sc.waiverOwner || null,
        waiverExpiresAt: sc.waiverExpiresAt || null,
      });
    }
  }

  if (activeWaivers && activeWaivers.length) {
    const issues = Array.isArray(run && run.issues) ? run.issues : [];
    for (const iss of issues) {
      if (!iss) continue;
      const w = findMatchingWaiver({
        waivers: activeWaivers,
        kinds: ["issue"],
        targets: [iss.stableKey, iss.code, iss.toolCode, iss.id].filter(Boolean),
        now,
      });
      if (w) {
        waived.push({
          kind: "issue",
          target: iss.stableKey || iss.code || iss.id,
          code: iss.code || null,
          severity: iss.severity || null,
          message: iss.message || "",
          waiverId: w.id || null,
          waiverReason: w.reason || null,
          waiverOwner: w.owner || null,
          waiverExpiresAt: w.expiresAt || null,
        });
      }
    }

    const paths = Array.isArray(run && run.paths) ? run.paths : [];
    for (const p of paths) {
      if (!p) continue;
      const w = findMatchingWaiver({
        waivers: activeWaivers,
        kinds: ["path"],
        targets: [p.stableKey, p.id].filter(Boolean),
        now,
      });
      if (w) {
        waived.push({
          kind: "path",
          target: p.stableKey || p.id,
          slack: p.slack ?? null,
          waiverId: w.id || null,
          waiverReason: w.reason || null,
          waiverOwner: w.owner || null,
          waiverExpiresAt: w.expiresAt || null,
        });
      }
    }
  }

  return waived;
}

function buildScenarioMatrix(scenarioEntries, domains) {
  if (!scenarioEntries.length) return [];
  const allChecks = [
    ...((domains.TIMING && domains.TIMING.scenarioChecks) || []),
    ...((domains.POWER && domains.POWER.scenarioChecks) || []),
  ];
  return scenarioEntries.map(({ scenario }) => {
    const checks = allChecks.filter((c) => c.scenarioName === scenario.name);
    const applicable = checks.filter((c) => c.applicable !== false);
    let status = EVIDENCE_STATUS.NOT_EVALUATED;
    if (applicable.some((c) => c.status === EVIDENCE_STATUS.FAIL)) status = EVIDENCE_STATUS.FAIL;
    else if (applicable.some((c) => c.required && c.status === EVIDENCE_STATUS.NOT_AVAILABLE)) status = "INCOMPLETE";
    else if (applicable.some((c) => c.status === EVIDENCE_STATUS.WAIVED)) status = EVIDENCE_STATUS.WAIVED;
    else if (applicable.some((c) => c.status === EVIDENCE_STATUS.PASS)) status = EVIDENCE_STATUS.PASS;
    return { scenario, status, checks };
  });
}

function mergeReportedScenarios(runScenarios, scenarioEntries) {
  const out = Array.isArray(runScenarios) ? runScenarios.slice() : [];
  if (!scenarioEntries.length) return out;
  const seen = new Set(
    out.map((s) => scenarioKey(normalizeScenario(s) || { name: String(s || "") })).filter(Boolean)
  );
  for (const { scenario } of scenarioEntries) {
    const key = scenarioKey(scenario);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(scenario);
  }
  return out;
}

function classifyOverall(domains) {
  const blocking = DOMAIN_ORDER.filter((d) => domains[d].blocking);
  const statuses = blocking.map((d) => domains[d].status);
  if (statuses.some((s) => s === "FAIL")) return CLASS.NOT_READY;
  if (statuses.some((s) => s === "INCOMPLETE")) return CLASS.INCOMPLETE;
  if (statuses.length && statuses.every((s) => s === "PASS")) return CLASS.READY;
  return CLASS.NOT_EVALUATED;
}

/**
 * Evaluate signoff readiness for one run.
 *
 * @param {object} input
 *   run:     normalized Run (metrics, scenarios?, scenarioMetrics?, artifacts?, tool, id, stage)
 *   config:  signoff config (normalizeConfig merge applied here)
 *   waivers: optional list of Waiver records
 *   now?:    injected clock for deterministic timestamps
 * @returns {object} readiness report (machine-readable)
 */
export function evaluateReadiness({ run, config, waivers = [], now } = {}) {
  const { config: cfg, errors } = normalizeConfig(config);
  const runWith = run || {};
  const metrics = runWith.metrics || {};
  const scenarioEntries = normalizeScenarioMetrics(runWith);
  const scenarios = mergeReportedScenarios(runWith.scenarios, scenarioEntries);
  const artifacts = Array.isArray(runWith.artifacts) ? runWith.artifacts : [];
  const activeWaivers = matchWaiversForRun({ waivers, run: runWith, now });

  const domains = {};
  for (const domain of DOMAIN_ORDER) {
    domains[domain] = evaluateDomain(domain, runWith, cfg, metrics, scenarios, scenarioEntries, artifacts, activeWaivers, now);
  }

  const blockers = collectBlockers(domains);
  const waivedItems = collectWaivedItems(domains, runWith, activeWaivers, now);
  const scenarioMatrix = buildScenarioMatrix(scenarioEntries, domains);
  const classification = classifyOverall(domains);

  const artifactSnapshot = artifacts.map((a) => ({
    id: a.id || a.artifactId || null,
    sha256: a.sha256 || null,
  }));

  return {
    engine: "signoff-readiness",
    version: 1,
    runId: runWith.id || null,
    stage: runWith.stage || null,
    timestamp: new Date(now || Date.now()).toISOString(),
    classification,
    policy: cfg.policy.onMissingRequired,
    domains,
    blockers,
    waivedItems,
    scenarioMatrix,
    artifacts: artifactSnapshot,
    configErrors: errors,
  };
}

export const READINESS_CLASS = CLASS;
