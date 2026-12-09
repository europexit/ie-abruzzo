/**
 * @file persistStore.js
 * @description Unified persistence preferences, OPFS + Service Worker Cache engines,
 * root Service Worker (`/woosh-sw.js`) coordination, and pending-changes publish ledger
 * for WOOSH CMS.
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import { fetchWithRetry, fetchWithTimeout } from "./net.js";

export const PERSIST_PREFS_KEY = "woosh:persistPrefs";
export const PENDING_CHANGES_KEY = "woosh:pendingChanges";
export const OPFS_SITE_DIR = "woosh-site";
export const SW_EDITS_CACHE = "woosh-sw-edits-v1";
export const SW_PRECACHE_CACHE = "woosh-sw-precache-v1";
export const SW_SCRIPT_PATH = "/woosh-sw.js";

const IDB_PAYLOAD_DB = "woosh-persist-payloads";
const IDB_PAYLOAD_STORE = "files";

const DETECTED_SYS_FOLDER = (() => {
  try {
    const pathname = new URL(import.meta.url, "http://localhost/").pathname || "";
    const match = /\/([^/]+)\/lib(?:\/|$)/i.exec(pathname);
    const candidate = match ? match[1].trim() : "";
    if (candidate && candidate !== "." && candidate !== ".." && candidate.toLowerCase() !== "www") {
      return candidate;
    }
  } catch {}
  return "_WOOSH_";
})();

export function getDefaultPrecachePath(systemFolder = DETECTED_SYS_FOLDER) {
  const cleanSys = String(systemFolder || DETECTED_SYS_FOLDER).trim().replace(/^\/+|\/+$/g, "") || "_WOOSH_";
  return `/${cleanSys}/cached`;
}

const DEFAULT_PRECACHE_DIR = getDefaultPrecachePath(DETECTED_SYS_FOLDER);

/**
 * Default persistence configuration used when no saved preferences exist.
 * @type {Readonly<{ useOpfs: boolean, useSwCache: boolean, useDownload: boolean, useFsApi: boolean, swPrecachePath: string }>}
 */
export const DEFAULT_PERSIST_PREFS = Object.freeze({
  useOpfs: false,
  useSwCache: false,
  useDownload: false,
  useFsApi: true,
  swPrecachePath: DEFAULT_PRECACHE_DIR,
});

const MIME_MAP = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  json: "application/json; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
};

const memoryFallbackStorage = new Map();
const memoryPayloads = new Map();
let lastOpfsFallbackAlert = null;
let swSyncInFlight = null;

/**
 * Resolves either a caller-provided Storage adapter, `localStorage`, or an in-memory Map fallback.
 * @param {Storage|null} [overrideStorage=null]
 * @returns {Pick<Storage, "getItem" | "setItem" | "removeItem">}
 */
function getSafeStorage(overrideStorage = null) {
  if (overrideStorage) return overrideStorage;
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      return localStorage;
    }
  } catch {}
  return {
    getItem: (k) => (memoryFallbackStorage.has(k) ? memoryFallbackStorage.get(k) : null),
    setItem: (k, v) => memoryFallbackStorage.set(k, String(v)),
    removeItem: (k) => memoryFallbackStorage.delete(k),
  };
}

/**
 * Normalizes a startup precache directory path with leading slash and no trailing slash.
 * @param {string} [raw="/_WOOSH_/cached"] - Raw directory path.
 * @returns {string} Clean normalized precache directory path.
 */
export function normalizePrecachePath(raw) {
  let clean = String(raw ?? DEFAULT_PRECACHE_DIR).trim();
  if (!clean) return DEFAULT_PRECACHE_DIR;
  if (!clean.startsWith("/")) clean = "/" + clean;
  return clean.replace(/\/+$/, "") || DEFAULT_PRECACHE_DIR;
}

/**
 * Normalizes any URL or site path into a canonical site-relative file path (e.g. `blank/index.html`).
 * @param {string} rawPath - Raw URL pathname or relative file path.
 * @returns {string} Site-relative file path without leading slashes, queries, or hashes.
 */
export function normalizeSiteRelativePath(rawPath) {
  if (!rawPath || rawPath === "/") return "index.html";
  let clean = String(rawPath).split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/") return "index.html";
  clean = clean.replace(/^\/+/, "");
  if (!clean) return "index.html";
  if (clean.endsWith("/")) return `${clean}index.html`;
  const last = clean.split("/").pop();
  if (last && !last.includes(".")) return `${clean}/index.html`;
  return clean;
}

/**
 * Returns the MIME Content-Type string for a site-relative file path.
 * @param {string} sitePath - Target site-relative path.
 * @returns {string} MIME type with charset where applicable.
 */
export function guessContentTypeForPath(sitePath) {
  const clean = String(sitePath || "").split("?")[0].split("#")[0];
  const ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";
  return MIME_MAP[ext] || "text/plain; charset=utf-8";
}

/**
 * Infers the semantic change category for a pending site-relative file path.
 * @param {string} sitePath - Site-relative file path.
 * @returns {"sitemap"|"sitemap-xml"|"feed"|"search-index"|"delete-marker"|"page"|"asset"}
 */
export function inferChangeKind(sitePath) {
  const p = normalizeSiteRelativePath(sitePath);
  if (p === "sitemap.html" || p.endsWith("/sitemap.html")) return "sitemap";
  if (p === "sitemap.xml" || p.endsWith("/sitemap.xml")) return "sitemap-xml";
  if (p === "feed.xml" || p.endsWith(".atom")) return "feed";
  if (p.endsWith("_pm.json") || p.endsWith("-pagemesh.json") || p.startsWith("pagemesh-indexes/") || p.startsWith("indexes/")) return "search-index";
  if (p.endsWith("-todelete.html") || p.endsWith("-todelete.htm")) return "delete-marker";
  if (p.endsWith("index.html")) return "page";
  return p.endsWith(".html") || p.endsWith(".htm") ? "page" : "asset";
}

/**
 * Loads saved persistence preferences from storage, falling back to `DEFAULT_PERSIST_PREFS`.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {{ useOpfs: boolean, useSwCache: boolean, useDownload: boolean, useFsApi: boolean, swPrecachePath: string }}
 */
export function loadPersistPrefs(storage = null) {
  const store = getSafeStorage(storage);
  try {
    const raw = store.getItem(PERSIST_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PERSIST_PREFS };
    const parsed = JSON.parse(raw);
    return {
      useOpfs: Boolean(parsed?.useOpfs),
      useSwCache: Boolean(parsed?.useSwCache),
      useDownload: Boolean(parsed?.useDownload),
      useFsApi: parsed?.useFsApi !== undefined ? Boolean(parsed.useFsApi) : true,
      swPrecachePath: normalizePrecachePath(parsed?.swPrecachePath),
    };
  } catch {
    return { ...DEFAULT_PERSIST_PREFS };
  }
}

/**
 * Sanitizes and persists persistence preferences into storage.
 * @param {Record<string, unknown>} prefs - Partial or complete preference fields.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {{ useOpfs: boolean, useSwCache: boolean, useDownload: boolean, useFsApi: boolean, swPrecachePath: string }}
 */
export function savePersistPrefs(prefs, storage = null) {
  const clean = {
    useOpfs: Boolean(prefs?.useOpfs),
    useSwCache: Boolean(prefs?.useSwCache),
    useDownload: Boolean(prefs?.useDownload),
    useFsApi: prefs?.useFsApi !== undefined ? Boolean(prefs.useFsApi) : false,
    swPrecachePath: normalizePrecachePath(prefs?.swPrecachePath),
  };
  const store = getSafeStorage(storage);
  store.setItem(PERSIST_PREFS_KEY, JSON.stringify(clean));
  return clean;
}

/**
 * Stores the latest OPFS fallback notice message for UI display.
 * @param {string|null} message
 */
export function setLastOpfsFallbackAlert(message) {
  lastOpfsFallbackAlert = message || null;
}

/**
 * Reads the current OPFS fallback notice without clearing it.
 * @returns {string|null}
 */
export function getLastOpfsFallbackAlert() {
  return lastOpfsFallbackAlert;
}

/**
 * Reads and clears the latest OPFS fallback notice.
 * @returns {string|null}
 */
export function consumeLastOpfsFallbackAlert() {
  const msg = lastOpfsFallbackAlert;
  lastOpfsFallbackAlert = null;
  return msg;
}

// ── OPFS Engine ──────────────────────────────────────────────────────────────

/**
 * Validates path segments against directory traversal or control characters.
 * @param {string} cleanPath
 * @returns {string[]}
 */
function validatePathSegments(cleanPath) {
  const parts = cleanPath.split("/").filter(Boolean);
  for (const seg of parts) {
    if (seg === "." || seg === ".." || seg.includes("\\") || /[\x00-\x1f]/.test(seg)) {
      throw new Error(`Invalid site path segment: ${seg}`);
    }
  }
  return parts.length ? parts : ["index.html"];
}

/**
 * Probes whether Origin Private File System (OPFS) writable handles function in this browser.
 * @returns {Promise<{ supported: boolean, reason?: string }>}
 */
export async function probeOpfsSupport() {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== "function"
  ) {
    return {
      supported: false,
      reason: "OPFS (navigator.storage.getDirectory) is unavailable in this browser.",
    };
  }

  try {
    const root = await navigator.storage.getDirectory();
    if (!root || typeof root.getDirectoryHandle !== "function") {
      return { supported: false, reason: "OPFS root directory handle is unavailable." };
    }
    const siteDir = await root.getDirectoryHandle(OPFS_SITE_DIR, { create: true });
    const testFile = await siteDir.getFileHandle(".woosh-opfs-probe", { create: true });
    if (typeof testFile.createWritable !== "function") {
      try {
        await siteDir.removeEntry(".woosh-opfs-probe");
      } catch {}
      return {
        supported: false,
        reason: "OPFS FileSystemFileHandle.createWritable is unsupported in this browser.",
      };
    }
    const writable = await testFile.createWritable();
    await writable.write("ok");
    await writable.close();
    try {
      await siteDir.removeEntry(".woosh-opfs-probe");
    } catch {}
    return { supported: true };
  } catch (err) {
    return {
      supported: false,
      reason: err?.message || "OPFS access was blocked or failed in this browser context.",
    };
  }
}

/**
 * Writes text content to a file inside the OPFS `woosh-site` mirror directory.
 * @param {string} sitePath - Target site path.
 * @param {string} content - Text or HTML payload to write.
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function writeToOpfs(sitePath, content) {
  const cleanPath = normalizeSiteRelativePath(sitePath);
  const parts = validatePathSegments(cleanPath);
  const root = await navigator.storage.getDirectory();
  let dir = await root.getDirectoryHandle(OPFS_SITE_DIR, { create: true });
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
  return { ok: true, path: cleanPath };
}

/**
 * Reads a locally persisted text file from OPFS, or returns `null` when absent.
 * @param {string} sitePath - Target site path.
 * @returns {Promise<string|null>}
 */
export async function readFromOpfs(sitePath) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null;
  const cleanPath = normalizeSiteRelativePath(sitePath);
  const parts = validatePathSegments(cleanPath);
  try {
    const root = await navigator.storage.getDirectory();
    let dir = await root.getDirectoryHandle(OPFS_SITE_DIR, { create: false });
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    const file = await fileHandle.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

/**
 * Recursively deletes all OPFS site preview files stored under `woosh-site`.
 * @returns {Promise<boolean>} True if OPFS storage was cleared.
 */
export async function clearOpfsSite() {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return false;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_SITE_DIR, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes a single file from the OPFS `woosh-site` mirror directory if it exists.
 * @param {string} sitePath - Target site path.
 * @returns {Promise<boolean>} True if an entry was removed.
 */
export async function deleteFromOpfs(sitePath) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return false;
  const cleanPath = normalizeSiteRelativePath(sitePath);
  const parts = validatePathSegments(cleanPath);
  try {
    const root = await navigator.storage.getDirectory();
    let dir = await root.getDirectoryHandle(OPFS_SITE_DIR, { create: false });
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    await dir.removeEntry(parts[parts.length - 1]);
    return true;
  } catch {
    return false;
  }
}

// ── Service Worker Cache Storage Engine ─────────────────────────────────────

/**
 * Writes text content to the `woosh-sw-edits-v1` Cache Storage bucket for preview serving.
 * @param {string} sitePath - Target site path.
 * @param {string} content - Text or HTML payload to cache.
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function writeToSwCache(sitePath, content) {
  if (typeof caches === "undefined") {
    throw new Error("Cache Storage API is not supported in this browser.");
  }
  const cleanPath = normalizeSiteRelativePath(sitePath);
  const cache = await caches.open(SW_EDITS_CACHE);
  const contentType = guessContentTypeForPath(cleanPath);
  const res = new Response(content, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Woosh-Path": cleanPath,
    },
  });
  await cache.put("/" + cleanPath, res);
  return { ok: true, path: cleanPath };
}

/**
 * Reads cached edit content for `sitePath` from `woosh-sw-edits-v1`.
 * @param {string} sitePath - Target site path.
 * @returns {Promise<string|null>}
 */
export async function readFromSwCache(sitePath) {
  if (typeof caches === "undefined") return null;
  const cleanPath = normalizeSiteRelativePath(sitePath);
  try {
    const cache = await caches.open(SW_EDITS_CACHE);
    const match = await cache.match("/" + cleanPath);
    if (!match) return null;
    return await match.text();
  } catch {
    return null;
  }
}

/**
 * Deletes a cached edit entry for `sitePath` from `woosh-sw-edits-v1`.
 * @param {string} sitePath - Target site path.
 * @returns {Promise<boolean>} True if a cache entry was removed.
 */
export async function deleteFromSwCache(sitePath) {
  if (typeof caches === "undefined") return false;
  const cleanPath = normalizeSiteRelativePath(sitePath);
  try {
    const cache = await caches.open(SW_EDITS_CACHE);
    return await cache.delete("/" + cleanPath);
  } catch {
    return false;
  }
}

// ── IndexedDB Local Payload Cache (Supports Batch Publish Across Reloads) ─────

/**
 * Opens the IndexedDB payload store used to stage pending edits across reloads.
 * @returns {Promise<IDBDatabase|null>}
 */
function openPayloadDb() {
  if (typeof indexedDB === "undefined" || !indexedDB) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_PAYLOAD_DB, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_PAYLOAD_STORE)) {
          db.createObjectStore(IDB_PAYLOAD_STORE, { keyPath: "path" });
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Saves local file text into IndexedDB (and memory mirror) for offline/batch publication.
 * @param {string} sitePath - Site-relative file path.
 * @param {string} content - Text payload to store.
 * @returns {Promise<boolean>}
 */
export async function saveLocalPayload(sitePath, content) {
  const cleanPath = normalizeSiteRelativePath(sitePath);
  const text = typeof content === "string" ? content : String(content ?? "");
  memoryPayloads.set(cleanPath, text);
  const db = await openPayloadDb();
  if (!db) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, "readwrite");
      tx.objectStore(IDB_PAYLOAD_STORE).put({
        path: cleanPath,
        content: text,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Reads a staged local payload from memory or IndexedDB.
 * @param {string} sitePath - Site-relative file path.
 * @returns {Promise<string|null>}
 */
export async function readLocalPayload(sitePath) {
  const cleanPath = normalizeSiteRelativePath(sitePath);
  if (memoryPayloads.has(cleanPath)) {
    return memoryPayloads.get(cleanPath);
  }
  const db = await openPayloadDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, "readonly");
      const req = tx.objectStore(IDB_PAYLOAD_STORE).get(cleanPath);
      req.onsuccess = () => resolve(req.result?.content ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Deletes staged local payloads for the given site paths from memory and IndexedDB.
 * @param {string[]} paths - Site-relative file paths.
 * @returns {Promise<void>}
 */
export async function deleteLocalPayloads(paths) {
  const cleanSet = (paths || []).map((p) => normalizeSiteRelativePath(p));
  for (const p of cleanSet) memoryPayloads.delete(p);
  const db = await openPayloadDb();
  if (!db || cleanSet.length === 0) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, "readwrite");
      const store = tx.objectStore(IDB_PAYLOAD_STORE);
      for (const p of cleanSet) store.delete(p);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function clearAllLocalPayloads() {
  memoryPayloads.clear();
  const db = await openPayloadDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, "readwrite");
      tx.objectStore(IDB_PAYLOAD_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

const BINARY_FILE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "ico",
  "avif",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "pdf",
  "zip",
  "tar",
  "gz",
  "7z",
  "rar",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
  "mov",
  "wasm",
  "bin",
  "exe",
  "dll",
  "so",
  "dylib",
  "sqlite",
  "db",
]);

/**
 * Validates and normalizes an arbitrary relative/site path for accessible storage operations
 * (Master Directory, OPFS root, SW Cache, IndexedDB) without blocking root dotfiles
 * or extensionless files, while strictly preventing traversal and control characters.
 *
 * @param {string} rawPath
 * @returns {{ ok: boolean, path?: string, relPath?: string, segments?: string[], error?: string }}
 */
export function sanitizeArbitraryStoragePath(rawPath) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Path is required." };
  }
  if (trimmed.includes("\\") || /[\x00-\x1f]/.test(trimmed)) {
    return { ok: false, error: "Path contains invalid characters." };
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:")
  ) {
    return { ok: false, error: "Only local or same-origin storage paths are allowed." };
  }

  const noQuery = trimmed.split("?")[0].split("#")[0].trim();
  if (!noQuery) {
    return { ok: false, error: "Path is required." };
  }

  const segments = noQuery.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { ok: false, error: "Path must point to a file, not root directory." };
  }

  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg === ".git" || seg === "node_modules") {
      return { ok: false, error: `Unsafe or blocked path segment: "${seg}"` };
    }
  }

  const relPath = segments.join("/");
  return {
    ok: true,
    path: "/" + relPath,
    relPath,
    segments,
  };
}

/**
 * Returns true if a filename/path has a known binary extension.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isLikelyBinaryPath(filePath) {
  const clean = String(filePath || "").split("?")[0].split("#")[0].trim();
  const base = clean.split("/").pop() || "";
  if (!base.includes(".")) return false;
  const ext = base.split(".").pop().toLowerCase();
  return BINARY_FILE_EXTENSIONS.has(ext);
}

/**
 * Inspects a byte sample and MIME type to determine whether content is non-text binary data.
 * @param {Uint8Array|ArrayBuffer|null} bytes
 * @param {string} [filePath=""]
 * @param {string} [contentType=""]
 * @returns {boolean}
 */
export function isLikelyBinaryData(bytes, filePath = "", contentType = "") {
  if (isLikelyBinaryPath(filePath)) return true;
  const ctype = String(contentType || "").toLowerCase();
  if (
    ctype &&
    !ctype.startsWith("text/") &&
    !ctype.includes("json") &&
    !ctype.includes("xml") &&
    !ctype.includes("javascript") &&
    !ctype.includes("ecmascript") &&
    !ctype.includes("svg") &&
    !ctype.includes("x-www-form-urlencoded")
  ) {
    if (
      ctype.startsWith("image/") ||
      ctype.startsWith("audio/") ||
      ctype.startsWith("video/") ||
      ctype.startsWith("font/") ||
      ctype.includes("octet-stream") ||
      ctype.includes("pdf") ||
      ctype.includes("zip")
    ) {
      return true;
    }
  }

  if (bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const sampleLen = Math.min(view.length, 4096);
    for (let i = 0; i < sampleLen; i++) {
      if (view[i] === 0) return true;
    }
  }
  return false;
}

/**
 * Recursively lists files across the entire OPFS root (including `woosh-site` and arbitrary paths).
 * @param {{ maxEntries?: number }} [opts]
 * @returns {Promise<Array<{ path: string, relPath: string, name: string, size: number, lastModified: number, isSiteMirror: boolean }>>}
 */
export async function listOpfsTreeEntries({ maxEntries = 1000 } = {}) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    return [];
  }
  const results = [];
  const root = await navigator.storage.getDirectory();

  async function walk(dirHandle, prefix) {
    for await (const entry of dirHandle.values()) {
      if (results.length >= maxEntries) return;
      if (!entry?.name || entry.name === ".woosh-opfs-probe") continue;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === "directory") {
        await walk(entry, rel);
      } else if (entry.kind === "file") {
        let size = 0;
        let lastModified = 0;
        try {
          const f = await entry.getFile();
          size = f.size;
          lastModified = f.lastModified;
        } catch {}
        results.push({
          path: `/${rel}`,
          relPath: rel,
          name: entry.name,
          size,
          lastModified,
          isSiteMirror: rel === OPFS_SITE_DIR || rel.startsWith(`${OPFS_SITE_DIR}/`),
        });
      }
    }
  }

  await walk(root, "");
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

/**
 * Reads an arbitrary file path from the OPFS root directory hierarchy.
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, path?: string, text?: string, isBinary?: boolean, size?: number, error?: string }>}
 */
export async function readOpfsRawFile(rawPath) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    return { ok: false, error: "OPFS is unavailable in this browser." };
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) return { ok: false, error: clean.error };

  try {
    const root = await navigator.storage.getDirectory();
    let dir = root;
    const parts = clean.segments;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    const fh = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    const file = await fh.getFile();
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (isLikelyBinaryData(bytes, clean.path, file.type)) {
      return {
        ok: true,
        path: clean.path,
        isBinary: true,
        size: file.size,
        contentType: file.type || guessContentTypeForPath(clean.path),
      };
    }
    const text = new TextDecoder().decode(bytes);
    return {
      ok: true,
      path: clean.path,
      isBinary: false,
      size: file.size,
      contentType: file.type || guessContentTypeForPath(clean.path),
      text,
    };
  } catch (err) {
    return { ok: false, error: err?.message || `File not found in OPFS: ${clean.path}` };
  }
}

/**
 * Writes text content to an arbitrary path relative to OPFS root.
 * @param {string} rawPath
 * @param {string} content
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function writeOpfsRawFile(rawPath, content) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    throw new Error("OPFS is unavailable in this browser.");
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) throw new Error(clean.error || "Invalid OPFS path.");
  const root = await navigator.storage.getDirectory();
  let dir = root;
  const parts = clean.segments;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fh.createWritable();
  await writable.write(typeof content === "string" ? content : String(content ?? ""));
  await writable.close();
  return { ok: true, path: clean.path };
}

/**
 * Lists all Cache Storage buckets and their same-origin entry paths.
 * @returns {Promise<Array<{ cacheName: string, entries: Array<{ path: string, url: string, contentType: string }> }>>}
 */
export async function listAllSwCacheBuckets() {
  if (typeof caches === "undefined") return [];
  const names = await caches.keys();
  const buckets = [];
  for (const cacheName of names.sort()) {
    try {
      const cache = await caches.open(cacheName);
      const reqs = await cache.keys();
      const entries = [];
      for (const req of reqs) {
        let entryPath = req.url;
        try {
          const parsed = new URL(req.url);
          if (typeof window !== "undefined" && parsed.origin !== window.location.origin) {
            continue;
          }
          entryPath = parsed.pathname + (parsed.search || "");
        } catch {}
        let contentType = "";
        try {
          const res = await cache.match(req);
          contentType = res?.headers?.get("Content-Type") || guessContentTypeForPath(entryPath);
        } catch {}
        entries.push({
          path: entryPath.startsWith("/") ? entryPath : `/${entryPath}`,
          url: req.url,
          contentType,
        });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      buckets.push({ cacheName, entries });
    } catch {}
  }
  return buckets;
}

/**
 * Reads an entry from a specific Cache Storage bucket.
 * @param {string} cacheName
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, path?: string, text?: string, isBinary?: boolean, contentType?: string, error?: string }>}
 */
export async function readSwCacheEntry(cacheName, rawPath) {
  if (typeof caches === "undefined") {
    return { ok: false, error: "Cache Storage API is unavailable." };
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) return { ok: false, error: clean.error };
  try {
    const cache = await caches.open(cacheName);
    const match = (await cache.match(clean.path)) || (await cache.match(rawPath));
    if (!match) {
      return { ok: false, error: `Not found in cache "${cacheName}": ${clean.path}` };
    }
    const contentType = match.headers?.get("Content-Type") || guessContentTypeForPath(clean.path);
    const buf = await match.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (isLikelyBinaryData(bytes, clean.path, contentType)) {
      return {
        ok: true,
        path: clean.path,
        isBinary: true,
        size: bytes.byteLength,
        contentType,
      };
    }
    return {
      ok: true,
      path: clean.path,
      isBinary: false,
      size: bytes.byteLength,
      contentType,
      text: new TextDecoder().decode(bytes),
    };
  } catch (err) {
    return { ok: false, error: err?.message || `Failed to read from cache "${cacheName}"` };
  }
}

/**
 * Writes text content into a specific Cache Storage bucket.
 * @param {string} cacheName
 * @param {string} rawPath
 * @param {string} content
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function writeSwCacheEntry(cacheName, rawPath, content) {
  if (typeof caches === "undefined") {
    throw new Error("Cache Storage API is unavailable.");
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) throw new Error(clean.error || "Invalid cache path.");
  const cache = await caches.open(cacheName);
  const contentType = guessContentTypeForPath(clean.path);
  const res = new Response(typeof content === "string" ? content : String(content ?? ""), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Woosh-Path": clean.relPath,
    },
  });
  await cache.put(clean.path, res);
  return { ok: true, path: clean.path };
}

/**
 * Lists all keys stored in the IndexedDB payload cache + in-memory mirror.
 * @returns {Promise<Array<{ path: string, relPath: string, size: number, updatedAt: number }>>}
 */
export async function listLocalPayloadEntries() {
  const byRel = new Map();
  for (const [k, v] of memoryPayloads.entries()) {
    const rel = String(k).replace(/^\/+/, "");
    byRel.set(rel, {
      path: "/" + rel,
      relPath: rel,
      size: new TextEncoder().encode(String(v ?? "")).byteLength,
      updatedAt: 0,
    });
  }

  const db = await openPayloadDb();
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_PAYLOAD_STORE, "readonly");
        const req = tx.objectStore(IDB_PAYLOAD_STORE).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          for (const row of rows) {
            if (!row?.path) continue;
            const rel = String(row.path).replace(/^\/+/, "");
            byRel.set(rel, {
              path: "/" + rel,
              relPath: rel,
              size: new TextEncoder().encode(String(row.content ?? "")).byteLength,
              updatedAt: row.updatedAt || 0,
            });
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return Array.from(byRel.values()).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Reads an arbitrary payload key directly from IndexedDB/memory without altering extensionless names.
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, path?: string, text?: string, isBinary?: boolean, error?: string }>}
 */
export async function readRawLocalPayload(rawPath) {
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) return { ok: false, error: clean.error };
  const key = clean.relPath;

  const tryReadKey = async (k) => {
    if (memoryPayloads.has(k)) return memoryPayloads.get(k);
    const db = await openPayloadDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_PAYLOAD_STORE, "readonly");
        const req = tx.objectStore(IDB_PAYLOAD_STORE).get(k);
        req.onsuccess = () => resolve(req.result?.content ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  };

  let text = await tryReadKey(key);
  if (text === null) text = await tryReadKey(clean.path);
  if (text === null) {
    return { ok: false, error: `Key not found in IndexedDB payloads: ${clean.path}` };
  }
  const str = String(text);
  return {
    ok: true,
    path: clean.path,
    isBinary: false,
    text: str,
  };
}

/**
 * Saves an arbitrary payload key into IndexedDB/memory without mangling extensionless filenames.
 * @param {string} rawPath
 * @param {string} content
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function saveRawLocalPayload(rawPath, content) {
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) throw new Error(clean.error || "Invalid IndexedDB key.");
  const key = clean.relPath;
  const text = typeof content === "string" ? content : String(content ?? "");
  memoryPayloads.set(key, text);
  const db = await openPayloadDb();
  if (!db) return { ok: true, path: clean.path };
  const saved = await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_PAYLOAD_STORE, "readwrite");
      tx.objectStore(IDB_PAYLOAD_STORE).put({
        path: key,
        content: text,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  return { ok: saved, path: clean.path };
}

/**
 * Reads locally persisted text for a site-relative path across OPFS, SW Cache, and IDB.
 * Returns `null` if no local override exists.
 * @param {string} sitePath - Target site-relative path.
 * @returns {Promise<string|null>}
 */
export async function readLocalPersistedText(sitePath) {
  const fromOpfs = await readFromOpfs(sitePath);
  if (typeof fromOpfs === "string") return fromOpfs;

  const fromCache = await readFromSwCache(sitePath);
  if (typeof fromCache === "string") return fromCache;

  const fromIdb = await readLocalPayload(sitePath);
  if (typeof fromIdb === "string") return fromIdb;

  return null;
}

// ── Pending Changes Publish Ledger ───────────────────────────────────────────

function dispatchPendingEvent(items) {
  if (typeof document !== "undefined" && typeof CustomEvent === "function") {
    document.dispatchEvent(
      new CustomEvent("woosh:pending-changes-updated", {
        bubbles: true,
        composed: true,
        detail: { count: items.length, items },
      })
    );
  }
}

/**
 * Lists locally edited files awaiting batch publication, sorted most recent first.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {Array<{ path: string, kind: string, size: number, contentType: string, targets: string[], updatedAt: number }>}
 */
export function getPendingChanges(storage = null) {
  const store = getSafeStorage(storage);
  try {
    const raw = store.getItem(PENDING_CHANGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

/**
 * Adds or updates a pending change entry in the publication ledger and emits `woosh:pending-changes-updated`.
 * @param {Object} entry
 * @param {string} entry.path - Site-relative file path.
 * @param {string} [entry.kind] - Change classification.
 * @param {string} [entry.content] - File text used to compute byte size when `size` is omitted.
 * @param {number} [entry.size] - Explicit byte length.
 * @param {string[]} [entry.targets=[]] - Persistence targets written.
 * @param {string} [entry.contentType] - MIME Content-Type override.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {Array<{ path: string, kind: string, size: number, contentType: string, targets: string[], updatedAt: number }>}
 */
export function recordPendingChange(
  { path, kind, content, size, targets = [], contentType } = {},
  storage = null
) {
  const cleanPath = normalizeSiteRelativePath(path);
  const computedSize =
    typeof size === "number"
      ? size
      : typeof content === "string"
        ? new TextEncoder().encode(content).byteLength
        : 0;
  const resolvedKind = kind || inferChangeKind(cleanPath);
  const resolvedType = contentType || guessContentTypeForPath(cleanPath);

  const items = getPendingChanges(storage);
  const idx = items.findIndex((item) => normalizeSiteRelativePath(item.path) === cleanPath);
  const entry = {
    path: cleanPath,
    kind: resolvedKind,
    size: computedSize,
    contentType: resolvedType,
    targets: Array.from(new Set(Array.isArray(targets) ? targets : [])),
    updatedAt: Date.now(),
  };

  if (idx !== -1) {
    items[idx] = entry;
  } else {
    items.unshift(entry);
  }

  const store = getSafeStorage(storage);
  store.setItem(PENDING_CHANGES_KEY, JSON.stringify(items));
  dispatchPendingEvent(items);
  return items;
}

/**
 * Removes specific paths from the pending changes queue and deletes their staged payloads.
 * @param {string[]} paths - Paths to clear from the ledger.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {Promise<Array<{ path: string, kind: string, size: number, contentType: string, targets: string[], updatedAt: number }>>}
 */
export async function removePendingChanges(paths, storage = null) {
  const cleanTargets = new Set((paths || []).map((p) => normalizeSiteRelativePath(p)));
  const items = getPendingChanges(storage).filter(
    (item) => !cleanTargets.has(normalizeSiteRelativePath(item.path))
  );
  const store = getSafeStorage(storage);
  store.setItem(PENDING_CHANGES_KEY, JSON.stringify(items));
  await deleteLocalPayloads(Array.from(cleanTargets));
  dispatchPendingEvent(items);
  return items;
}

/**
 * Clears all pending changes from the ledger and purges staged local payloads.
 * @param {Storage|null} [storage=null] - Optional Storage backend override.
 * @returns {Promise<Array>}
 */
export async function clearPendingChanges(storage = null) {
  const store = getSafeStorage(storage);
  store.setItem(PENDING_CHANGES_KEY, "[]");
  await clearAllLocalPayloads();
  dispatchPendingEvent([]);
  return [];
}

/**
 * Resolves the latest persisted bytes/text for a pending file before batch publication.
 * Order: OPFS -> SW Cache -> IndexedDB payload store -> connected FS API folder -> network fetch.
 * @param {string} sitePath - Target site-relative path.
 * @returns {Promise<string>}
 */
export async function getPendingFileContent(sitePath) {
  const cleanPath = normalizeSiteRelativePath(sitePath);

  const fromLocal = await readLocalPersistedText(cleanPath);
  if (typeof fromLocal === "string") return fromLocal;

  try {
    const dirHandle = await getStoredDirHandle();
    if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
      const parts = cleanPath.split("/").filter(Boolean);
      let dir = dirHandle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i], { create: false });
      }
      const fh = await dir.getFileHandle(parts[parts.length - 1], { create: false });
      const file = await fh.getFile();
      return await file.text();
    }
  } catch {}

  if (typeof fetch === "function") {
    try {
      const res = await fetchWithRetry("/" + cleanPath, {
        cache: "no-store",
        timeoutMs: 8000,
        retries: 1,
      });
      if (res.ok) {
        return await res.text();
      }
    } catch {}
  }

  throw new Error(`Could not load content for pending file "${cleanPath}".`);
}

// ── Service Worker Registration & Messaging ──────────────────────────────────

/**
 * Checks whether `/woosh-sw.js` exists at site root (`/`) without registering or emitting custom headers.
 * @param {(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>} [fetchImpl] - Optional fetch override for tests.
 * @returns {Promise<{ exists: boolean, status?: number }>}
 */
export async function probeRootServiceWorkerScript(fetchImpl = null) {
  const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) {
    return { exists: false };
  }
  try {
    const res = await fetchWithTimeout(SW_SCRIPT_PATH, {
      method: "HEAD",
      cache: "no-store",
      timeoutMs: 4000,
      fetchImpl: doFetch,
    });
    return { exists: Boolean(res?.ok), status: res?.status };
  } catch {
    return { exists: false };
  }
}

function sendSwMessage(targetSw, message, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!targetSw) {
      resolve(null);
      return;
    }
    try {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.onmessage = null;
        resolve({ ok: false, timedOut: true, error: `Service Worker message timed out after ${timeoutMs}ms` });
      }, timeoutMs);
      channel.port1.onmessage = (e) => {
        clearTimeout(timer);
        resolve(e.data || { ok: true });
      };
      targetSw.postMessage(message, [channel.port2]);
    } catch {
      resolve(null);
    }
  });
}

async function getActiveServiceWorker({ registerIfMissing = true } = {}) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false, sw: null, reg: null, scriptMissing: false };
  }

  let reg = await navigator.serviceWorker.getRegistration("/");
  if (!reg && registerIfMissing) {
    const scriptProbe = await probeRootServiceWorkerScript();
    if (!scriptProbe.exists) {
      return { supported: true, sw: null, reg: null, scriptMissing: true };
    }
    try {
      reg = await navigator.serviceWorker.register(SW_SCRIPT_PATH, { scope: "/" });
    } catch (err) {
      return {
        supported: true,
        sw: null,
        reg: null,
        scriptMissing: true,
        error: err?.message || "Failed to register /woosh-sw.js",
      };
    }
  }
  if (!reg) {
    return { supported: true, sw: null, reg: null, scriptMissing: false };
  }

  if (navigator.serviceWorker.controller) {
    return { supported: true, sw: navigator.serviceWorker.controller, reg, scriptMissing: false };
  }

  const readyReg = await navigator.serviceWorker.ready;
  const sw = readyReg.active || readyReg.waiting || readyReg.installing || navigator.serviceWorker.controller;
  return { supported: true, sw, reg: readyReg, scriptMissing: false };
}

/**
 * Synchronizes active persistence preferences with the root `/woosh-sw.js` Service Worker.
 * Gracefully reports `scriptMissing: true` when `/woosh-sw.js` is absent at site root.
 * @param {Record<string, unknown>|null} [prefsOverride=null] - Explicit config overrides.
 * @returns {Promise<{
 *   supported: boolean,
 *   active?: boolean,
 *   controlling?: boolean,
 *   scriptMissing?: boolean,
 *   fallbackReason?: string|null,
 *   effectiveConfig?: { useOpfs: boolean, useSwCache: boolean, swPrecachePath: string },
 *   precacheInfo?: Record<string, unknown>|null
 * }>}
 */
export async function syncServiceWorkerWithPrefs(prefsOverride = null) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false };
  }

  if (swSyncInFlight && !prefsOverride) {
    return swSyncInFlight;
  }

  const run = (async () => {
    const rawPrefs = prefsOverride || loadPersistPrefs();
    let useOpfs = Boolean(rawPrefs.useOpfs);
    let useSwCache = Boolean(rawPrefs.useSwCache);
    const swPrecachePath = normalizePrecachePath(rawPrefs.swPrecachePath);
    let fallbackReason = null;

    if (useOpfs) {
      const probe = await probeOpfsSupport();
      if (!probe.supported) {
        useOpfs = false;
        useSwCache = true;
        fallbackReason = probe.reason;
        setLastOpfsFallbackAlert(
          `OPFS is unavailable (${probe.reason}). Automatically using Service Worker Cache only.`
        );
      }
    }

    const shouldEnableSw = useOpfs || useSwCache;
    const { supported, sw, reg, scriptMissing } = await getActiveServiceWorker({
      registerIfMissing: shouldEnableSw,
    });

    if (!supported || !sw) {
      return {
        supported,
        active: false,
        scriptMissing: Boolean(scriptMissing),
        fallbackReason,
        effectiveConfig: { useOpfs, useSwCache, swPrecachePath },
      };
    }

    const res = await sendSwMessage(sw, {
      type: "WOOSH_SW_CONFIGURE",
      config: { useOpfs, useSwCache, swPrecachePath },
    });

    return {
      supported: true,
      active: Boolean(reg),
      controlling: Boolean(navigator.serviceWorker.controller),
      scriptMissing: false,
      fallbackReason,
      effectiveConfig: res?.config || { useOpfs, useSwCache, swPrecachePath },
      precacheInfo: res?.precacheInfo || null,
    };
  })();

  if (!prefsOverride) {
    swSyncInFlight = run.finally(() => {
      swSyncInFlight = null;
    });
    return swSyncInFlight;
  }

  return run;
}

/**
 * Triggers startup asset precaching on the root `/woosh-sw.js` Service Worker.
 * @param {string|null} [precachePath=null] - Precache folder path override.
 * @returns {Promise<{ ok: boolean, dir: string, count: number, files: string[] }>}
 */
export async function warmSwPrecache(precachePath = null) {
  const prefs = loadPersistPrefs();
  const dir = normalizePrecachePath(precachePath || prefs.swPrecachePath);
  const { supported, sw, scriptMissing } = await getActiveServiceWorker({ registerIfMissing: true });
  if (!supported) {
    throw new Error("Service Workers are not supported in this browser.");
  }
  if (scriptMissing) {
    throw new Error('Root Service Worker /woosh-sw.js not found at site root. Use "Regenerate /woosh-sw.js" below.');
  }
  if (!sw) {
    throw new Error("Service Worker is not active yet.");
  }
  const res = await sendSwMessage(sw, {
    type: "WOOSH_SW_WARM_PRECACHE",
    precachePath: dir,
  });
  return res || { ok: false, dir, count: 0, files: [] };
}

/**
 * Probes all browser persistence capabilities (OPFS, SW Cache, Download, File System Access API).
 * @returns {Promise<{
 *   opfs: { supported: boolean, reason: string|null, fallbackAvailable: boolean },
 *   swCache: { supported: boolean, reason: string|null },
 *   download: { supported: boolean, reason: string|null },
 *   fsApi: { supported: boolean, dirPickerSupported: boolean, savePickerSupported: boolean, reason: string|null }
 * }>}
 */
export async function probeAllPersistenceCapabilities() {
  const isSecure = typeof window === "undefined" ? true : window.isSecureContext !== false;
  const hasSw = typeof navigator !== "undefined" && "serviceWorker" in navigator;
  const hasCaches = typeof caches !== "undefined";
  const hasDownload =
    typeof Blob !== "undefined" &&
    typeof document !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function";

  const hasDirPicker = typeof window !== "undefined" && "showDirectoryPicker" in window;
  const hasSavePicker = typeof window !== "undefined" && "showSaveFilePicker" in window;

  const opfsProbe = await probeOpfsSupport();

  const swCacheSupported = Boolean(isSecure && hasSw && hasCaches);
  let swCacheReason = null;
  if (!isSecure) swCacheReason = "Requires HTTPS or localhost secure context";
  else if (!hasSw) swCacheReason = "Service Worker API unavailable";
  else if (!hasCaches) swCacheReason = "Cache Storage API unavailable";

  const fsSupported = Boolean(isSecure && (hasDirPicker || hasSavePicker));
  let fsReason = null;
  if (!isSecure) fsReason = "Requires HTTPS or localhost secure context";
  else if (!hasDirPicker && !hasSavePicker) {
    fsReason = "File System Access API (showDirectoryPicker) is unsupported in this browser";
  } else if (!hasDirPicker) {
    fsReason = "Directory picker unavailable; single-file save picker only";
  }

  return {
    opfs: {
      supported: opfsProbe.supported,
      reason: opfsProbe.reason || null,
      fallbackAvailable: swCacheSupported,
    },
    swCache: {
      supported: swCacheSupported,
      reason: swCacheReason,
    },
    download: {
      supported: hasDownload,
      reason: hasDownload ? null : "Blob download URLs unavailable",
    },
    fsApi: {
      supported: fsSupported,
      dirPickerSupported: Boolean(isSecure && hasDirPicker),
      savePickerSupported: Boolean(isSecure && hasSavePicker),
      reason: fsReason,
    },
  };
}

/**
 * Clears startup precached assets stored by the root Service Worker.
 * @returns {Promise<{ cleared: boolean, cacheCleared: boolean }>}
 */
export async function clearSwPrecache() {
  let cacheCleared = false;
  if (typeof caches !== "undefined") {
    cacheCleared = await caches.delete(SW_PRECACHE_CACHE);
  }
  const { sw } = await getActiveServiceWorker({ registerIfMissing: false });
  if (sw) {
    await sendSwMessage(sw, { type: "WOOSH_SW_CLEAR_PRECACHE" });
  }
  return { cleared: true, cacheCleared };
}

/**
 * Clears locally stored OPFS and Service Worker Cache preview edits.
 * @returns {Promise<{ opfsCleared: boolean, cacheCleared: boolean }>}
 */
export async function clearLocalPreviewEdits() {
  const opfsCleared = await clearOpfsSite();
  let cacheCleared = false;
  if (typeof caches !== "undefined") {
    cacheCleared = await caches.delete(SW_EDITS_CACHE);
  }
  const { sw } = await getActiveServiceWorker({ registerIfMissing: false });
  if (sw) {
    await sendSwMessage(sw, { type: "WOOSH_SW_CLEAR_EDITS" });
  }
  return { opfsCleared, cacheCleared };
}

/**
 * Queries root Service Worker registration, presence at `/woosh-sw.js`, and active cache counts.
 * @returns {Promise<{
 *   supported: boolean,
 *   registered: boolean,
 *   controlling?: boolean,
 *   scriptMissing?: boolean,
 *   config?: { useOpfs: boolean, useSwCache: boolean, swPrecachePath: string },
 *   editsCount?: number,
 *   precacheCount?: number,
 *   precacheFiles?: string[]
 * }>}
 */
export async function getSwStatus() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false, registered: false, scriptMissing: false };
  }
  const reg = await navigator.serviceWorker.getRegistration("/");
  if (!reg) {
    const scriptProbe = await probeRootServiceWorkerScript();
    return {
      supported: true,
      registered: false,
      controlling: false,
      scriptMissing: !scriptProbe.exists,
    };
  }
  const sw = reg.active || navigator.serviceWorker.controller;
  if (!sw) {
    return { supported: true, registered: true, controlling: false, scriptMissing: false };
  }
  const status = await sendSwMessage(sw, { type: "WOOSH_SW_STATUS" });
  return {
    supported: true,
    registered: true,
    controlling: Boolean(navigator.serviceWorker.controller),
    scriptMissing: false,
    ...(status || {}),
  };
}
