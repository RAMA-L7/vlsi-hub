// Zero-Dependency Node.js Team Backend Server for VLSI Hub.
// Exports createServer(options) for programmatic usage (tests & CLI).

import http from "node:http";
import { FileStore } from "./store.js";
import { createAuth } from "./auth.js";
import { createWebhookDispatcher } from "./webhooks.js";
import { createRouter, createSseHub } from "./router.js";

export { FileStore, createStore } from "./store.js";
export { createAuth, ROLES, ROLE_LEVEL } from "./auth.js";
export { createWebhookDispatcher, formatWebhookPayload, WEBHOOK_EVENTS } from "./webhooks.js";
export { createRouter, createSseHub } from "./router.js";

export function createServer(options = {}) {
  const store = options.store || new FileStore({
    dataDir: options.dataDir !== undefined ? options.dataDir : "./vlsi-hub-data",
  });
  const auth = createAuth(options.auth || {});
  const webhooks = createWebhookDispatcher({
    store,
    fetch: options.webhookFetch,
    timeoutMs: options.webhookTimeoutMs ?? 5000,
    maxRetries: options.webhookRetries ?? 2,
    retryDelayMs: options.webhookRetryDelayMs ?? 50,
  });
  const sse = createSseHub({
    heartbeatMs: options.sseHeartbeatMs ?? 15000,
  });

  const handler = createRouter({
    store,
    auth,
    webhooks,
    sse,
    corsOrigin: options.corsOrigin || "*",
    maxBodyBytes: options.maxBodyBytes ?? 25 * 1024 * 1024,
    maxFileBytes: options.maxFileBytes ?? 2 * 1024 * 1024 * 1024,
    version: options.version || "0.12.0",
  });

  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        const body = JSON.stringify({
          error: { code: "INTERNAL_ERROR", message: err && err.message ? err.message : "Internal error" },
        });
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(body);
      }
    });
  });

  let closed = false;

  async function listen(port = 8787, host = "127.0.0.1") {
    await store.init();
    return new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once("error", onError);
      server.listen(port, host, () => {
        server.removeListener("error", onError);
        const addr = server.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : port;
        const actualHost = typeof addr === "object" && addr && addr.address ? addr.address : host;
        resolve({
          host: actualHost,
          port: actualPort,
          url: `http://${actualHost === "0.0.0.0" || actualHost === "::" ? "127.0.0.1" : actualHost}:${actualPort}`,
        });
      });
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    sse.close();
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
    await store.close();
  }

  return {
    server,
    store,
    auth,
    webhooks,
    sse,
    listen,
    close,
  };
}
