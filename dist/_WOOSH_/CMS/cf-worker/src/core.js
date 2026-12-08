/**
 * @file core.js
 * @description Runtime-agnostic WebCrypto auth, path validation, size-tier routing,
 * MIME detection, and chunking helpers for Woosh CF Worker & VPS publisher.
 * Zero external dependencies — runs identically on Cloudflare Workers, Node.js, Deno, and Bun.
 * @license AGPL-3.0-only
 */

export const DEFAULT_SIZE_THRESHOLD_BYTES = 1024 * 1024; // 1 MiB: <= static tier, > KV tier
export const DEFAULT_KV_CHUNK_BYTES = 20 * 1024 * 1024; // 20 MiB (safely under CF KV 25 MiB cap)
export const DEFAULT_BACKUP_RETENTION_DAYS = 30;
export const DEFAULT_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes

export const RESERVED_PREFIXES = [
  "_woosh_publish",
  "_woosh_export",
  "_woosh_versions",
  "_woosh_health",
  "_woosh_manifest.json",
];

const MIME_MAP = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wasm: "application/wasm",
  zip: "application/zip",
};

/**
 * Infers a safe Content-Type header from a file path.
 * @param {string} path
 * @returns {string}
 */
export function guessContentType(path) {
  const clean = String(path || "").split("?")[0].split("#")[0];
  const ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";
  return MIME_MAP[ext] || "application/octet-stream";
}

/**
 * Normalizes and validates an uploaded/requested asset path.
 * Rejects traversal (".."), backslashes, null bytes, control chars, and reserved system paths.
 *
 * @param {string} rawPath
 * @param {Object} [opts={}]
 * @param {boolean} [opts.allowDirectoryIndex=false] - Convert "" or "/" or "dir/" to ".../index.html"
 * @returns {string} Canonical site-relative path without leading slash (e.g. "docs/index.html")
 */
export function normalizeAssetPath(rawPath, { allowDirectoryIndex = false } = {}) {
  if (typeof rawPath !== "string") {
    throw new Error("Invalid path: expected string.");
  }

  let p = rawPath.trim();
  if (!p) {
    if (allowDirectoryIndex) return "index.html";
    throw new Error("Invalid path: empty path.");
  }

  // Reject raw backslashes, control characters, query/fragment injection
  if (/[\x00-\x1f\x7f\\]/.test(p) || p.includes("?") || p.includes("#")) {
    throw new Error("Invalid path: illegal characters.");
  }

  // Strip leading slashes
  p = p.replace(/^\/+/, "");

  if (!p) {
    if (allowDirectoryIndex) return "index.html";
    throw new Error("Invalid path: root path requires a filename.");
  }

  if (p.endsWith("/")) {
    if (!allowDirectoryIndex) {
      throw new Error("Invalid path: directory path must include filename.");
    }
    p += "index.html";
  }

  const segments = p.split("/");
  const cleanSegments = [];
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`Invalid path segment "${seg}".`);
    }
    cleanSegments.push(seg);
  }

  const canonical = cleanSegments.join("/");
  const firstSegment = cleanSegments[0];
  if (RESERVED_PREFIXES.includes(firstSegment)) {
    throw new Error(`Invalid path: "${firstSegment}" is a reserved endpoint.`);
  }

  return canonical;
}

/**
 * Classifies an asset into "static" (normal, free unlimited static assets tier)
 * or "kv" (big asset stored in KV / chunked storage) based on byte dimension.
 *
 * @param {number} byteLength
 * @param {number} [thresholdBytes=DEFAULT_SIZE_THRESHOLD_BYTES]
 * @returns {"static" | "kv"}
 */
export function classifyAssetTier(byteLength, thresholdBytes = DEFAULT_SIZE_THRESHOLD_BYTES) {
  const limit = Number.isFinite(thresholdBytes) && thresholdBytes >= 0
    ? thresholdBytes
    : DEFAULT_SIZE_THRESHOLD_BYTES;
  return byteLength <= limit ? "static" : "kv";
}

/**
 * Splits a Uint8Array into chunks no larger than maxChunkBytes.
 * @param {Uint8Array} bytes
 * @param {number} [maxChunkBytes=DEFAULT_KV_CHUNK_BYTES]
 * @returns {Uint8Array[]}
 */
export function splitIntoChunks(bytes, maxChunkBytes = DEFAULT_KV_CHUNK_BYTES) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("splitIntoChunks expects Uint8Array.");
  }
  if (bytes.byteLength === 0) return [new Uint8Array(0)];
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += maxChunkBytes) {
    chunks.push(bytes.subarray(offset, Math.min(bytes.byteLength, offset + maxChunkBytes)));
  }
  return chunks;
}

/**
 * Encodes bytes into URL-safe base64 (no padding).
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {string}
 */
export function toBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Decodes URL-safe or standard base64 into Uint8Array.
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function fromBase64Url(b64) {
  const normalized = String(b64).replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Computes SHA-256 base64url digest of bytes.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Promise<string>}
 */
export async function sha256Base64Url(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return toBase64Url(hash);
}

/**
 * Derives a deterministic short Key ID from a public JWK or SPKI bytes.
 * @param {JsonWebKey|Uint8Array} publicKeyOrJwk
 * @returns {Promise<string>}
 */
export async function computeKeyId(publicKeyOrJwk) {
  let data;
  if (publicKeyOrJwk instanceof Uint8Array) {
    data = publicKeyOrJwk;
  } else {
    const canonical = JSON.stringify({
      crv: publicKeyOrJwk.crv,
      kty: publicKeyOrJwk.kty,
      x: publicKeyOrJwk.x,
      y: publicKeyOrJwk.y,
    });
    data = new TextEncoder().encode(canonical);
  }
  const digest = await sha256Base64Url(data);
  return digest.slice(0, 16);
}

/**
 * Builds the canonical signing string used by both client and Worker.
 * @param {string} method
 * @param {string} pathWithQuery
 * @param {string|number} timestamp
 * @param {string} contentSha256
 * @returns {string}
 */
export function canonicalSigningString(method, pathWithQuery, timestamp, contentSha256) {
  return `${String(method).toUpperCase()}\n${pathWithQuery}\n${String(timestamp)}\n${contentSha256}`;
}

/**
 * Parses AUTHORIZED_KEYS from env (JSON object map { keyId: jwkOrSpkiB64 } or JSON array of JWKs).
 * @param {string|Object|Array|undefined} raw
 * @returns {Record<string, JsonWebKey|string>}
 */
export function parseAuthorizedKeys(raw) {
  if (!raw) return {};
  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    parsed = JSON.parse(trimmed);
  }
  if (Array.isArray(parsed)) {
    const map = {};
    for (const item of parsed) {
      if (item && item.keyId && item.publicKey) {
        map[item.keyId] = item.publicKey;
      } else if (item && item.kid) {
        map[item.kid] = item;
      }
    }
    return map;
  }
  if (parsed && typeof parsed === "object") {
    return parsed;
  }
  return {};
}

/**
 * Imports and memoizes an ECDSA P-256 verification CryptoKey to minimize Worker CPU time.
 * @param {string} keyId
 * @param {JsonWebKey|string} keyMaterial
 * @param {Map<string, CryptoKey>} [cache]
 * @returns {Promise<CryptoKey>}
 */
export async function importVerifyKey(keyId, keyMaterial, cache = null) {
  if (cache && cache.has(keyId)) {
    return cache.get(keyId);
  }

  let cryptoKey;
  if (typeof keyMaterial === "string") {
    const spkiBytes = fromBase64Url(keyMaterial);
    cryptoKey = await crypto.subtle.importKey(
      "spki",
      spkiBytes,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
  } else if (keyMaterial && typeof keyMaterial === "object") {
    cryptoKey = await crypto.subtle.importKey(
      "jwk",
      keyMaterial,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
  } else {
    throw new Error("Unsupported public key format.");
  }

  if (cache) cache.set(keyId, cryptoKey);
  return cryptoKey;
}

/**
 * Statelessly verifies an incoming publisher request signed with an ECDSA P-256 private key.
 * Zero storage/KV reads required!
 *
 * @param {Request} request
 * @param {Uint8Array} bodyBytes
 * @param {Record<string, JsonWebKey|string>} authorizedKeys
 * @param {Object} [opts={}]
 * @param {Map<string, CryptoKey>} [opts.keyCache]
 * @param {number} [opts.nowMs=Date.now()]
 * @param {number} [opts.maxSkewMs=DEFAULT_MAX_CLOCK_SKEW_MS]
 * @returns {Promise<{ ok: boolean, keyId?: string, status?: number, error?: string }>}
 */
export async function verifySignedRequest(request, bodyBytes, authorizedKeys, opts = {}) {
  const keyId = request.headers.get("X-Woosh-Key-Id")?.trim();
  const timestampStr = request.headers.get("X-Woosh-Timestamp")?.trim();
  const bodyHashHeader = request.headers.get("X-Woosh-Content-Sha256")?.trim();
  const sigHeader = request.headers.get("X-Woosh-Signature")?.trim();

  if (!keyId || !timestampStr || !bodyHashHeader || !sigHeader) {
    return { ok: false, status: 401, error: "Missing authentication signature headers." };
  }

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(keyId) || !authorizedKeys || !Object.hasOwn(authorizedKeys, keyId)) {
    return { ok: false, status: 403, error: "Unknown or unauthorized publisher key ID." };
  }

  const keyMaterial = authorizedKeys[keyId];
  if (!keyMaterial) {
    return { ok: false, status: 403, error: "Unknown or unauthorized publisher key ID." };
  }

  const ts = Number(timestampStr);
  const nowMs = opts.nowMs ?? Date.now();
  const maxSkewMs = opts.maxSkewMs ?? DEFAULT_MAX_CLOCK_SKEW_MS;
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > maxSkewMs) {
    return { ok: false, status: 401, error: "Request signature timestamp expired or skewed." };
  }

  const actualHash = await sha256Base64Url(bodyBytes);
  if (actualHash !== bodyHashHeader) {
    return { ok: false, status: 401, error: "Payload digest mismatch." };
  }

  const url = new URL(request.url);
  const pathWithQuery = url.pathname + url.search;
  const message = canonicalSigningString(request.method, pathWithQuery, timestampStr, bodyHashHeader);

  try {
    const publicKey = await importVerifyKey(keyId, keyMaterial, opts.keyCache || null);
    const sigBytes = fromBase64Url(sigHeader);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sigBytes,
      new TextEncoder().encode(message)
    );

    if (!valid) {
      return { ok: false, status: 403, error: "Invalid cryptographic signature." };
    }
    return { ok: true, keyId };
  } catch (err) {
    return { ok: false, status: 403, error: `Signature verification failed: ${err.message}` };
  }
}

/**
 * Formats an export list of active published paths into plain newline-delimited URLs
 * compatible with `wget -i urls.txt`.
 *
 * @param {string} origin - e.g. "https://example.com"
 * @param {Array<{ path: string } | string>} entries
 * @returns {string}
 */
export function formatWgetUrlList(origin, entries) {
  const cleanOrigin = String(origin || "").replace(/\/+$/, "");
  const urls = [];
  const seen = new Set();

  for (const entry of entries || []) {
    const rawPath = typeof entry === "string" ? entry : entry?.path;
    if (!rawPath) continue;
    const p = rawPath.replace(/^\/+/, "");
    const fullUrl = cleanOrigin ? `${cleanOrigin}/${p}` : `/${p}`;
    if (!seen.has(fullUrl)) {
      seen.add(fullUrl);
      urls.push(fullUrl);
    }
  }

  urls.sort();
  return urls.join("\n") + (urls.length ? "\n" : "");
}
