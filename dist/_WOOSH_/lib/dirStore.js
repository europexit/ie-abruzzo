/**
 * @file dirStore.js
 * @description IndexedDB helper to store and retrieve the File System Access API root directory handle.
 * @license AGPL-3.0-only
 */

const DB_NAME = "woosh-fs-db";
const STORE_NAME = "handles";
const KEY_DIR = "root-dir-handle";

/**
 * Opens or creates the IndexedDB database for Woosh directory handle storage.
 * @returns {Promise<IDBDatabase>}
 */
function getDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Retrieves the stored FileSystemDirectoryHandle from IndexedDB.
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
export async function getStoredDirHandle() {
  if (typeof indexedDB === "undefined" || !indexedDB) {
    return null;
  }
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(KEY_DIR);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn("Failed to get stored dir handle:", err);
    return null;
  }
}

/**
 * Stores a FileSystemDirectoryHandle in IndexedDB.
 * @param {FileSystemDirectoryHandle} handle
 * @returns {Promise<void>}
 */
export async function storeDirHandle(handle) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(handle, KEY_DIR);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * Clears the stored directory handle from IndexedDB.
 * @returns {Promise<void>}
 */
export async function clearStoredDirHandle() {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(KEY_DIR);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * Verifies or requests permission for a directory handle.
 * @param {FileSystemDirectoryHandle} handle
 * @param {boolean} readWrite - Whether readwrite permission is required.
 * @returns {Promise<boolean>}
 */
export async function verifyDirPermission(handle, readWrite = true) {
  if (!handle) return false;
  const options = readWrite ? { mode: "readwrite" } : {};
  try {
    if ((await handle.queryPermission(options)) === "granted") {
      return true;
    }
    if ((await handle.requestPermission(options)) === "granted") {
      return true;
    }
  } catch (err) {
    console.warn("Error verifying directory permission:", err);
  }
  return false;
}

/**
 * Normalizes a relative path inside a directory handle (strips leading/trailing slashes).
 * @param {string} rawPath
 * @returns {string}
 */
function normalizeRelPath(rawPath) {
  return String(rawPath || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

/**
 * Checks whether a file exists at a relative path under a directory handle.
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} relPath
 * @returns {Promise<boolean>}
 */
async function hasFileAtPath(dirHandle, relPath) {
  const clean = normalizeRelPath(relPath);
  if (!dirHandle || !clean) return false;
  const parts = clean.split("/").filter(Boolean);
  if (parts.length === 0) return false;

  try {
    let current = dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i], { create: false });
    }
    await current.getFileHandle(parts[parts.length - 1], { create: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether a subdirectory contains any HTML page (checking preferred filenames first).
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} subdirPath
 * @param {string[]} [preferredFiles=[]]
 * @returns {Promise<boolean>}
 */
async function hasPageInSubdir(dirHandle, subdirPath, preferredFiles = []) {
  const cleanSubdir = normalizeRelPath(subdirPath);
  if (!dirHandle || !cleanSubdir) return false;

  for (const file of preferredFiles) {
    if (await hasFileAtPath(dirHandle, `${cleanSubdir}/${file}`)) {
      return true;
    }
  }

  try {
    let current = dirHandle;
    for (const part of cleanSubdir.split("/").filter(Boolean)) {
      current = await current.getDirectoryHandle(part, { create: false });
    }
    if (typeof current.values === "function") {
      for await (const entry of current.values()) {
        if (entry.kind === "file" && /\.html?$/i.test(entry.name)) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Checks that a connected File System Access API local master directory contains
 * the configured `sitemap.html` file and a page inside the `CMS` or `site`
 * subdirectory of the configured system folder (default `_WOOSH_`).
 *
 * @param {FileSystemDirectoryHandle} dirHandle - Connected root directory handle.
 * @param {Object} [options={}]
 * @param {Object|null} [options.config=null] - Loaded WOOSH site config.
 * @param {string} [options.systemFolder] - Override system folder name (default `_WOOSH_`).
 * @param {string} [options.sitemapHtmlPath] - Override HTML sitemap path (default `sitemap.html`).
 * @returns {Promise<{
 *   ok: boolean,
 *   warnings: string[],
 *   checks: {
 *     sitemapHtml: { path: string, exists: boolean },
 *     cmsOrSitePage: { systemFolder: string, hasCmsPage: boolean, hasSitePage: boolean, exists: boolean }
 *   }
 * }>}
 */
export async function validateMasterDirectory(dirHandle, options = {}) {
  const cfg = options.config || null;
  const systemFolder =
    normalizeRelPath(options.systemFolder || cfg?.systemFolder || "_WOOSH_") || "_WOOSH_";
  const sitemapHtmlPath =
    normalizeRelPath(options.sitemapHtmlPath || cfg?.sitemap?.path || "sitemap.html") ||
    "sitemap.html";

  const [hasSitemapHtml, hasCmsPage, hasSitePage] = await Promise.all([
    hasFileAtPath(dirHandle, sitemapHtmlPath),
    hasPageInSubdir(dirHandle, `${systemFolder}/CMS`, ["config.html"]),
    hasPageInSubdir(dirHandle, `${systemFolder}/site`, ["index.html"]),
  ]);

  const hasCmsOrSitePage = hasCmsPage || hasSitePage;
  const warnings = [];

  if (!hasSitemapHtml) {
    warnings.push(`Could not find "${sitemapHtmlPath}".`);
  }
  if (!hasCmsOrSitePage) {
    warnings.push(`Could not find a page in "${systemFolder}/CMS/" or "${systemFolder}/site/".`);
  }

  return {
    ok: hasSitemapHtml && hasCmsOrSitePage,
    warnings,
    checks: {
      sitemapHtml: { path: sitemapHtmlPath, exists: hasSitemapHtml },
      cmsOrSitePage: {
        systemFolder,
        hasCmsPage,
        hasSitePage,
        exists: hasCmsOrSitePage,
      },
    },
  };
}

