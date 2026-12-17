// Incremental parser (docs/live-ingestion.md §3, §5) - pure ESM.
//
// Resolves artifact type, picks the parse capability, classifies append vs
// rewrite against previously observed content, and parses incrementally.
// For APPEND_SAFE (log) artifacts on append, only the newly appended delta is
// parsed using running line offset, accumulated issueCountsByStableKey, merged
// issues, and first-match metrics. FULL_REPARSE artifacts and rewrites delegate
// cleanly to parseArtifact.

import { detectAdapter, inferType, parseArtifact, FIX_HINTS } from "../../adapters/index.js";
import { inferCategory, issueStableKey } from "../../adapters/contract.js";
import { detectLog, parseMessageLine } from "../../adapters/log.js";
import { extractMetrics } from "../../adapters/metrics.js";
import {
  decodePlainText,
  decompressText,
  isGzipBytes,
  stripGzExtension,
} from "./decompress.js";

// Capability map - lives HERE, keyed by artifact type, so adapters never change.
export const CAPABILITY = {
  log: "APPEND_SAFE",
  timing_rpt: "FULL_REPARSE",
  qor_rpt: "FULL_REPARSE",
  signoff_rpt: "FULL_REPARSE",
  sdc: "FULL_REPARSE",
  def: "FULL_REPARSE",
  netlist: "FULL_REPARSE",
  metrics: "FULL_REPARSE",
  unknown: "FULL_REPARSE",
};

export const CHANGE_KIND = {
  NEW: "new",
  APPEND: "append",
  REWRITE: "rewrite",
  UNCHANGED: "unchanged",
};

const UNPARSED_TYPES = new Set(["sdc", "def", "netlist", "metrics", "unknown"]);

/**
 * Resolve the artifact type for a newly discovered file. Content detection
 * wins (a .rpt could be timing or QoR); extension is the fallback. Strips .gz
 * before extension inference so compressed logs/reports resolve properly.
 * Returns "unknown" when nothing matches - the file is recorded but never parsed.
 */
export function resolveArtifactType({ name, content, toolHint }) {
  const effectiveName = stripGzExtension(name);
  let text = "";
  if (typeof content === "string") {
    text = content;
  } else if (content != null && !isGzipBytes(content)) {
    text = decodePlainText(content);
  }
  const det = detectAdapter(text, effectiveName);
  if (det.type) return det.type;
  return inferType(effectiveName) || "unknown";
}

/** Text classification against the previously observed content. */
export function classifyChange({ prevText, newText }) {
  const prev = String(prevText ?? "");
  const next = String(newText ?? "");
  if (prev === next) return { kind: CHANGE_KIND.UNCHANGED };
  if (prev !== "" && next.startsWith(prev)) return { kind: CHANGE_KIND.APPEND, delta: next.slice(prev.length) };
  return { kind: CHANGE_KIND.REWRITE };
}

export function capabilityFor(type) {
  return CAPABILITY[type] || "FULL_REPARSE";
}

/** Should the reader slice only the appended delta for I/O bounding? */
export function shouldReadDelta({ type, changeKind }) {
  return capabilityFor(type) === "APPEND_SAFE" && changeKind === CHANGE_KIND.APPEND;
}

function countNewlines(text) {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = text.indexOf("\n", pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + 1;
  }
  return count;
}

function cloneMetrics(metrics) {
  const out = {};
  for (const [ns, vals] of Object.entries(metrics || {})) {
    if (vals && typeof vals === "object") out[ns] = { ...vals };
  }
  return out;
}

function buildIncrementalLogState({ text, parsed, toolHint }) {
  const lineOffset = countNewlines(text);
  const lastNl = text.lastIndexOf("\n");
  const trailingPartial = lastNl >= 0 ? text.slice(lastNl + 1) : text;
  let trailingPartialIssueKey = null;
  if (trailingPartial) {
    const pm = parseMessageLine(trailingPartial);
    if (pm) trailingPartialIssueKey = issueStableKey(pm);
  }

  const issueCountsByStableKey = {};
  const issuesByStableKey = new Map();
  for (const iss of parsed.issues || []) {
    const k = iss.stableKey;
    issueCountsByStableKey[k] = (issueCountsByStableKey[k] || 0) + 1;
    if (!issuesByStableKey.has(k)) {
      issuesByStableKey.set(k, { ...iss });
    }
  }
  for (const [k, iss] of issuesByStableKey) {
    iss.occurrences = issueCountsByStableKey[k];
  }

  return {
    lineOffset,
    trailingPartial,
    trailingPartialIssueKey,
    issueCountsByStableKey,
    issuesByStableKey,
    issues: [...issuesByStableKey.values()],
    metrics: cloneMetrics(parsed.metrics),
    tool: parsed.tool || toolHint || null,
  };
}

function parseLogDelta({ name, delta, toolHint, prevState }) {
  const issueCountsByStableKey = { ...(prevState.issueCountsByStableKey || {}) };
  const issuesByStableKey = new Map(prevState.issuesByStableKey || []);
  const metrics = cloneMetrics(prevState.metrics);

  let startLineIdx = prevState.lineOffset || 0;
  let chunkToParse = delta;

  if (prevState.trailingPartial) {
    if (delta.startsWith("\n")) {
      startLineIdx += 1;
      chunkToParse = delta.slice(1);
    } else {
      if (prevState.trailingPartialIssueKey) {
        const k = prevState.trailingPartialIssueKey;
        const prevCount = issueCountsByStableKey[k] || 0;
        const first = issuesByStableKey.get(k);
        if (prevCount > 1 && first && first.lineNumber === startLineIdx + 1) {
          return null;
        }
        if (prevCount <= 1) {
          delete issueCountsByStableKey[k];
          issuesByStableKey.delete(k);
        } else {
          issueCountsByStableKey[k] = prevCount - 1;
          if (first) {
            issuesByStableKey.set(k, { ...first, occurrences: prevCount - 1 });
          }
        }
      }
      chunkToParse = prevState.trailingPartial + delta;
    }
  }

  let completeNewlines = 0;
  let lastLineStr = "";
  let lastLineIssueKey = null;

  if (chunkToParse.length > 0) {
    let pos = 0;
    let relLine = 0;
    while (pos <= chunkToParse.length) {
      const nl = chunkToParse.indexOf("\n", pos);
      const hasNl = nl !== -1;
      const line = hasNl ? chunkToParse.slice(pos, nl) : chunkToParse.slice(pos);
      const lineNumber = startLineIdx + relLine + 1;
      if (!hasNl) {
        lastLineStr = line;
      }
      if (line.length > 0) {
        const parsedLine = parseMessageLine(line);
        if (parsedLine) {
          const stableKey = issueStableKey(parsedLine);
          const nextCount = (issueCountsByStableKey[stableKey] || 0) + 1;
          issueCountsByStableKey[stableKey] = nextCount;
          const existing = issuesByStableKey.get(stableKey);
          if (!existing) {
            issuesByStableKey.set(stableKey, {
              severity: parsedLine.severity,
              code: parsedLine.code || undefined,
              toolCode: parsedLine.code || undefined,
              message: parsedLine.message,
              lineNumber,
              category: inferCategory(parsedLine.code, parsedLine.message),
              fixHint: parsedLine.code ? FIX_HINTS[parsedLine.code] || undefined : undefined,
              occurrences: nextCount,
              stableKey,
              source: { line: lineNumber, artifact: name || null },
            });
          } else {
            issuesByStableKey.set(stableKey, { ...existing, occurrences: nextCount });
          }
          if (!hasNl) lastLineIssueKey = stableKey;
        }
      }
      if (!hasNl) break;
      completeNewlines += 1;
      relLine += 1;
      pos = nl + 1;
    }
  }

  let tool = prevState.tool || toolHint || null;
  if (!tool && chunkToParse) {
    const det = detectLog(chunkToParse);
    if (det.confidence >= 0.6) tool = det.tool;
  }

  if (chunkToParse) {
    const { metrics: deltaMetrics } = extractMetrics(chunkToParse);
    for (const [ns, vals] of Object.entries(deltaMetrics || {})) {
      if (!vals || typeof vals !== "object") continue;
      if (!metrics[ns]) metrics[ns] = {};
      for (const [k, v] of Object.entries(vals)) {
        if (metrics[ns][k] === undefined) metrics[ns][k] = v;
      }
    }
  }

  const issues = [...issuesByStableKey.values()];
  const state = {
    lineOffset: startLineIdx + completeNewlines,
    trailingPartial: lastLineStr,
    trailingPartialIssueKey: lastLineIssueKey,
    issueCountsByStableKey,
    issuesByStableKey,
    issues,
    metrics,
    tool,
  };

  return {
    state,
    parse: {
      metrics,
      issues,
      paths: [],
      clockDomains: [],
      tool,
    },
  };
}

/**
 * Parse a changed artifact's content into adapter-shaped results.
 *
 * @param {object} input
 *   { name, type, content (bytes|string), toolHint, prevText, isNew,
 *     prevState?, delta?, changeKind? }
 * @returns {object} {
 *   type, capability, change, delta, text, state,
 *   parse: { metrics, issues, paths, clockDomains, tool } | null
 * }
 */
export function parseArtifactChange({
  name,
  type,
  content,
  toolHint,
  prevText,
  isNew,
  prevState,
  delta,
  changeKind,
}) {
  const capability = capabilityFor(type);

  // Fast incremental path: caller already sliced the appended delta.
  if (
    capability === "APPEND_SAFE" &&
    changeKind === CHANGE_KIND.APPEND &&
    typeof delta === "string" &&
    prevState
  ) {
    if (delta === "") {
      return {
        type,
        capability,
        change: CHANGE_KIND.UNCHANGED,
        delta: "",
        text: prevText !== undefined ? prevText : undefined,
        state: prevState,
        parse: null,
      };
    }
    if (!UNPARSED_TYPES.has(type)) {
      const inc = parseLogDelta({ name, delta, toolHint, prevState });
      if (inc) {
        return {
          type,
          capability,
          change: CHANGE_KIND.APPEND,
          delta,
          text: prevText !== undefined ? String(prevText) + delta : undefined,
          state: inc.state,
          parse: inc.parse,
        };
      }
    }
    if (content === undefined && prevText === undefined) {
      return {
        type,
        capability,
        change: CHANGE_KIND.REWRITE,
        delta,
        needsFullReparse: true,
        state: prevState,
        parse: null,
      };
    }
  }

  const text = content !== undefined
    ? decodePlainText(content)
    : (prevText !== undefined && typeof delta === "string" ? String(prevText) + delta : "");

  const classified = isNew
    ? { kind: CHANGE_KIND.NEW }
    : classifyChange({ prevText, newText: text });
  const kind = classified.kind;

  if (kind === CHANGE_KIND.UNCHANGED) {
    return { type, capability, change: kind, delta: undefined, text, state: prevState || null, parse: null };
  }

  // Only known adapter types are parsed. sdc is recorded but forwarded to Rta
  // (which is out of scope for the live engine) - so it yields no Run content.
  if (UNPARSED_TYPES.has(type)) {
    return { type, capability, change: kind, delta: classified.delta, text, state: null, parse: null };
  }

  if (capability === "APPEND_SAFE" && kind === CHANGE_KIND.APPEND && prevState) {
    const inc = parseLogDelta({ name, delta: classified.delta, toolHint, prevState });
    if (inc) {
      return {
        type,
        capability,
        change: kind,
        delta: classified.delta,
        text,
        state: inc.state,
        parse: inc.parse,
      };
    }
  }

  const parsed = parseArtifact({ type, content: text, toolHint, artifactName: name });
  const parse = {
    metrics: parsed.metrics || {},
    issues: parsed.issues || [],
    paths: parsed.paths || [],
    clockDomains: parsed.clockDomains || [],
    tool: parsed.tool || null,
  };
  const state = type === "log"
    ? buildIncrementalLogState({ text, parsed: parse, toolHint })
    : null;

  return {
    type,
    capability,
    change: kind,
    delta: classified.delta,
    text,
    state,
    parse,
  };
}

/**
 * Async variant of parseArtifactChange that transparently decompresses .gz
 * bytes before parsing.
 */
export async function parseArtifactChangeAsync(input) {
  const { content, name } = input;
  const text = content !== undefined ? await decompressText(content, name) : undefined;
  return parseArtifactChange({ ...input, content: text });
}
