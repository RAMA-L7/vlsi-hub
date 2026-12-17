// Message-family intelligence for EDA logs (workstream H).
//
// Real OpenLane/OpenROAD logs contain thousands of messages where most lines
// carry no explicit code (or only an internal tool code such as DRT-0199).
// This module derives a stable family code and a fix hint from the MESSAGE
// itself, so "Group by code" and the Fixes Advisor have something meaningful
// to group. It never invents a code for a message it does not recognize:
// callers fall back to the normalized message as the group key.

import { FIX_HINTS } from "./fixhints.js";

/**
 * Ordered, specific-first families. `code` is a VLSI Hub family code, never a
 * fake vendor code. `category` feeds the issue category, `hint` the advisor.
 */
export const MESSAGE_FAMILIES = [
  { code: "IRDROP-VSRC", re: /VSRC_LOC_FILES\s+is\s+not\s+defined/i, category: "power",
    hint: "The IR-drop analysis has no source location file. Set VSRC_LOC_FILES (or the PDN source config) so PDNSim knows where the power is injected; values without it are unreliable." },
  { code: "STA-BLACKBOX", re: /blackboxed\s+during\s+sta/i, category: "timing",
    hint: "A library cell has no timing model during STA. Add the missing .lib to LIB files or exclude the cell from timing; blackboxes hide real paths." },
  { code: "STA-MAX-FANOUT", re: /max\s+fanout\s+violations?/i, category: "timing",
    hint: "Fanout exceeds the constraint. Insert buffers or relax set_max_fanout only where the load is intentional." },
  { code: "LINT-WARNINGS", re: /warnings?\s+found\s+by\s+linter/i, category: "lint",
    hint: "Open the linter report for the exact rules and fix them at RTL; these warnings can become synthesis or CDC failures later." },
  { code: "SDC-NO-CLOCK", re: /no\s+clock\s+(?:defined|found)|clock\s+['"]?[\w./-]+['"]?\s+not\s+found/i, category: "clock",
    hint: "A path group has no clock. Check create_clock/create_generated_clock covers it (and that the SDC was read before report_checks)." },
  { code: "STA-NO-PATHS", re: /no\s+(?:timing\s+)?paths?\s+(?:found|to\s+report)/i, category: "timing",
    hint: "STA reported no paths. Verify the clock is defined, the path group exists, and constraints are not over-constraining to an empty set." },
  { code: "MAGIC-DRC", re: /magic\s+drc/i, category: "physical",
    hint: "Magic DRC failures are real geometry errors. Inspect the flagged GDS region against the rule deck and fix the layout or the placement/route." },
  { code: "NETGEN-LVS", re: /\bnetgen\b|\bLVS\b\s+(?:reports?|comparison|mismatch|failed?|incorrect)/i, category: "physical",
    hint: "LVS mismatch: compare extracted netlist vs source netlist. Common causes are missing power connections, wrong fillers, or an unlabeled device." },
  { code: "ANTENNA-VIOLATION", re: /antenna/i, category: "physical",
    hint: "Antenna violations are fixed by diode insertion or jumper routing on the offending net; re-run the antenna check after repair." },
  { code: "ROUTING-DRC", re: /(?:detailed\s+rout|tritonroute|\bDRT\b).*(?:violation|fail|error)|(?:violation|error).*(?:detailed\s+rout|tritonroute|\bDRT\b)/i, category: "physical",
    hint: "Detailed routing did not converge. Check congestion, min-area/spacing rules, and whether the PDN blocks the routing layers." },
  { code: "ROUTE-CONGESTION", re: /congestion|routing\s+overflow|overflow\s*[:=]\s*\d+/i, category: "physical",
    hint: "Congestion hot spots: reduce cell density, adjust placement/PDN pitch, or add routing resources before re-running the flow." },
  { code: "POWER-IRDROP", re: /\bIR\s*[-\s]?drop\b|\bPDNSim\b|\bpower\s+grid\b.*\b(?:voltage|drop)\b/i, category: "power",
    hint: "IR-drop evidence: check the PDN is connected to all macros, the source location is set, and compare static vs dynamic analysis before signoff." },
  { code: "CTS-SKEW", re: /(?:clock\s+tree|\bCTS\b).*(?:skew|insertion|buffer|latency)|(?:skew|insertion)\s*[:=]\s*[\d.]+/i, category: "clock",
    hint: "Clock-tree skew/insertion: check the CTS spec, clock uncertainty, and whether useful skew was intentionally enabled." },
  { code: "SYNTH-FAIL", re: /synthesis.*(?:failed|error)|\bABC\b.*(?:failed|error)/i, category: "synthesis",
    hint: "Synthesis failed: read the first error above the summary, usually a missing module/library or an unsupported construct." },
  { code: "TIMING-VIOLATION", re: /(?:setup|hold)\s+(?:check\s+)?(?:violat|fail)|negative\s+slack|slack\s*\(\s*VIOLATED\s*\)/i, category: "timing",
    hint: "Timing is violated. Compare the worst path against the baseline, check clock uncertainty, and decide between RTL/constraint fixes and acceptance." },
  { code: "FLOW-FAILED", re: /flow\s+failed|step\s+.*\bfailed\b|failed\s+during/i, category: "flow",
    hint: "The flow stopped. Read the failing step's log first; downstream reports are stale or missing." },
];

/** Tool-code prefix hints for vendor codes we cannot enumerate. */
export const TOOL_CODE_HINTS = [
  { re: /^STA-/, category: "timing", hint: "OpenSTA message: check clock definition, libraries and constraints for the reported object." },
  { re: /^DRT-/, category: "physical", hint: "Detailed routing message: congested or violating region; inspect the DRC marker and routing layer." },
  { re: /^GRT-/, category: "physical", hint: "Global routing message: congestion/overflow; adjust placement density or routing guides." },
  { re: /^DPL-/, category: "physical", hint: "Placement message: legalization or density problem; check utilization and placement blockages." },
  { re: /^RSZ-/, category: "timing", hint: "Resizer message: buffering/sizing could not fix a path; review fanout and max transition/cap constraints." },
  { re: /^CTS-/, category: "clock", hint: "Clock-tree message: review CTS spec, buffer selection and skew targets." },
  { re: /^PSM-/, category: "power", hint: "Power-grid analysis message: check PDN connectivity, straps and source locations." },
  { re: /^PDN-/, category: "power", hint: "Power-grid generation message: check PDN config, pitches and macro pins." },
  { re: /^MAGIC-/, category: "physical", hint: "Magic message: inspect the DRC/LVS output from the same step." },
  { re: /^ANT-/, category: "physical", hint: "Antenna message: add diodes or reroute the net, then re-check." },
];

/**
 * Derive a family for a message. Returns { code, category, hint } or null.
 * Tool is currently informational (families are message-based and stable).
 */
export function deriveMessageFamily(message, tool) {
  const text = String(message || "");
  if (!text.trim()) return null;
  for (const fam of MESSAGE_FAMILIES) {
    if (fam.re.test(text)) {
      return { code: fam.code, category: fam.category || null, hint: fam.hint || null, tool: tool || null };
    }
  }
  return null;
}

/** Family/prefix fix hint for an existing code (exact FIX_HINTS wins). */
export function deriveFixHint(code, message, tool) {
  if (code && FIX_HINTS[code]) return FIX_HINTS[code];
  const fam = deriveMessageFamily(message, tool);
  if (fam && fam.hint) return fam.hint;
  if (code) {
    for (const p of TOOL_CODE_HINTS) if (p.re.test(String(code))) return p.hint;
  }
  return undefined;
}

/** Category for a family-derived code (falls back to the caller's inference). */
export function deriveCategory(message, tool) {
  const fam = deriveMessageFamily(message, tool);
  return fam ? fam.category : null;
}
