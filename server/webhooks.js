// Outbound Webhook Dispatcher for VLSI Hub Team Backend.
// Formats Slack Block Kit, Microsoft Teams MessageCard, or generic JSON
// payloads for gate FAIL, signoff NOT_READY, baseline override, or test events.
// Supports retries, timeouts, optional HMAC-SHA256 signatures, and injectable fetch.

import crypto from "node:crypto";

export const WEBHOOK_EVENTS = {
  GATE_FAIL: "gate.fail",
  SIGNOFF_NOT_READY: "signoff.not_ready",
  BASELINE_OVERRIDE: "baseline.override",
  TEST: "webhook.test",
};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function eventTitle(eventType) {
  switch (eventType) {
    case WEBHOOK_EVENTS.GATE_FAIL:
      return "Engineering Gate FAIL";
    case WEBHOOK_EVENTS.SIGNOFF_NOT_READY:
      return "Signoff Readiness NOT_READY";
    case WEBHOOK_EVENTS.BASELINE_OVERRIDE:
      return "Baseline Override Executed";
    case WEBHOOK_EVENTS.TEST:
      return "VLSI Hub Webhook Test";
    default:
      return `VLSI Hub Event: ${eventType}`;
  }
}

function eventSummaryText(event) {
  const p = event.payload || {};
  const parts = [eventTitle(event.type)];
  if (p.runId) parts.push(`run=${p.runId}`);
  if (p.blockId) parts.push(`block=${p.blockId}`);
  if (p.stage) parts.push(`stage=${p.stage}`);
  if (p.actor) parts.push(`actor=${p.actor}`);
  if (p.reason) parts.push(`reason="${p.reason}"`);
  return parts.join(" | ");
}

function buildSlackPayload(event) {
  const p = event.payload || {};
  const title = eventTitle(event.type);
  const summary = eventSummaryText(event);
  const fields = [];
  if (p.projectId) fields.push({ type: "mrkdwn", text: `*Project:*\n${p.projectId}` });
  if (p.blockId) fields.push({ type: "mrkdwn", text: `*Block:*\n${p.blockId}` });
  if (p.stage) fields.push({ type: "mrkdwn", text: `*Stage:*\n${p.stage}` });
  if (p.runId) fields.push({ type: "mrkdwn", text: `*Run:*\n${p.runId}` });
  if (p.status) fields.push({ type: "mrkdwn", text: `*Status:*\n${p.status}` });
  if (p.actor) fields.push({ type: "mrkdwn", text: `*Actor:*\n${p.actor}` });

  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: title, emoji: false },
    },
  ];
  if (fields.length) {
    blocks.push({ type: "section", fields: fields.slice(0, 10) });
  }
  if (p.reason) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*Details:* ${p.reason}` },
    });
  }
  blocks.push({
    type: "context",
    elements: [{ type: "mrkdwn", text: `Event: \`${event.type}\` at ${event.timestamp}` }],
  });

  return { text: summary, blocks };
}

function buildTeamsPayload(event) {
  const p = event.payload || {};
  const title = eventTitle(event.type);
  const summary = eventSummaryText(event);
  const facts = [];
  if (p.projectId) facts.push({ name: "Project", value: String(p.projectId) });
  if (p.blockId) facts.push({ name: "Block", value: String(p.blockId) });
  if (p.stage) facts.push({ name: "Stage", value: String(p.stage) });
  if (p.runId) facts.push({ name: "Run", value: String(p.runId) });
  if (p.status) facts.push({ name: "Status", value: String(p.status) });
  if (p.actor) facts.push({ name: "Actor", value: String(p.actor) });
  if (p.reason) facts.push({ name: "Reason", value: String(p.reason) });

  return {
    "@type": "MessageCard",
    "@context": "http://schema.org/extensions",
    themeColor: event.type === WEBHOOK_EVENTS.TEST ? "2563EB" : "DC2626",
    summary,
    title,
    sections: [
      {
        activityTitle: `Event: ${event.type}`,
        activitySubtitle: event.timestamp,
        facts,
        text: p.reason || summary,
      },
    ],
  };
}

export function formatWebhookPayload(webhook, event) {
  const format = webhook && webhook.format ? webhook.format : "json";
  if (format === "slack") return buildSlackPayload(event);
  if (format === "teams") return buildTeamsPayload(event);
  return {
    event: event.type,
    timestamp: event.timestamp,
    summary: eventSummaryText(event),
    payload: event.payload || {},
  };
}

function matchesEvent(webhook, eventType) {
  if (!webhook || webhook.enabled === false) return false;
  if (eventType === WEBHOOK_EVENTS.TEST) return true;
  const list = Array.isArray(webhook.events) ? webhook.events : ["*"];
  return list.includes("*") || list.includes(eventType);
}

export function createWebhookDispatcher({
  store,
  fetch: customFetch,
  timeoutMs = 5000,
  maxRetries = 2,
  retryDelayMs = 150,
} = {}) {
  const fetchFn = customFetch || globalThis.fetch;

  async function deliverOne(webhook, event) {
    if (typeof fetchFn !== "function") {
      return {
        webhookId: webhook.id,
        url: webhook.url,
        format: webhook.format,
        ok: false,
        status: 0,
        attempts: 0,
        error: "fetch is unavailable",
      };
    }

    const bodyObj = formatWebhookPayload(webhook, event);
    const body = JSON.stringify(bodyObj);
    const headers = {
      "Content-Type": "application/json",
      "X-VLSI-Hub-Event": event.type,
      ...(webhook.headers || {}),
    };
    if (webhook.secret) {
      const sig = crypto.createHmac("sha256", webhook.secret).update(body).digest("hex");
      headers["X-VLSI-Hub-Signature"] = `sha256=${sig}`;
    }

    let lastStatus = 0;
    let lastError = null;
    const totalAttempts = Math.max(1, Number(maxRetries) + 1);

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn(webhook.url, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastStatus = res.status;
        if (res.ok) {
          return {
            webhookId: webhook.id,
            url: webhook.url,
            format: webhook.format,
            ok: true,
            status: res.status,
            attempts: attempt,
          };
        }
        lastError = `HTTP ${res.status}`;
      } catch (err) {
        clearTimeout(timer);
        lastError = err && err.name === "AbortError" ? `Timeout after ${timeoutMs}ms` : (err && err.message ? err.message : String(err));
      }
      if (attempt < totalAttempts && retryDelayMs > 0) {
        await delay(retryDelayMs * attempt);
      }
    }

    return {
      webhookId: webhook.id,
      url: webhook.url,
      format: webhook.format,
      ok: false,
      status: lastStatus,
      attempts: totalAttempts,
      error: lastError || "delivery failed",
    };
  }

  async function dispatch(eventType, payload = {}) {
    if (!store) return [];
    const webhooks = await store.listWebhooks();
    const targets = webhooks.filter((w) => matchesEvent(w, eventType));
    if (!targets.length) return [];

    const event = {
      type: eventType,
      timestamp: new Date().toISOString(),
      payload,
    };
    return Promise.all(targets.map((wh) => deliverOne(wh, event)));
  }

  async function testWebhook(webhook, payload = {}) {
    const event = {
      type: WEBHOOK_EVENTS.TEST,
      timestamp: new Date().toISOString(),
      payload: {
        status: "TEST",
        reason: "Test notification from VLSI Hub",
        ...payload,
      },
    };
    return deliverOne(webhook, event);
  }

  return {
    dispatch,
    testWebhook,
    formatPayload: formatWebhookPayload,
  };
}
