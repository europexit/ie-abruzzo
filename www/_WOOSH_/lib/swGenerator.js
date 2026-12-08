/**
 * @file swGenerator.js
 * @description Canonical template generator for the root-scoped `/woosh-sw.js`
 * Service Worker. Keeps the Service Worker source self-contained inside `_WOOSH_`
 * so `_WOOSH_/CMS/config.html` can regenerate `/woosh-sw.js` at site root (`/`)
 * without requiring any custom HTTP headers such as `Service-Worker-Allowed`.
 * @license AGPL-3.0-only
 */

import { getSystemRootPrefix } from "./siteConfigStore.js";

const DEFAULT_SYSTEM_ROOT = getSystemRootPrefix(null, import.meta.url);

/**
 * Default configuration baked into a freshly generated `/woosh-sw.js`.
 * @type {Readonly<{ useOpfs: boolean, useSwCache: boolean, swPrecachePath: string }>}
 */
export const DEFAULT_SW_OPTIONS = Object.freeze({
  useOpfs: false,
  useSwCache: false,
  swPrecachePath: `${DEFAULT_SYSTEM_ROOT}/cached`,
});

/**
 * Normalizes the startup precache directory path for inclusion inside `/woosh-sw.js`.
 * @param {string} [raw="/_WOOSH_/cached"] - Raw precache path input.
 * @returns {string} Clean leading-slash path without trailing slash.
 */
function normalizeGeneratorPrecachePath(raw) {
  let clean = String(raw ?? DEFAULT_SW_OPTIONS.swPrecachePath).trim();
  if (!clean) return DEFAULT_SW_OPTIONS.swPrecachePath;
  if (!clean.startsWith("/")) clean = "/" + clean;
  return clean.replace(/\/+$/, "") || DEFAULT_SW_OPTIONS.swPrecachePath;
}

/**
 * Generates the complete, zero-dependency vanilla JavaScript source for `/woosh-sw.js`.
 * Intended to be saved at site root (`/woosh-sw.js`) so its natural origin scope covers `/`
 * with zero special server headers required.
 *
 * @param {Object} [options={}]
 * @param {boolean} [options.useOpfs=false] - Default OPFS preview toggle baked into the SW.
 * @param {boolean} [options.useSwCache=false] - Default Cache Storage edit preview toggle.
 * @param {string} [options.swPrecachePath="/_WOOSH_/cached"] - Default precache directory path.
 * @returns {string} Ready-to-write JavaScript source code for `/woosh-sw.js`.
 */
export function generateRootServiceWorkerScript(options = {}) {
  const defaultConfig = {
    useOpfs: Boolean(options?.useOpfs),
    useSwCache: Boolean(options?.useSwCache),
    swPrecachePath: normalizeGeneratorPrecachePath(options?.swPrecachePath),
  };

  const serializedDefaults = JSON.stringify(defaultConfig, null, 2);

  return `/**
 * @file woosh-sw.js
 * @description Root-scoped Service Worker for WOOSH CMS.
 * Serves locally persisted edits from OPFS (primary) with automatic fallback to
 * Cache Storage, and precaches shared assets from a configurable site directory
 * (default \`/_WOOSH_/cached\`) for instant cross-page availability.
 * Generated from \`/_WOOSH_/lib/swGenerator.js\` — place at site root \`/\` (no custom HTTP headers needed).
 * @license AGPL-3.0-only
 */

const CONFIG_CACHE = "woosh-sw-config-v1";
const EDITS_CACHE = "woosh-sw-edits-v1";
const PRECACHE_CACHE = "woosh-sw-precache-v1";
const CONFIG_KEY = "/__woosh_sw_internal__/config.json";
const OPFS_SITE_DIR = "woosh-site";
const SW_FETCH_TIMEOUT_MS = 8000;

const DEFAULT_CONFIG = ${serializedDefaults};

const BYPASS_PREFIXES = [
  "/_woosh_cf_sandbox",
  "/_woosh_git_sandbox",
  "/_woosh_publish",
  "/_woosh_export",
  "/_woosh_versions",
  "/_woosh_health",
  "/_woosh_sw_precache_list",
  "/woosh-sw.js",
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
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
};

/**
 * Performs a bounded-timeout fetch inside the Service Worker.
 * @param {RequestInfo|URL} input
 * @param {RequestInit} [init={}]
 * @param {number} [timeoutMs=SW_FETCH_TIMEOUT_MS]
 * @returns {Promise<Response>}
 */
async function swFetchWithTimeout(input, init = {}, timeoutMs = SW_FETCH_TIMEOUT_MS) {
  if (typeof AbortController !== "function") {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks whether a pathname matches any bypass route using segment boundaries.
 * @param {string} pathname
 * @returns {boolean}
 */
function shouldBypassSw(pathname) {
  return BYPASS_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
  );
}

/**
 * Infers MIME Content-Type from a URL path extension.
 * @param {string} path
 * @returns {string}
 */
function guessMime(path) {
  const clean = String(path || "").split("?")[0].split("#")[0];
  const ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";
  return MIME_MAP[ext] || "application/octet-stream";
}

/**
 * Normalizes a request URL pathname to a site-relative file path.
 * @param {string} pathname
 * @returns {string}
 */
function normalizeUrlToSitePath(pathname) {
  let clean = String(pathname || "/").split("?")[0].split("#")[0];
  if (clean === "/" || clean === "") return "index.html";
  clean = clean.replace(/^\\/+/, "");
  if (!clean) return "index.html";
  if (clean.endsWith("/")) return clean + "index.html";
  const last = clean.split("/").pop();
  if (last && !last.includes(".")) return clean + "/index.html";
  return clean;
}

/**
 * Normalizes a precache directory path with leading slash and no trailing slash.
 * @param {string} raw
 * @returns {string}
 */
function normalizePrecacheDir(raw) {
  let d = String(raw || DEFAULT_CONFIG.swPrecachePath).trim();
  if (!d) return DEFAULT_CONFIG.swPrecachePath;
  if (!d.startsWith("/")) d = "/" + d;
  return d.replace(/\\/+$/, "") || DEFAULT_CONFIG.swPrecachePath;
}

/**
 * Splits a relative site path into validated non-traversal segments.
 * @param {string} sitePath
 * @returns {string[]|null}
 */
function safeSegments(sitePath) {
  const parts = String(sitePath || "").split("/").filter(Boolean);
  for (const seg of parts) {
    if (seg === "." || seg === ".." || seg.includes("\\\\") || /[\\x00-\\x1f]/.test(seg)) {
      return null;
    }
  }
  return parts.length ? parts : ["index.html"];
}

/**
 * Loads active Service Worker configuration from Cache Storage.
 * @returns {Promise<{ useOpfs: boolean, useSwCache: boolean, swPrecachePath: string }>}
 */
async function loadSwConfig() {
  try {
    const cache = await caches.open(CONFIG_CACHE);
    const res = await cache.match(CONFIG_KEY);
    if (res) {
      const parsed = await res.json();
      return {
        useOpfs: Boolean(parsed.useOpfs),
        useSwCache: Boolean(parsed.useSwCache),
        swPrecachePath: normalizePrecacheDir(parsed.swPrecachePath),
      };
    }
  } catch {}
  return { ...DEFAULT_CONFIG };
}

/**
 * Saves active Service Worker configuration to Cache Storage.
 * @param {Record<string, unknown>} nextCfg
 * @returns {Promise<{ useOpfs: boolean, useSwCache: boolean, swPrecachePath: string }>}
 */
async function saveSwConfig(nextCfg) {
  const clean = {
    useOpfs: Boolean(nextCfg?.useOpfs),
    useSwCache: Boolean(nextCfg?.useSwCache),
    swPrecachePath: normalizePrecacheDir(nextCfg?.swPrecachePath),
  };
  const cache = await caches.open(CONFIG_CACHE);
  await cache.put(
    CONFIG_KEY,
    new Response(JSON.stringify(clean), {
      headers: { "Content-Type": "application/json" },
    })
  );
  return clean;
}

/**
 * Attempts to read a locally edited file from Origin Private File System (OPFS).
 * @param {string} pathname
 * @returns {Promise<Response|null>}
 */
async function readFromOpfs(pathname) {
  if (!navigator?.storage?.getDirectory) return null;
  const sitePath = normalizeUrlToSitePath(pathname);
  const parts = safeSegments(sitePath);
  if (!parts) return null;

  try {
    const root = await navigator.storage.getDirectory();
    let dir = await root.getDirectoryHandle(OPFS_SITE_DIR, { create: false });
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    const file = await fileHandle.getFile();
    const contentType = file.type || guessMime(sitePath);
    return new Response(file, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Woosh-Source": "opfs",
        "X-Woosh-Path": sitePath,
      },
    });
  } catch {
    return null;
  }
}

/**
 * Attempts to read a locally edited file from Cache Storage (\`woosh-sw-edits-v1\`).
 * @param {string} pathname
 * @returns {Promise<Response|null>}
 */
async function readFromEditsCache(pathname) {
  try {
    const sitePath = normalizeUrlToSitePath(pathname);
    const cache = await caches.open(EDITS_CACHE);
    const match = (await cache.match("/" + sitePath)) || (await cache.match(pathname));
    if (!match) return null;

    const headers = new Headers(match.headers);
    headers.set("X-Woosh-Source", "sw-cache");
    headers.set("X-Woosh-Path", sitePath);
    headers.set("Cache-Control", "no-store");
    return new Response(match.body, {
      status: match.status,
      statusText: match.statusText,
      headers,
    });
  } catch {
    return null;
  }
}

/**
 * Discovers files inside the startup precache directory via the built-in Node server
 * endpoint or a static \`manifest.json\` fallback on plain static hosts.
 * @param {string} precacheDir
 * @returns {Promise<{ files: string[], discoveryFailed: boolean }>}
 */
async function discoverPrecacheUrls(precacheDir) {
  const cleanDir = normalizePrecacheDir(precacheDir);
  let hadTransientError = false;

  // 1. Try built-in zero-dep Node server / VPS directory listing endpoint
  try {
    const res = await swFetchWithTimeout(
      \`/_woosh_sw_precache_list?dir=\${encodeURIComponent(cleanDir)}\`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.files)) {
        return {
          files: [...new Set(data.files.filter((f) => typeof f === "string" && f.startsWith("/")))],
          discoveryFailed: false,
        };
      }
    } else if (res.status >= 500 || res.status === 429) {
      hadTransientError = true;
    }
  } catch {
    hadTransientError = true;
  }

  // 2. Fallback to static manifest.json inside the precache folder (Cloudflare Workers / static hosts)
  try {
    const manRes = await swFetchWithTimeout(\`\${cleanDir}/manifest.json\`, { cache: "no-store" });
    if (manRes.ok) {
      const data = await manRes.json();
      const rawList = Array.isArray(data) ? data : (Array.isArray(data?.files) ? data.files : []);
      const files = rawList
        .map((item) => {
          const s = String(item || "").trim();
          if (!s) return "";
          if (s.startsWith("/")) return s;
          return \`\${cleanDir}/\${s.replace(/^\\/+/, "")}\`;
        })
        .filter(Boolean);
      return { files: [...new Set(files)], discoveryFailed: false };
    }
    if (manRes.status >= 500 || manRes.status === 429) {
      hadTransientError = true;
    }
  } catch {
    hadTransientError = true;
  }

  return { files: [], discoveryFailed: hadTransientError };
}

/**
 * Fetches and precaches startup assets from \`precacheDir\` atomically,
 * preserving previously cached entries if discovery or individual asset refreshes fail.
 * @param {string} precacheDir
 * @returns {Promise<{ ok: boolean, dir: string, count: number, files: string[], failed: Array<Object>, preserved?: boolean, discoveryFailed?: boolean }>}
 */
async function warmPrecache(precacheDir) {
  const cleanDir = normalizePrecacheDir(precacheDir);
  const { files, discoveryFailed } = await discoverPrecacheUrls(cleanDir);
  const cache = await caches.open(PRECACHE_CACHE);
  const existingKeys = await cache.keys();

  if (discoveryFailed) {
    return {
      ok: false,
      dir: cleanDir,
      count: existingKeys.length,
      files: existingKeys.map((k) => {
        try { return new URL(k.url).pathname; } catch { return k.url; }
      }),
      failed: [],
      preserved: true,
      discoveryFailed: true,
    };
  }

  const desiredSet = new Set(files);
  const cached = [];
  const failed = [];
  const CONCURRENCY = 4;
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < files.length) {
      const fileUrl = files[nextIdx++];
      try {
        const res = await swFetchWithTimeout(fileUrl, { cache: "no-cache" });
        if (res.ok) {
          const headers = new Headers(res.headers);
          headers.set("X-Woosh-Source", "sw-precache");
          const clone = new Response(await res.arrayBuffer(), {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
          await cache.put(fileUrl, clone);
          cached.push(fileUrl);
        } else {
          failed.push({ url: fileUrl, status: res.status });
        }
      } catch (err) {
        failed.push({ url: fileUrl, error: err?.message || "Network error" });
      }
    }
  }

  if (files.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, files.length) }, () => worker())
    );
  }

  // Prune only stale entries no longer in the manifest; preserve existing cache for failed refreshes
  for (const req of existingKeys) {
    let pathname = req.url;
    try {
      pathname = new URL(req.url).pathname;
    } catch {}
    if (!desiredSet.has(pathname)) {
      await cache.delete(req);
    }
  }

  return {
    ok: failed.length === 0,
    dir: cleanDir,
    count: cached.length,
    files: cached,
    failed,
  };
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cfg = await loadSwConfig();
      await warmPrecache(cfg.swPrecachePath);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const port = event.ports?.[0];
  const reply = (payload) => {
    if (port) port.postMessage(payload);
    else if (event.source?.postMessage) event.source.postMessage(payload);
  };

  const { type, config, precachePath } = event.data || {};

  if (type === "WOOSH_SW_CONFIGURE") {
    event.waitUntil(
      (async () => {
        const prev = await loadSwConfig();
        const saved = await saveSwConfig(config || {});
        let precacheInfo = null;
        if (saved.swPrecachePath !== prev.swPrecachePath || config?.forceWarmPrecache) {
          precacheInfo = await warmPrecache(saved.swPrecachePath);
        }
        reply({ ok: true, config: saved, precacheInfo });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_WARM_PRECACHE") {
    event.waitUntil(
      (async () => {
        const cfg = await loadSwConfig();
        const dir = precachePath ? normalizePrecacheDir(precachePath) : cfg.swPrecachePath;
        if (dir !== cfg.swPrecachePath) {
          await saveSwConfig({ ...cfg, swPrecachePath: dir });
        }
        const info = await warmPrecache(dir);
        reply(info);
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_CLEAR_EDITS") {
    event.waitUntil(
      (async () => {
        await caches.delete(EDITS_CACHE);
        reply({ ok: true });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_CLEAR_PRECACHE") {
    event.waitUntil(
      (async () => {
        await caches.delete(PRECACHE_CACHE);
        reply({ ok: true });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_STATUS") {
    event.waitUntil(
      (async () => {
        const cfg = await loadSwConfig();
        const editsCache = await caches.open(EDITS_CACHE);
        const preCache = await caches.open(PRECACHE_CACHE);
        const editKeys = await editsCache.keys();
        const preKeys = await preCache.keys();
        reply({
          ok: true,
          config: cfg,
          editsCount: editKeys.length,
          precacheCount: preKeys.length,
          precacheFiles: preKeys.map((k) => new URL(k.url).pathname),
        });
      })()
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" && req.method !== "HEAD") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (shouldBypassSw(url.pathname)) {
    return;
  }

  event.respondWith(
    (async () => {
      const cfg = await loadSwConfig();

      if (cfg.useOpfs) {
        const opfsRes = await readFromOpfs(url.pathname);
        if (opfsRes) {
          if (req.method === "HEAD") {
            return new Response(null, { status: 200, headers: opfsRes.headers });
          }
          return opfsRes;
        }
      }

      if (cfg.useSwCache || cfg.useOpfs) {
        const cacheRes = await readFromEditsCache(url.pathname);
        if (cacheRes) {
          if (req.method === "HEAD") {
            return new Response(null, { status: 200, headers: cacheRes.headers });
          }
          return cacheRes;
        }
      }

      const preCache = await caches.open(PRECACHE_CACHE);
      const preRes = (await preCache.match(url.pathname)) || (await preCache.match(req));
      if (preRes) {
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers: preRes.headers });
        }
        return preRes;
      }

      try {
        return await fetch(req);
      } catch {
        return new Response("Offline / Network unavailable", {
          status: 503,
          statusText: "Service Unavailable",
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Woosh-Offline": "1",
          },
        });
      }
    })()
  );
});
`;
}
