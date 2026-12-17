// Native .gz decompression helper for browser and Node - pure ESM.
//
// Detects gzip magic bytes (0x1f 0x8b) or .gz filenames and transparently
// decompresses bytes using DecompressionStream("gzip") in browsers or
// zlib.gunzipSync via dynamic import in Node. Synchronous callers with plain
// text or uncompressed bytes are never broken.

const textDecoder = new TextDecoder();

function toUint8Array(content) {
  if (content == null) return new Uint8Array(0);
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (ArrayBuffer.isView(content)) {
    return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  }
  return null;
}

/** True when the byte buffer begins with the RFC 1952 gzip magic bytes (0x1f 0x8b). */
export function isGzipBytes(content) {
  const bytes = toUint8Array(content);
  return !!(bytes && bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
}

/** True when the filename ends with .gz (case-insensitive). */
export function isGzipFilename(name) {
  return /\.gz$/i.test(String(name || "").trim());
}

/** Strip a trailing .gz extension so adapter type inference sees the inner extension. */
export function stripGzExtension(name) {
  return String(name || "").replace(/\.gz$/i, "");
}

/** True when content should be gunzipped before text decoding. */
export function isGzipped(content, name = "") {
  if (typeof content === "string") return false;
  const bytes = toUint8Array(content);
  if (!bytes || bytes.byteLength === 0) return false;
  return isGzipBytes(bytes) || isGzipFilename(name);
}

/**
 * Synchronously decode plain text or uncompressed bytes to a string.
 * Throws if passed gzip-compressed bytes (use decompressText for .gz input).
 */
export function decodePlainText(content) {
  if (typeof content === "string") return content;
  if (content == null) return "";
  const bytes = toUint8Array(content);
  if (!bytes) return String(content);
  if (isGzipBytes(bytes)) {
    throw new Error("Cannot synchronously decode gzipped bytes; use decompressText()");
  }
  return textDecoder.decode(bytes);
}

async function gunzipWithStream(bytes) {
  const ds = new globalThis.DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const readAll = async () => {
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  };

  const [, out] = await Promise.all([
    writer.write(bytes).then(() => writer.close()),
    readAll(),
  ]);
  return out;
}

async function gunzipWithNodeZlib(bytes) {
  const modName = "node:zlib";
  const zlib = await import(/* @vite-ignore */ modName);
  const out = zlib.gunzipSync(bytes);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function isNodeRuntime() {
  return typeof process !== "undefined" && !!(process.versions && process.versions.node);
}

/**
 * Decompress gzip bytes (browser DecompressionStream or Node zlib.gunzipSync).
 * Plain (non-gzipped) byte buffers are returned as Uint8Array untouched.
 */
export async function decompressBytes(content, name = "") {
  if (typeof content === "string") {
    return new TextEncoder().encode(content);
  }
  let bytes = toUint8Array(content);
  if (!bytes && typeof Blob !== "undefined" && content instanceof Blob) {
    bytes = new Uint8Array(await content.arrayBuffer());
  }
  if (!bytes || bytes.byteLength === 0) return new Uint8Array(0);

  if (!isGzipBytes(bytes) && !isGzipFilename(name)) {
    return bytes;
  }

  if (!isNodeRuntime() && typeof globalThis.DecompressionStream === "function") {
    return gunzipWithStream(bytes);
  }
  if (isNodeRuntime()) {
    return gunzipWithNodeZlib(bytes);
  }
  if (typeof globalThis.DecompressionStream === "function") {
    return gunzipWithStream(bytes);
  }
  throw new Error("Gzip decompression is unavailable: neither DecompressionStream nor node:zlib is present");
}

/**
 * Decode content to UTF-8 text, transparently decompressing .gz / 0x1f 0x8b
 * payloads. Plain strings are returned directly without re-encoding.
 */
export async function decompressText(content, name = "") {
  if (typeof content === "string") return content;
  if (content == null) return "";
  let bytes = toUint8Array(content);
  if (!bytes && typeof Blob !== "undefined" && content instanceof Blob) {
    bytes = new Uint8Array(await content.arrayBuffer());
  }
  if (!bytes) return String(content);
  if (bytes.byteLength === 0) return "";

  if (!isGzipBytes(bytes) && !isGzipFilename(name)) {
    return textDecoder.decode(bytes);
  }
  const plainBytes = await decompressBytes(bytes, name);
  return textDecoder.decode(plainBytes);
}
