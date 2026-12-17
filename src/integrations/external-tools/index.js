// External specialized tools - public surface (docs/rta-integration.md).
// VLSI Hub is the central workspace/launcher; each external tool stays an
// independently deployed product. This module is the ONLY place the UI reads
// external-tool config from (import.meta.env is a Vite browser-only global;
// the resolver itself stays pure in rta.js for Node tests).

import {
  DEFAULT_RTA_URL,
  RTA_NAME,
  RTA_FULL_NAME,
  RTA_DESCRIPTION,
  RTA_CAPABILITIES,
  RTA_OPEN_TARGET,
  RTA_OPEN_REL,
  resolveRtaUrl,
} from "./rta.js";

export {
  DEFAULT_RTA_URL,
  RTA_NAME,
  RTA_FULL_NAME,
  RTA_DESCRIPTION,
  RTA_CAPABILITIES,
  RTA_OPEN_TARGET,
  RTA_OPEN_REL,
  resolveRtaUrl,
} from "./rta.js";

const envUrl =
  typeof import.meta !== "undefined" && import.meta.env
    ? import.meta.env.VITE_RTA_URL
    : undefined;

/** UI-facing Ṛta launch configuration (one object, one source of truth). */
export const RTA = {
  name: RTA_NAME,
  fullName: RTA_FULL_NAME,
  description: RTA_DESCRIPTION,
  capabilities: RTA_CAPABILITIES,
  url: resolveRtaUrl({ envUrl }),
  target: RTA_OPEN_TARGET,
  rel: RTA_OPEN_REL,
  external: true,
};