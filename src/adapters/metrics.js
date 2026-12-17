// Metric normalization dictionary (docs/adapters.md §4, docs/run-model.md §6).
// Maps raw tool-specific report/log lines onto the canonical namespaced model:
//   qor.*       - area, cells, nets, wns, tns, nvp, power, ...
//   physical.*  - utilization, congestion, drc, wire length, skew, ...
//   timing.*    - hold wns/tns/nvp, min transition/cap violations
//   signoff.*   - signoff DRC/LVS/IR/EM
//
// Never fabricates a metric: when a pattern does not match, the value stays
// `undefined`. Unit conversions only run when the source unit is explicit.

import { toNumber } from "./contract.js";

function roundVal(n, decimals = 6) {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function powerToMw(val, unit) {
  if (val === undefined || !unit) return val;
  const u = unit.toLowerCase();
  if (u === "nw") return roundVal(val / 1e6);
  if (u === "uw" || u === "\u00b5w") return roundVal(val / 1000);
  if (u === "w") return roundVal(val * 1000);
  return val; // mW
}

function powerToUw(val, unit) {
  if (val === undefined || !unit) return val;
  const u = unit.toLowerCase();
  if (u === "nw") return roundVal(val / 1000);
  if (u === "mw") return roundVal(val * 1000);
  if (u === "w") return roundVal(val * 1e6);
  return val; // uW / µW
}

function voltageToV(val, unit) {
  if (val === undefined || !unit) return val;
  const u = unit.toLowerCase();
  if (u === "mv") return roundVal(val / 1000);
  if (u === "uv" || u === "\u00b5v") return roundVal(val / 1e6);
  return val; // V or % (not converted)
}

function timeToNs(val, unit) {
  if (val === undefined || !unit) return val;
  const u = unit.toLowerCase();
  if (u === "ps") return roundVal(val / 1000);
  if (u === "us" || u === "\u00b5s") return roundVal(val * 1000);
  return val; // ns
}

const PATTERNS = [
  // ── qor.* ──────────────────────────────────────────────────────────────────
  { key: "qor.area",
    re: [
      /Design\s+area\s*[:=]\s*([\d,]+(?:\.[\d]+)?)/i,
      /Design\s+area\s+([\d,]+(?:\.[\d]+)?)/i,
      /Total\s+Area\s*\([^)]*\)\s+([\d,]+(?:\.[\d]+)?)/i,
      /Total\s+area\s*[:=]\s*([\d,]+(?:\.[\d]+)?)/i,
      /Cell\s+Area\s*[:=]?\s*([\d,]+(?:\.[\d]+)?)/i,
      /area\s*\(?\s*um\s*\^?\s*2?\s*\)?\s*[:=]\s*([\d,]+(?:\.[\d]+)?)/i,
    ] },
  { key: "qor.cells",
    re: [
      /Total\s+cell\s+count\s*[:=]\s*([\d,]+)/i,
      /Leaf\s+(?:Cell|Instance)\s+Count\s*[:=]?\s*([\d,]+)/i,
      /Number\s+of\s+cells\s*[:=]\s*([\d,]+)/i,
      /Cell\s+count\s*[:=]\s*([\d,]+)/i,
    ] },
  { key: "qor.combinationalCells",
    re: [/Combinational\s+(?:Cell|Instance)\s+Count\s*[:=]?\s*([\d,]+)/i] },
  { key: "qor.sequentialCells",
    re: [/Sequential\s+(?:Cell|Instance)\s+Count\s*[:=]?\s*([\d,]+)/i] },
  { key: "qor.nets",
    re: [
      /Net\s+count\s*[:=]\s*([\d,]+)/i,
      /Total\s+Number\s+of\s+Nets\s*[:=]\s*([\d,]+)/i,
      /Number\s+of\s+nets\s*[:=]\s*([\d,]+)/i,
    ] },
  { key: "qor.wns",
    re: [
      /(?<!Hold\s)\bWNS\s*(?:\([^)]*\))?\s*[=:]?\s*([-\d.]+)/i,
      /worst\s+(?:setup\s+)?slack\s*[=:]\s*([-\d.]+)/i,
    ] },
  { key: "qor.tns",
    re: [/(?<!Hold\s)\bTNS\s*(?:\([^)]*\))?\s*[=:]?\s*([-\d.]+)/i] },
  { key: "qor.nvp",
    re: [
      /(?<!Hold\s)\bNVP\s*(?:\([^)]*\))?\s*[=:]?\s*(\d+)/i,
      /number\s+of\s+violating\s+paths\s*:?\s*(\d+)/i,
    ] },
  { key: "qor.dynamicPower",
    re: [
      /(?:total\s+)?(?:cell\s+)?dynamic\s+power\s*[=:]\s*([\d.]+(?:e[-+]?\d+)?)\s*(mW|uW|µW|nW|W)/i,
    ] },
  { key: "qor.leakagePower",
    re: [
      /(?:total\s+|cell\s+)?leakage\s+power\s*[=:]\s*([\d.]+(?:e[-+]?\d+)?)\s*(mW|uW|µW|nW|W)/i,
    ] },
  { key: "qor.maxFanout",
    re: [/max\s+fanout\s*[=:]\s*(\d+)/i] },

  // ── physical.* ─────────────────────────────────────────────────────────────
  { key: "physical.utilizationPct",
    re: [
      /core\s+utilization\s*[=:]\s*([\d.]+)/i,
      /(?<!Effective\s)\butilization\s*[=:]\s*([\d.]+)/i,
    ] },
  { key: "physical.densityPct",
    re: [
      /%\s*Core\s+Density\s*#?2\s*\([^)]*\)\s*:\s*([\d.]+)\s*%/i,
      /(?:cell|placement|std\s*cell|standard\s+cell|design|row)\s+density\s*[=:]\s*([\d.]+)\s*%?/i,
      /^\s*density\s*[=:]\s*([\d.]+)\s*%/im,
    ] },
  { key: "physical.congestionPct",
    re: [
      /RUDY\s+congestion\s*[=:]\s*([\d.]+)/i,
      /(?<!peak\s)(?<!max\s)(?<!maximum\s)\bcongestion\s*[=:]\s*([\d.]+)/i,
    ] },
  { key: "physical.peakCongestion",
    re: [
      /peak\s+(?:routing\s+)?congestion\s*[=:]\s*([\d.]+)/i,
      /peak\s+(?:H\/V\s+)?overflow\s*[=:]\s*([\d.]+)/i,
      /max(?:imum)?\s+congestion\s*[=:]\s*([\d.]+)/i,
    ] },
  { key: "physical.drcViolations",
    re: [
      /DRC\s+(?:violations?|errors?)\s*[=:]\s*(\d+)/i,
    ] },
  { key: "physical.antennaViolations",
    re: [
      /(?:total\s+)?antenna\s+(?:rule\s+)?(?:violations?|errors?)\s*[=:]\s*(\d+)/i,
    ] },
  { key: "physical.unconnectedPins",
    re: [
      /(?:No\.\s+of\s+)?unconnected\s+(?:pins?|ports?|nets?)\s*[=:]\s*(\d+)/i,
      /(?:floating|open)\s+pins?\s*[=:]\s*(\d+)/i,
    ] },
  { key: "physical.wireLength",
    re: [
      /total\s+wire\s+length\s*[=:]\s*([\d,]+(?:\.[\d]+)?)/i,
      /wire\s+length\s*[=:]\s*([\d,]+(?:\.[\d]+)?)/i,
      /wirelength\s*[=:]\s*([\d,]+(?:\.[\d]+)?)/i,
      /Net\s+Length\s*:\s*([\d,]+(?:\.[\d]+)?)/i,
    ] },
  { key: "physical.clockSkew",
    re: [
      /clock\s+skew\s*[=:]\s*([\d.]+)/i,
      /skew\s*[=:]\s*([\d.]+)/i,
    ] },
  { key: "physical.insertionDelay",
    re: [/insertion\s+delay\s*[=:]\s*([\d.]+)/i] },
  { key: "physical.clockBuffers",
    re: [
      /clock\s+buffers?\s*[=:]\s*(\d+)/i,
      /CT\s+Buf\/Inv\s+Cell\s+Count\s*:\s*(\d+)/i,
    ] },
  { key: "physical.worstHoldSlack",
    re: [/worst\s+hold\s+slack\s*[=:]\s*([-\d.]+)/i] },
  { key: "physical.worstSetupSlack",
    re: [/worst\s+(?:setup\s+)?slack\s*[=:]\s*([-\d.]+)/i] },

  // ── timing.* ───────────────────────────────────────────────────────────────
  { key: "timing.holdWns",
    re: [
      /hold\s+wns\s*(?:\([^)]*\))?\s*[=:]\s*([-\d.]+)/i,
      /worst\s+hold\s+slack\s*[=:]\s*([-\d.]+)/i,
    ] },
  { key: "timing.holdTns",
    re: [/hold\s+tns\s*(?:\([^)]*\))?\s*[=:]\s*([-\d.]+)/i] },
  { key: "timing.holdNvp",
    re: [/hold\s+nvp\s*(?:\([^)]*\))?\s*[=:]\s*(\d+)/i] },
  { key: "timing.minTransitionViolations",
    re: [
      /min\s+transition\s+(?:violations?|failing)\s*[=:]\s*(\d+)/i,
      /Max\s+Trans(?:ition)?\s+Violations\s*:\s*(\d+)/i,
      /max\s+slew\s+violation\s+count\s+(\d+)/i,
    ] },
  { key: "timing.minCapViolations",
    re: [
      /min\s+caps?\s*(?:violations?|failing)\s*[=:]\s*(\d+)/i,
      /Max\s+Cap(?:acitance)?\s+Violations\s*:\s*(\d+)/i,
      /max\s+cap\s+violation\s+count\s+(\d+)/i,
    ] },

  // ── signoff.* ──────────────────────────────────────────────────────────────
  { key: "signoff.irDropMax",
    re: [
      /Max(?:imum)?\s+(?:Static\s+|Dynamic\s+)?IR\s*Drop\s*[=:]\s*([\d.]+)\s*(mV|uV|µV|V|%)?/i,
      /Worst\s+(?:Static\s+|Dynamic\s+)?IR\s*Drop\s*[=:]\s*([\d.]+)\s*(mV|uV|µV|V|%)?/i,
      /\bIR\s*[-\s]?drop(?:\s*\([^)]*\))?\s*[=:]\s*([\d.]+)\s*(mV|uV|µV|V|%)?/i,
    ] },
  { key: "signoff.effectiveResistance",
    re: [
      /(?:Max(?:imum)?\s+)?Effective\s+Resistance\s*[=:]\s*([\d.]+)\s*(?:Ohm|ohms|\u03a9)?/i,
    ] },
];

/**
 * Aggregate multi-group Synopsys `report_qor` key-value lines
 * (`Critical Path Slack`, `Total Negative Slack`, `No. of Violating Paths`,
 * `Worst Hold Violation`, `Total Hold Violation`, `No. of Hold Violations`).
 */
function extractReportQorBlocks(source) {
  const collect = (re) => {
    const vals = [];
    let m;
    const g = new RegExp(re.source, "gi");
    while ((m = g.exec(source)) !== null) {
      const n = toNumber(m[1]);
      if (n !== undefined) vals.push(n);
    }
    return vals;
  };

  const out = {};
  const critSlack = collect(/Critical\s+Path\s+Slack\s*:\s*([-\d.]+)/);
  if (critSlack.length) out.wns = Math.min(...critSlack);

  const tnsVals = collect(/Total\s+Negative\s+Slack\s*:\s*([-\d.]+)/);
  if (tnsVals.length) out.tns = roundVal(tnsVals.reduce((s, v) => s + v, 0), 4);

  const nvpVals = collect(/No\.\s+of\s+Violating\s+Paths\s*:\s*(\d+)/);
  if (nvpVals.length) out.nvp = nvpVals.reduce((s, v) => s + v, 0);

  const holdWnsVals = collect(/Worst\s+Hold\s+Violation\s*:\s*([-\d.]+)/);
  if (holdWnsVals.length) out.holdWns = Math.min(...holdWnsVals);

  const holdTnsVals = collect(/Total\s+Hold\s+Violation\s*:\s*([-\d.]+)/);
  if (holdTnsVals.length) out.holdTns = roundVal(holdTnsVals.reduce((s, v) => s + v, 0), 4);

  const holdNvpVals = collect(/No\.\s+of\s+Hold\s+Violations\s*:\s*(\d+)/);
  if (holdNvpVals.length) out.holdNvp = holdNvpVals.reduce((s, v) => s + v, 0);

  return out;
}

/**
 * Parse Innovus `timeDesign` pipe-delimited summary tables and column-aligned
 * Synopsys/Cadence `report_qor` tables.
 */
function extractTabularQor(source) {
  const out = {};
  const lines = source.split(/\r?\n/);

  // 1. Innovus pipe-delimited box table (`| Setup mode | all | ... |` or `| Hold mode | all | ... |`)
  let boxMode = null;
  for (const line of lines) {
    if (!line.includes("|")) {
      if (boxMode && /^\s*$/.test(line)) boxMode = null;
      continue;
    }
    const cells = line.split("|").map((c) => c.trim()).filter((c) => c !== "");
    if (cells.length < 2) continue;
    if (/^Setup\s+mode$/i.test(cells[0])) { boxMode = "setup"; continue; }
    if (/^Hold\s+mode$/i.test(cells[0])) { boxMode = "hold"; continue; }

    const label = cells[0].toLowerCase();
    const firstNum = toNumber(cells[1]);
    if (firstNum === undefined) continue;

    if (boxMode === "hold" || /\bhold\b/.test(label)) {
      if (/wns/.test(label) && out.holdWns === undefined) out.holdWns = firstNum;
      else if (/tns/.test(label) && out.holdTns === undefined) out.holdTns = firstNum;
      else if (/violating\s+paths|nvp/.test(label) && out.holdNvp === undefined) out.holdNvp = firstNum;
    } else {
      if (/wns/.test(label) && out.wns === undefined) out.wns = firstNum;
      else if (/tns/.test(label) && out.tns === undefined) out.tns = firstNum;
      else if (/violating\s+paths|nvp/.test(label) && out.nvp === undefined) out.nvp = firstNum;
    }
  }

  // 2. Column-aligned `report_qor` summary tables:
  //    Timing Path Group / Cost Group / Path Group / Scenario ... WNS ... TNS ... NVP ...
  const headerRe = /^\s*(?:Timing\s+Path\s+Group|Path\s+Group|Cost\s+Group|Scenario(?:\s*\/\s*Path\s+Group)?)\b.*\bWNS\b.*\bTNS\b/i;
  for (let i = 0; i < lines.length; i++) {
    if (!headerRe.test(lines[i])) continue;
    const hdr = lines[i];
    const unitMatch = /\b(?:WNS|TNS)\s*\(\s*(ps|ns|us)\s*\)/i.exec(hdr);
    const defaultUnit = unitMatch ? unitMatch[1] : null;

    const cols = [];
    const colMatches = [...hdr.matchAll(/(Hold\s+WNS|Hold\s+TNS|Hold\s+NVP|Hold\s+Violating\s+Paths|Setup\s+WNS|Setup\s+TNS|Setup\s+Violating\s+Paths|Violating\s+Paths|WNS|TNS|NVP)/gi)];
    for (const cm of colMatches) {
      const tok = cm[1].toLowerCase().replace(/\s+/g, " ");
      if (tok === "hold wns") cols.push("holdWns");
      else if (tok === "hold tns") cols.push("holdTns");
      else if (tok === "hold nvp" || tok === "hold violating paths") cols.push("holdNvp");
      else if (tok === "setup wns" || tok === "wns") cols.push("wns");
      else if (tok === "setup tns" || tok === "tns") cols.push("tns");
      else if (tok === "setup violating paths" || tok === "violating paths" || tok === "nvp") cols.push("nvp");
    }
    if (!cols.length) continue;

    const rows = [];
    let summaryRow = null;
    for (let j = i + 1; j < lines.length; j++) {
      const rowLine = lines[j];
      if (/^\s*[-=]{3,}\s*$/.test(rowLine)) continue;
      if (/^\s*$/.test(rowLine)) {
        if (rows.length > 0 || summaryRow) break;
        continue;
      }
      const valMatches = [...rowLine.matchAll(/([-+]?\d+(?:\.\d+)?)\s*(ps|ns|us)?(?=\s|$)/gi)];
      if (valMatches.length < cols.length) {
        if (rows.length > 0) break;
        continue;
      }
      const tail = valMatches.slice(-cols.length);
      const labelPart = rowLine.slice(0, tail[0].index).trim();
      const rowObj = { label: labelPart };
      for (let c = 0; c < cols.length; c++) {
        const key = cols[c];
        const rawN = toNumber(tail[c][1]);
        const unit = tail[c][2] || defaultUnit;
        rowObj[key] = (key === "nvp" || key === "holdNvp") ? rawN : timeToNs(rawN, unit);
      }
      if (/^(?:all|total|summary)$/i.test(labelPart)) summaryRow = rowObj;
      else rows.push(rowObj);
    }

    const pick = summaryRow ? [summaryRow] : rows;
    if (pick.length) {
      const wnsArr = pick.map((r) => r.wns).filter((v) => v !== undefined);
      const tnsArr = pick.map((r) => r.tns).filter((v) => v !== undefined);
      const nvpArr = pick.map((r) => r.nvp).filter((v) => v !== undefined);
      const hwnsArr = pick.map((r) => r.holdWns).filter((v) => v !== undefined);
      const htnsArr = pick.map((r) => r.holdTns).filter((v) => v !== undefined);
      const hnvpArr = pick.map((r) => r.holdNvp).filter((v) => v !== undefined);
      if (wnsArr.length && out.wns === undefined) out.wns = Math.min(...wnsArr);
      if (tnsArr.length && out.tns === undefined) out.tns = roundVal(tnsArr.reduce((a, b) => a + b, 0), 4);
      if (nvpArr.length && out.nvp === undefined) out.nvp = nvpArr.reduce((a, b) => a + b, 0);
      if (hwnsArr.length && out.holdWns === undefined) out.holdWns = Math.min(...hwnsArr);
      if (htnsArr.length && out.holdTns === undefined) out.holdTns = roundVal(htnsArr.reduce((a, b) => a + b, 0), 4);
      if (hnvpArr.length && out.holdNvp === undefined) out.holdNvp = hnvpArr.reduce((a, b) => a + b, 0);
      break;
    }
  }

  // 3. Cadence Genus QoR Cost-Group table:
  //    Group  Path Slack  TNS  Paths
  for (let i = 0; i < lines.length; i++) {
    if (!/\bPath\s+Slack\b/i.test(lines[i]) || !/\bTNS\b/i.test(lines[i])) continue;
    const rows = [];
    for (let j = i + 1; j < lines.length; j++) {
      const rowLine = lines[j];
      if (/^\s*[-=]{3,}\s*$/.test(rowLine)) continue;
      if (/^\s*$/.test(rowLine)) {
        if (rows.length > 0) break;
        continue;
      }
      if (/^\s*Total\b/i.test(rowLine)) break;
      const m = /^\s*\S+\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s+(\d+)\s*$/.exec(rowLine);
      if (m) {
        rows.push({ wns: toNumber(m[1]), tns: toNumber(m[2]), nvp: toNumber(m[3]) });
      }
    }
    if (rows.length) {
      if (out.wns === undefined) out.wns = Math.min(...rows.map((r) => r.wns));
      if (out.tns === undefined) out.tns = roundVal(rows.reduce((a, b) => a + b.tns, 0), 4);
      if (out.nvp === undefined) out.nvp = rows.reduce((a, b) => a + b.nvp, 0);
      break;
    }
  }

  return out;
}

/**
 * Extract power breakdown from Synopsys/Cadence `report_power` (key-value and
 * tabular forms). Returns values normalized to canonical units:
 *   dynamicPower -> mW, leakagePower -> uW.
 */
function extractPowerDetails(source) {
  const out = {};
  const raw = {};

  const intM = /(?:Cell\s+)?Internal\s+Power\s*[=:]\s*([\d.]+(?:e[-+]?\d+)?)\s*(mW|uW|µW|nW|W)/i.exec(source);
  const swM = /(?:Net\s+)?Switching\s+Power\s*[=:]\s*([\d.]+(?:e[-+]?\d+)?)\s*(mW|uW|µW|nW|W)/i.exec(source);
  const totM = /Total\s+Power\s*[=:]\s*([\d.]+(?:e[-+]?\d+)?)\s*(mW|uW|µW|nW|W)/i.exec(source);

  const intMw = intM ? powerToMw(toNumber(intM[1]), intM[2]) : undefined;
  const swMw = swM ? powerToMw(toNumber(swM[1]), swM[2]) : undefined;
  const totMw = totM ? powerToMw(toNumber(totM[1]), totM[2]) : undefined;

  if (intM) raw["qor.internalPower"] = intM[1].trim();
  if (swM) raw["qor.switchingPower"] = swM[1].trim();
  if (totM) raw["qor.totalPower"] = totM[1].trim();

  if (intMw !== undefined && swMw !== undefined) {
    out.dynamicPower = roundVal(intMw + swMw);
    raw["qor.dynamicPower"] = String(out.dynamicPower);
  } else if (totMw !== undefined) {
    out.totalPowerMw = totMw;
  }

  // Tabular report_power (e.g. `Category  Leakage(uW)  Internal(mW)  Switching(mW)  Total(mW)`
  // or OpenSTA `Group  Internal  Switching  Leakage  Total` / `Power (Watts)`).
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const hdr = lines[i];
    if (!/\bLeak(?:age)?\b/i.test(hdr) || !/\bInt(?:ernal)?\b/i.test(hdr) || !/\bSwitch(?:ing)?\b/i.test(hdr)) {
      continue;
    }
    const nextLine = i + 1 < lines.length ? lines[i + 1] : "";
    const nextUnitM = /\(\s*(Watts|mW|uW|µW|nW|W)\s*\)/i.exec(nextLine);
    let headerPowerUnit = null;
    for (let k = Math.max(0, i - 8); k < i; k++) {
      const puM = /^\s*Power\s+Unit\s*:\s*(Watts|mW|uW|µW|nW|W)\b/i.exec(lines[k]);
      if (puM) {
        headerPowerUnit = /^watts$/i.test(puM[1]) ? "W" : puM[1];
        break;
      }
    }
    const defaultUnit = nextUnitM
      ? (/^watts$/i.test(nextUnitM[1]) ? "W" : nextUnitM[1])
      : (headerPowerUnit || "mW");

    const cols = [...hdr.matchAll(/(Leak(?:age)?(?:\s*\(([^)]+)\))?|Int(?:ernal)?(?:\s*\(([^)]+)\))?|Switch(?:ing)?(?:\s*\(([^)]+)\))?|Total(?:\s*\(([^)]+)\))?)/gi)]
      .map((m) => {
        const t = m[1].toLowerCase();
        const unit = m[2] || m[3] || m[4] || m[5] || defaultUnit;
        if (t.startsWith("leak")) return { kind: "leakage", unit };
        if (t.startsWith("int")) return { kind: "internal", unit };
        if (t.startsWith("switch")) return { kind: "switching", unit };
        return { kind: "total", unit };
      });
    if (cols.length < 3) continue;

    let fallback = null;
    for (let j = i + 1; j < lines.length; j++) {
      const row = lines[j];
      if (/^\s*[-=]{3,}\s*$/.test(row) || /^\s*(?:Power|Percentage)\b/i.test(row)) continue;
      if (/^\s*$/.test(row)) break;
      const nums = [...row.matchAll(/([\d.]+(?:e[-+]?\d+)?)/gi)].map((m) => toNumber(m[1]));
      if (nums.length < cols.length) continue;
      const isTotal = /^\s*(?:Total|Subtotal)\b/i.test(row);
      const slice = nums.slice(0, cols.length);
      let rowInt = 0;
      let rowSw = 0;
      let hasInt = false;
      let hasSw = false;
      let rowLeak;
      let rawLeak;
      for (let c = 0; c < cols.length; c++) {
        if (cols[c].kind === "leakage") {
          rowLeak = powerToUw(slice[c], cols[c].unit);
          rawLeak = String(slice[c]);
        } else if (cols[c].kind === "internal") {
          rowInt = powerToMw(slice[c], cols[c].unit);
          hasInt = true;
        } else if (cols[c].kind === "switching") {
          rowSw = powerToMw(slice[c], cols[c].unit);
          hasSw = true;
        }
      }
      const parsedRow = {
        leakagePower: rowLeak,
        rawLeak,
        dynamicPower: (hasInt && hasSw) ? roundVal(rowInt + rowSw) : undefined,
      };
      if (isTotal) {
        if (parsedRow.leakagePower !== undefined) {
          out.leakagePower = parsedRow.leakagePower;
          raw["qor.leakagePower"] = parsedRow.rawLeak;
        }
        if (parsedRow.dynamicPower !== undefined) {
          out.dynamicPower = parsedRow.dynamicPower;
          raw["qor.dynamicPower"] = String(parsedRow.dynamicPower);
        }
        break;
      }
      if (!fallback) fallback = parsedRow;
    }
    if (out.dynamicPower === undefined && out.leakagePower === undefined && fallback) {
      if (fallback.leakagePower !== undefined) {
        out.leakagePower = fallback.leakagePower;
        raw["qor.leakagePower"] = fallback.rawLeak;
      }
      if (fallback.dynamicPower !== undefined) {
        out.dynamicPower = fallback.dynamicPower;
        raw["qor.dynamicPower"] = String(fallback.dynamicPower);
      }
    }
    break;
  }

  return { out, raw };
}

/**
 * Extract normalized metrics + raw evidence strings from any EDA text.
 * @returns {{ metrics: Object, raw: Object }}  metrics namespaced per run-model;
 *   raw holds the original captured strings (incl. commas) for display/dedup.
 */
export function extractMetrics(text) {
  const metrics = {};
  const raw = {};
  const source = String(text || "");
  if (!source.trim()) return { metrics, raw };

  for (const { key, re } of PATTERNS) {
    const [ns, name] = key.split(".");
    for (const r of re) {
      const m = r.exec(source);
      if (!m) continue;
      const val = toNumber(m[1]);
      if (val === undefined) continue;
      if (!metrics[ns]) metrics[ns] = {};
      const unit = m[2] ? m[2].toLowerCase() : null;
      if (key === "qor.dynamicPower" && unit) {
        metrics[ns][name] = powerToMw(val, unit);
      } else if (key === "qor.leakagePower" && unit) {
        metrics[ns][name] = powerToUw(val, unit);
      } else if (key === "signoff.irDropMax" && unit) {
        metrics[ns][name] = voltageToV(val, unit);
      } else {
        metrics[ns][name] = val;
      }
      raw[key] = m[1].trim();
      break;
    }
  }

  // Power decomposition fallback (Internal + Switching -> Dynamic; Total - Leakage -> Dynamic)
  const powerDetails = extractPowerDetails(source);
  Object.assign(raw, powerDetails.raw);
  if (powerDetails.out.leakagePower !== undefined && (!metrics.qor || metrics.qor.leakagePower === undefined)) {
    metrics.qor = metrics.qor || {};
    metrics.qor.leakagePower = powerDetails.out.leakagePower;
  }
  if (!metrics.qor || metrics.qor.dynamicPower === undefined) {
    if (powerDetails.out.dynamicPower !== undefined) {
      metrics.qor = metrics.qor || {};
      metrics.qor.dynamicPower = powerDetails.out.dynamicPower;
    } else if (powerDetails.out.totalPowerMw !== undefined) {
      metrics.qor = metrics.qor || {};
      const leakMw = metrics.qor.leakagePower !== undefined ? metrics.qor.leakagePower / 1000 : 0;
      metrics.qor.dynamicPower = roundVal(Math.max(0, powerDetails.out.totalPowerMw - leakMw));
      raw["qor.dynamicPower"] = String(metrics.qor.dynamicPower);
    }
  }

  // Synopsys report_qor blocks + tabular report_qor fallback
  const qorBlocks = extractReportQorBlocks(source);
  const tabQor = extractTabularQor(source);
  const mergedQor = { ...tabQor, ...qorBlocks };
  if (mergedQor.wns !== undefined && (!metrics.qor || metrics.qor.wns === undefined)) {
    metrics.qor = metrics.qor || {};
    metrics.qor.wns = mergedQor.wns;
    raw["qor.wns"] = String(mergedQor.wns);
  }
  if (mergedQor.tns !== undefined && (!metrics.qor || metrics.qor.tns === undefined)) {
    metrics.qor = metrics.qor || {};
    metrics.qor.tns = mergedQor.tns;
    raw["qor.tns"] = String(mergedQor.tns);
  }
  if (mergedQor.nvp !== undefined && (!metrics.qor || metrics.qor.nvp === undefined)) {
    metrics.qor = metrics.qor || {};
    metrics.qor.nvp = mergedQor.nvp;
    raw["qor.nvp"] = String(mergedQor.nvp);
  }
  if (mergedQor.holdWns !== undefined && (!metrics.timing || metrics.timing.holdWns === undefined)) {
    metrics.timing = metrics.timing || {};
    metrics.timing.holdWns = mergedQor.holdWns;
    raw["timing.holdWns"] = String(mergedQor.holdWns);
  }
  if (mergedQor.holdTns !== undefined && (!metrics.timing || metrics.timing.holdTns === undefined)) {
    metrics.timing = metrics.timing || {};
    metrics.timing.holdTns = mergedQor.holdTns;
    raw["timing.holdTns"] = String(mergedQor.holdTns);
  }
  if (mergedQor.holdNvp !== undefined && (!metrics.timing || metrics.timing.holdNvp === undefined)) {
    metrics.timing = metrics.timing || {};
    metrics.timing.holdNvp = mergedQor.holdNvp;
    raw["timing.holdNvp"] = String(mergedQor.holdNvp);
  }

  // EM violations (Total / EM Violations, or Signal EM + Power EM)
  const totalEm = /(?:^|[\r\n])\s*(?:Total\s+)?EM\s+Violations?\s*[=:]\s*(\d+)/i.exec(source);
  if (totalEm) {
    metrics.signoff = metrics.signoff || {};
    metrics.signoff.emViolations = toNumber(totalEm[1]);
    raw["signoff.emViolations"] = totalEm[1];
  } else {
    const sigEm = /Signal\s+EM\s+Violations?\s*[=:]\s*(\d+)/i.exec(source);
    const pwrEm = /Power\s+EM\s+Violations?\s*[=:]\s*(\d+)/i.exec(source);
    if (sigEm || pwrEm) {
      metrics.signoff = metrics.signoff || {};
      const sum = (sigEm ? toNumber(sigEm[1]) : 0) + (pwrEm ? toNumber(pwrEm[1]) : 0);
      metrics.signoff.emViolations = sum;
      raw["signoff.emViolations"] = String(sum);
    }
  }

  // Calibre / Pegasus / Magic / OpenLane / Innovus DRC totals (when present)
  const drcTotal =
    /TOTAL\s+DRC\s+Results\s+Generated\s*[=:]\s*(\d+)/i.exec(source) ||
    /Total\s+DRC\s+(?:Results|Violations)\s*[=:]\s*(\d+)/i.exec(source) ||
    /Total\s+Magic\s+DRC\s+violations\s+is\s+(\d+)/i.exec(source) ||
    /\[INFO\]:\s*COUNT:\s*(\d+)/i.exec(source);
  if (drcTotal) {
    const n = toNumber(drcTotal[1]);
    metrics.signoff = metrics.signoff || {};
    metrics.signoff.drcViolations = n;
    metrics.physical = metrics.physical || {};
    if (metrics.physical.drcViolations === undefined) metrics.physical.drcViolations = n;
    raw["signoff.drcViolations"] = drcTotal[1];
  } else if (/^\s*No\s+DRC\s+violations\s+were\s+found\b/im.test(source)) {
    metrics.signoff = metrics.signoff || {};
    metrics.signoff.drcViolations = 0;
    metrics.physical = metrics.physical || {};
    if (metrics.physical.drcViolations === undefined) metrics.physical.drcViolations = 0;
    raw["signoff.drcViolations"] = "0";
  }

  // OpenLane manufacturability Antenna Summary (`Net violations: 3`),
  // Innovus `verifyProcessAntenna` (`No Violations Found`), &
  // OpenROAD `*-antenna_violators.rpt` (`Partial/Required: ...` lines).
  if (!metrics.physical || metrics.physical.antennaViolations === undefined) {
    const netAntM = /^\s*Net\s+violations\s*:\s*(\d+)/im.exec(source);
    const pinAntM = /^\s*Pin\s+violations\s*:\s*(\d+)/im.exec(source);
    if (netAntM) {
      metrics.physical = metrics.physical || {};
      metrics.physical.antennaViolations = toNumber(netAntM[1]);
      raw["physical.antennaViolations"] = netAntM[1];
    } else if (pinAntM) {
      metrics.physical = metrics.physical || {};
      metrics.physical.antennaViolations = toNumber(pinAntM[1]);
      raw["physical.antennaViolations"] = pinAntM[1];
    } else if (/verifyProcessAntenna/i.test(source) && /^\s*No\s+Violations\s+Found\b/im.test(source)) {
      metrics.physical = metrics.physical || {};
      metrics.physical.antennaViolations = 0;
      raw["physical.antennaViolations"] = "0";
    } else {
      const antLines = source.match(/^\s*Partial\/Required:\s*[\d.]+/gim);
      if (antLines && antLines.length > 0) {
        metrics.physical = metrics.physical || {};
        metrics.physical.antennaViolations = antLines.length;
        raw["physical.antennaViolations"] = String(antLines.length);
      }
    }
  }

  // LVS comparison result (boolean, never fabricated)
  const lvsCleanM =
    /LVS\s+Comparison\s+Result\s*[=:]\s*(CORRECT|INCORRECT)/i.exec(source) ||
    /Comparison\s+Result\s*[=:]\s*(CORRECT|INCORRECT)/i.exec(source) ||
    /LVS\s+Status\s*[=:]\s*(PASS|CLEAN|FAIL|FAILED|CORRECT|INCORRECT)/i.exec(source) ||
    /LVS\s+Comparison\s*[=:]\s*(Matched|Mismatched)/i.exec(source) ||
    /#\s+(CORRECT|INCORRECT)\s+#/.exec(source);
  if (lvsCleanM) {
    const token = lvsCleanM[1].toUpperCase();
    metrics.signoff = metrics.signoff || {};
    metrics.signoff.lvsClean = token === "CORRECT" || token === "PASS" || token === "CLEAN" || token === "MATCHED";
    raw["signoff.lvsClean"] = lvsCleanM[1];
  } else {
    const netgenErrM = /^\s*Total\s+errors\s*=\s*(\d+)/im.exec(source);
    if (netgenErrM) {
      const n = toNumber(netgenErrM[1]);
      metrics.signoff = metrics.signoff || {};
      metrics.signoff.lvsClean = n === 0;
      raw["signoff.lvsClean"] = netgenErrM[1];
    } else if (/Design\s+is\s+LVS\s+clean\./i.test(source) || /LVS\s+reports\s+no\s+net,\s*device,\s*pin,\s*or\s*property\s+mismatches/i.test(source)) {
      metrics.signoff = metrics.signoff || {};
      metrics.signoff.lvsClean = true;
      raw["signoff.lvsClean"] = "CLEAN";
    }
  }

  // OpenSTA report_worst_slack -max (Setup) / -min (Hold)
  const worstSetupM = /report_worst_slack\s+-max\b[^\r\n]*[\r\n]+(?:[=\-\s]+[\r\n]+)*worst\s+slack\s+([-\d.]+)/i.exec(source);
  if (worstSetupM) {
    const val = toNumber(worstSetupM[1]);
    if (val !== undefined) {
      metrics.physical = metrics.physical || {};
      if (metrics.physical.worstSetupSlack === undefined) {
        metrics.physical.worstSetupSlack = val;
        raw["physical.worstSetupSlack"] = worstSetupM[1];
      }
      metrics.qor = metrics.qor || {};
      if (metrics.qor.wns === undefined || metrics.qor.wns === 0) {
        metrics.qor.wns = val;
        raw["qor.wns"] = worstSetupM[1];
      }
    }
  }
  const worstHoldM = /report_worst_slack\s+-min\b[^\r\n]*[\r\n]+(?:[=\-\s]+[\r\n]+)*worst\s+slack\s+([-\d.]+)/i.exec(source);
  if (worstHoldM) {
    const val = toNumber(worstHoldM[1]);
    if (val !== undefined) {
      metrics.physical = metrics.physical || {};
      if (metrics.physical.worstHoldSlack === undefined) {
        metrics.physical.worstHoldSlack = val;
        raw["physical.worstHoldSlack"] = worstHoldM[1];
      }
      metrics.timing = metrics.timing || {};
      if (metrics.timing.holdWns === undefined || metrics.timing.holdWns === 0) {
        metrics.timing.holdWns = val;
        raw["timing.holdWns"] = worstHoldM[1];
      }
    }
  }

  // OpenSTA report_clock_skew (`Latency  CRPR  Skew`)
  if (/^\s*report_clock_skew\b/im.test(source) && (!metrics.physical || metrics.physical.clockSkew === undefined)) {
    const skews = [];
    const lines = source.split(/\r?\n/);
    let inSkewTable = false;
    for (const line of lines) {
      if (/^\s*Latency\s+CRPR\s+Skew\b/i.test(line)) {
        inSkewTable = true;
        continue;
      }
      if (!inSkewTable) continue;
      if (/^\s*=+\s*$/.test(line)) break;
      const m = /^\s*[-+]?\d+(?:\.\d+)?\s+[-+]?\d+(?:\.\d+)?\s+([-+]?\d+(?:\.\d+)?)\s*$/.exec(line);
      if (m) {
        const v = toNumber(m[1]);
        if (v !== undefined) skews.push(Math.abs(v));
      }
    }
    if (skews.length) {
      const maxSkew = Math.max(...skews);
      metrics.physical = metrics.physical || {};
      metrics.physical.clockSkew = maxSkew;
      raw["physical.clockSkew"] = String(maxSkew);
    }
  }

  // OpenROAD PDNSim IR-Drop CSV (`Instance name, X location, Y location, Voltage`)
  if (/^\s*Instance\s+name\s*,\s*X\s+location\s*,\s*Y\s+location\s*,\s*Voltage\b/im.test(source)) {
    const ir = extractPdnsimIrDrop(source);
    if (ir) {
      metrics.signoff = metrics.signoff || {};
      if (metrics.signoff.irDropMax === undefined) {
        metrics.signoff.irDropMax = ir.irDropMax;
        raw["signoff.irDropMax"] = String(ir.irDropMax);
      }
    }
  }

  // OpenLane metrics.csv
  if (isOpenLaneMetricsCsv(source)) {
    const csv = extractOpenLaneMetricsCsv(source);
    for (const [ns, vals] of Object.entries(csv.metrics)) {
      metrics[ns] = metrics[ns] || {};
      for (const [k, v] of Object.entries(vals)) {
        if (metrics[ns][k] === undefined) {
          metrics[ns][k] = v;
          if (csv.raw[`${ns}.${k}`] !== undefined) raw[`${ns}.${k}`] = csv.raw[`${ns}.${k}`];
        }
      }
    }
  }

  // Tool-agnostic run metadata kept as raw evidence.
  const elapsed = /\bElapsed time\s*[=:]\s*([\d:]+)/i.exec(source);
  if (elapsed) raw.elapsed = elapsed[1];
  const date = /(\w{3}\s+\d{1,2}\s+\d{4})/.exec(source);
  if (date) raw.date = date[1];

  return { metrics, raw };
}

const STANDARD_RAILS = [0.8, 0.9, 1.0, 1.1, 1.2, 1.5, 1.8, 2.5, 3.3, 5.0];

function inferNominalVoltage(maxV) {
  let best = null;
  let bestDist = Infinity;
  for (const rail of STANDARD_RAILS) {
    const d = Math.abs(maxV - rail);
    if (d < bestDist) {
      bestDist = d;
      best = rail;
    }
  }
  if (best !== null && bestDist <= 0.15) return best;
  return Math.max(maxV, roundVal(Math.round(maxV * 10) / 10, 4));
}

function extractPdnsimIrDrop(source) {
  const lines = String(source || "").split(/\r?\n/);
  const hdrIdx = lines.findIndex((l) => /^\s*Instance\s+name\s*,\s*X\s+location\s*,\s*Y\s+location\s*,\s*Voltage\b/i.test(l));
  if (hdrIdx < 0) return null;
  const voltages = [];
  for (let i = hdrIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(",");
    if (parts.length < 4) continue;
    const v = toNumber(parts[parts.length - 1]);
    if (v !== undefined && v > 0) voltages.push(v);
  }
  if (!voltages.length) return null;
  const minVoltage = Math.min(...voltages);
  const maxVoltage = Math.max(...voltages);
  const nominalV = inferNominalVoltage(maxVoltage);
  const irDropMax = roundVal(Math.max(0, nominalV - minVoltage), 6);
  return { nominalV, minVoltage, maxVoltage, irDropMax };
}

export function isOpenLaneMetricsCsv(text) {
  const s = String(text || "").trimStart();
  return /^design\s*,\s*design_name\s*,/i.test(s);
}

export function extractOpenLaneMetricsCsv(text) {
  const lines = String(text || "").trim().split(/\r?\n/).filter((l) => l.trim() !== "");
  const metrics = {};
  const raw = {};
  if (lines.length < 2) return { metrics, raw };

  const headers = lines[0].split(",").map((h) => h.trim());
  const values = lines[1].split(",").map((v) => v.trim());
  const col = new Map();
  for (let i = 0; i < headers.length; i++) {
    if (headers[i]) col.set(headers[i], values[i]);
  }

  const readNum = (name, { allowNeg = false } = {}) => {
    const s = col.get(name);
    if (s === undefined || s === "") return undefined;
    const n = toNumber(s);
    if (n === undefined || n === -1) return undefined;
    if (!allowNeg && n < 0) return undefined;
    return { val: n, raw: s };
  };

  const setMetric = (ns, key, val, rawStr) => {
    metrics[ns] = metrics[ns] || {};
    metrics[ns][key] = val;
    raw[`${ns}.${key}`] = rawStr;
  };

  const coreArea = readNum("CoreArea_um^2");
  const dieAreaMm = readNum("DIEAREA_mm^2");
  if (coreArea) {
    setMetric("qor", "area", coreArea.val, coreArea.raw);
  } else if (dieAreaMm) {
    const areaUm2 = roundVal(dieAreaMm.val * 1e6, 4);
    setMetric("qor", "area", areaUm2, String(areaUm2));
  }

  const cells = readNum("synth_cell_count");
  if (cells) setMetric("qor", "cells", cells.val, cells.raw);

  const wl = readNum("wire_length");
  if (wl) setMetric("physical", "wireLength", wl.val, wl.raw);

  const util = readNum("Final_Util") || readNum("OpenDP_Util");
  if (util) setMetric("physical", "utilizationPct", util.val, util.raw);

  const drc = readNum("Magic_violations");
  if (drc) setMetric("physical", "drcViolations", drc.val, drc.raw);

  // Antenna: explicit total first, then net/pin breakdown (never sum two
  // different scopes into a fabricated number).
  const ant = readNum("antenna_violations") || readNum("net_antenna_violations") || readNum("pin_antenna_violations");
  if (ant) setMetric("physical", "antennaViolations", ant.val, ant.raw);

  // Routing violations by family (OpenROAD/TritonRoute).
  const routeFamilies = [
    ["tritonRoute_violations", "tritonRouteViolations"],
    ["Short_violations", "shortViolations"],
    ["MetSpc_violations", "metSpcViolations"],
    ["OffGrid_violations", "offGridViolations"],
    ["MinHole_violations", "minHoleViolations"],
    ["Other_violations", "otherViolations"],
  ];
  for (const [column, key] of routeFamilies) {
    const v = readNum(column);
    if (v) setMetric("physical", key, v.val, v.raw);
  }

  const klayout = readNum("klayout_violations");
  if (klayout) {
    setMetric("physical", "klayoutViolations", klayout.val, klayout.raw);
    setMetric("signoff", "drcViolations", klayout.val, klayout.raw);
  }

  const cvc = readNum("cvc_total_errors");
  if (cvc) setMetric("signoff", "cvcViolations", cvc.val, cvc.raw);

  const lvs = readNum("lvs_total_errors");
  if (lvs) {
    setMetric("signoff", "lvsClean", lvs.val === 0, lvs.raw);
    setMetric("signoff", "lvsErrors", lvs.val, lvs.raw);
  }

  // IR drop: some OpenLane/PDN metric dumps expose it directly (mV when the
  // column says so, V otherwise).
  const irMv = readNum("ir_drop_mv") || readNum("irdrop_mv");
  const irV = readNum("ir_drop") || readNum("irdrop") || readNum("power_grid_voltage_drop");
  if (irMv) setMetric("signoff", "irDropMax", roundVal(irMv.val / 1000, 9), irMv.raw);
  else if (irV) setMetric("signoff", "irDropMax", irV.val, irV.raw);

  const wns = readNum("spef_wns", { allowNeg: true }) || readNum("wns", { allowNeg: true });
  if (wns) setMetric("qor", "wns", wns.val, wns.raw);

  const tns = readNum("spef_tns", { allowNeg: true }) || readNum("tns", { allowNeg: true });
  if (tns) setMetric("qor", "tns", tns.val, tns.raw);

  // Power per corner. The *_uW columns actually carry Watts in real OpenLane
  // metrics.csv output, so convert W -> mW for dynamic power and W -> uW for
  // leakage (the canonical units in this adapter).
  const powerOf = (name, scale) => {
    const p = readNum(name);
    return p ? { val: roundVal(p.val * scale, 9), raw: p.raw } : undefined;
  };
  const corners = ["slowest", "typical", "fastest"];
  for (const corner of corners) {
    const label = corner[0].toUpperCase() + corner.slice(1);
    const internal = powerOf(`power_${corner}_internal_uW`, 1000);
    const switching = powerOf(`power_${corner}_switching_uW`, 1000);
    const leakage = powerOf(`power_${corner}_leakage_uW`, 1e6);
    if (internal) setMetric("qor", `power${label}InternalMw`, internal.val, internal.raw);
    if (switching) setMetric("qor", `power${label}SwitchingMw`, switching.val, switching.raw);
    if (leakage) setMetric("qor", `power${label}LeakageUw`, leakage.val, leakage.raw);
    if (internal || switching) {
      const dynamic = roundVal((internal ? internal.val : 0) + (switching ? switching.val : 0), 9);
      setMetric("qor", `power${label}DynamicMw`, dynamic, String(dynamic));
    }
  }
  const typicalDynamic = metrics.qor && metrics.qor.powerTypicalDynamicMw;
  const typicalLeakage = metrics.qor && metrics.qor.powerTypicalLeakageUw;
  if (typicalDynamic !== undefined) setMetric("qor", "dynamicPower", typicalDynamic, String(typicalDynamic));
  if (typicalLeakage !== undefined) setMetric("qor", "leakagePower", typicalLeakage, String(typicalLeakage));

  const runtime = col.get("total_runtime");
  const durationSec = parseOpenLaneDuration(runtime);
  if (durationSec !== undefined) {
    setMetric("qor", "totalRuntimeSec", durationSec, runtime);
    raw.total_runtime = runtime;
  }

  return { metrics, raw, durationSec };
}

/**
 * OpenLane durations look like "0h22m55s0ms". Returns seconds, or undefined
 * when the string carries no time component (never zero-fills).
 */
export function parseOpenLaneDuration(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return undefined;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/.exec(s);
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return undefined;
  const seconds = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) + Number(m[4] || 0) / 1000;
  return roundVal(seconds, 3);
}

export function detectMetricsCsv(content, filename = "") {
  const text = String(content || "");
  if (isOpenLaneMetricsCsv(text)) {
    return { matched: true, confidence: 0.95, tool: "openlane" };
  }
  if (/\.csv$/i.test(String(filename || "")) && text.trim()) {
    return { matched: true, confidence: 0.5, tool: null };
  }
  return { matched: false, confidence: 0, tool: null };
}

export function parseMetricsCsvContent(content, opts = {}) {
  const text = String(content || "");
  const det = detectMetricsCsv(text, (opts && opts.artifactName) || "");
  const tool = (opts && opts.toolHint) || det.tool || "openlane";
  const parsed = isOpenLaneMetricsCsv(text)
    ? extractOpenLaneMetricsCsv(text)
    : { metrics: {}, raw: {} };
  return {
    tool,
    toolVersion: null,
    scenario: null,
    metrics: parsed.metrics,
    raw: parsed.raw,
    ...(parsed.durationSec !== undefined ? { durationSec: parsed.durationSec } : {}),
    issues: [],
    warnings: [],
  };
}
