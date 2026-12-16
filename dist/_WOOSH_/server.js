/**
 * @file server.js
 * @description Zero-dependency Node.js static file & optional CMS sandbox server
 * bundled directly inside `_WOOSH_`. Requires only Node.js built-ins (`node:http`,
 * `node:fs`, `node:path`, `node:stream`, `node:url`) so copying `_WOOSH_` onto any
 * target website provides an immediately runnable local server with zero `npm install`
 * and zero custom `Service-Worker-Allowed` HTTP headers.
 *
 * When `_WOOSH_/CMS/` is deleted on a production site, optional CMS sandbox routes
 * (`/ _woosh_cf_sandbox` and `/_woosh_git_sandbox`) are gracefully skipped while
 * static site serving and `/_woosh_sw_precache_list` continue to operate normally.
 *
 * Usage:
 *   node _WOOSH_/server.js
 *   PORT=8080 ROOT_DIR=. node _WOOSH_/server.js
 *
 * @license AGPL-3.0-only
 */

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SYSTEM_FOLDER_NAME = path.basename(__dirname) || "_WOOSH_";
const DEFAULT_PRECACHE_DIR = `/${DEFAULT_SYSTEM_FOLDER_NAME}/cached`;

/**
 * Standard extension-to-MIME lookup table for static site assets.
 * @type {Readonly<Record<string, string>>}
 */
export const STATIC_MIME_MAP = Object.freeze({
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  atom: "application/atom+xml; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  pdf: "application/pdf",
  webmanifest: "application/manifest+json; charset=utf-8",
});

/**
 * Determines the MIME Content-Type for a filesystem path.
 * @param {string} filePath - Target file path.
 * @returns {string} MIME type string.
 */
export function getMimeType(filePath) {
  const ext = path.extname(String(filePath || "")).slice(1).toLowerCase();
  return STATIC_MIME_MAP[ext] || "application/octet-stream";
}

/**
 * Checks whether a URL path segment is unsafe (dotfile, traversal, control chars, or `node_modules`).
 * @param {string} segment - Single decoded path segment.
 * @returns {boolean} True when the segment must be blocked.
 */
function isUnsafeSegment(segment) {
  if (!segment) return false;
  if (segment === "." || segment === ".." || segment.startsWith(".") || segment === "node_modules") {
    return true;
  }
  return segment.includes("\\") || /[\x00-\x1f]/.test(segment);
}

/**
 * Safely resolves a decoded URL pathname inside `rootDir`, enforcing root confinement and dotfile protection.
 * @param {string} rootDir - Absolute site root directory.
 * @param {string} rawPathname - Raw URL pathname.
 * @returns {{ ok: boolean, status?: number, error?: string, relParts?: string[], endsWithSlash?: boolean }}
 */
function normalizeRequestPath(rootDir, rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(rawPathname || "/"));
  } catch {
    return { ok: false, status: 400, error: "Malformed URL encoding." };
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    return { ok: false, status: 400, error: "Invalid path characters." };
  }

  const endsWithSlash = decoded.endsWith("/");
  const relParts = decoded.split("/").filter(Boolean);
  for (const seg of relParts) {
    if (isUnsafeSegment(seg)) {
      return { ok: false, status: 403, error: "Access denied." };
    }
  }

  const joined = path.resolve(rootDir, ...relParts);
  const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  if (joined !== rootDir && !joined.startsWith(rootWithSep)) {
    return { ok: false, status: 403, error: "Path traversal denied." };
  }

  return { ok: true, relParts, endsWithSlash };
}

function isWithinRealRoot(targetReal, realRootDir, realRootWithSep) {
  return targetReal === realRootDir || targetReal.startsWith(realRootWithSep);
}

/**
 * Resolves a static file candidate inside `rootDir` supporting clean URLs (`.html`, `.htm`, and `index.html`),
 * enforcing realpath confinement so symlinks cannot escape `rootDir`.
 * @param {string} rootDir - Absolute site root directory.
 * @param {string} realRootDir - Canonicalized realpath of `rootDir`.
 * @param {string[]} relParts - Sanitized path segments relative to `rootDir`.
 * @param {boolean} endsWithSlash - Whether the request URL ended with `/`.
 * @returns {Promise<{ filePath: string, size: number, denied?: boolean }|null>}
 */
async function resolveStaticFile(rootDir, realRootDir, relParts, endsWithSlash) {
  const baseTarget = path.resolve(rootDir, ...relParts);
  const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  const realRootWithSep = realRootDir.endsWith(path.sep) ? realRootDir : realRootDir + path.sep;
  if (!isWithinRealRoot(baseTarget, rootDir, rootWithSep)) {
    return { denied: true };
  }

  const candidates = [];
  if (relParts.length === 0 || endsWithSlash) {
    candidates.push(path.join(baseTarget, "index.html"));
    candidates.push(path.join(baseTarget, "index.htm"));
  } else {
    candidates.push(baseTarget);
    if (!path.extname(baseTarget)) {
      candidates.push(baseTarget + ".html");
      candidates.push(baseTarget + ".htm");
      candidates.push(path.join(baseTarget, "index.html"));
      candidates.push(path.join(baseTarget, "index.htm"));
    }
  }

  for (const candidate of candidates) {
    if (!isWithinRealRoot(candidate, rootDir, rootWithSep)) continue;
    try {
      const stat = await fsp.stat(candidate);
      if (stat.isFile()) {
        const realCandidate = await fsp.realpath(candidate);
        if (!isWithinRealRoot(realCandidate, realRootDir, realRootWithSep)) {
          return { denied: true };
        }
        return { filePath: realCandidate, size: stat.size };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * Reads a bounded JSON request body from an IncomingMessage.
 * @param {import("node:http").IncomingMessage} req - Incoming HTTP request.
 * @param {number} [maxBytes=32768] - Maximum allowed payload size in bytes.
 * @returns {Promise<Record<string, unknown>>} Parsed JSON object.
 */
function readJsonBody(req, maxBytes = 32 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        const err = new Error("Payload too large.");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error("Invalid JSON body.");
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Sends a JSON HTTP response with `X-Content-Type-Options: nosniff`.
 * @param {import("node:http").ServerResponse} res - HTTP response object.
 * @param {number} statusCode - HTTP status code.
 * @param {unknown} payload - JSON-serializable response payload.
 */
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

/**
 * Sends a plain-text HTTP response with `X-Content-Type-Options: nosniff`.
 * @param {import("node:http").ServerResponse} res - HTTP response object.
 * @param {number} statusCode - HTTP status code.
 * @param {string} message - Text body.
 */
function sendText(res, statusCode, message) {
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(message);
}

/**
 * Validates that a local `_dev_authorize` request originated from the same host.
 * @param {import("node:http").IncomingMessage} req - Incoming HTTP request.
 * @returns {{ ok: boolean, error?: string }}
 */
function checkSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(String(origin)).host;
      if (originHost !== String(host)) {
        return { ok: false, error: "Cross-origin sandbox key registration denied." };
      }
    } catch {
      return { ok: false, error: "Invalid Origin header." };
    }
  }
  return { ok: true };
}

/**
 * Converts a Node `IncomingMessage` to a Web `Request` and forwards it to a portable Fetch handler.
 * @param {import("node:http").IncomingMessage} req - Node HTTP request.
 * @param {import("node:http").ServerResponse} res - Node HTTP response.
 * @param {(request: Request, env?: Record<string, unknown>) => Promise<Response>} handler - Portable Web Fetch handler.
 * @param {Record<string, unknown>} [env={}] - Runtime environment passed to the handler.
 * @returns {Promise<void>}
 */
async function forwardToWebHandler(req, res, handler, env = {}) {
  try {
    const proto = req.headers["x-forwarded-proto"] || "http";
    const host = req.headers.host || "localhost";
    const fullUrl = `${proto}://${host}${req.url || "/"}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) {
        v.forEach((val) => headers.append(k, val));
      } else if (v !== undefined) {
        headers.set(k, v);
      }
    }

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      ...(hasBody ? { duplex: "half" } : {}),
    });

    const webRes = await handler(webReq, env);
    res.statusCode = webRes.status;
    webRes.headers.forEach((val, key) => res.setHeader(key, val));
    if (!webRes.headers.has("x-content-type-options")) {
      res.setHeader("X-Content-Type-Options", "nosniff");
    }

    if (!webRes.body || req.method === "HEAD") {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(webRes.body);
    const cleanup = () => {
      nodeStream.destroy();
      if (typeof webRes.body?.cancel === "function") {
        webRes.body.cancel().catch(() => {});
      }
    };
    res.once("close", () => {
      if (!res.writableEnded) cleanup();
    });
    nodeStream.once("error", () => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: "Sandbox upstream stream failed." });
      } else {
        res.destroy();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: err?.message || "Sandbox request failed." });
    } else {
      res.destroy();
    }
  }
}

/**
 * Attempts to dynamically initialize optional CMS dev sandboxes from `_WOOSH_/CMS/`.
 * Returns `null` when `_WOOSH_/CMS/` has been deleted on production sites.
 * @param {boolean} sandboxEnabled - Whether local dev sandboxes are allowed.
 * @returns {Promise<{
 *   computeKeyId: (jwk: Record<string, unknown>) => Promise<string>,
 *   authorizedKeys: Record<string, unknown>,
 *   cfHandler: (req: Request, env?: Record<string, unknown>) => Promise<Response>,
 *   gitHandler: ((req: Request, env?: Record<string, unknown>) => Promise<Response>)|null,
 *   sandboxGit: { listCommits: (opts: { provider?: string, repo?: string, branch?: string }) => unknown[] }|null
 * }|null>}
 */
async function tryLoadCmsSandboxes(sandboxEnabled) {
  try {
    const [
      { computeKeyId },
      { createMemoryKvNamespace },
      { createKvAdapter },
      { createPublisherHandler },
    ] = await Promise.all([
      import("./CMS/cf-worker/src/core.js"),
      import("./CMS/cf-worker/src/adapters/fsAdapter.js"),
      import("./CMS/cf-worker/src/adapters/kvAdapter.js"),
      import("./CMS/cf-worker/src/router.js"),
    ]);

    const authorizedKeys = Object.create(null);
    if (process.env.AUTHORIZED_KEYS) {
      try {
        const parsed = JSON.parse(process.env.AUTHORIZED_KEYS);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (/^[A-Za-z0-9_-]{8,64}$/.test(k)) authorizedKeys[k] = v;
          }
        }
      } catch {
        // Ignore malformed env AUTHORIZED_KEYS
      }
    }

    const sandboxKv = createMemoryKvNamespace();
    const sandboxStorage = createKvAdapter(sandboxKv);
    const cfHandler = createPublisherHandler({
      storage: sandboxStorage,
      config: {
        basePathPrefix: "/_woosh_cf_sandbox",
        sizeThresholdBytes: Number(process.env.ASSET_SIZE_THRESHOLD_BYTES || 1024 * 1024),
        backupRetentionDays: Number(process.env.BACKUP_RETENTION_DAYS || 30),
      },
    });

    let gitHandler = null;
    let sandboxGit = null;
    try {
      const [{ createMemoryGitSandbox }, { createGitWorkerHandler }] = await Promise.all([
        import("./CMS/git-worker/src/providers/sandbox.js"),
        import("./CMS/git-worker/src/router.js"),
      ]);
      sandboxGit = createMemoryGitSandbox();
      gitHandler = createGitWorkerHandler({
        sandbox: sandboxGit,
        config: {
          basePathPrefix: "/_woosh_git_sandbox",
          sandboxMode: sandboxEnabled ? "true" : "false",
          allowLocalGit: process.env.ALLOW_LOCAL_GIT || "false",
        },
      });
    } catch {
      // Git worker folder absent
    }

    return {
      computeKeyId,
      authorizedKeys,
      cfHandler,
      gitHandler,
      sandboxGit,
    };
  } catch {
    // Expected on production sites where `_WOOSH_/CMS/` was deleted
    return null;
  }
}

/**
 * Lists precacheable static files under a root-confined directory for the root Service Worker.
 * @param {string} rootDir - Absolute site root directory.
 * @param {string} rawDir - Requested relative/rooted folder path (default `/_WOOSH_/cached`).
 * @returns {Promise<{ ok: boolean, status: number, payload: Record<string, unknown> }>}
 */
async function listPrecacheFiles(rootDir, realRootDir, rawDir) {
  const cleanRaw = typeof rawDir === "string" && rawDir.trim() ? rawDir.trim() : DEFAULT_PRECACHE_DIR;
  const relDir = cleanRaw.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!relDir || relDir.includes("\0") || relDir.includes("\\")) {
    return { ok: false, status: 400, payload: { ok: false, error: "Invalid precache directory path." } };
  }

  for (const seg of relDir.split("/").filter(Boolean)) {
    if (isUnsafeSegment(seg)) {
      return { ok: false, status: 403, payload: { ok: false, error: "Access denied." } };
    }
  }

  const resolvedDir = path.resolve(rootDir, relDir);
  const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  const realRootWithSep = realRootDir.endsWith(path.sep) ? realRootDir : realRootDir + path.sep;
  if (!isWithinRealRoot(resolvedDir, rootDir, rootWithSep)) {
    return { ok: false, status: 400, payload: { ok: false, error: "Path traversal denied." } };
  }

  let realStartDir;
  try {
    realStartDir = await fsp.realpath(resolvedDir);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { ok: true, status: 200, payload: { ok: true, dir: "/" + relDir, files: [] } };
    }
    throw err;
  }

  if (!isWithinRealRoot(realStartDir, realRootDir, realRootWithSep)) {
    return { ok: false, status: 403, payload: { ok: false, error: "Path traversal denied." } };
  }

  const files = [];
  const visitedRealDirs = new Set();

  async function walk(currentDir, currentRealDir) {
    if (visitedRealDirs.has(currentRealDir)) return;
    visitedRealDirs.add(currentRealDir);

    let entries;
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === ".git") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      let realTarget;
      let targetStat;
      try {
        targetStat = await fsp.stat(fullPath);
        realTarget = await fsp.realpath(fullPath);
      } catch {
        continue;
      }
      if (!isWithinRealRoot(realTarget, realRootDir, realRootWithSep)) {
        continue;
      }
      if (targetStat.isDirectory()) {
        await walk(fullPath, realTarget);
      } else if (targetStat.isFile() && entry.name !== "manifest.json") {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        files.push("/" + rel);
      }
    }
  }

  await walk(resolvedDir, realStartDir);
  files.sort();
  return { ok: true, status: 200, payload: { ok: true, dir: "/" + relDir, files } };
}

/**
 * Creates a zero-dependency HTTP request handler for WOOSH static sites
 * and optional `_WOOSH_/CMS/` local authoring sandboxes.
 *
 * @param {Object} [options={}]
 * @param {string} [options.rootDir] - Website root directory (defaults to parent of `_WOOSH_`).
 * @param {boolean} [options.sandboxEnabled] - Override dev sandbox activation flag.
 * @returns {Promise<{
 *   handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<void>,
 *   rootDir: string,
 *   cmsLoaded: boolean
 * }>}
 */
export async function createWooshRequestHandler(options = {}) {
  const rootDir = path.resolve(
    options.rootDir || process.env.ROOT_DIR || path.resolve(__dirname, "..")
  );
  const realRootDir = await fsp.realpath(rootDir).catch(() => rootDir);
  const sandboxEnabled =
    typeof options.sandboxEnabled === "boolean"
      ? options.sandboxEnabled
      : process.env.NODE_ENV !== "production" || process.env.WOOSH_ENABLE_CF_SANDBOX === "true";

  const cms = await tryLoadCmsSandboxes(sandboxEnabled);

  /**
   * Handles keypair authorization for local CF / Git sandboxes.
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @param {string} label
   */
  async function handleDevAuthorize(req, res, label) {
    if (!sandboxEnabled) {
      sendJson(res, 403, { ok: false, error: `${label} sandbox registration is disabled in production.` });
      return;
    }
    const originCheck = checkSameOrigin(req);
    if (!originCheck.ok) {
      sendJson(res, 403, { ok: false, error: originCheck.error });
      return;
    }
    try {
      const body = await readJsonBody(req, 32 * 1024);
      const { keyId, publicKeyJwk } = body || {};
      if (
        !keyId ||
        !publicKeyJwk ||
        typeof publicKeyJwk !== "object" ||
        publicKeyJwk.kty !== "EC" ||
        publicKeyJwk.crv !== "P-256"
      ) {
        sendJson(res, 400, { ok: false, error: "Invalid ECDSA P-256 public key." });
        return;
      }
      const derivedKeyId = await cms.computeKeyId(publicKeyJwk);
      if (String(keyId) !== derivedKeyId) {
        sendJson(res, 400, { ok: false, error: "keyId does not match publicKeyJwk fingerprint." });
        return;
      }
      cms.authorizedKeys[derivedKeyId] = publicKeyJwk;
      sendJson(res, 200, {
        ok: true,
        keyId: derivedKeyId,
        totalKeys: Object.keys(cms.authorizedKeys).length,
      });
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || "Invalid request." });
    }
  }

  const AI_PROXY_ALLOWED_HEADERS = new Set([
    "content-type",
    "x-api-key",
    "x-goog-api-key",
    "anthropic-version",
    "authorization",
    "accept",
  ]);

  /**
   * Same-origin local AI proxy forwarding user-configured Gemini / generic Anthropic API
   * calls when `_WOOSH_/CMS/` is present, avoiding browser CORS limits on third-party endpoints.
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function handleAiProxy(req, res) {
    const originCheck = checkSameOrigin(req);
    if (!originCheck.ok) {
      sendJson(res, 403, { error: { message: originCheck.error } });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(req, 1024 * 1024);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { error: { message: err?.message || "Invalid JSON payload." } });
      return;
    }

    const rawUrl = typeof payload?.url === "string" ? payload.url.trim() : "";
    let targetUrl;
    try {
      targetUrl = new URL(rawUrl);
    } catch {
      sendJson(res, 400, { error: { message: "Invalid target API URL." } });
      return;
    }
    if (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") {
      sendJson(res, 400, { error: { message: "Target URL must use http or https." } });
      return;
    }

    const requestedMethod = String(payload?.method || "POST").trim().toUpperCase();
    if (requestedMethod !== "POST" && requestedMethod !== "GET") {
      sendJson(res, 400, { error: { message: "Unsupported proxy method. Use GET or POST." } });
      return;
    }

    const forwardHeaders = {
      "User-Agent": "aistudio-build",
    };
    if (requestedMethod === "POST") {
      forwardHeaders["Content-Type"] = "application/json";
    } else {
      forwardHeaders.Accept = "application/json";
    }
    if (payload?.headers && typeof payload.headers === "object" && !Array.isArray(payload.headers)) {
      for (const [k, v] of Object.entries(payload.headers)) {
        const lower = String(k).toLowerCase();
        if (AI_PROXY_ALLOWED_HEADERS.has(lower) && typeof v === "string" && v.trim()) {
          forwardHeaders[lower] = v;
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    req.once("close", () => {
      if (!req.complete) controller.abort();
    });

    try {
      const fetchOpts = {
        method: requestedMethod,
        headers: forwardHeaders,
        signal: controller.signal,
      };
      if (requestedMethod === "POST") {
        fetchOpts.body = JSON.stringify(payload?.body ?? {});
      }
      const upstreamRes = await fetch(targetUrl.href, fetchOpts);

      const responseText = await upstreamRes.text();
      res.writeHead(upstreamRes.status, {
        "Content-Type": upstreamRes.headers.get("content-type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Woosh-Ai-Proxy": "1",
      });
      res.end(responseText);
    } catch (err) {
      const status = err?.name === "AbortError" ? 504 : 502;
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Woosh-Ai-Proxy": "1",
      });
      res.end(
        JSON.stringify({
          error: {
            message: `Upstream AI request failed: ${err?.message || "Network error"}`,
          },
        })
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Node `http.RequestListener` serving static assets, precache discovery, and optional CMS sandboxes.
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function handler(req, res) {
    try {
      const method = (req.method || "GET").toUpperCase();
      let reqUrl;
      try {
        reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      } catch {
        sendText(res, 400, "Bad Request");
        return;
      }
      const pathname = reqUrl.pathname;

      // 0. Optional AI Provider Proxy (available only when `_WOOSH_/CMS` is present)
      if (cms && pathname === "/_woosh_ai_proxy" && method === "POST") {
        await handleAiProxy(req, res);
        return;
      }

      // 1. Optional CF Worker Dev Sandbox (available only when `_WOOSH_/CMS` is present)
      if (cms && (pathname === "/_woosh_cf_sandbox" || pathname.startsWith("/_woosh_cf_sandbox/"))) {
        if (pathname === "/_woosh_cf_sandbox/_dev_authorize" && method === "POST") {
          await handleDevAuthorize(req, res, "CF");
          return;
        }
        await forwardToWebHandler(req, res, cms.cfHandler, {
          AUTHORIZED_KEYS: cms.authorizedKeys,
        });
        return;
      }

      // 2. Optional Git Worker Dev Sandbox (available only when `_WOOSH_/CMS` is present)
      if (cms?.gitHandler && (pathname === "/_woosh_git_sandbox" || pathname.startsWith("/_woosh_git_sandbox/"))) {
        if (pathname === "/_woosh_git_sandbox/_dev_authorize" && method === "POST") {
          await handleDevAuthorize(req, res, "Git");
          return;
        }
        if (pathname === "/_woosh_git_sandbox/_dev_commits" && method === "GET") {
          if (!sandboxEnabled) {
            sendJson(res, 403, { ok: false, error: "Git sandbox is disabled in production." });
            return;
          }
          const provider = String(reqUrl.searchParams.get("provider") || "github");
          const repo = String(reqUrl.searchParams.get("repo") || "local/woosh-sandbox");
          const branch = String(reqUrl.searchParams.get("branch") || "main");
          const commits = cms.sandboxGit ? cms.sandboxGit.listCommits({ provider, repo, branch }) : [];
          sendJson(res, 200, { ok: true, commits });
          return;
        }
        await forwardToWebHandler(req, res, cms.gitHandler, {
          AUTHORIZED_KEYS: cms.authorizedKeys,
          WOOSH_GIT_SANDBOX_MODE: sandboxEnabled ? "true" : "false",
        });
        return;
      }

      // 3. Root Service Worker startup precache file manifest endpoint
      if (pathname === "/_woosh_sw_precache_list" && method === "GET") {
        try {
          const result = await listPrecacheFiles(
            rootDir,
            realRootDir,
            reqUrl.searchParams.get("dir") || DEFAULT_PRECACHE_DIR
          );
          sendJson(res, result.status, result.payload);
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err?.message || "Failed to scan precache directory." });
        }
        return;
      }

      // 4. Static file serving (GET / HEAD / OPTIONS preflight for CORS & SRI; no Service-Worker-Allowed headers)
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Cross-Origin-Resource-Policy": "cross-origin",
        });
        res.end();
        return;
      }

      if (method !== "GET" && method !== "HEAD") {
        sendText(res, 405, "Method Not Allowed");
        return;
      }

      const norm = normalizeRequestPath(rootDir, pathname);
      if (!norm.ok) {
        sendText(res, norm.status || 400, norm.error || "Forbidden");
        return;
      }

      const resolved = await resolveStaticFile(rootDir, realRootDir, norm.relParts, norm.endsWithSlash);
      if (!resolved) {
        sendText(res, 404, "Not Found");
        return;
      }
      if (resolved.denied) {
        sendText(res, 403, "Access denied.");
        return;
      }

      const contentType = getMimeType(resolved.filePath);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(resolved.size),
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
      });

      if (method === "HEAD") {
        res.end();
        return;
      }

      const stream = fs.createReadStream(resolved.filePath);
      res.once("close", () => {
        if (!res.writableEnded) stream.destroy();
      });
      stream.on("error", () => {
        if (!res.headersSent) {
          sendText(res, 500, "Failed to read file");
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        sendText(res, 500, "Internal Server Error");
      } else {
        res.destroy();
      }
    }
  }

  return { handler, rootDir, cmsLoaded: Boolean(cms) };
}

/**
 * Starts the zero-dependency Woosh HTTP server.
 *
 * @param {Object} [options={}]
 * @param {number} [options.port] - Listening port (defaults to `process.env.PORT || 3000`).
 * @param {string} [options.host] - Listening host (defaults to `process.env.HOST || "0.0.0.0"`).
 * @param {string} [options.rootDir] - Website root directory.
 * @param {boolean} [options.silent=false] - Suppresses startup console log when true.
 * @returns {Promise<{ server: import("node:http").Server, port: number, host: string, rootDir: string, cmsLoaded: boolean }>}
 */
export async function startWooshServer(options = {}) {
  const rawPort = options.port !== undefined ? options.port : (process.env.PORT !== undefined ? process.env.PORT : 3000);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}". Expected integer between 0 and 65535.`);
  }
  const host = String(options.host ?? process.env.HOST ?? "0.0.0.0");
  const { handler, rootDir, cmsLoaded } = await createWooshRequestHandler(options);

  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  if (!options.silent) {
    console.log(`Server listening at http://${host}:${actualPort} (root: ${rootDir}, cms: ${cmsLoaded ? "active" : "site-only"})`);
  }

  return { server, port: actualPort, host, rootDir, cmsLoaded };
}

/**
 * Parses CLI flags (`--port`, `--host`, `--root`) when invoked directly from the command line.
 * @param {string[]} argv - CLI argument vector.
 * @returns {{ port?: number, host?: string, rootDir?: string }}
 */
function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --port");
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 0 || val > 65535) {
        throw new Error(`Invalid --port value "${argv[i]}"`);
      }
      out.port = val;
    } else if (arg === "--host" && argv[i + 1]) {
      out.host = String(argv[++i]);
    } else if (arg === "--root" && argv[i + 1]) {
      out.rootDir = String(argv[++i]);
    }
  }
  return out;
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  startWooshServer(parseCliArgs(process.argv.slice(2))).catch((err) => {
    console.error("Failed to start Woosh server:", err);
    process.exit(1);
  });
}
