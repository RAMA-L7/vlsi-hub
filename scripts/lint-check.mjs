// Zero-dependency lint and static verification script for VLSI Hub.
// Uses esbuild (installed via Vite) to parse every .js, .jsx, and .mjs file
// across src/, server/, scripts/, and tests/, verify relative imports resolve
// on disk, and enforce repository rules (no debugger, no U+2014 em-dash, no
// console.log in src/analysis/ or src/adapters/).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const SCAN_DIRS = ["src", "server", "scripts", "tests"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "fixtures"]);
const TARGET_EXTS = new Set([".js", ".jsx", ".mjs"]);
const RESOLVE_EXTS = [".js", ".jsx", ".mjs", ".json", ".css"];
const INDEX_FILES = ["index.js", "index.jsx", "index.mjs"];
const EMDASH = "\u2014";
const DEBUGGER_KW = "debug" + "ger";

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "default",
  "in",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "new",
  "else",
  "do",
  "of",
  "export",
]);

function collectFiles(dir, out) {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectFiles(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (TARGET_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
}

function decodeVlqSegment(str, index) {
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let result = 0;
  let shift = 0;
  let i = index;
  while (i < str.length) {
    const digit = B64.indexOf(str[i++]);
    if (digit === -1) break;
    const continuation = digit & 32;
    result += (digit & 31) << shift;
    shift += 5;
    if (!continuation) break;
  }
  const isNeg = (result & 1) === 1;
  const value = result >> 1;
  return { value: isNeg ? -value : value, nextIndex: i };
}

function buildLineMapper(rawMap) {
  if (!rawMap) return (line, col) => ({ line, col });
  const map = typeof rawMap === "string" ? JSON.parse(rawMap) : rawMap;
  const lines = (map.mappings || "").split(";");
  const decodedLines = [];
  let genLine = 0;
  let origLine = 0;
  let origCol = 0;
  let sourceIdx = 0;

  for (const lineStr of lines) {
    const segs = [];
    let genCol = 0;
    if (lineStr.length > 0) {
      for (const part of lineStr.split(",")) {
        if (!part) continue;
        let idx = 0;
        const dGenCol = decodeVlqSegment(part, idx);
        genCol += dGenCol.value;
        idx = dGenCol.nextIndex;
        if (idx < part.length) {
          const dSrc = decodeVlqSegment(part, idx);
          sourceIdx += dSrc.value;
          idx = dSrc.nextIndex;
          const dOrigLine = decodeVlqSegment(part, idx);
          origLine += dOrigLine.value;
          idx = dOrigLine.nextIndex;
          const dOrigCol = decodeVlqSegment(part, idx);
          origCol += dOrigCol.value;
          idx = dOrigCol.nextIndex;
          segs.push({ genCol, origLine: origLine + 1, origCol: origCol + 1 });
        }
      }
    }
    decodedLines[genLine++] = segs;
  }

  return (line, col) => {
    const segs = decodedLines[line - 1];
    if (!segs || segs.length === 0) return { line, col };
    let match = segs[0];
    for (const seg of segs) {
      if (seg.genCol <= col - 1) match = seg;
      else break;
    }
    return { line: match.origLine, col: match.origCol };
  };
}

function isFile(p) {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveRelativeImport(fromFile, specifier) {
  const cleanSpec = specifier.split(/[?#]/)[0];
  const base = path.resolve(path.dirname(fromFile), cleanSpec);
  if (isFile(base)) return true;
  for (const ext of RESOLVE_EXTS) {
    if (isFile(base + ext)) return true;
  }
  for (const idx of INDEX_FILES) {
    if (isFile(path.join(base, idx))) return true;
  }
  return false;
}

function isIdentStart(ch) {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_" ||
    ch === "$"
  );
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function scanCompiledJs(code) {
  const findings = [];
  const imports = [];
  const n = code.length;
  let i = 0;
  let line = 1;
  let col = 1;
  let canBeRegex = true;

  // Track recent tokens for import / console.log detection
  let prev1 = "";
  let prev2 = "";
  let prev1IsMemberDot = false;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < n; k++) {
      if (code[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  const skipString = (quote) => {
    const startLine = line;
    const startCol = col;
    let value = "";
    advance(1);
    while (i < n) {
      const ch = code[i];
      if (ch === "\\") {
        if (i + 1 < n) {
          value += code[i + 1];
          advance(2);
        } else {
          advance(1);
        }
        continue;
      }
      if (ch === quote) {
        advance(1);
        return { value, startLine, startCol };
      }
      value += ch;
      advance(1);
    }
    return { value, startLine, startCol };
  };

  const skipRegex = () => {
    advance(1);
    let inClass = false;
    while (i < n) {
      const ch = code[i];
      if (ch === "\\") {
        advance(2);
        continue;
      }
      if (ch === "[" && !inClass) {
        inClass = true;
      } else if (ch === "]" && inClass) {
        inClass = false;
      } else if (ch === "/" && !inClass) {
        advance(1);
        while (i < n && isIdentPart(code[i])) advance(1);
        return;
      } else if (ch === "\n") {
        return;
      }
      advance(1);
    }
  };

  const templateBraceStack = [];

  while (i < n) {
    const ch = code[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance(1);
      continue;
    }

    // Comments (defensive; esbuild strips them)
    if (ch === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") advance(1);
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      advance(2);
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) advance(1);
      if (i < n) advance(2);
      continue;
    }

    // String literals
    if (ch === "'" || ch === '"') {
      const str = skipString(ch);
      const isStaticImport =
        prev1 === "from" ||
        (prev1 === "import" && (prev2 === "" || prev2 === ";" || prev2 === "}" || prev2 === "{"));
      const isDynamicImport = prev1 === "(" && prev2 === "import";
      if ((isStaticImport || isDynamicImport) && (str.value.startsWith("./") || str.value.startsWith("../"))) {
        imports.push({ specifier: str.value, line: str.startLine, col: str.startCol });
      }
      prev2 = prev1;
      prev1 = "<str>";
      prev1IsMemberDot = false;
      canBeRegex = false;
      continue;
    }

    // Template literals
    if (ch === "`") {
      advance(1);
      while (i < n) {
        const tc = code[i];
        if (tc === "\\") {
          advance(2);
          continue;
        }
        if (tc === "$" && code[i + 1] === "{") {
          advance(2);
          templateBraceStack.push(1);
          prev2 = prev1;
          prev1 = "${";
          prev1IsMemberDot = false;
          canBeRegex = true;
          break;
        }
        if (tc === "`") {
          advance(1);
          prev2 = prev1;
          prev1 = "<tpl>";
          prev1IsMemberDot = false;
          canBeRegex = false;
          break;
        }
        advance(1);
      }
      continue;
    }

    // Resume template literal after closing } of ${...}
    if (ch === "}" && templateBraceStack.length > 0) {
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top === 1) {
        templateBraceStack.pop();
        advance(1);
        while (i < n) {
          const tc = code[i];
          if (tc === "\\") {
            advance(2);
            continue;
          }
          if (tc === "$" && code[i + 1] === "{") {
            advance(2);
            templateBraceStack.push(1);
            prev2 = prev1;
            prev1 = "${";
            prev1IsMemberDot = false;
            canBeRegex = true;
            break;
          }
          if (tc === "`") {
            advance(1);
            prev2 = prev1;
            prev1 = "<tpl>";
            prev1IsMemberDot = false;
            canBeRegex = false;
            break;
          }
          advance(1);
        }
        continue;
      } else {
        templateBraceStack[templateBraceStack.length - 1] = top - 1;
      }
    } else if (ch === "{" && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]++;
    }

    // Regex literal vs division
    if (ch === "/" && canBeRegex) {
      skipRegex();
      prev2 = prev1;
      prev1 = "<regex>";
      prev1IsMemberDot = false;
      canBeRegex = false;
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const startLine = line;
      const startCol = col;
      let ident = "";
      while (i < n && isIdentPart(code[i])) {
        ident += code[i];
        advance(1);
      }
      if (!prev1IsMemberDot && ident === DEBUGGER_KW) {
        findings.push({ type: "debugger", line: startLine, col: startCol });
      }
      if (prev2 === "console" && prev1 === "." && ident === "log") {
        findings.push({ type: "console.log", line: startLine, col: startCol });
      }
      canBeRegex = REGEX_PREV_KEYWORDS.has(ident);
      prev2 = prev1;
      prev1 = ident;
      prev1IsMemberDot = false;
      continue;
    }

    // Numbers
    if (ch >= "0" && ch <= "9") {
      while (i < n && (isIdentPart(code[i]) || code[i] === ".")) advance(1);
      prev2 = prev1;
      prev1 = "<num>";
      prev1IsMemberDot = false;
      canBeRegex = false;
      continue;
    }

    // Punctuators
    const two = code.slice(i, i + 2);
    if (two === "++" || two === "--") {
      advance(2);
      prev2 = prev1;
      prev1 = two;
      prev1IsMemberDot = false;
      canBeRegex = false;
      continue;
    }
    if (two === "=>") {
      advance(2);
      prev2 = prev1;
      prev1 = two;
      prev1IsMemberDot = false;
      canBeRegex = true;
      continue;
    }

    advance(1);
    prev2 = prev1;
    prev1 = ch;
    prev1IsMemberDot = ch === ".";
    canBeRegex = !(ch === ")" || ch === "]" || ch === "}");
  }

  return { findings, imports };
}

async function checkFile(filePath) {
  const relPath = path.relative(root, filePath).replace(/\\/g, "/");
  const ext = path.extname(filePath);
  const content = readFileSync(filePath, "utf8");
  const errors = [];

  // 1. Check U+2014 em-dash anywhere in file
  if (content.includes(EMDASH)) {
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const colIdx = lines[idx].indexOf(EMDASH);
      if (colIdx !== -1) {
        errors.push(`${relPath}:${idx + 1}:${colIdx + 1} - forbidden em-dash character (U+2014)`);
      }
    }
  }

  // 2. Parse with esbuild to validate JS/JSX syntax
  let transformed;
  try {
    transformed = await transform(content, {
      loader: ext === ".jsx" ? "jsx" : "js",
      sourcefile: relPath,
      sourcemap: true,
      legalComments: "none",
    });
  } catch (err) {
    if (Array.isArray(err.errors) && err.errors.length > 0) {
      for (const e of err.errors) {
        const loc = e.location || { line: 1, column: 0 };
        errors.push(`${relPath}:${loc.line}:${loc.column + 1} - syntax error: ${e.text}`);
      }
    } else {
      errors.push(`${relPath}:1:1 - syntax error: ${err.message}`);
    }
    return errors;
  }

  // 3. Scan compiled JS for debugger, console.log (in restricted dirs), and relative imports
  const mapLine = buildLineMapper(transformed.map);
  const { findings, imports } = scanCompiledJs(transformed.code);
  const forbidConsoleLog =
    relPath.startsWith("src/analysis/") || relPath.startsWith("src/adapters/");

  for (const finding of findings) {
    const orig = mapLine(finding.line, finding.col);
    if (finding.type === "debugger") {
      errors.push(`${relPath}:${orig.line}:${orig.col} - forbidden ${DEBUGGER_KW} statement`);
    } else if (finding.type === "console.log" && forbidConsoleLog) {
      errors.push(`${relPath}:${orig.line}:${orig.col} - console.log is not allowed in ${relPath.split("/").slice(0, 2).join("/")}/`);
    }
  }

  for (const imp of imports) {
    if (!resolveRelativeImport(filePath, imp.specifier)) {
      const orig = mapLine(imp.line, imp.col);
      errors.push(`${relPath}:${orig.line}:${orig.col} - unresolved relative import "${imp.specifier}"`);
    }
  }

  return errors;
}

async function main() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    collectFiles(path.join(root, dir), files);
  }

  const allErrors = [];
  for (const file of files) {
    const fileErrors = await checkFile(file);
    allErrors.push(...fileErrors);
  }

  if (allErrors.length > 0) {
    for (const msg of allErrors) {
      console.error(`ERROR ${msg}`);
    }
    console.error(`\nlint-check: failed with ${allErrors.length} error(s) across ${files.length} files.`);
    process.exit(1);
  }

  console.log(`lint-check: ${files.length} files checked (0 syntax errors, 0 unresolved imports, 0 rule violations).`);
}

main().catch((err) => {
  console.error(`lint-check: unexpected error: ${err.stack || err.message}`);
  process.exit(1);
});
