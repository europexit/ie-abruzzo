/**
 * @file swGenerator.js
 * @description Canonical template generator for the root-scoped `/woosh-sw.js` Service Worker.
 *
 * Dual-mode architecture:
 * - Published site: Simple Service Worker caching via configurable `pathPrefixes`
 *   (cache-first in `woosh-site-cache-v1`), checking `/sitemap.html` every 5 minutes
 *   (`300000ms`) and clearing/reloading the entire cache when updated.
 * - Edit mode: Transparent preview layer intercepting GET/HEAD routes to serve
 *   OPFS `woosh-site` staged edits/uploads (or 404 tombstones), plus offline shell
 *   support (`woosh-editor-pwa-v1`) for the installable Editor PWA.
 *
 * @license AGPL-3.0-only
 */

import { getSystemRootPrefix } from "./siteConfigStore.js";

const DEFAULT_SYSTEM_ROOT = getSystemRootPrefix(null, import.meta.url);

export const DEFAULT_CHECK_INTERVAL_MS = 300000;

/**
 * Default configuration baked into a freshly generated `/woosh-sw.js`.
 * @type {Readonly<{
 *   editModeActive: boolean,
 *   pathPrefixes: string[],
 *   precacheUrls: string[],
 *   checkIntervalMs: number
 * }>}
 */
export const DEFAULT_SW_OPTIONS = Object.freeze({
  editModeActive: false,
  pathPrefixes: Object.freeze([`${DEFAULT_SYSTEM_ROOT}/fonts/`, `${DEFAULT_SYSTEM_ROOT}/site/assets/`]),
  precacheUrls: Object.freeze([]),
  checkIntervalMs: DEFAULT_CHECK_INTERVAL_MS,
});

function normalizePrefixList(rawList, fallback = []) {
  const arr = Array.isArray(rawList)
    ? rawList
    : typeof rawList === "string"
      ? rawList.split(/[\n,]+/)
      : fallback;
  const out = [];
  for (const item of arr) {
    let clean = String(item || "").split("?")[0].split("#")[0].trim();
    if (!clean || clean.includes("..") || clean.includes("\\") || /^https?:\/\//i.test(clean)) continue;
    if (!clean.startsWith("/")) clean = "/" + clean;
    clean = clean.replace(/\/{2,}/g, "/");
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

/**
 * Generates the complete, zero-dependency vanilla JavaScript source for `/woosh-sw.js`.
 * Intended to be saved at site root (`/woosh-sw.js`) so its natural origin scope covers `/`
 * with zero special server headers required.
 *
 * @param {Object} [options={}]
 * @param {boolean} [options.editModeActive=false]
 * @param {string[]|string} [options.pathPrefixes]
 * @param {string[]|string} [options.precacheUrls]
 * @param {number} [options.checkIntervalMs=300000]
 * @returns {string}
 */
export function generateRootServiceWorkerScript(options = {}) {
  const pathPrefixes =
    options?.pathPrefixes !== undefined
      ? normalizePrefixList(options.pathPrefixes, [])
      : [...DEFAULT_SW_OPTIONS.pathPrefixes];
  const precacheUrls =
    options?.precacheUrls !== undefined
      ? normalizePrefixList(options.precacheUrls, [])
      : [...DEFAULT_SW_OPTIONS.precacheUrls];
  const checkIntervalMs =
    Number(options?.checkIntervalMs) > 0
      ? Number(options.checkIntervalMs)
      : DEFAULT_SW_OPTIONS.checkIntervalMs;

  const defaultConfig = {
    editModeActive: Boolean(options?.editModeActive),
    pathPrefixes,
    precacheUrls,
    checkIntervalMs,
    sitemapUrl: "/sitemap.html",
  };

  const serializedDefaults = JSON.stringify(defaultConfig, null, 2);

  return `/**
 * @file woosh-sw.js
 * @description Root-scoped Service Worker for WOOSH CMS.
 * - Published site: prefix-based cache-first (\`woosh-site-cache-v1\`) with 5-minute
 *   \`/sitemap.html\` change detection that clears the entire cache & reloads precached assets.
 * - Edit mode: transparent local OPFS staging preview (\`woosh-site\`), route tombstones,
 *   and offline Editor PWA shell (\`woosh-editor-pwa-v1\`).
 * Generated from \`/_WOOSH_/lib/swGenerator.js\`.
 * @license AGPL-3.0-only
 */

const CONFIG_CACHE = "woosh-sw-config-v1";
const SITE_CACHE = "woosh-site-cache-v1";
const EDITOR_CACHE = "woosh-editor-pwa-v1";
const EDITS_CACHE = "woosh-sw-edits-v1";
const TOMBSTONES_CACHE = "woosh-sw-tombstones-v1";

const CONFIG_KEY = "/__woosh_sw_internal__/config.json";
const CHECK_STATE_KEY = "/__woosh_sw_internal__/sitemap-check.json";
const TOMBSTONES_KEY = "/__woosh_sw_internal__/tombstones.json";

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

const EDITOR_SHELL_PREFIXES = [
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/CMS/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/engine/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/lib/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/plugins/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/fonts/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/ionicons/",
  "/${DEFAULT_SYSTEM_ROOT.replace(/^\/+/, "")}/woosh.js",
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
  webmanifest: "application/manifest+json; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  pdf: "application/pdf",
};

let sitemapCheckInFlight = null;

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

function shouldBypassSw(pathname) {
  return BYPASS_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
  );
}

function isEditorShellPath(pathname) {
  return EDITOR_SHELL_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix
  );
}

function guessMime(path) {
  const clean = String(path || "").split("?")[0].split("#")[0];
  const ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";
  return MIME_MAP[ext] || "application/octet-stream";
}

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

function normalizeRawSitePath(pathname) {
  let clean = String(pathname || "/").split("?")[0].split("#")[0].replace(/^\\/+/, "");
  if (!clean || clean.endsWith("/")) return normalizeUrlToSitePath(pathname);
  return clean;
}

function normalizePrefixes(list, fallback = []) {
  const arr = Array.isArray(list) ? list : fallback;
  const out = [];
  for (const item of arr) {
    let clean = String(item || "").split("?")[0].split("#")[0].trim();
    if (!clean || clean.includes("..") || clean.includes("\\\\") || /^https?:\\/\\//i.test(clean)) continue;
    if (!clean.startsWith("/")) clean = "/" + clean;
    clean = clean.replace(/\\/{2,}/g, "/");
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function matchesAnyPrefix(pathname, prefixes) {
  if (!Array.isArray(prefixes) || prefixes.length === 0) return false;
  return prefixes.some((prefix) => prefix && pathname.startsWith(prefix));
}

function safeSegments(sitePath) {
  const parts = String(sitePath || "").split("/").filter(Boolean);
  for (const seg of parts) {
    if (seg === "." || seg === ".." || seg.includes("\\\\") || /[\\x00-\\x1f]/.test(seg)) {
      return null;
    }
  }
  return parts.length ? parts : ["index.html"];
}

function fnvHash(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function extractSitemapSignature(html, headers) {
  const lastMeta = /<meta\\b[^>]*name=["']last-updated["'][^>]*content=["']([^"']*)["'][^>]*>/i.exec(html || "")
    || /<meta\\b[^>]*content=["']([^"']*)["'][^>]*name=["']last-updated["'][^>]*>/i.exec(html || "");
  const etag = headers?.get?.("etag") || "";
  const lastMod = headers?.get?.("last-modified") || "";
  const bodyHash = fnvHash(String(html || ""));
  return [lastMeta?.[1] || "", etag, lastMod, bodyHash].join("|");
}

async function loadSwConfig() {
  try {
    const cache = await caches.open(CONFIG_CACHE);
    const res = await cache.match(CONFIG_KEY);
    if (res) {
      const parsed = await res.json();
      return {
        editModeActive: Boolean(parsed.editModeActive),
        pathPrefixes: Array.isArray(parsed.pathPrefixes)
          ? normalizePrefixes(parsed.pathPrefixes)
          : [...DEFAULT_CONFIG.pathPrefixes],
        precacheUrls: Array.isArray(parsed.precacheUrls)
          ? normalizePrefixes(parsed.precacheUrls)
          : [...DEFAULT_CONFIG.precacheUrls],
        checkIntervalMs:
          Number(parsed.checkIntervalMs) > 0
            ? Number(parsed.checkIntervalMs)
            : DEFAULT_CONFIG.checkIntervalMs,
        sitemapUrl: String(parsed.sitemapUrl || DEFAULT_CONFIG.sitemapUrl || "/sitemap.html"),
      };
    }
  } catch {}
  return {
    editModeActive: Boolean(DEFAULT_CONFIG.editModeActive),
    pathPrefixes: [...DEFAULT_CONFIG.pathPrefixes],
    precacheUrls: [...DEFAULT_CONFIG.precacheUrls],
    checkIntervalMs: DEFAULT_CONFIG.checkIntervalMs,
    sitemapUrl: DEFAULT_CONFIG.sitemapUrl || "/sitemap.html",
  };
}

async function saveSwConfig(nextCfg) {
  const prev = await loadSwConfig();
  const clean = {
    editModeActive:
      nextCfg?.editModeActive !== undefined
        ? Boolean(nextCfg.editModeActive)
        : prev.editModeActive,
    pathPrefixes:
      nextCfg?.pathPrefixes !== undefined
        ? normalizePrefixes(nextCfg.pathPrefixes)
        : prev.pathPrefixes,
    precacheUrls:
      nextCfg?.precacheUrls !== undefined
        ? normalizePrefixes(nextCfg.precacheUrls)
        : prev.precacheUrls,
    checkIntervalMs:
      Number(nextCfg?.checkIntervalMs) > 0
        ? Number(nextCfg.checkIntervalMs)
        : prev.checkIntervalMs,
    sitemapUrl: nextCfg?.sitemapUrl ? String(nextCfg.sitemapUrl) : prev.sitemapUrl,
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

async function loadSitemapCheckState() {
  try {
    const cache = await caches.open(CONFIG_CACHE);
    const res = await cache.match(CHECK_STATE_KEY);
    if (res) return await res.json();
  } catch {}
  return { lastCheckedAt: 0, lastUpdatedSig: "" };
}

async function saveSitemapCheckState(state) {
  const cache = await caches.open(CONFIG_CACHE);
  await cache.put(
    CHECK_STATE_KEY,
    new Response(JSON.stringify(state), {
      headers: { "Content-Type": "application/json" },
    })
  );
}

async function loadTombstonesSet() {
  try {
    const cache = await caches.open(TOMBSTONES_CACHE);
    const res = await cache.match(TOMBSTONES_KEY);
    if (res) {
      const list = await res.json();
      if (Array.isArray(list)) return new Set(list);
    }
  } catch {}
  return new Set();
}

async function saveTombstonesList(list) {
  const clean = Array.from(new Set((Array.isArray(list) ? list : []).map((p) => (String(p).startsWith("/") ? p : "/" + p))));
  const cache = await caches.open(TOMBSTONES_CACHE);
  await cache.put(
    TOMBSTONES_KEY,
    new Response(JSON.stringify(clean), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    })
  );
  return clean;
}

async function isPathTombstoned(pathname) {
  const tombstones = await loadTombstonesSet();
  if (tombstones.size === 0) return false;
  const raw = "/" + normalizeRawSitePath(pathname);
  const norm = "/" + normalizeUrlToSitePath(pathname);
  return tombstones.has(pathname) || tombstones.has(raw) || tombstones.has(norm);
}

async function readOpfsEntryBySitePath(sitePath) {
  if (!navigator?.storage?.getDirectory) return null;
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

async function readFromOpfs(pathname) {
  const rawPath = normalizeRawSitePath(pathname);
  const normPath = normalizeUrlToSitePath(pathname);
  const first = await readOpfsEntryBySitePath(rawPath);
  if (first) return first;
  if (normPath !== rawPath) {
    return await readOpfsEntryBySitePath(normPath);
  }
  return null;
}

async function readFromEditsCache(pathname) {
  try {
    const rawPath = normalizeRawSitePath(pathname);
    const sitePath = normalizeUrlToSitePath(pathname);
    const cache = await caches.open(EDITS_CACHE);
    const match =
      (await cache.match(pathname)) ||
      (await cache.match("/" + rawPath)) ||
      (await cache.match("/" + sitePath));
    if (!match) return null;

    const headers = new Headers(match.headers);
    headers.set("X-Woosh-Source", "sw-cache");
    headers.set("X-Woosh-Path", rawPath);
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

async function warmSitePrecache(urls = [], { resetCache = false } = {}) {
  if (resetCache) {
    await caches.delete(SITE_CACHE);
  }
  const cleanUrls = normalizePrefixes(urls);
  const cache = await caches.open(SITE_CACHE);
  const cached = [];
  const failed = [];
  const CONCURRENCY = 4;
  let idx = 0;

  async function worker() {
    while (idx < cleanUrls.length) {
      const targetUrl = cleanUrls[idx++];
      try {
        const res = await swFetchWithTimeout(targetUrl, { cache: "no-store" });
        if (res.ok) {
          const clone = new Response(await res.arrayBuffer(), {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
          await cache.put(targetUrl, clone);
          cached.push(targetUrl);
        } else {
          failed.push({ url: targetUrl, status: res.status });
        }
      } catch (err) {
        failed.push({ url: targetUrl, error: err?.message || "Network error" });
      }
    }
  }

  if (cleanUrls.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, cleanUrls.length) }, () => worker())
    );
  }

  return {
    ok: failed.length === 0,
    count: cached.length,
    files: cached,
    failed,
  };
}

async function warmEditorShellCache(urls = []) {
  const cleanUrls = normalizePrefixes(urls);
  if (cleanUrls.length === 0) return { ok: true, count: 0, files: [] };
  const cache = await caches.open(EDITOR_CACHE);
  const cached = [];
  const CONCURRENCY = 4;
  let idx = 0;

  async function worker() {
    while (idx < cleanUrls.length) {
      const url = cleanUrls[idx++];
      try {
        const res = await swFetchWithTimeout(url, { cache: "no-cache" });
        if (res.ok) {
          await cache.put(url, res);
          cached.push(url);
        }
      } catch {}
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, cleanUrls.length) }, () => worker())
  );
  return { ok: true, count: cached.length, files: cached };
}

async function maybeCheckSitemapUpdate({ force = false, cfgOverride = null } = {}) {
  if (sitemapCheckInFlight && !force) return sitemapCheckInFlight;

  const task = (async () => {
    const cfg = cfgOverride || (await loadSwConfig());
    const state = await loadSitemapCheckState();
    const now = Date.now();
    const interval = Number(cfg.checkIntervalMs) > 0 ? Number(cfg.checkIntervalMs) : 300000;

    if (!force && state.lastCheckedAt && now - state.lastCheckedAt < interval) {
      return { checked: false, refreshed: false };
    }

    let html = "";
    let sig = "";
    try {
      const res = await swFetchWithTimeout(cfg.sitemapUrl || "/sitemap.html", { cache: "no-store" });
      if (!res.ok) {
        await saveSitemapCheckState({ ...state, lastCheckedAt: now });
        return { checked: true, refreshed: false, status: res.status };
      }
      html = await res.text();
      sig = extractSitemapSignature(html, res.headers);
    } catch {
      await saveSitemapCheckState({ ...state, lastCheckedAt: now });
      return { checked: true, refreshed: false, offline: true };
    }

    if (!state.lastUpdatedSig) {
      await saveSitemapCheckState({ lastCheckedAt: now, lastUpdatedSig: sig });
      return { checked: true, refreshed: false, baseline: true };
    }

    if (sig !== state.lastUpdatedSig) {
      let prevUrls = [];
      try {
        const existingCache = await caches.open(SITE_CACHE);
        const existingKeys = await existingCache.keys();
        prevUrls = existingKeys
          .map((req) => {
            try { return new URL(req.url).pathname; } catch { return ""; }
          })
          .filter(Boolean);
      } catch {}

      await caches.delete(SITE_CACHE);
      const reloadUrls = Array.from(new Set([...(cfg.precacheUrls || []), ...prevUrls]));
      const warmRes = await warmSitePrecache(reloadUrls, { resetCache: false });
      await saveSitemapCheckState({ lastCheckedAt: now, lastUpdatedSig: sig });
      return {
        checked: true,
        refreshed: true,
        cleared: true,
        reloadedCount: warmRes.count,
        files: warmRes.files,
      };
    }

    await saveSitemapCheckState({ lastCheckedAt: now, lastUpdatedSig: sig });
    return { checked: true, refreshed: false };
  })();

  if (!force) {
    sitemapCheckInFlight = task.finally(() => {
      sitemapCheckInFlight = null;
    });
    return sitemapCheckInFlight;
  }
  return task;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cfg = await loadSwConfig();
      if (cfg.precacheUrls.length > 0) {
        await warmSitePrecache(cfg.precacheUrls);
      }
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

  const data = event.data || {};
  const { type, config, tombstones, urls, precacheUrls, resetCache } = data;

  if (type === "WOOSH_SW_CONFIGURE") {
    event.waitUntil(
      (async () => {
        const saved = await saveSwConfig(config || {});
        let precacheInfo = null;
        if (config?.forceWarmPrecache && saved.precacheUrls.length > 0) {
          precacheInfo = await warmSitePrecache(saved.precacheUrls, { resetCache: true });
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
        const nextPrefixes = data.pathPrefixes !== undefined ? normalizePrefixes(data.pathPrefixes) : cfg.pathPrefixes;
        const nextPrecache = precacheUrls !== undefined ? normalizePrefixes(precacheUrls) : cfg.precacheUrls;
        const saved = await saveSwConfig({
          ...cfg,
          pathPrefixes: nextPrefixes,
          precacheUrls: nextPrecache,
        });
        const info = await warmSitePrecache(saved.precacheUrls, { resetCache: Boolean(resetCache) });
        reply({ ...info, pathPrefixes: saved.pathPrefixes, precacheUrls: saved.precacheUrls });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_SYNC_TOMBSTONES") {
    event.waitUntil(
      (async () => {
        const saved = await saveTombstonesList(tombstones || []);
        reply({ ok: true, count: saved.length, tombstones: saved });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_WARM_EDITOR_PWA") {
    event.waitUntil(
      (async () => {
        const info = await warmEditorShellCache(urls || []);
        reply(info);
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_CHECK_SITEMAP_NOW") {
    event.waitUntil(
      (async () => {
        const res = await maybeCheckSitemapUpdate({ force: true });
        reply({ ok: true, ...res });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_CLEAR_EDITS") {
    event.waitUntil(
      (async () => {
        await caches.delete(EDITS_CACHE);
        await saveTombstonesList([]);
        reply({ ok: true });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_CLEAR_PRECACHE") {
    event.waitUntil(
      (async () => {
        await caches.delete(SITE_CACHE);
        reply({ ok: true });
      })()
    );
    return;
  }

  if (type === "WOOSH_SW_STATUS") {
    event.waitUntil(
      (async () => {
        const cfg = await loadSwConfig();
        const checkState = await loadSitemapCheckState();
        const editsCache = await caches.open(EDITS_CACHE);
        const siteCache = await caches.open(SITE_CACHE);
        const editorCache = await caches.open(EDITOR_CACHE);
        const [editKeys, siteKeys, editorKeys] = await Promise.all([
          editsCache.keys(),
          siteCache.keys(),
          editorCache.keys(),
        ]);
        const tombstones = await loadTombstonesSet();
        reply({
          ok: true,
          config: cfg,
          checkState,
          editsCount: editKeys.length,
          tombstonesCount: tombstones.size,
          precacheCount: siteKeys.length,
          precacheFiles: siteKeys.map((k) => new URL(k.url).pathname),
          editorShellCount: editorKeys.length,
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

      // Background 5-minute sitemap freshness check (non-blocking)
      if (!cfg.editModeActive) {
        const checkPromise = maybeCheckSitemapUpdate({ cfgOverride: cfg }).catch(() => {});
        if (typeof event.waitUntil === "function") {
          event.waitUntil(checkPromise);
        }
      }

      // Edit Mode: transparent OPFS staging preview + tombstones + offline Editor PWA shell
      if (cfg.editModeActive) {
        if (await isPathTombstoned(url.pathname)) {
          return new Response(req.method === "HEAD" ? null : "Not Found (staged deletion)", {
            status: 404,
            statusText: "Not Found",
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Woosh-Tombstone": "1",
            },
          });
        }

        const opfsRes = await readFromOpfs(url.pathname);
        if (opfsRes) {
          if (req.method === "HEAD") {
            return new Response(null, { status: 200, headers: opfsRes.headers });
          }
          return opfsRes;
        }

        const cacheRes = await readFromEditsCache(url.pathname);
        if (cacheRes) {
          if (req.method === "HEAD") {
            return new Response(null, { status: 200, headers: cacheRes.headers });
          }
          return cacheRes;
        }

        if (isEditorShellPath(url.pathname)) {
          try {
            const netRes = await fetch(req);
            if (netRes && netRes.ok && req.method === "GET") {
              const editorCache = await caches.open(EDITOR_CACHE);
              editorCache.put(url.pathname, netRes.clone()).catch(() => {});
            }
            return netRes;
          } catch {
            const editorCache = await caches.open(EDITOR_CACHE);
            const cachedShell = (await editorCache.match(url.pathname)) || (await editorCache.match(req));
            if (cachedShell) {
              return req.method === "HEAD"
                ? new Response(null, { status: 200, headers: cachedShell.headers })
                : cachedShell;
            }
          }
        }
      }

      // Published site (and non-staged fallback): cache-first for configured pathPrefixes & precacheUrls
      const isPrefixMatch = matchesAnyPrefix(url.pathname, cfg.pathPrefixes);
      const isPrecacheListed = cfg.precacheUrls.includes(url.pathname);

      if (req.method === "GET" && (isPrefixMatch || isPrecacheListed)) {
        const siteCache = await caches.open(SITE_CACHE);
        const cached = (await siteCache.match(url.pathname)) || (await siteCache.match(req));
        if (cached) {
          return cached;
        }
        try {
          const netRes = await fetch(req);
          if (netRes && netRes.ok) {
            siteCache.put(url.pathname, netRes.clone()).catch(() => {});
          }
          return netRes;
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
      }

      try {
        return await fetch(req);
      } catch {
        // Offline fallback for Editor PWA launch URL or cached site routes
        const editorCache = await caches.open(EDITOR_CACHE);
        const editorMatch = (await editorCache.match(url.pathname)) || (await editorCache.match(req));
        if (editorMatch) return editorMatch;

        const siteCache = await caches.open(SITE_CACHE);
        const siteMatch = (await siteCache.match(url.pathname)) || (await siteCache.match(req));
        if (siteMatch) return siteMatch;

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
