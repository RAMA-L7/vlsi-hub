// Style guard (tests/no-emdash.test.js) - the project does not use the em
// dash character (U+2014) anywhere: not in UI strings, tests, fixtures, docs
// or reports. Table placeholders render as "-", prose uses hyphens. This test
// scans every text file in the repo and fails if a single em dash appears.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const SKIP_DIRS = new Set(["node_modules", "dist", "graphify-out", ".git", ".claude"]);
const TEXT_EXTS = new Set([".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".html", ".css", ".txt"]);
const EMDASH = "\u2014"; // written as an escape so this file can never trip its own scan

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
      continue;
    }
    if (!TEXT_EXTS.has(path.extname(entry.name))) continue;
    if (statSync(full).size > 2 * 1024 * 1024) continue;
    out.push(full);
  }
}

test("style: no em dash (U+2014) anywhere in the repo", () => {
  const files = [];
  walk(root, files);
  assert.ok(files.length > 100, "scan should cover the whole repo");

  const offenders = [];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    if (content.includes(EMDASH)) {
      const count = (content.match(new RegExp(EMDASH, "g")) || []).length;
      offenders.push(`${path.relative(root, file)} (${count}x)`);
    }
  }
  assert.deepEqual(offenders, [], "found em dashes; replace them with a hyphen or restructure the sentence");
});