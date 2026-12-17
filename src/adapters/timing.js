// Timing report adapter (docs/adapters.md §6, docs/run-model.md §8).
//
// Parses PrimeTime / Tempus / OpenSTA / DC `.rpt` files into normalized
// TimingPath + ClockDomain + MCMM scenario structures:
//   - tool attribution via detectLog (Tempus, OpenSTA, DC, PrimeTime, ...)
//   - path split handles `Path 1`, `Path 1: VIOLATED`, `Path 1: MET`
//   - header stats `WNS (VIOLATED) -0.321` extract correctly
//   - `Path Type: max` -> `setup`, `min` -> `hold`
//   - delay split distinguishes hierarchical `(net)` / `net ...` from cell pins
//   - transition/capacitance/fanout extracted when present in point tables
//   - multi-scenario (MCMM) sections preserve `scenarioMetrics` and tag `path.scenario`
//   - WNS/TNS/NVP and scenarios are never fabricated when absent.

import {
  timingPathStableKey,
  toNumber,
  normalizeScenario,
  scenarioKey,
  parseScenarioName,
} from "./contract.js";
import { detectLog } from "./log.js";
import { extractMetrics } from "./metrics.js";

function splitPathsWithScenarios(text) {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  const sectionLines = new Map();
  let cur = null;
  let currentScenario = null;

  const pushSectionLine = (scName, line) => {
    const key = scName || "__default__";
    if (!sectionLines.has(key)) sectionLines.set(key, []);
    sectionLines.get(key).push(line);
  };

  for (const line of lines) {
    const scName = parseScenarioName(line);
    if (scName) {
      const insideOpenPathBeforeSlack = cur && cur.hasStartpoint && !cur.hasSlack;
      if (insideOpenPathBeforeSlack) {
        cur.scenarioName = scName;
        cur.lines.push(line);
        pushSectionLine(scName, line);
      } else {
        if (cur) {
          chunks.push(cur);
          cur = null;
        }
        currentScenario = scName;
      }
      continue;
    }

    if (/^\s*Path\s+\d+\s*(:.*)?$/i.test(line) || (/^\s*(?:Startpoint|Beginpoint):\s*\S+/i.test(line) && (!cur || cur.hasStartpoint || cur.hasSlack))) {
      if (cur) chunks.push(cur);
      const isStart = /^\s*(?:Startpoint|Beginpoint):\s*\S+/i.test(line);
      cur = {
        lines: [line],
        scenarioName: currentScenario,
        hasStartpoint: isStart,
        hasSlack: false,
      };
      pushSectionLine(currentScenario, line);
      continue;
    }

    if (cur) {
      cur.lines.push(line);
      if (/^\s*(?:Startpoint|Beginpoint):\s*\S+/i.test(line)) cur.hasStartpoint = true;
      if (/\bslack\b\s*(?:\(\s*(?:VIOLATED|MET)\s*\)|Time\b|:=|[=:])/i.test(line)) cur.hasSlack = true;
      pushSectionLine(cur.scenarioName || currentScenario, line);
    } else {
      pushSectionLine(currentScenario, line);
    }
  }
  if (cur) chunks.push(cur);
  return { chunks, sectionLines };
}

function normalizePathType(raw) {
  const s = String(raw || "").toLowerCase();
  if (s === "max") return "setup";
  if (s === "min") return "hold";
  if (s === "setup" || s === "hold") return s;
  return s || "setup";
}

const TRAILING_EDGE_RE = /(?:\s+(?:r|f|R|F|rise|fall|\*|\&|\+))+\s*$/;
const TRAILING_NUM_RE = /(?:^|\s)([-+]?(?:\d+\.\d+|\d+)(?:e[-+]?\d+)?)\s*$/i;

function parseTrailingNumbers(line, maxCols) {
  let rest = line.replace(TRAILING_EDGE_RE, "").trimEnd();
  const tokens = [];
  for (let k = 0; k < maxCols; k++) {
    const m = TRAILING_NUM_RE.exec(rest);
    if (!m) break;
    tokens.unshift(m[1]);
    rest = rest.slice(0, m.index).trimEnd();
  }
  return { desc: rest.trim(), tokens };
}

/**
 * Best-effort logic-vs-net delay split and transition/capacitance/fanout
 * extraction from a per-point timing table (`Point ... Incr ... Path`).
 * Hierarchical net names containing `/` are counted as net when marked `(net)`
 * or `net ...`, never miscounted as cell logic.
 * Returns `{}` when no point table is present - never fabricates missing fields.
 */
function extractDelaySplit(chunkLines) {
  let logic = 0;
  let net = 0;
  let rows = 0;
  let tableMode = null; // "pt" | "sta" | "genus" | "innovus_box"
  let hasFanout = false;
  let hasCap = false;
  let hasTrans = false;
  let genusTimeUnit = "ns";
  let staCols = [];
  let staDescStart = 0;
  let maxFanout;
  let maxCapacitance;
  let maxTransition;

  const classifyDesc = (desc) => {
    const isExplicitNet = /\(net\)/i.test(desc) || /^net(?:\s|\()/i.test(desc);
    const isClockLine = /^clock\b/i.test(desc);
    const firstToken = desc.split(/\s+/)[0] || "";
    const isCellPin = !isExplicitNet && !isClockLine && firstToken.includes("/");
    return { isExplicitNet, isCellPin };
  };

  for (let idx = 0; idx < chunkLines.length; idx++) {
    const line = chunkLines[idx];
    if (/^\s*#?\s*Timing\s+Point\b.*\bDelay\b.*\bArrival\b/i.test(line)) {
      tableMode = "genus";
      const nextHdr = chunkLines[idx + 1] || "";
      if (/\(ps\)/i.test(line) || /\(ps\)/i.test(nextHdr)) genusTimeUnit = "ps";
      continue;
    }
    if (/^\s*\|\s*Instance\s*\|\s*Arc\s*\|\s*Cell\s*\|\s*Delay\b/i.test(line)) {
      tableMode = "innovus_box";
      continue;
    }
    if (/^\s*Point\b.*\bIncr\b.*\bPath\b/i.test(line)) {
      tableMode = "pt";
      hasFanout = /\bFanout\b/i.test(line);
      hasCap = /\bCap(?:acitance)?\b/i.test(line);
      hasTrans = /\b(?:Trans(?:ition)?|DTrans|Slew)\b/i.test(line);
      continue;
    }
    if (/^\s*(?:Fanout\s+)?(?:Cap(?:acitance)?\s+)?(?:Slew\s+)?Delay\s+Time\s+Description\b/i.test(line)) {
      tableMode = "sta";
      staDescStart = line.search(/\bDescription\b/i);
      staCols = [];
      for (const m of line.slice(0, staDescStart).matchAll(/\b(Fanout|Cap(?:acitance)?|Slew|Delay|Time)\b/gi)) {
        const t = m[1].toLowerCase();
        const kind = t === "fanout" ? "fanout"
          : t.startsWith("cap") ? "cap"
          : t === "slew" ? "slew"
          : t === "delay" ? "delay"
          : "time";
        staCols.push({ kind, endIdx: m.index + m[0].length });
      }
      continue;
    }
    if (!tableMode) continue;
    if (/^\s*#[-+=\s]+$/.test(line) || /^\s*#\s*\(/.test(line) || /^\s*\+[-+]+\+\s*$/.test(line)) continue;
    if (/^\s*-+\s*$/.test(line) || /^\s*$/.test(line)) continue;
    if (/^\s*(?:[-+]?\d+(?:\.\d+)?\s+)*(?:data\s+arrival\s+time|data\s+required\s+time|slack\s*\()/i.test(line)) break;

    if (tableMode === "innovus_box") {
      if (!line.includes("|")) {
        if (rows > 0) break;
        continue;
      }
      const cells = line.split("|").map((c) => c.trim());
      // cells: ["", Instance, Arc, Cell, Delay, Arrival, Required, ""]
      if (cells.length < 6 || /^\s*(?:Arrival|Time)\s*$/i.test(cells[5])) continue;
      const delayVal = toNumber(cells[4]);
      if (delayVal === undefined) continue;
      rows++;
      if (cells[3]) logic += delayVal;
      else net += delayVal;
      continue;
    }

    if (tableMode === "genus") {
      const stripped = line.replace(/\(\s*[-\d.]+\s*,\s*[-\d.]+\s*\)\s*$/, "").trimEnd();
      const m = /^\s*(\S+)\s+\S+\s+\S+\s+[RF]\s+\S+\s+(\d+|-)\s+([-\d.]+|-)\s+([-\d.]+|-)\s+([-\d.]+)\s+([-\d.]+)\s*$/.exec(stripped);
      if (!m) continue;
      const fo = m[2] !== "-" ? toNumber(m[2]) : undefined;
      const ld = m[3] !== "-" ? toNumber(m[3]) : undefined;
      const tr = m[4] !== "-" ? toNumber(m[4]) : undefined;
      const delRaw = toNumber(m[5]);
      if (delRaw === undefined) continue;
      const delNs = genusTimeUnit === "ps" ? delRaw / 1000 : delRaw;
      const trNs = tr !== undefined ? (genusTimeUnit === "ps" ? tr / 1000 : tr) : undefined;
      rows++;
      if (m[1].includes("/")) logic += delNs;
      else net += delNs;
      if (fo !== undefined) maxFanout = maxFanout === undefined ? fo : Math.max(maxFanout, fo);
      if (ld !== undefined) maxCapacitance = maxCapacitance === undefined ? ld : Math.max(maxCapacitance, ld);
      if (trNs !== undefined) maxTransition = maxTransition === undefined ? trNs : Math.max(maxTransition, trNs);
      continue;
    }

    if (tableMode === "sta") {
      const desc = line.slice(staDescStart).trim();
      if (!desc) continue;
      if (/^(?:data\s+arrival\s+time|data\s+required\s+time|slack\s*\()/i.test(desc)) break;

      const prefix = line.slice(0, staDescStart);
      const colVals = {};
      for (const nm of prefix.matchAll(/[-+]?(?:\d+\.\d+|\d+)(?:e[-+]?\d+)?/gi)) {
        const val = toNumber(nm[0]);
        if (val === undefined) continue;
        const endIdx = nm.index + nm[0].length;
        let bestCol = null;
        let bestDist = Infinity;
        for (const col of staCols) {
          if (colVals[col.kind] !== undefined) continue;
          const dist = Math.abs(col.endIdx - endIdx);
          if (dist < bestDist) {
            bestDist = dist;
            bestCol = col;
          }
        }
        if (bestCol) colVals[bestCol.kind] = val;
      }

      if (colVals.fanout !== undefined) {
        maxFanout = maxFanout === undefined ? colVals.fanout : Math.max(maxFanout, colVals.fanout);
      }
      if (colVals.cap !== undefined) {
        maxCapacitance = maxCapacitance === undefined ? colVals.cap : Math.max(maxCapacitance, colVals.cap);
      }
      if (colVals.slew !== undefined) {
        maxTransition = maxTransition === undefined ? colVals.slew : Math.max(maxTransition, colVals.slew);
      }
      if (colVals.delay !== undefined) {
        const { isCellPin } = classifyDesc(desc);
        rows++;
        if (isCellPin) logic += colVals.delay;
        else net += colVals.delay;
      }
      continue;
    }

    const maxCols = 2 + (hasFanout ? 1 : 0) + (hasCap ? 1 : 0) + (hasTrans ? 1 : 0);
    const { desc, tokens } = parseTrailingNumbers(line, maxCols);
    if (!desc || tokens.length < 2) continue;

    const nums = tokens.map(toNumber);
    if (nums.some((n) => n === undefined)) continue;

    const incr = nums[nums.length - 2];
    const extraTokens = tokens.slice(0, -2);
    const extraNums = nums.slice(0, -2);

    const { isExplicitNet, isCellPin } = classifyDesc(desc);

    rows++;
    if (isCellPin) logic += incr;
    else net += incr;

    if (extraNums.length > 0) {
      let rowFanout;
      let rowCap;
      let rowTrans;

      if (extraNums.length >= 3 && hasFanout && hasCap && hasTrans) {
        rowFanout = extraNums[0];
        rowCap = extraNums[1];
        rowTrans = extraNums[2];
      } else if (extraNums.length === 2) {
        if (isExplicitNet && hasFanout && hasCap) {
          rowFanout = extraNums[0];
          rowCap = extraNums[1];
        } else if (hasCap && hasTrans && !isExplicitNet) {
          rowCap = extraNums[0];
          rowTrans = extraNums[1];
        } else if (hasFanout && hasTrans && !hasCap) {
          rowFanout = extraNums[0];
          rowTrans = extraNums[1];
        } else if (hasFanout && hasCap) {
          rowFanout = extraNums[0];
          rowCap = extraNums[1];
        } else if (hasCap && hasTrans) {
          rowCap = extraNums[0];
          rowTrans = extraNums[1];
        }
      } else if (extraNums.length === 1) {
        if (isExplicitNet) {
          if (hasFanout && !hasCap) rowFanout = extraNums[0];
          else if (hasCap && !hasFanout) rowCap = extraNums[0];
          else if (hasFanout && hasCap) {
            if (!extraTokens[0].includes(".")) rowFanout = extraNums[0];
            else rowCap = extraNums[0];
          } else if (hasTrans) rowTrans = extraNums[0];
        } else {
          if (hasTrans) rowTrans = extraNums[0];
          else if (hasCap) rowCap = extraNums[0];
          else if (hasFanout && !extraTokens[0].includes(".")) rowFanout = extraNums[0];
        }
      }

      if (rowFanout !== undefined) {
        maxFanout = maxFanout === undefined ? rowFanout : Math.max(maxFanout, rowFanout);
      }
      if (rowCap !== undefined) {
        maxCapacitance = maxCapacitance === undefined ? rowCap : Math.max(maxCapacitance, rowCap);
      }
      if (rowTrans !== undefined) {
        maxTransition = maxTransition === undefined ? rowTrans : Math.max(maxTransition, rowTrans);
      }
    }
  }

  if (rows === 0) return {};
  const out = {
    logicDelay: Math.round(logic * 1000) / 1000,
    netDelay: Math.round(net * 1000) / 1000,
  };
  if (maxTransition !== undefined) out.maxTransition = Math.round(maxTransition * 1e6) / 1e6;
  if (maxCapacitance !== undefined) out.maxCapacitance = Math.round(maxCapacitance * 1e6) / 1e6;
  if (maxFanout !== undefined) out.maxFanout = maxFanout;
  return out;
}

function parseChunk(chunkLines, index, scenarioName = null) {
  const txt = chunkLines.join("\n");
  const sp = /^\s*(?:Startpoint|Beginpoint):\s*(?:\([RF]\)\s*)?(\S+)/im.exec(txt);
  const ep = /^\s*Endpoint:\s*(?:\([RF]\)\s*)?(\S+)/im.exec(txt);
  if (!sp || !ep) return null;

  const clkM = /clocked\s+by\s+(\S+)/i.exec(txt)
    || /^\s*Clock:\s*(?:\([RF]\)\s*)?(\S+)/im.exec(txt)
    || /^\s*Path\s+Groups:\s*\{?([^}\s,]+)\}?/im.exec(txt)
    || /(?:checked|triggered)\s+with[\s\S]{0,60}?\n\s*['"]([A-Za-z0-9_.$]+)['"]/im.exec(txt);
  const rawClk = clkM ? clkM[1].replace(/[)\]}'"]+$/, "") : null;
  const pgM = /^\s*(?:Path\s+Group|Group):\s*(\S+)/im.exec(txt)
    || /^\s*Path\s+Groups:\s*\{?([^}\s,]+)\}?/im.exec(txt);
  const ptM = /^\s*Path\s+Type:\s*(\S+)/im.exec(txt)
    || /^\s*Path\s+\d+:[^\r\n]*?\b(Setup|Hold)\s+Check\b/im.exec(txt)
    || /^\s*Path\s+\d+:\s*(?:MET|VIOLATED)\s+(Early|Late)\b/im.exec(txt);
  const rawPt = ptM ? ptM[1].toLowerCase() : null;
  const normalizedPt = rawPt === "early" ? "min" : rawPt === "late" ? "max" : rawPt;

  const explicitPs = /Path\s+\d+:\s*(?:VIOLATED|MET)\s*\(\s*[-+]?\d+(?:\.\d+)?\s*ps\s*\)/i.test(txt)
    || /Delay\s+Arrival[\s\S]{0,80}\(ps\)/i.test(txt);

  let slack = null;
  let violated = null;
  // PT/Tempus formats: `slack (VIOLATED) -0.321`, `-0.150  -0.150  slack (VIOLATED)`,
  // OpenSTA single-number `7.79   slack (MET)`, Genus `Path 1: VIOLATED (-37 ps)` / `Slack:= -37`,
  // and Innovus `= Slack Time  0.028`.
  const genusHdr = /^\s*Path\s+\d+:\s*(VIOLATED|MET)\s*\(\s*([-+]?\d+(?:\.\d+)?)\s*(ps|ns|us)?\s*\)/im.exec(txt);
  const sm = /slack\s*\(\s*(VIOLATED|MET)\s*\)\s*([-+]?\d+(?:\.\d+)?)/i.exec(txt)
          || /(?:^|[\r\n])[ \t]*(?:[-+]?\d+(?:\.\d+)?[ \t]+)?([-+]?\d+(?:\.\d+)?)[ \t]+slack\s*\(\s*(VIOLATED|MET)\s*\)/i.exec(txt);
  if (genusHdr) {
    const rawS = toNumber(genusHdr[2]);
    if (rawS !== undefined) {
      const unit = (genusHdr[3] || (explicitPs ? "ps" : "ns")).toLowerCase();
      slack = unit === "ps" ? Math.round((rawS / 1000) * 1e6) / 1e6 : rawS;
      violated = genusHdr[1].toUpperCase() === "VIOLATED";
    }
  } else if (sm) {
    slack = toNumber(sm[1]) !== undefined ? toNumber(sm[1]) : toNumber(sm[2]);
    violated = ((sm[1] || "").toUpperCase() === "VIOLATED" || (sm[2] || "").toUpperCase() === "VIOLATED");
  } else {
    const m2 = /Slack\s+Time\s*[:=]?\s*([-+]?\d+(?:\.\d+)?)/i.exec(txt)
      || /slack\s*:=\s*([-+]?\d+(?:\.\d+)?)/i.exec(txt)
      || /slack\s*[=:]\s*([-+]?\d+(?:\.\d+)?)/i.exec(txt);
    if (m2) {
      const rawS = toNumber(m2[1]);
      if (rawS !== undefined) {
        slack = explicitPs ? Math.round((rawS / 1000) * 1e6) / 1e6 : rawS;
      }
    }
  }
  if (slack === undefined || slack === null || Number.isNaN(slack)) return null;
  violated = violated ?? slack < 0;

  const viewM = !scenarioName ? /^\s*Analysis\s+View\s*:\s*(\S+)/im.exec(txt) : null;
  const effectiveScenario = scenarioName || (viewM ? viewM[1] : null);

  const split = extractDelaySplit(chunkLines);
  const path = {
    pathIndex: index,
    startpoint: sp[1],
    endpoint: ep[1],
    clock: rawClk || (pgM ? pgM[1] : null),
    pathGroup: pgM ? pgM[1] : null,
    pathType: normalizePathType(normalizedPt),
    slack,
    violated,
    logicDelay: split.logicDelay,
    netDelay: split.netDelay,
  };
  if (split.maxTransition !== undefined) path.maxTransition = split.maxTransition;
  if (split.maxCapacitance !== undefined) path.maxCapacitance = split.maxCapacitance;
  if (split.maxFanout !== undefined) path.maxFanout = split.maxFanout;
  if (effectiveScenario) path.scenario = effectiveScenario;
  path.stableKey = timingPathStableKey(path);
  return path;
}

function deriveTimingStats(paths) {
  const valid = paths.filter((p) => p.slack !== undefined && !Number.isNaN(p.slack));
  if (valid.length === 0) return {};
  const wns = Math.min(...valid.map((p) => p.slack));
  const violated = valid.filter((p) => p.violated);
  return {
    wns,
    tns: Math.round(violated.reduce((s, p) => s + p.slack, 0) * 1000) / 1000,
    nvp: violated.length,
  };
}

function buildClockDomains(paths) {
  const map = {};
  for (const p of paths) {
    const k = p.clock || "unknown";
    if (!map[k]) map[k] = { name: k, wns: undefined, tns: 0, nvp: 0, isVirtual: false };
    const d = map[k];
    d.wns = d.wns === undefined || p.slack < d.wns ? p.slack : d.wns;
    if (p.violated) {
      d.nvp++;
      d.tns += p.slack;
    }
  }
  return Object.values(map);
}

function buildScenarioEntry(sc, scText, scPaths) {
  const { metrics: rawScMetrics } = extractMetrics(scText);
  const setupPaths = scPaths.filter((p) => p.pathType !== "hold");
  const holdPaths = scPaths.filter((p) => p.pathType === "hold");
  const setupDerived = deriveTimingStats(setupPaths);
  const holdDerived = deriveTimingStats(holdPaths);

  // Per-scenario aggregation: WNS = min slack, TNS = sum of negative slacks,
  // NVP = violated count. The tool's header line is reconciled by taking the
  // MORE PESSIMISTIC evidence (min for WNS/TNS, max for NVP): a truncated path
  // table can never hide a worse header, and a header can never hide worse
  // paths (the real-run failure where 2 header violations masked 15 paths).
  const minDefined = (...vals) => {
    const list = vals.filter((v) => v !== undefined);
    return list.length ? Math.min(...list) : undefined;
  };
  const maxDefined = (...vals) => {
    const list = vals.filter((v) => v !== undefined);
    return list.length ? Math.max(...list) : undefined;
  };
  const wns = minDefined(setupDerived.wns, rawScMetrics.qor?.wns);
  const tns = minDefined(setupDerived.tns, rawScMetrics.qor?.tns);
  const nvp = maxDefined(setupDerived.nvp, rawScMetrics.qor?.nvp);
  const holdWns = minDefined(holdDerived.wns, rawScMetrics.timing?.holdWns);
  const holdTns = minDefined(holdDerived.tns, rawScMetrics.timing?.holdTns);
  const holdNvp = maxDefined(holdDerived.nvp, rawScMetrics.timing?.holdNvp);
  const dynamicPower = rawScMetrics.qor?.dynamicPower;
  const leakagePower = rawScMetrics.qor?.leakagePower;

  const scTiming = {};
  if (wns !== undefined) scTiming.wns = wns;
  if (tns !== undefined) scTiming.tns = tns;
  if (nvp !== undefined) scTiming.nvp = nvp;
  if (holdWns !== undefined) scTiming.holdWns = holdWns;
  if (holdTns !== undefined) scTiming.holdTns = holdTns;
  if (holdNvp !== undefined) scTiming.holdNvp = holdNvp;

  const scQor = {};
  if (wns !== undefined) scQor.wns = wns;
  if (tns !== undefined) scQor.tns = tns;
  if (nvp !== undefined) scQor.nvp = nvp;

  const metrics = { ...rawScMetrics };
  if (Object.keys(scQor).length) {
    metrics.qor = { ...(rawScMetrics.qor || {}), ...scQor };
  }
  if (Object.keys(scTiming).length) {
    metrics.timing = { ...(rawScMetrics.timing || {}), ...scTiming };
  }

  const entry = { scenario: sc, metrics };
  if (wns !== undefined) entry.wns = wns;
  if (tns !== undefined) entry.tns = tns;
  if (nvp !== undefined) entry.nvp = nvp;
  if (holdWns !== undefined) entry.holdWns = holdWns;
  if (holdTns !== undefined) entry.holdTns = holdTns;
  if (holdNvp !== undefined) entry.holdNvp = holdNvp;
  if (dynamicPower !== undefined) entry.dynamicPower = dynamicPower;
  if (leakagePower !== undefined) entry.leakagePower = leakagePower;
  return entry;
}

export function parseTimingContent(content, opts = {}) {
  const text = String(content || "");
  const warnings = [];
  const detected = detectLog(text);
  const tool = (opts && opts.toolHint) || (detected.confidence >= 0.6 && detected.tool ? detected.tool : null) || "primetime";

  const { chunks, sectionLines } = splitPathsWithScenarios(text);
  const paths = [];
  for (let i = 0; i < chunks.length; i++) {
    const p = parseChunk(chunks[i].lines, paths.length, chunks[i].scenarioName || null);
    if (p) paths.push(p);
  }

  // Collect distinct scenarios in appearance order (never fabricated).
  const scenarios = [];
  const seenKeys = new Set();
  const addScenario = (name) => {
    const sc = normalizeScenario(name);
    if (!sc) return;
    const key = scenarioKey(sc);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    scenarios.push(sc);
  };
  for (const key of sectionLines.keys()) {
    if (key !== "__default__") addScenario(key);
  }
  for (const p of paths) {
    if (p.scenario) addScenario(p.scenario);
  }

  let scenarioMetrics;
  if (scenarios.length > 0) {
    scenarioMetrics = {};
    for (const sc of scenarios) {
      const key = scenarioKey(sc);
      const scPaths = paths.filter((p) => p.scenario && scenarioKey({ name: p.scenario }) === key);
      const scText = (sectionLines.get(sc.name) || []).join("\n");
      scenarioMetrics[sc.name] = buildScenarioEntry(sc, scText, scPaths);
    }
  }

  const { metrics: hdrMetrics } = extractMetrics(text);
  const headerStats = {
    wns: hdrMetrics.qor && hdrMetrics.qor.wns,
    tns: hdrMetrics.qor && hdrMetrics.qor.tns,
    nvp: hdrMetrics.qor && hdrMetrics.qor.nvp,
    holdWns: hdrMetrics.timing && hdrMetrics.timing.holdWns,
    holdTns: hdrMetrics.timing && hdrMetrics.timing.holdTns,
    holdNvp: hdrMetrics.timing && hdrMetrics.timing.holdNvp,
  };

  const timing = {};
  const setupPaths = paths.filter((p) => p.pathType !== "hold");
  const holdPaths = paths.filter((p) => p.pathType === "hold");
  const setupDerived = deriveTimingStats(setupPaths);
  const holdDerived = deriveTimingStats(holdPaths);
  const fallback = {
    wns: headerStats.wns !== undefined ? headerStats.wns : setupDerived.wns,
    tns: headerStats.tns !== undefined ? headerStats.tns : setupDerived.tns,
    nvp: headerStats.nvp !== undefined ? headerStats.nvp : setupDerived.nvp,
    holdWns: headerStats.holdWns !== undefined ? headerStats.holdWns : holdDerived.wns,
    holdTns: headerStats.holdTns !== undefined ? headerStats.holdTns : holdDerived.tns,
    holdNvp: headerStats.holdNvp !== undefined ? headerStats.holdNvp : holdDerived.nvp,
  };

  if (scenarios.length > 0 && scenarioMetrics) {
    // Top-level MCMM rollup: WNS is the worst (min) across scenarios, TNS and
    // NVP sum the per-scenario values, hold metrics mirror that. Fields with
    // no scenario evidence fall back to header/path stats instead of 0.
    const entries = Object.values(scenarioMetrics);
    const pickMin = (field) => {
      const vals = entries.map((e) => e[field]).filter((v) => v !== undefined);
      return vals.length ? Math.min(...vals) : undefined;
    };
    const pickSum = (field) => {
      const vals = entries.map((e) => e[field]).filter((v) => v !== undefined);
      return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) * 1000) / 1000 : undefined;
    };
    const picked = {
      wns: pickMin("wns"),
      tns: pickSum("tns"),
      nvp: pickSum("nvp"),
      holdWns: pickMin("holdWns"),
      holdTns: pickSum("holdTns"),
      holdNvp: pickSum("holdNvp"),
    };
    for (const [k, v] of Object.entries(picked)) {
      const value = v !== undefined ? v : fallback[k];
      if (value !== undefined) timing[k] = value;
    }
  } else {
    for (const [k, v] of Object.entries(fallback)) {
      if (v !== undefined) timing[k] = v;
    }
  }

  if (hdrMetrics.timing) {
    for (const k of ["minTransitionViolations", "minCapViolations"]) {
      if (hdrMetrics.timing[k] !== undefined && timing[k] === undefined) {
        timing[k] = hdrMetrics.timing[k];
      }
    }
  }

  const outMetrics = {};
  if (Object.keys(timing).length) outMetrics.timing = timing;
  const qor = {};
  if (timing.wns !== undefined) qor.wns = timing.wns;
  if (timing.tns !== undefined) qor.tns = timing.tns;
  if (timing.nvp !== undefined) qor.nvp = timing.nvp;
  if (Object.keys(qor).length) outMetrics.qor = qor;
  if (hdrMetrics.physical && Object.keys(hdrMetrics.physical).length) {
    outMetrics.physical = { ...hdrMetrics.physical };
  }

  const scenario = scenarios.length === 1 ? scenarios[0] : null;

  return {
    tool,
    toolVersion: null,
    scenario,
    ...(scenarios.length ? { scenarios } : {}),
    ...(scenarioMetrics ? { scenarioMetrics } : {}),
    paths,
    clockDomains: buildClockDomains(paths),
    metrics: outMetrics,
    stats: { headerStats },
    warnings,
  };
}
