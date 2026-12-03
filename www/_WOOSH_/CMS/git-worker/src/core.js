/**
 * @file core.js
 * @description Runtime-agnostic WebCrypto ECDSA P-256 auth verification,
 * Git repository path/branch/remote URL validation, and encoding helpers
 * for the Woosh Git Persistence Worker & VPS server.
 * Zero external dependencies — runs identically on Cloudflare Workers and Node.js.
 * @license AGPL-3.0-only
 */

export const DEFAULT_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_MAX_FILES_PER_COMMIT = 200;
export const DEFAULT_MAX_COMMIT_BYTES = 24 * 1024 * 1024; // 24 MiB

export const SUPPORTED_PROVIDERS = new Set(["github", "gitlab", "codeberg", "plain-git"]);

export function toBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(b64) {
  const normalized = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  return fromBase64Url(String(b64 || "").trim());
}

export async function sha256Base64Url(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return toBase64Url(hash);
}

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

export function canonicalSigningString(method, pathWithQuery, timestamp, contentSha256) {
  return `${String(method).toUpperCase()}\n${pathWithQuery}\n${String(timestamp)}\n${contentSha256}`;
}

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
 * Validates and normalizes an optional repository subdirectory prefix (e.g. "docs" or "public/site").
 * @param {string} [basePath=""]
 * @returns {string}
 */
export function normalizeBasePath(basePath = "") {
  if (typeof basePath !== "string") {
    throw new Error("Invalid basePath: expected string.");
  }
  const trimmed = basePath.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/[\x00-\x1f\x7f\\]/.test(trimmed) || trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error("Invalid basePath: illegal characters.");
  }
  const segs = trimmed.split("/");
  for (const seg of segs) {
    if (!seg || seg === "." || seg === ".." || seg === ".git") {
      throw new Error(`Invalid basePath segment "${seg}".`);
    }
  }
  return segs.join("/");
}

/**
 * Normalizes and validates a target file path inside the Git repository.
 * Rejects traversal (".."), backslashes, control chars, and ".git" segments.
 *
 * @param {string} rawPath
 * @param {string} [basePath=""]
 * @returns {string}
 */
export function normalizeRepoFilePath(rawPath, basePath = "") {
  if (typeof rawPath !== "string") {
    throw new Error("Invalid file path: expected string.");
  }
  let p = rawPath.trim();
  if (!p) {
    throw new Error("Invalid file path: empty path.");
  }
  if (/[\x00-\x1f\x7f\\]/.test(p) || p.includes("?") || p.includes("#")) {
    throw new Error("Invalid file path: illegal characters.");
  }
  p = p.replace(/^\/+/, "");
  if (!p || p.endsWith("/")) {
    p += "index.html";
  }

  const segs = p.split("/");
  for (const seg of segs) {
    if (!seg || seg === "." || seg === ".." || seg === ".git") {
      throw new Error(`Invalid file path segment "${seg}".`);
    }
  }

  const cleanPrefix = normalizeBasePath(basePath);
  return cleanPrefix ? `${cleanPrefix}/${segs.join("/")}` : segs.join("/");
}

/**
 * Strictly validates a Git branch name (disallows path traversal and git ref metacharacters).
 * @param {string} [branch="main"]
 * @returns {string}
 */
export function validateBranchName(branch = "main") {
  const clean = String(branch || "main").trim().replace(/^refs\/heads\//, "");
  if (!clean) {
    throw new Error("Branch name cannot be empty.");
  }
  if (
    clean.length > 200 ||
    clean.startsWith("/") ||
    clean.endsWith("/") ||
    clean.startsWith(".") ||
    clean.endsWith(".") ||
    clean.endsWith(".lock") ||
    clean.includes("..") ||
    clean.includes("@{") ||
    clean.includes("//") ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(clean)
  ) {
    throw new Error(`Invalid Git branch name "${clean}".`);
  }
  return clean;
}

/**
 * Validates the selected Git provider name.
 * @param {string} provider
 * @returns {string}
 */
export function validateProvider(provider) {
  const clean = String(provider || "").trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.has(clean)) {
    throw new Error(`Unsupported Git provider "${clean}". Use github, gitlab, codeberg, or plain-git.`);
  }
  return clean;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  // IPv4 literal check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // IPv6 loopback / unique-local / link-local / IPv4-mapped check
  if (
    h === "::1" ||
    h === "::" ||
    h.startsWith("fc") ||
    h.startsWith("fd") ||
    h.startsWith("fe80") ||
    h.startsWith("::ffff:127.") ||
    h.startsWith("::ffff:10.") ||
    h.startsWith("::ffff:192.168.")
  ) {
    return true;
  }
  return false;
}

/**
 * Validates an external Git API or Smart HTTP remote URL (prevents SSRF against private/local networks).
 * @param {string} rawUrl
 * @param {Object} [opts={}]
 * @param {boolean} [opts.allowLocal=false]
 * @returns {string} Canonical URL string without trailing slash
 */
export function validateRemoteUrl(rawUrl, { allowLocal = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid remote URL: "${rawUrl}".`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Remote URL must not contain embedded credentials; configure GIT_TOKEN in the Worker env.");
  }

  if (parsed.protocol !== "https:" && !(allowLocal && parsed.protocol === "http:")) {
    throw new Error(`Unsupported remote URL scheme "${parsed.protocol}". HTTPS is required.`);
  }

  if (!allowLocal && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(`Remote host "${parsed.hostname}" is blocked (private/loopback network).`);
  }

  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Normalizes and validates the `files` batch array in a `/_woosh_git_commit` request.
 * Ensures deduplication and enforces per-commit file and byte caps.
 *
 * @param {Array<Object>} rawFiles
 * @param {string} [basePath=""]
 * @returns {Array<{ path: string, bytes: Uint8Array }>}
 */
export function normalizeCommitFiles(rawFiles, basePath = "") {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw new Error("Commit payload must include a non-empty files array.");
  }
  if (rawFiles.length > DEFAULT_MAX_FILES_PER_COMMIT) {
    throw new Error(`Too many files in single commit (max ${DEFAULT_MAX_FILES_PER_COMMIT}).`);
  }

  const byPath = new Map();
  const encoder = new TextEncoder();
  let totalBytes = 0;

  for (const entry of rawFiles) {
    if (!entry || typeof entry !== "object") {
      throw new Error("Invalid file entry in commit payload.");
    }
    const repoPath = normalizeRepoFilePath(entry.path, basePath);
    let bytes;
    if (typeof entry.contentBase64 === "string") {
      bytes = base64ToBytes(entry.contentBase64);
    } else if (typeof entry.content === "string") {
      bytes = encoder.encode(entry.content);
    } else {
      throw new Error(`File "${repoPath}" is missing content or contentBase64.`);
    }

    totalBytes += bytes.byteLength;
    if (totalBytes > DEFAULT_MAX_COMMIT_BYTES) {
      throw new Error(`Total commit payload exceeds ${Math.round(DEFAULT_MAX_COMMIT_BYTES / (1024 * 1024))} MiB limit.`);
    }

    byPath.set(repoPath, { path: repoPath, bytes });
  }

  return Array.from(byPath.values());
}

/**
 * Sanitizes author identity metadata for Git commits.
 */
export function normalizeAuthor({ authorName, authorEmail } = {}) {
  const cleanName = String(authorName || "Woosh Publisher")
    .replace(/[\r\n<>]/g, "")
    .trim()
    .slice(0, 120) || "Woosh Publisher";
  const cleanEmail = String(authorEmail || "woosh@localhost")
    .replace(/[\r\n<>\s]/g, "")
    .trim()
    .slice(0, 160) || "woosh@localhost";
  return { name: cleanName, email: cleanEmail };
}

export function sanitizeCommitMessage(msg, fileCount = 1) {
  const clean = String(msg || "").replace(/\r\n/g, "\n").trim().slice(0, 2000);
  return clean || `WOOSH CMS update (${fileCount} file${fileCount === 1 ? "" : "s"})`;
}

export const DEFAULT_UPSTREAM_TIMEOUT_MS = 12000;
const RETRYABLE_UPSTREAM_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const IDEMPOTENT_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const trimmed = String(headerVal).trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.min(sec * 1000, 10000);
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.min(Math.max(0, ts - Date.now()), 10000);
  }
  return 0;
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Self-contained fetch wrapper with per-attempt AbortController timeout and
 * bounded backoff retries for idempotent upstream Git calls.
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} [opts={}]
 * @param {Object} [retryOpts={}]
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeoutAndRetry(
  fetchImpl,
  url,
  opts = {},
  {
    timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
    retries = 2,
    baseDelayMs = 80,
    maxDelayMs = 1500,
    retryUnsafe = false,
  } = {}
) {
  const doFetch = fetchImpl || fetch;
  const method = String(opts?.method || "GET").toUpperCase();
  const canRetry = retryUnsafe || IDEMPOTENT_HTTP_METHODS.has(method);
  const maxRetries = canRetry ? Math.max(0, Number(retries) || 0) : 0;

  let attempt = 0;
  while (true) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timedOut = false;
    let timer = null;
    const callerSignal = opts?.signal || null;

    const onCallerAbort = () => {
      if (controller && !controller.signal.aborted) {
        controller.abort(callerSignal.reason);
      }
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        const abortErr = new Error("Upstream request aborted.");
        abortErr.name = "AbortError";
        abortErr.status = 499;
        throw abortErr;
      }
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    if (controller && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }

    try {
      const res = await doFetch(url, {
        ...opts,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res && !res.ok && RETRYABLE_UPSTREAM_STATUSES.has(res.status) && attempt < maxRetries) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.("Retry-After"));
        const expMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
        const delayMs = retryAfterMs > 0 ? retryAfterMs : expMs;
        try {
          await res.body?.cancel?.();
        } catch {}
        attempt += 1;
        await sleep(delayMs);
        continue;
      }
      return res;
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Upstream request timed out after ${timeoutMs}ms`);
        timeoutErr.name = "TimeoutError";
        timeoutErr.status = 504;
        timeoutErr.isTimeout = true;
        if (attempt < maxRetries) {
          const delayMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
          attempt += 1;
          await sleep(delayMs);
          continue;
        }
        throw timeoutErr;
      }
      if (callerSignal?.aborted || err?.name === "AbortError") {
        throw err;
      }
      const netErr = err instanceof Error ? err : new Error(String(err || "Upstream network error"));
      if (netErr.status === undefined) netErr.status = 502;
      netErr.isUpstreamNetworkError = true;
      if (attempt < maxRetries) {
        const delayMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
        attempt += 1;
        await sleep(delayMs);
        continue;
      }
      throw netErr;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}

/**
 * Shared JSON fetch helper across GitHub, GitLab, and Codeberg adapters.
 * Preserves upstream HTTP status codes and normalizes error messages.
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} opts
 * @param {string} [providerLabel="Git API"]
 * @param {Object} [retryOpts={}]
 * @returns {Promise<any>}
 */
export async function providerFetchJson(
  fetchImpl,
  url,
  opts = {},
  providerLabel = "Git API",
  retryOpts = {}
) {
  const res = await fetchWithTimeoutAndRetry(fetchImpl, url, opts, retryOpts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    let detail = "";
    if (typeof data?.message === "string") {
      detail = data.message;
    } else if (data?.message && typeof data.message === "object") {
      detail = JSON.stringify(data.message);
    } else if (typeof data?.error === "string") {
      detail = data.error;
    }
    const err = new Error(detail || `${providerLabel} error (${res.status}): ${text || res.statusText}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Executes async work over `items` with bounded concurrency, preserving item order.
 *
 * @template T, R
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<R>} workerFn
 * @param {number} [concurrency=4]
 * @returns {Promise<R[]>}
 */
export async function runPool(items, workerFn, concurrency = 4) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, list.length));
  const results = new Array(list.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < list.length) {
      const idx = nextIdx++;
      results[idx] = await workerFn(list[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
