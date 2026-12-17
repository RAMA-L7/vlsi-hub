// Adapter registry + dispatch (docs/adapters.md §2).
//
//   parseArtifact({ type, content, toolHint, artifactName })
//     → per-adapter result; type is one of ARTIFACT_TYPES.
//   detectAdapter(content, filename)
//     → best-guess { type, tool, confidence } for auto-dispatch in the UI.

import { ARTIFACT_TYPES } from "./contract.js";
import { detectLog, parseLogContent } from "./log.js";
import { parseTimingContent } from "./timing.js";
import { parseQorContent } from "./qor.js";
import { detectSdc, parseSdcContent } from "./sdc.js";
import { detectSignoffReport, parseSignoffContent } from "./signoffReports.js";
import { detectMetricsCsv, parseMetricsCsvContent } from "./metrics.js";

export { FIX_HINTS } from "./fixhints.js";
export * from "./contract.js";

export const ADAPTERS = {
  log: {
    id: "log",
    label: "EDA Log",
    detect: (content) => {
      const d = detectLog(content);
      return d.tool
        ? { matched: true, confidence: d.confidence, tool: d.tool }
        : { matched: d.confidence > 0, confidence: d.confidence, tool: null };
    },
    parse: (content, opts) => parseLogContent(content, opts),
  },
  timing_rpt: {
    id: "timing_rpt",
    label: "Timing Report",
    detect: (content) => {
      const d = detectLog(content);
      const text = String(content || "");
      const hasFullPath = /^\s*(?:Startpoint|Beginpoint):\s*(?:\([RF]\)\s*)?\S+/im.test(text)
        && /^\s*Endpoint:\s*(?:\([RF]\)\s*)?\S+/im.test(text)
        && (/\bslack\b/i.test(text) || /Slack\s+Time\b/i.test(text) || /^\s*#?\s*Timing\s+Point\b/im.test(text));
      if (hasFullPath) {
        return { matched: true, confidence: 0.97, tool: d.tool };
      }
      if (/^\s*report_clock_skew\b/im.test(text)) {
        return { matched: true, confidence: 0.9, tool: d.tool || "opensta" };
      }
      const looksTiming = /^\s*Path\s+\d+\b/im.test(text) || /Startpoint:/.test(text) || /^\s*report_checks\b/im.test(text);
      return looksTiming
        ? { matched: true, confidence: d.tool ? d.confidence : 0.5, tool: d.tool }
        : { matched: false, confidence: 0, tool: null };
    },
    parse: (content, opts) => parseTimingContent(content, opts),
  },
  qor_rpt: {
    id: "qor_rpt",
    label: "QoR Report",
    detect: (content) => {
      const d = detectLog(content);
      const text = String(content || "");
      // Strong QoR signatures: dedicated report header lines in the QoR
      // assignment form ("WNS = ...", "Design area: ..."). These beat the
      // generic log detector so a real QoR report is attributed to qor_rpt
      // (source precedence §8). Timing reports use "WNS (ns):" - never match
      // those here, so a timing report is never hijacked as a QoR report.
      const strongQor =
        /^\s*WNS\s*=/m.test(text) ||
        /^\s*Design area\s*[:=]/m.test(text) ||
        /^\s*Total cell count\s*[:=]/m.test(text) ||
        /^\s*Report\s*:\s*(?:qor|power)\b/im.test(text) ||
        /^\s*Critical Path Slack\s*:/im.test(text) ||
        /^\s*signoffTimeDesign\s+Summary\b/im.test(text) ||
        /^\s*(?:Total\s+)?(?:Cell\s+)?Dynamic\s+Power\s*[=:]/im.test(text) ||
        /^\s*(?:Cell\s+)?Internal\s+Power\s*[=:]/im.test(text) ||
        /^\s*(?:Timing\s+Path\s+Group|Path\s+Group|Cost\s+Group|Scenario)\b.*\bWNS\b.*\bTNS\b/im.test(text) ||
        (/^\s*Cost\s+Critical\s+Violating\b/im.test(text) && /\bPath\s+Slack\b/i.test(text)) ||
        (/^\s*Power\s+Unit\s*:\s*(?:W|mW|uW|µW|nW)\b/im.test(text) && /\bLeakage\s+Internal\s+Switching\s+Total\b/i.test(text)) ||
        (/^\s*Total\s+Power\s*[=:]/im.test(text) && /Leakage\s+Power/i.test(text)) ||
        /^\s*report_worst_slack\b/im.test(text) ||
        /\bInternal\s+Switching\s+Leakage\s+Total\b/i.test(text);
      const looksQor = /WNS\b|TNS\b|Design area|Total area|Critical Path Slack|Total Dynamic Power|Total Power\s*[=:]|report_worst_slack|Internal\s+Switching\s+Leakage\s+Total|Leakage\s+Internal\s+Switching\s+Total/i.test(text);
      if (!looksQor) return { matched: false, confidence: 0, tool: null };
      const confidence = strongQor ? 0.96 : d.tool ? Math.max(d.confidence, 0.55) : 0.55;
      return { matched: true, confidence, tool: d.tool };
    },
    parse: (content, opts) => parseQorContent(content, opts),
  },
  signoff_rpt: {
    id: "signoff_rpt",
    label: "Signoff Report",
    detect: (content) => detectSignoffReport(content),
    parse: (content, opts) => parseSignoffContent(content, opts),
  },
  metrics: {
    id: "metrics",
    label: "Metrics CSV",
    detect: (content, filename) => detectMetricsCsv(content, filename),
    parse: (content, opts) => parseMetricsCsvContent(content, opts),
  },
  sdc: {
    id: "sdc",
    label: "SDC (forward to Ṛta)",
    detect: (content, filename) => detectSdc(content, filename),
    parse: (content, opts) => parseSdcContent(content, opts),
  },
};

export function detectAdapter(content, filename = "") {
  const text = String(content || "");
  const isLogFile = /\.log$/i.test(String(filename || ""));
  let best = { type: null, tool: null, confidence: 0 };
  let bestScore = 0;
  for (const [type, adapter] of Object.entries(ADAPTERS)) {
    const d = adapter.detect(text, filename);
    if (!d.matched) continue;
    const score = type === "log"
      ? (isLogFile && d.confidence >= 0.8 ? 0.99 : Math.min(d.confidence, 0.85))
      : d.confidence;
    if (score > bestScore) {
      bestScore = score;
      best = { type, tool: d.tool || null, confidence: d.confidence };
    }
  }
  return best;
}

export function inferType(filename = "") {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  if (ext === "sdc") return "sdc";
  if (ext === "rpt") return "timing_rpt";
  if (ext === "csv") return "metrics";
  // OpenLane per-step .errors / .warnings files are plain text logs.
  if (ext === "log" || ext === "txt" || ext === "errors" || ext === "warnings") return "log";
  return null;
}

export function parseArtifact({ type, content, toolHint, artifactName }) {
  const adapter = ADAPTERS[type];
  if (!adapter) throw new Error(`unknown artifact type: ${type}`);
  return adapter.parse(content || "", { toolHint, artifactName });
}

export { ARTIFACT_TYPES };