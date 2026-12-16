/**
 * @file idbStore.js
 * @module woosh/lib/idbStore
 * @description IndexedDB storage layer (`woosh-client-db`) for WOOSH CMS.
 * Persists client-side site configuration, discovered site structure,
 * per-page Undo/Redo history across reloads, and OPFS staging baseline metadata.
 * Automatically falls back to in-memory Maps in non-browser/test environments.
 * @license AGPL-3.0-only
 */

export const WOOSH_IDB_NAME = "woosh-client-db";
export const WOOSH_IDB_VERSION = 1;

export const IDB_STORES = Object.freeze({
  SITE_CONFIG: "siteConfig",
  SITE_STRUCTURE: "siteStructure",
  UNDO_HISTORY: "undoHistory",
  STAGING_META: "stagingMeta",
});

const isTestEnv = typeof process !== "undefined" && Boolean(process.versions?.node);

const memoryFallback = isTestEnv
  ? {
      siteConfig: new Map(),
      siteStructure: new Map(),
      undoHistory: new Map(),
      stagingMeta: new Map(),
    }
  : null;

let openDbPromise = null;

/**
 * Resets in-memory fallback stores (primarily for deterministic unit tests).
 */
export function resetIdbMemoryFallbackForTests() {
  if (memoryFallback) {
    memoryFallback.siteConfig.clear();
    memoryFallback.siteStructure.clear();
    memoryFallback.undoHistory.clear();
    memoryFallback.stagingMeta.clear();
  }
  openDbPromise = null;
}

/**
 * Normalizes a page pathname into a canonical per-page Undo/Redo key (e.g., `"/index.html"`).
 * @param {string} [rawPath="/index.html"]
 * @returns {string}
 */
export function normalizeUndoPageKey(rawPath = "/index.html") {
  let clean = String(rawPath || "/").split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/") return "/index.html";
  if (!clean.startsWith("/")) clean = "/" + clean;
  if (clean.endsWith("/")) return `${clean}index.html`;
  const last = clean.split("/").pop();
  if (last && !last.includes(".")) return `${clean}/index.html`;
  return clean;
}

/**
 * Normalizes a staging path relative to site root without mutating extensionless filenames.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeStagingPath(rawPath) {
  let clean = String(rawPath || "").split("?")[0].split("#")[0].trim();
  clean = clean.replace(/^\/+/, "");
  if (!clean) return "index.html";
  if (clean.endsWith("/")) return `${clean}index.html`;
  return clean;
}

/**
 * Opens the `woosh-client-db` IndexedDB database, or returns `null` when unavailable.
 * @returns {Promise<IDBDatabase|null>}
 */
export function openWooshClientDb() {
  if (typeof indexedDB === "undefined" || !indexedDB) {
    return Promise.resolve(null);
  }
  if (openDbPromise) return openDbPromise;

  openDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(WOOSH_IDB_NAME, WOOSH_IDB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(IDB_STORES.SITE_CONFIG)) {
          db.createObjectStore(IDB_STORES.SITE_CONFIG, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(IDB_STORES.SITE_STRUCTURE)) {
          db.createObjectStore(IDB_STORES.SITE_STRUCTURE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(IDB_STORES.UNDO_HISTORY)) {
          db.createObjectStore(IDB_STORES.UNDO_HISTORY, { keyPath: "path" });
        }
        if (!db.objectStoreNames.contains(IDB_STORES.STAGING_META)) {
          db.createObjectStore(IDB_STORES.STAGING_META, { keyPath: "path" });
        }
      };
      req.onsuccess = (event) => {
        const db = event.target.result;
        db.onclose = () => {
          openDbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          openDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        openDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        openDbPromise = null;
        resolve(null);
      };
    } catch {
      openDbPromise = null;
      resolve(null);
    }
  });

  return openDbPromise;
}

async function idbGet(storeName, key) {
  const mem = isTestEnv ? memoryFallback?.[storeName] : null;
  const db = await openWooshClientDb();
  if (!db) {
    if (isTestEnv) return mem?.has(key) ? structuredCloneSafe(mem.get(key)) : null;
    throw new Error("IndexedDB is unavailable in this browser.");
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => {
        const res = req.result ?? null;
        if (res && mem) mem.set(key, res);
        resolve(res);
      };
      req.onerror = () => {
        if (isTestEnv) resolve(mem?.has(key) ? structuredCloneSafe(mem.get(key)) : null);
        else reject(req.error || new Error(`IndexedDB read failed for ${storeName}`));
      };
    } catch (err) {
      if (isTestEnv) resolve(mem?.has(key) ? structuredCloneSafe(mem.get(key)) : null);
      else reject(err);
    }
  });
}

async function idbPut(storeName, key, record) {
  const mem = isTestEnv ? memoryFallback?.[storeName] : null;
  const copy = structuredCloneSafe(record);
  if (mem) mem.set(key, copy);
  const db = await openWooshClientDb();
  if (!db) {
    if (isTestEnv) return true;
    throw new Error("IndexedDB is unavailable in this browser.");
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(copy);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(storeName, key) {
  const mem = isTestEnv ? memoryFallback?.[storeName] : null;
  if (mem) mem.delete(key);
  const db = await openWooshClientDb();
  if (!db) {
    if (isTestEnv) return true;
    throw new Error("IndexedDB is unavailable in this browser.");
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbGetAll(storeName) {
  const mem = isTestEnv ? memoryFallback?.[storeName] : null;
  const db = await openWooshClientDb();
  if (!db) {
    if (isTestEnv) return mem ? Array.from(mem.values()).map((v) => structuredCloneSafe(v)) : [];
    throw new Error("IndexedDB is unavailable in this browser.");
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        if (mem) {
          mem.clear();
          const keyField = storeName === IDB_STORES.UNDO_HISTORY || storeName === IDB_STORES.STAGING_META ? "path" : "id";
          for (const row of rows) {
            if (row && row[keyField] !== undefined) mem.set(row[keyField], row);
          }
        }
        resolve(rows);
      };
      req.onerror = () => {
        if (isTestEnv) resolve(mem ? Array.from(mem.values()) : []);
        else reject(req.error || new Error(`IndexedDB getAll failed for ${storeName}`));
      };
    } catch (err) {
      if (isTestEnv) resolve(mem ? Array.from(mem.values()) : []);
      else reject(err);
    }
  });
}

async function idbClear(storeName) {
  const mem = isTestEnv ? memoryFallback?.[storeName] : null;
  if (mem) mem.clear();
  const db = await openWooshClientDb();
  if (!db) {
    if (isTestEnv) return true;
    throw new Error("IndexedDB is unavailable in this browser.");
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function structuredCloneSafe(value) {
  if (value === null || value === undefined) return value;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {}
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

// ── Site Config Store ────────────────────────────────────────────────────────

/**
 * Persists downloaded site configuration in IndexedDB so the editor operates offline.
 * @param {Object} params
 * @param {Object} params.config
 * @param {string|null} [params.sourcePath="/sitemap.html"]
 * @param {string|null} [params.sitemapHtml=null]
 * @returns {Promise<boolean>}
 */
export async function saveIdbSiteConfig(arg = {}) {
  const isWrapped = arg && typeof arg === "object" && arg.config && typeof arg.config === "object";
  const config = isWrapped ? arg.config : (arg && typeof arg === "object" && !("config" in arg) ? arg : null);
  if (!config || typeof config !== "object") return false;
  const sourcePath = isWrapped && arg.sourcePath ? arg.sourcePath : (config.sitemap?.path || "/sitemap.html");
  const sitemapHtml = isWrapped && typeof arg.sitemapHtml === "string" ? arg.sitemapHtml : null;
  return idbPut(IDB_STORES.SITE_CONFIG, "current", {
    id: "current",
    config,
    sourcePath: sourcePath || "/sitemap.html",
    sitemapHtml,
    updatedAt: Date.now(),
  });
}

/**
 * Reads the persisted site configuration record from IndexedDB.
 * @returns {Promise<{ id: "current", config: Object, sourcePath: string, sitemapHtml: string|null, updatedAt: number }|null>}
 */
export async function getIdbSiteConfig() {
  return idbGet(IDB_STORES.SITE_CONFIG, "current");
}

/**
 * Clears the persisted site configuration record from IndexedDB.
 * @returns {Promise<boolean>}
 */
export async function clearIdbSiteConfig() {
  return idbDelete(IDB_STORES.SITE_CONFIG, "current");
}

// ── Site Structure Store ─────────────────────────────────────────────────────

/**
 * Saves the parsed site structure (active pages, drafts, hierarchy links) in IndexedDB.
 * @param {Object} structure
 * @returns {Promise<boolean>}
 */
export async function saveIdbSiteStructure(structure = {}) {
  const active = Array.isArray(structure.active) ? structure.active : [];
  const drafts = Array.isArray(structure.drafts) ? structure.drafts : [];
  const pagesMap = structure.pagesMap && typeof structure.pagesMap === "object"
    ? structure.pagesMap
    : Object.fromEntries(
        [...active, ...drafts]
          .filter((e) => e?.loc)
          .map((e) => [e.loc, e])
      );

  const allPaths = Array.isArray(structure.allPaths)
    ? structure.allPaths
    : Array.from(new Set([...active, ...drafts].map((e) => e?.loc).filter(Boolean)));

  return idbPut(IDB_STORES.SITE_STRUCTURE, "current", {
    id: "current",
    sitemapPath: structure.sitemapPath || "/sitemap.html",
    lastUpdated: structure.lastUpdated || "",
    active,
    drafts,
    allPaths,
    pagesMap,
    syncedAt: structure.syncedAt || Date.now(),
  });
}

/**
 * Reads the cached site structure from IndexedDB.
 * @returns {Promise<{ id: "current", sitemapPath: string, lastUpdated: string, active: Object[], drafts: Object[], pagesMap: Object, syncedAt: number }|null>}
 */
export async function getIdbSiteStructure() {
  return idbGet(IDB_STORES.SITE_STRUCTURE, "current");
}

/**
 * Clears cached site structure from IndexedDB.
 * @returns {Promise<boolean>}
 */
export async function clearIdbSiteStructure() {
  return idbDelete(IDB_STORES.SITE_STRUCTURE, "current");
}

// ── Per-Page Undo/Redo History Store ─────────────────────────────────────────

/**
 * Loads per-page Undo/Redo stacks and named version snapshots from IndexedDB.
 * @param {string} pagePath
 * @returns {Promise<{ path: string, undoStack: Array, redoStack: Array, versions: Array, updatedAt: number }>}
 */
export async function getIdbPageHistory(pagePath) {
  const key = normalizeUndoPageKey(pagePath);
  const existing = await idbGet(IDB_STORES.UNDO_HISTORY, key);
  if (existing) {
    return {
      path: key,
      undoStack: Array.isArray(existing.undoStack) ? existing.undoStack : [],
      redoStack: Array.isArray(existing.redoStack) ? existing.redoStack : [],
      versions: Array.isArray(existing.versions) ? existing.versions : [],
      updatedAt: Number(existing.updatedAt) || 0,
    };
  }
  return { path: key, undoStack: [], redoStack: [], versions: [], updatedAt: 0 };
}

/**
 * Saves per-page Undo/Redo stacks and snapshots into IndexedDB.
 * @param {string} pagePath
 * @param {{ undoStack?: Array, redoStack?: Array, versions?: Array }} data
 * @returns {Promise<boolean>}
 */
export async function saveIdbPageHistory(pagePath, data = {}) {
  const key = normalizeUndoPageKey(pagePath);
  const existing = await getIdbPageHistory(key);
  const next = {
    path: key,
    undoStack: Array.isArray(data.undoStack) ? data.undoStack : existing.undoStack,
    redoStack: Array.isArray(data.redoStack) ? data.redoStack : existing.redoStack,
    versions: Array.isArray(data.versions) ? data.versions : existing.versions,
    updatedAt: Date.now(),
  };
  return idbPut(IDB_STORES.UNDO_HISTORY, key, next);
}

/**
 * Lists all per-page history records stored in IndexedDB.
 * @returns {Promise<Array<{ path: string, undoStack: Array, redoStack: Array, versions: Array, updatedAt: number }>>}
 */
export async function listAllIdbPageHistories() {
  return idbGetAll(IDB_STORES.UNDO_HISTORY);
}

/**
 * Prunes per-page Undo/Redo/version entries older than `maxAgeMs` across all stored pages.
 * @param {number} maxAgeMs
 * @returns {Promise<number>} Number of pruned snapshot entries.
 */
export async function pruneIdbHistory(maxAgeMs) {
  const now = Date.now();
  const rows = await listAllIdbPageHistories();
  let removed = 0;

  for (const row of rows) {
    if (!row?.path) continue;
    const undo = Array.isArray(row.undoStack) ? row.undoStack : [];
    const redo = Array.isArray(row.redoStack) ? row.redoStack : [];
    const versions = Array.isArray(row.versions) ? row.versions : [];

    const nextUndo = undo.filter((e) => now - (e?.timestamp || 0) < maxAgeMs);
    const nextRedo = redo.filter((e) => now - (e?.timestamp || 0) < maxAgeMs);
    const nextVersions = versions.filter((e) => now - (e?.timestamp || 0) < maxAgeMs);

    const diffCount =
      (undo.length - nextUndo.length) +
      (redo.length - nextRedo.length) +
      (versions.length - nextVersions.length);

    if (diffCount > 0) {
      removed += diffCount;
      if (nextUndo.length === 0 && nextRedo.length === 0 && nextVersions.length === 0) {
        await idbDelete(IDB_STORES.UNDO_HISTORY, row.path);
      } else {
        await idbPut(IDB_STORES.UNDO_HISTORY, row.path, {
          path: row.path,
          undoStack: nextUndo,
          redoStack: nextRedo,
          versions: nextVersions,
          updatedAt: Date.now(),
        });
      }
    }
  }
  return removed;
}

/**
 * Clears all per-page Undo/Redo histories and version snapshots from IndexedDB.
 * @returns {Promise<number>} Count of cleared page history records.
 */
export async function clearAllIdbHistory() {
  const rows = await listAllIdbPageHistories();
  await idbClear(IDB_STORES.UNDO_HISTORY);
  return rows.length;
}

// ── OPFS Staging Metadata Store ──────────────────────────────────────────────

/**
 * Retrieves baseline/status metadata for a staged site path.
 * @param {string} siteRelPath
 * @returns {Promise<Object|null>}
 */
export async function getStagingMeta(siteRelPath) {
  const clean = normalizeStagingPath(siteRelPath);
  return idbGet(IDB_STORES.STAGING_META, clean);
}

/**
 * Inserts or updates staging metadata for a site-relative file path.
 * @param {Object} entry
 * @returns {Promise<Object>}
 */
export async function putStagingMeta(entry = {}) {
  const clean = normalizeStagingPath(entry.path);
  const existing = await getStagingMeta(clean);
  const record = {
    path: clean,
    urlPath: "/" + clean,
    status: entry.status || existing?.status || "modified",
    isBinary: entry.isBinary !== undefined ? Boolean(entry.isBinary) : Boolean(existing?.isBinary),
    contentType: entry.contentType || existing?.contentType || "text/plain; charset=utf-8",
    size: typeof entry.size === "number" ? entry.size : (existing?.size || 0),
    baselineText:
      entry.baselineText !== undefined
        ? entry.baselineText
        : (existing?.baselineText ?? null),
    baselineLoaded:
      entry.baselineLoaded !== undefined
        ? Boolean(entry.baselineLoaded)
        : Boolean(existing?.baselineLoaded),
    updatedAt: entry.updatedAt || Date.now(),
  };
  await idbPut(IDB_STORES.STAGING_META, clean, record);
  return record;
}

/**
 * Deletes staging metadata for a site-relative file path.
 * @param {string} siteRelPath
 * @returns {Promise<boolean>}
 */
export async function deleteStagingMeta(siteRelPath) {
  const clean = normalizeStagingPath(siteRelPath);
  return idbDelete(IDB_STORES.STAGING_META, clean);
}

/**
 * Lists all staged file metadata entries sorted by `updatedAt` descending.
 * @returns {Promise<Array<Object>>}
 */
export async function listAllStagingMeta() {
  const rows = await idbGetAll(IDB_STORES.STAGING_META);
  return rows
    .filter((r) => Boolean(r?.path))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/**
 * Clears all staging metadata entries.
 * @returns {Promise<boolean>}
 */
export async function clearAllStagingMeta() {
  return idbClear(IDB_STORES.STAGING_META);
}

// ── Line-by-Line Diff Helper ─────────────────────────────────────────────────

/**
 * Computes a clean line-level diff between `baselineText` and `stagedText`.
 * Uses bounded LCS around shared prefix/suffix so large HTML files diff quickly.
 *
 * @param {string|null} baselineText
 * @param {string|null} stagedText
 * @param {{ contextLines?: number, maxDiffLines?: number }} [options={}]
 * @returns {{
 *   identical: boolean,
 *   addedLines: number,
 *   removedLines: number,
 *   truncated: boolean,
 *   lines: Array<{ type: "equal"|"add"|"del"|"skip", oldLine: number|null, newLine: number|null, text: string }>
 * }}
 */
export function computeLineDiff(
  baselineText = "",
  stagedText = "",
  { contextLines = 3, maxDiffLines = 600 } = {}
) {
  const aRaw = String(baselineText ?? "").replace(/\r\n/g, "\n");
  const bRaw = String(stagedText ?? "").replace(/\r\n/g, "\n");

  if (aRaw === bRaw) {
    return { identical: true, addedLines: 0, removedLines: 0, truncated: false, lines: [] };
  }

  const aLines = aRaw === "" ? [] : aRaw.split("\n");
  const bLines = bRaw === "" ? [] : bRaw.split("\n");

  // Trim identical prefix and suffix to keep DP matrix tiny on typical page edits
  let prefix = 0;
  while (prefix < aLines.length && prefix < bLines.length && aLines[prefix] === bLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < aLines.length - prefix &&
    suffix < bLines.length - prefix &&
    aLines[aLines.length - 1 - suffix] === bLines[bLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = aLines.slice(prefix, aLines.length - suffix);
  const midB = bLines.slice(prefix, bLines.length - suffix);

  const rawOps = [];
  for (let i = 0; i < prefix; i++) {
    rawOps.push({ type: "equal", oldLine: i + 1, newLine: i + 1, text: aLines[i] });
  }

  const maxMatrixCells = 120000;
  if (midA.length * midB.length <= maxMatrixCells) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        rawOps.push({
          type: "equal",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rawOps.push({ type: "del", oldLine: prefix + i + 1, newLine: null, text: midA[i] });
        i++;
      } else {
        rawOps.push({ type: "add", oldLine: null, newLine: prefix + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      rawOps.push({ type: "del", oldLine: prefix + i + 1, newLine: null, text: midA[i] });
      i++;
    }
    while (j < n) {
      rawOps.push({ type: "add", oldLine: null, newLine: prefix + j + 1, text: midB[j] });
      j++;
    }
  } else {
    // Fallback for huge files: emit deleted middle block followed by added middle block
    for (let i = 0; i < midA.length; i++) {
      rawOps.push({ type: "del", oldLine: prefix + i + 1, newLine: null, text: midA[i] });
    }
    for (let j = 0; j < midB.length; j++) {
      rawOps.push({ type: "add", oldLine: null, newLine: prefix + j + 1, text: midB[j] });
    }
  }

  for (let s = 0; s < suffix; s++) {
    const oldIdx = aLines.length - suffix + s;
    const newIdx = bLines.length - suffix + s;
    rawOps.push({
      type: "equal",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: aLines[oldIdx],
    });
  }

  let addedLines = 0;
  let removedLines = 0;
  const changedIndices = [];
  rawOps.forEach((op, idx) => {
    if (op.type === "add") {
      addedLines++;
      changedIndices.push(idx);
    } else if (op.type === "del") {
      removedLines++;
      changedIndices.push(idx);
    }
  });

  if (changedIndices.length === 0) {
    return { identical: true, addedLines: 0, removedLines: 0, truncated: false, lines: [] };
  }

  // Collapse long unchanged context spans
  const keep = new Uint8Array(rawOps.length);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(rawOps.length - 1, idx + contextLines);
    for (let k = start; k <= end; k++) keep[k] = 1;
  }

  const lines = [];
  let inSkip = false;
  let truncated = false;
  for (let idx = 0; idx < rawOps.length; idx++) {
    if (keep[idx]) {
      inSkip = false;
      lines.push(rawOps[idx]);
      if (lines.length >= maxDiffLines) {
        truncated = true;
        break;
      }
    } else if (!inSkip) {
      inSkip = true;
      lines.push({ type: "skip", oldLine: null, newLine: null, text: "…" });
    }
  }

  return {
    identical: false,
    addedLines,
    removedLines,
    truncated,
    lines,
  };
}
