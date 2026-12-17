// SDC boundary adapter (docs/rta-integration.md §6, docs/adapters.md §7).
//
// This adapter does NOT analyze constraints. SDC files are forwarded, intact,
// to the Ṛta engine via an envelope. The only responsibility here is to
// recognize SDC content and build the forward-to-Rta envelope. The legacy
// v0.7.0 `parseSDC` analysis was moved to
// src/integrations/rta/deprecated/parseSDC.js and is marked temporary - the
// app may keep using it until Ṛta exists, but it is no longer part of the
// adapter contract.

// Enough to identify an SDC file: the primary constraint commands.
const SDC_COMMAND_RE =
  /^\s*(create_clock|create_generated_clock|set_clock_latency|set_clock_uncertainty|set_clock_transition|set_clock_groups|set_input_delay|set_output_delay|set_max_delay|set_min_delay|set_multicycle_path|set_false_path|set_case_analysis|set_disable_timing|set_driving_cell|set_load|set_input_transition|set_operating_conditions|set_wire_load_model|set_max_fanout|set_max_transition|set_max_capacitance|set_max_area)\b/m;

export function isSdcContent(content) {
  return SDC_COMMAND_RE.test(String(content || ""));
}

export function detectSdc(content, filename = "") {
  if (/\.sdc$/i.test(filename)) return { matched: true, confidence: 1 };
  if (isSdcContent(content)) return { matched: true, confidence: 0.9 };
  return { matched: false, confidence: 0 };
}

/**
 * Build the forward-to-Rta envelope. No constraint logic lives here.
 * @returns {{ forwardToRta: boolean, payload: { source: string,
 *   lines: number, raw: string }, tool: string, toolVersion: null,
 *   issues: [], metrics: {}, warnings: [] }}
 */
export function parseSdcContent(content, opts = {}) {
  const text = String(content || "");
  const warnings = [];
  const filename = (opts && opts.artifactName) || "";

  if (!isSdcContent(text) && !/\.sdc$/i.test(filename)) {
    warnings.push("content does not look like an SDC file - forwarded anyway");
  }

  return {
    forwardToRta: true,
    payload: {
      source: "sdc",
      lines: text.split("\n").length,
      raw: text,
    },
    tool: "sdc",
    toolVersion: null,
    issues: [],
    metrics: {},
    warnings,
  };
}