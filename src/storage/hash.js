// SHA-256 content hashing for artifacts (docs/run-model.md §5, §7, §10).
// The hash is computed over the ACTUAL file bytes - never over filenames,
// timestamps, JSON serialization, or pre-parsed text.

import { StorageError, ERROR_CODES } from "./errors.js";

function webcrypto() {
  const c = globalThis.crypto;
  if (!c || typeof c.subtle?.digest !== "function") {
    throw new StorageError(
      ERROR_CODES.UNSUPPORTED,
      "WebCrypto is unavailable; cannot compute artifact hashes",
      { operation: "sha256", recoverable: false }
    );
  }
  return c.subtle;
}

/** hex-encode an ArrayBuffer */
export function toHex(buf) {
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

/** SHA-256 over raw bytes. Returns lowercase hex digest. */
export async function sha256Bytes(bytes) {
  const digest = await webcrypto().digest("SHA-256", bytes);
  return toHex(digest);
}

/** SHA-256 over a UTF-8 string. Returns lowercase hex digest. */
export async function sha256Text(text) {
  const enc = new TextEncoder();
  return sha256Bytes(enc.encode(String(text ?? "")));
}

/**
 * SHA-256 over file bytes. Accepts:
 *   - ArrayBuffer / Uint8Array / Blob / File / string (UTF-8 encoded)
 * Returns { sha256, sizeBytes }.
 */
export async function hashArtifactContent(content) {
  let bytes;
  let size;
  if (content instanceof ArrayBuffer) {
    bytes = new Uint8Array(content);
    size = bytes.byteLength;
  } else if (ArrayBuffer.isView(content)) {
    bytes = new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    size = content.byteLength;
  } else if (typeof content === "string") {
    bytes = new TextEncoder().encode(content);
    size = bytes.byteLength;
  } else if (typeof Blob !== "undefined" && content instanceof Blob) {
    const buf = await content.arrayBuffer();
    bytes = new Uint8Array(buf);
    size = buf.byteLength;
  } else {
    throw new StorageError(ERROR_CODES.VALIDATION, "Unsupported artifact content type for hashing", {
      operation: "hashArtifactContent",
    });
  }
  return { sha256: await sha256Bytes(bytes), sizeBytes: size };
}