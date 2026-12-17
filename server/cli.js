// VLSI Hub Team Backend CLI Entry Point.
// Usage:
//   node server/cli.js [--port 8787] [--host 127.0.0.1] [--data ./vlsi-hub-data]
//                      [--token <tok:role:name>] [--tokens-file tokens.json]
//                      [--rbac] [--sso] [--cors-origin <origin>]
//                      [--max-body-bytes N] [--max-file-bytes N]
//
// Env equivalents: VLSI_HUB_MAX_BODY_BYTES, VLSI_HUB_MAX_FILE_BYTES.

import { readFileSync } from "node:fs";
import path from "node:path";
import { createServer } from "./index.js";

function parseTokenSpec(spec) {
  const parts = String(spec).split(":");
  const token = parts[0];
  const role = parts[1] || "admin";
  const name = parts[2] || `user-${role}`;
  return { token, role, name, userId: name };
}

function parseArgs(argv) {
  const opt = {
    port: Number(process.env.PORT || 8787),
    host: process.env.HOST || "127.0.0.1",
    dataDir: process.env.VLSI_HUB_DATA || "./vlsi-hub-data",
    corsOrigin: process.env.CORS_ORIGIN || "*",
    maxBodyBytes: Number(process.env.VLSI_HUB_MAX_BODY_BYTES || 25 * 1024 * 1024),
    maxFileBytes: Number(process.env.VLSI_HUB_MAX_FILE_BYTES || 2 * 1024 * 1024 * 1024),
    tokens: [],
    rbacEnabled: undefined,
    ssoEnabled: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--port" || a === "-p") opt.port = Number(argv[++i]);
    else if (a === "--host") opt.host = argv[++i];
    else if (a === "--data" || a === "-d") opt.dataDir = argv[++i];
    else if (a === "--cors-origin") opt.corsOrigin = argv[++i];
    else if (a === "--max-body-bytes") opt.maxBodyBytes = Number(argv[++i]);
    else if (a === "--max-file-bytes") opt.maxFileBytes = Number(argv[++i]);
    else if (a === "--token") opt.tokens.push(parseTokenSpec(argv[++i]));
    else if (a === "--tokens-file") {
      const raw = JSON.parse(readFileSync(path.resolve(process.cwd(), argv[++i]), "utf8"));
      if (Array.isArray(raw)) opt.tokens.push(...raw);
      else if (raw && typeof raw === "object") opt.tokens.push(...Object.entries(raw).map(([t, info]) => ({ token: t, ...(typeof info === "string" ? { role: info } : info) })));
    } else if (a === "--rbac") opt.rbacEnabled = true;
    else if (a === "--no-rbac") opt.rbacEnabled = false;
    else if (a === "--sso") opt.ssoEnabled = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node server/cli.js [--port 8787] [--host 127.0.0.1] [--data ./vlsi-hub-data] [--token tok:role:name] [--tokens-file file.json] [--rbac] [--sso] [--cors-origin *] [--max-body-bytes N] [--max-file-bytes N]"
      );
      process.exit(0);
    } else {
      console.error(`[vlsi-hub-server] unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const app = createServer({
  dataDir: opt.dataDir,
  corsOrigin: opt.corsOrigin,
  maxBodyBytes: opt.maxBodyBytes,
  maxFileBytes: opt.maxFileBytes,
  auth: {
    tokens: opt.tokens,
    rbacEnabled: opt.rbacEnabled,
    sso: { enabled: opt.ssoEnabled },
  },
});

const info = await app.listen(opt.port, opt.host);
console.log(
  `[vlsi-hub-server] listening on ${info.url} (data=${opt.dataDir}, auth=${app.auth.mode}, rbac=${app.auth.rbacEnabled})`
);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[vlsi-hub-server] received ${signal}, shutting down gracefully...`);
  await app.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
