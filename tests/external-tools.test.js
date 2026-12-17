// External specialized tools tests (docs/rta-integration.md).
// Covers the launch-only boundary: URL resolution precedence, the capability
// checklist shape, the open-target safety, and the UI-facing facade. No
// browser APIs are touched - the resolver is pure and node-testable.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_RTA_URL,
  RTA_NAME,
  RTA_FULL_NAME,
  RTA_DESCRIPTION,
  RTA_CAPABILITIES,
  RTA_OPEN_TARGET,
  RTA_OPEN_REL,
  resolveRtaUrl,
} from "../src/integrations/external-tools/rta.js";
import { RTA } from "../src/integrations/external-tools/index.js";

// ── URL resolution precedence ─────────────────────────────────────────────────

test("rta: resolveRtaUrl falls back to the default deployed URL", () => {
  assert.equal(resolveRtaUrl(), DEFAULT_RTA_URL);
  assert.equal(resolveRtaUrl({}), DEFAULT_RTA_URL);
  assert.ok(DEFAULT_RTA_URL.startsWith("https://"));
});

test("rta: explicit URL wins over everything", () => {
  const explicit = "https://rta.internal.example/";
  assert.equal(resolveRtaUrl({ explicit, envUrl: "https://env.example/" }), explicit);
});

test("rta: env URL (VITE_RTA_URL) wins over the default", () => {
  const env = "https://staging.example/rta";
  assert.equal(resolveRtaUrl({ envUrl: env }), env);
});

test("rta: blank values are ignored, never produce a dead link", () => {
  assert.equal(resolveRtaUrl({ explicit: "   " }), DEFAULT_RTA_URL);
  assert.equal(resolveRtaUrl({ envUrl: "" }), DEFAULT_RTA_URL);
  assert.equal(resolveRtaUrl({ envUrl: "  " }), DEFAULT_RTA_URL);
  assert.equal(resolveRtaUrl({ explicit: "", envUrl: "" }), DEFAULT_RTA_URL);
});

// ── Identity & capabilities ───────────────────────────────────────────────────

test("rta: identity constants are non-empty", () => {
  assert.ok(RTA_NAME.length > 0);
  assert.ok(RTA_FULL_NAME.includes(RTA_NAME));
  assert.ok(RTA_DESCRIPTION.length > 20);
});

test("rta: capability checklist is a deterministic non-empty list", () => {
  assert.ok(Array.isArray(RTA_CAPABILITIES));
  assert.ok(RTA_CAPABILITIES.length >= 5);
  assert.ok(RTA_CAPABILITIES.every((c) => typeof c === "string" && c.trim().length > 0));
  assert.equal(new Set(RTA_CAPABILITIES).size, RTA_CAPABILITIES.length);
});

test("rta: open behavior is a separate tab with no opener access", () => {
  assert.equal(RTA_OPEN_TARGET, "_blank");
  assert.equal(RTA_OPEN_REL, "noopener noreferrer");
});

// ── UI facade ─────────────────────────────────────────────────────────────────

test("rta: the UI facade exposes one resolved config object", () => {
  assert.equal(RTA.name, RTA_NAME);
  assert.equal(RTA.fullName, RTA_FULL_NAME);
  assert.equal(RTA.url, DEFAULT_RTA_URL);
  assert.deepEqual(RTA.capabilities, RTA_CAPABILITIES);
  assert.equal(RTA.target, "_blank");
  assert.equal(RTA.rel, "noopener noreferrer");
  assert.equal(RTA.external, true);
});

test("rta: facade URL is always a usable https URL", () => {
  assert.ok(/^https:\/\/.+/.test(RTA.url));
  assert.ok(RTA.url.trim().length > 10);
});