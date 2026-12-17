// Generalized EDA log adapter.
//
// One parser engine, parameterized by tool signatures. Handles the message
// formats observed across DC, Genus, PrimeTime, ICC2, Innovus, Tempus, Yosys,
// OpenROAD and OpenSTA - including the formats that the v0.7.0 prototype
// missed (Genus `Error [CODE] msg` with no colon, Innovus `**WARN:`, DC
// trailing `(CODE)` in the message).
//
// Contract (docs/adapters.md §5):
//   - never throws on malformed/empty input
//   - every issue carries severity, code/toolCode, message, lineNumber,
//     category, occurrences (counted by stableKey within the run), fixHint
//     and stableKey; source evidence (line + artifact name) is preserved.

import {
  CODE_RE,
  SEV_ALIAS,
  hoistCode,
  inferCategory,
  issueStableKey,
  normalizeMessage,
} from "./contract.js";
import { extractMetrics } from "./metrics.js";
import { FIX_HINTS } from "./fixhints.js";
import { deriveMessageFamily, deriveFixHint } from "./messageFamilies.js";

// ── Tool detection ───────────────────────────────────────────────────────────
// Header/banner signatures per canonical tool id (run-model §4).
const SIGNATURES = [
  { tool: "dc",        sig: [/Design Compiler/i, /dc_shell\b/i, /Compile\s+CPU\s+Statistics/i, /^\s*Report\s*:\s*qor\b/im, /^\s*Report\s*:\s*power\b[\s\S]{0,900}\bDynamic\s+Power\s+Units\b/im, /^\s*Report\s*:\s*timing\b[\s\S]{0,350}(?:^|\s)-path\s+full\b/im] },
  { tool: "genus",     sig: [/Genus(?:\(TM\))?\s+Synthesis/i, /Genus Version/i, /genus\s*>/, /Generated\s+by:\s*Genus/i, /^\s*Leaf\s+Instance\s+Count\b/im, /\bPower\s+Unit\s*:\s*(?:W|mW|uW|µW|nW)\b[\s\S]{0,120}\bPDB\s+Frames\b/i] },
  { tool: "primetime", sig: [/PrimeTime/i, /pt_shell\b/i, /\((?:UITE|PT|PTE)-\d+\)/, /-crosstalk_delta\b/i, /-include_hierarchical_pins\b/i] },
  { tool: "icc2",      sig: [/IC Compiler II/i, /icc2_shell\b/i] },
  { tool: "innovus",   sig: [/Innovus/i, /innovus\s*>/] },
  { tool: "tempus",    sig: [/Tempus/i, /tempus\s*>/, /^\s*signoffTimeDesign\s+Summary\b/im, /\bfunc_view_(?:setup|hold)\b/i] },
  { tool: "yosys",     sig: [/^Yosys\s+\d/m, /Yosys\s*>/] },
  { tool: "openlane",  sig: [/Preparing LEF files/i, /Running Detailed Routing/i, /Running Synthesis.*1-synthesis\.log/i, /Magic DRC Summary/i, /\[SUCCESS\]:\s*Flow complete/i] },
  { tool: "openroad",  sig: [/OpenROAD\b/i, /^openroad\b/m] },
  { tool: "opensta",   sig: [/OpenSTA\b/i, /^sta\s*>/m, /Fanout\s+Cap\s+Slew\s+Delay\s+Time\s+Description/i, /^\s*report_worst_slack\b/im, /^\s*report_clock_skew\b/im, /^\s*Group\s+Internal\s+Switching\s+Leakage\s+Total\b/im] },
];

// Weak, format-only signal (Cadence-style star prefixes) - not enough on its
// own to name a tool, used to avoid a false "confident" attribution.
const STAR_PREFIX_RE = /\*{2}(ERROR|WARN|WARNING|INFO|NOTE)/i;

export function detectLog(content) {
  const text = String(content || "");
  let best = { tool: null, confidence: 0 };
  for (const { tool, sig } of SIGNATURES) {
    const hits = sig.filter((r) => r.test(text)).length;
    if (hits > 0) {
      const confidence = Math.min(1, 0.6 + hits * 0.2);
      if (confidence > best.confidence) best = { tool, confidence };
    }
  }
  if (!best.tool && STAR_PREFIX_RE.test(text)) best = { tool: null, confidence: 0.3 };
  return best;
}

// ── Message line parser ──────────────────────────────────────────────────────
export function parseMessageLine(line) {
  const s = String(line || "");

  // [LEVEL] / [LEVEL]: / [LEVEL TOOL-CODE] - OpenROAD / OpenSTA / OpenLane / generic.
  // OpenROAD prints "[INFO DRT-0199] msg" and "[WARNING STA-0366] msg"; the
  // inner token is the tool code and must be hoisted, not treated as prose.
  let m = /^\s*\[(ERROR|WARN|WARNING|INFO|DEBUG|FATAL|NOTE)(?:\s+([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9]+)*))?\]\s*:?\s*(.*)$/i.exec(s);
  if (m) {
    const severity = SEV_ALIAS[(m[1] || "").toLowerCase()] || "info";
    const toolCode = m[2] || null;
    const rest = hoistCode(m[3]);
    const code = toolCode || rest.code;
    const message = rest.message || (toolCode ? m[3].trim() : "");
    if (!message) return null;
    return { severity, code, message };
  }

  // **LEVEL: prefix - Innovus / Tempus / Cadence
  m = /^\s*\*+(ERROR|WARN|WARNING|INFO|NOTE)\s*:?\s*(.*)$/i.exec(s);
  if (m) {
    const severity = SEV_ALIAS[(m[1] || "").toLowerCase()] || "info";
    const rest = hoistCode(m[2]);
    if (!rest.message) return null;
    return { severity, code: rest.code, message: rest.message };
  }

  // Word prefix - Error | Warning | Information | Info | Note
  m = /^\s*(Error|Warning|Warn|Information|Info|Note)(?=[\s:])[\s:]*([\s\S]*)$/i.exec(s);
  if (m) {
    const severity = SEV_ALIAS[(m[1] || "").toLowerCase()] || "info";
    const rest = hoistCode(m[2]);
    if (!rest.message) return null;
    return { severity, code: rest.code, message: rest.message };
  }

  // Uppercase word prefix - ERROR: | WARNING: | INFO: (Yosys)
  m = /^\s*(ERROR|WARNING|INFO)\s*:\s*(.+)$/.exec(s);
  if (m) {
    const severity = SEV_ALIAS[(m[1] || "").toLowerCase()] || "info";
    const rest = hoistCode(m[2]);
    if (!rest.message) return null;
    return { severity, code: rest.code, message: rest.message };
  }

  return null;
}

const NON_CONTINUATION_RE = /^\s*(?:[-=*]{3,}|Startpoint:|Endpoint:|Path\s+\d+\b|Path\s+Group:|Path\s+Type:|Point\b.*\bIncr\b|Scenario\s*[:=])/i;

// ── Main parse ───────────────────────────────────────────────────────────────
export function parseLogContent(content, opts = {}) {
  const text = String(content || "");
  const warnings = [];
  const artifactName = (opts && opts.artifactName) || null;

  let tool = (opts && opts.toolHint) || null;
  if (!tool) {
    const det = detectLog(text);
    if (det.confidence >= 0.6) {
      tool = det.tool;
    } else if (det.confidence > 0) {
      warnings.push(
        `tool not confidently detected (confidence ${det.confidence.toFixed(2)}) - treated as unknown`
      );
    }
  }

  const lines = text.split(/\r?\n/);
  const issues = [];
  let activeIssue = null;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const parsed = parseMessageLine(rawLine);
    if (parsed) {
      // No vendor code? Derive a stable family code from the message itself so
      // grouping and fix hints still work on real OpenLane/OpenROAD logs.
      const family = parsed.code ? null : deriveMessageFamily(parsed.message, tool);
      const code = parsed.code || (family && family.code) || undefined;
      const categorized = {
        severity: parsed.severity,
        code,
        toolCode: parsed.code || undefined,
        message: parsed.message,
      };
      activeIssue = {
        ...categorized,
        lineNumber: i + 1,
        category: inferCategory(code, parsed.message) || (family && family.category) || null,
        fixHint: deriveFixHint(code, parsed.message, tool),
        occurrences: 1,
        stableKey: issueStableKey(categorized),
        source: { line: i + 1, artifact: artifactName },
      };
      issues.push(activeIssue);
      continue;
    }

    // Multi-line continuation: indented line following an error/warning line.
    if (
      activeIssue &&
      (activeIssue.severity === "error" || activeIssue.severity === "warning") &&
      /^[ \t]+\S/.test(rawLine) &&
      !NON_CONTINUATION_RE.test(rawLine)
    ) {
      const joined = `${activeIssue.message} ${rawLine.trim()}`.trim();
      if (!activeIssue.code) {
        const hoisted = hoistCode(joined);
        if (hoisted.code) {
          activeIssue.code = hoisted.code;
          activeIssue.toolCode = hoisted.code;
          activeIssue.message = hoisted.message;
          activeIssue.fixHint = FIX_HINTS[hoisted.code] || undefined;
        } else {
          activeIssue.message = joined;
        }
      } else {
        activeIssue.message = joined;
      }
      if (!activeIssue.code) {
        const family = deriveMessageFamily(activeIssue.message, tool);
        if (family) activeIssue.code = family.code;
      }
      activeIssue.fixHint = deriveFixHint(activeIssue.code, activeIssue.message, tool) || activeIssue.fixHint;
      activeIssue.category = inferCategory(activeIssue.code, activeIssue.message)
        || deriveMessageFamily(activeIssue.message, tool)?.category
        || activeIssue.category;
      activeIssue.stableKey = issueStableKey({
        code: activeIssue.code,
        message: activeIssue.message,
      });
      continue;
    }

    activeIssue = null;
  }

  // Log Intelligence extra - occurrence count per stableKey within this run.
  const counts = {};
  for (const issue of issues) counts[issue.stableKey] = (counts[issue.stableKey] || 0) + 1;
  for (const issue of issues) issue.occurrences = counts[issue.stableKey];

  const { metrics, raw } = extractMetrics(text);
  return { tool, toolVersion: null, metrics, raw, issues, warnings };
}

// Re-export for the registry/adapters that describe the shared log format.
export { CODE_RE };