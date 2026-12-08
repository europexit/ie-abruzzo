/**
 * @file siteScanner.js
 * @module woosh/cms/lib/siteScanner
 * @description Scans the multi-page static site (source of truth) via directory handle or HTTP crawl,
 * extracts structural rel links and metadata, and caches the site structure in localStorage.
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { resolvePath, readFileFromDir } from "../../lib/fileIO.js";
import { createNSStore } from "../../lib/async-nsstore.js";
import { isRuntimeHeadArtifact } from "./syncMetadata.js";
import {
  getSitemapSequence,
  parseSitemapEntries,
  resolveSitemapXmlFilePath,
} from "../../lib/sitemap-generator.js";
import {
  loadSiteConfig,
  resolveConfiguredSystemFolder,
  resolveConfiguredSitemapUrlPath,
} from "../../lib/siteConfigStore.js";
import { getPendingChanges, readLocalPersistedText } from "../../lib/persistStore.js";
import { fetchWithTimeout, runWithConcurrency } from "../../lib/net.js";
import {
  IGNORED_DIR_NAMES,
  isTextEditablePath,
  sanitizeSitePath,
  resolveSameSiteLink,
  filterEditableSiteFiles,
  getSitemapPathCandidates,
} from "./sourceStudioCore.js";

const siteCacheStore = createNSStore({ storage: localStorage, namespace: "woosh-site-cache" });
const _headSnapshotSessionCache = new Map();

const SNAPSHOT_HEAD_TAGS = new Set(["title", "meta", "link", "base"]);

/**
 * Extracts a compact serializable list of `<head>` metadata tags for cross-page
 * autofill similarity scanning.
 * @param {Document} doc
 * @returns {Array<{ tag: string, attrs: Array<{ name: string, value: string }>, text: string }>}
 */
export function extractHeadTagsSnapshot(doc) {
  if (!doc || !doc.head) return [];
  const tags = [];

  Array.from(doc.head.children).forEach((el) => {
    if (isRuntimeHeadArtifact(el)) return;
    const tag = el.tagName.toLowerCase();
    const typeAttr = (el.getAttribute("type") || "").trim().toLowerCase();
    const isJsonLd = tag === "script" && typeAttr === "application/ld+json";
    if (!SNAPSHOT_HEAD_TAGS.has(tag) && !isJsonLd) return;

    const attrs = Array.from(el.attributes || []).map((a) => ({
      name: a.name,
      value: a.value,
    }));

    let text = "";
    if (tag === "title") {
      text = (el.textContent || "").trim().slice(0, 500);
    } else if (isJsonLd) {
      text = (el.textContent || "").trim().slice(0, 8000);
    }

    tags.push({ tag, attrs, text });
  });

  return tags;
}

/**
 * Reads metadata from a parsed HTML Document or string.
 * @param {Document} doc
 * @param {string} pagePath - Absolute path of the page e.g. "/notizie/index.html"
 * @returns {Object}
 */
export function extractPageInfo(doc, pagePath) {
  const title = doc.title || "";
  const getMeta = (selector) => {
    const el = doc.head?.querySelector(selector);
    return el ? el.getAttribute("content") || "" : "";
  };
  const getRel = (rel) => {
    const el = doc.head?.querySelector(`link[rel="${rel}"]`);
    return el ? el.getAttribute("href") || "" : "";
  };

  const statusMeta = getMeta('meta[name="woosh-status"]');
  const status = statusMeta.toLowerCase() === "draft" ? "draft" : "published";

  return {
    path: pagePath,
    title,
    description: getMeta('meta[name="description"]'),
    up: getRel("up"),
    status,
    headTags: extractHeadTagsSnapshot(doc),
    lastScanned: Date.now(),
  };
}

/**
 * Recursively scans a FileSystemDirectoryHandle to discover all .html files.
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} [currentPath=""]
 * @returns {Promise<Array<{path: string, content: string}>>}
 */
async function scanDirectoryHtmlFiles(dirHandle, currentPath = "") {
  const results = [];
  for await (const entry of dirHandle.values()) {
    const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      // Ignore hidden or system directories like .git or node_modules
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const subResults = await scanDirectoryHtmlFiles(entry, entryPath);
      results.push(...subResults);
    } else if (entry.kind === "file" && (entry.name.endsWith(".html") || entry.name.endsWith(".htm"))) {
      try {
        const file = await entry.getFile();
        const content = await file.text();
        results.push({ path: `/${entryPath}`, content });
      } catch (err) {
        console.warn(`Failed to read file ${entryPath}:`, err);
      }
    }
  }
  return results;
}

/**
 * Crawls the site using HTTP fetch starting from a given root URL or path.
 * @param {string} startPath - e.g. "/index.html" or "/notizie/index.html"
 * @returns {Promise<Map<string, Object>>}
 */
async function crawlSiteViaFetch(startPath = "/index.html") {
  const pages = new Map();
  const queue = [startPath];
  const visited = new Set();
  const parser = new DOMParser();

  while (queue.length > 0) {
    const currentPath = queue.shift();
    if (visited.has(currentPath)) continue;
    visited.add(currentPath);

    try {
      let doc;
      if (window.location.pathname === currentPath || (window.location.pathname === "/" && currentPath === "/index.html")) {
        doc = document;
      } else {
        const res = await fetchWithTimeout(currentPath, { timeoutMs: 6000 });
        if (!res.ok) continue;
        const html = await res.text();
        doc = parser.parseFromString(html, "text/html");
      }

      const info = extractPageInfo(doc, currentPath);
      pages.set(currentPath, info);

      // Add discovered rel link
      if (info.up && !info.up.startsWith("http:") && !info.up.startsWith("https:")) {
        const resolved = "/" + resolvePath(currentPath, info.up);
        if (!visited.has(resolved)) {
          queue.push(resolved);
        }
      }

      // Also scan links inside .woosh-dynamic-indexer-list or navigation lists
      doc.querySelectorAll(".woosh-dynamic-indexer-list a, nav a").forEach((a) => {
        const href = a.getAttribute("href");
        if (href && !href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("#")) {
          const resolved = "/" + resolvePath(currentPath, href);
          if (!visited.has(resolved) && (resolved.endsWith(".html") || resolved.endsWith("/"))) {
            queue.push(resolved);
          }
        }
      });
    } catch (err) {
      console.warn(`Failed to crawl ${currentPath}:`, err);
    }
  }

  return pages;
}

/**
 * Performs a full site scan (preferring the stored local folder handle if available, otherwise crawling via HTTP).
 * Saves the result to localStorage.
 * @returns {Promise<Object>} The cached site object { pages, drafts, lastSync }
 */
export async function scanSite() {
  console.log("🔍 Initiating site scan...");
  const pagesObj = {};
  const drafts = [];
  const dirHandle = await getStoredDirHandle();
  const parser = new DOMParser();

  if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
    console.log("Scanning site via FileSystemDirectoryHandle...");
    const files = await scanDirectoryHtmlFiles(dirHandle);
    for (const file of files) {
      const doc = parser.parseFromString(file.content, "text/html");
      const info = extractPageInfo(doc, file.path);
      pagesObj[file.path] = info;
      if (info.status === "draft") {
        drafts.push(file.path);
      }
    }
  } else {
    console.log("Scanning site via HTTP crawling...");
    const pagesMap = await crawlSiteViaFetch("/index.html");
    // Also include current page if different
    if (!pagesMap.has(window.location.pathname)) {
      const info = extractPageInfo(document, window.location.pathname);
      pagesMap.set(window.location.pathname, info);
    }
    pagesMap.forEach((info, path) => {
      pagesObj[path] = info;
      if (info.status === "draft") {
        drafts.push(path);
      }
    });

    // Merge any existing localStorage tracked drafts that might not be discoverable via crawl
    const existingCache = await getSiteCache();
    if (existingCache && Array.isArray(existingCache.drafts)) {
      existingCache.drafts.forEach((draftPath) => {
        if (!pagesObj[draftPath]) {
          drafts.push(draftPath);
          pagesObj[draftPath] = {
            path: draftPath,
            title: draftPath.split("/").pop(),
            status: "draft",
            lastScanned: Date.now(),
          };
        }
      });
    }
  }

  const cache = {
    pages: pagesObj,
    drafts: Array.from(new Set(drafts)),
    lastSync: Date.now(),
  };

  try {
    await siteCacheStore.setItem("cache", cache);
  } catch (e) {
    console.warn("Failed to write site cache to nsstore:", e);
  }

  console.log(`✅ Site scan complete. Discovered ${Object.keys(pagesObj).length} pages and ${cache.drafts.length} drafts.`);
  return cache;
}

/**
 * Returns the site cache object stored in nsstore.
 * @returns {Promise<Object|null>}
 */
export async function getSiteCache() {
  try {
    return (await siteCacheStore.getItem("cache")) || null;
  } catch (e) {
    return null;
  }
}

/**
 * Registers a new draft path in the site cache atomically using Web Locks.
 * @param {string} draftPath
 * @returns {Promise<void>}
 */
export async function registerDraftInCache(draftPath) {
  try {
    await siteCacheStore.update((storeData = {}) => {
      const cache = storeData.cache || { pages: {}, drafts: [], lastSync: Date.now() };
      if (!Array.isArray(cache.drafts)) cache.drafts = [];
      if (!cache.pages) cache.pages = {};
      if (!cache.drafts.includes(draftPath)) {
        cache.drafts.push(draftPath);
      }
      cache.pages[draftPath] = {
        path: draftPath,
        title: draftPath.split("/").pop(),
        status: "draft",
        lastScanned: Date.now(),
      };
      cache.lastSync = Date.now();
      storeData.cache = cache;
      return storeData;
    });
  } catch (e) {
    console.warn("Failed to register draft in cache:", e);
  }
}

/**
 * Removes a draft from the drafts list in cache once published atomically using Web Locks.
 * @param {string} draftPath
 * @returns {Promise<void>}
 */
export async function markDraftPublishedInCache(draftPath) {
  try {
    await siteCacheStore.update((storeData = {}) => {
      const cache = storeData.cache;
      if (cache) {
        if (Array.isArray(cache.drafts)) {
          cache.drafts = cache.drafts.filter((d) => d !== draftPath);
        }
        if (cache.pages && cache.pages[draftPath]) {
          cache.pages[draftPath].status = "published";
        }
        cache.lastSync = Date.now();
        storeData.cache = cache;
      }
      return storeData;
    });
  } catch (e) {
    console.warn("Failed to mark draft published in cache:", e);
  }
}

/**
 * Normalizes a candidate site link to a pathname starting with `/`.
 * Returns null for external origins, hash links, or CMS-internal tools.
 * @param {string} rawHref
 * @param {{ systemFolder?: string, sitemapPath?: string }} [opts]
 * @returns {string|null}
 */
function normalizeInternalPagePath(rawHref, opts = {}) {
  if (!rawHref || typeof rawHref !== "string") return null;
  const trimmed = rawHref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:")
  ) {
    return null;
  }

  try {
    const base = typeof window !== "undefined" ? window.location.href : "http://localhost/";
    const resolved = new URL(trimmed, base);
    if (typeof window !== "undefined" && resolved.origin !== window.location.origin) {
      return null;
    }
    let pathname = resolved.pathname || "/";
    if (pathname === "/") pathname = "/index.html";
    else if (pathname.endsWith("/")) pathname = `${pathname}index.html`;

    const lower = pathname.toLowerCase();
    if (!lower.endsWith(".html") && !lower.endsWith(".htm")) return null;

    const sysFolder = resolveConfiguredSystemFolder({ systemFolder: opts.systemFolder });
    const sysPrefix = `/${sysFolder.toLowerCase()}`;
    const configuredSitemap = opts.sitemapPath ? String(opts.sitemapPath).toLowerCase() : "";

    // Exclude CMS control panels, internal tooling pages, and sitemap files
    if (
      lower.startsWith(`${sysPrefix}/cms/`) ||
      lower.startsWith(`${sysPrefix}/cached/`) ||
      lower === `${sysPrefix}/sitemap.html` ||
      lower === "/sitemap.html" ||
      (configuredSitemap && lower === configuredSitemap)
    ) {
      return null;
    }
    return pathname;
  } catch {
    return null;
  }
}

/**
 * Gathers metadata & `<head>` tag snapshots across known and peer site pages for
 * the Metadata Autofill scanner. Uses cached entries and lazily fetches any
 * missing HTML pages discovered via sitemap or page navigation links.
 *
 * @param {{ forceRescan?: boolean, maxFetch?: number }} [opts]
 * @returns {Promise<Array<Object>>}
 */
export async function gatherSiteHeadSnapshots({ forceRescan = false, maxFetch = 15 } = {}) {
  const byPath = new Map();
  const siteConfig = await loadSiteConfig().catch(() => null);
  const pathOpts = {
    systemFolder: resolveConfiguredSystemFolder(siteConfig),
    sitemapPath: resolveConfiguredSitemapUrlPath(siteConfig),
  };

  if (forceRescan) {
    _headSnapshotSessionCache.clear();
  } else {
    _headSnapshotSessionCache.forEach((info, path) => {
      byPath.set(path, info);
    });
  }

  // 1. Seed from persistent site cache if not forcing rescan
  if (!forceRescan) {
    const existingCache = await getSiteCache();
    if (existingCache?.pages) {
      Object.entries(existingCache.pages).forEach(([rawPath, info]) => {
        const normPath = normalizeInternalPagePath(rawPath, pathOpts) || rawPath;
        if (!byPath.has(normPath) && info) {
          byPath.set(normPath, { ...info, path: normPath });
        }
      });
    }
  }

  // 2. Discover candidate paths from sitemap + DOM links + current page context
  const candidatePaths = new Set(["/index.html"]);
  try {
    const seq = await getSitemapSequence();
    const activeEntries = Array.isArray(seq) ? seq : (seq?.active || []);
    activeEntries.forEach((entry) => {
      const rawLoc = typeof entry === "string" ? entry : entry?.loc;
      const norm = normalizeInternalPagePath(rawLoc, pathOpts);
      if (norm) candidatePaths.add(norm);
    });
  } catch {}

  if (typeof document !== "undefined") {
    const linkEls = document.querySelectorAll(
      'nav a, header a, footer a, .woosh-dynamic-indexer-list a, jsonld-breadcrumblist a, auto-breadcrumbs a, block-editor a[href$=".html"], link[rel="up"], link[rel="prev"], link[rel="next"], link[rel="alternate"]'
    );
    linkEls.forEach((el) => {
      const norm = normalizeInternalPagePath(el.getAttribute("href"), pathOpts);
      if (norm) candidatePaths.add(norm);
    });
  }

  const currentNormPath =
    typeof window !== "undefined" ? normalizeInternalPagePath(window.location.pathname, pathOpts) : null;

  // 3. Lazily fetch pages that don't yet have `headTags`
  const toFetch = [];
  for (const p of candidatePaths) {
    if (p === currentNormPath) continue;
    const cached = byPath.get(p);
    if (!cached || !Array.isArray(cached.headTags) || cached.headTags.length === 0) {
      toFetch.push(p);
    }
    if (toFetch.length >= maxFetch) break;
  }

  if (toFetch.length > 0 && typeof fetch === "function" && typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const fetchedEntries = await runWithConcurrency(
      toFetch,
      async (pagePath) => {
        try {
          const res = await fetchWithTimeout(pagePath, {
            cache: forceRescan ? "no-cache" : "default",
            timeoutMs: 6000,
          });
          if (!res.ok) return null;
          const ctype = (res.headers?.get("content-type") || "").toLowerCase();
          if (ctype && !ctype.includes("text/html") && !ctype.includes("application/xhtml")) {
            return null;
          }
          const html = await res.text();
          const doc = parser.parseFromString(html, "text/html");
          return extractPageInfo(doc, pagePath);
        } catch {
          return null;
        }
      },
      4
    );

    const newInfos = [];
    for (const info of fetchedEntries) {
      if (info) {
        byPath.set(info.path, info);
        _headSnapshotSessionCache.set(info.path, info);
        newInfos.push(info);
      }
    }

    if (newInfos.length > 0) {
      try {
        await siteCacheStore.update((storeData = {}) => {
          const cache = storeData.cache || { pages: {}, drafts: [], lastSync: Date.now() };
          if (!cache.pages) cache.pages = {};
          for (const info of newInfos) {
            cache.pages[info.path] = info;
          }
          cache.lastSync = Date.now();
          storeData.cache = cache;
          return storeData;
        });
      } catch {}
    }
  }

  return Array.from(byPath.values());
}

/**
 * Recursively collects all editable text file paths inside a connected directory handle.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} [currentPath=""]
 * @param {string[]} [acc=[]]
 * @returns {Promise<string[]>}
 */
async function scanDirectoryTextPaths(dirHandle, currentPath = "", acc = []) {
  for await (const entry of dirHandle.values()) {
    if (IGNORED_DIR_NAMES.has(entry.name) || entry.name.startsWith(".")) continue;
    const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      await scanDirectoryTextPaths(entry, entryPath, acc);
    } else if (entry.kind === "file") {
      const candidate = `/${entryPath}`;
      if (isTextEditablePath(candidate)) {
        acc.push(candidate);
      }
    }
  }
  return acc;
}

/**
 * Discovers all editable text site files (pages, fragments, stylesheets, scripts, XML/JSON configs).
 * Prefers scanning the connected FileSystemDirectoryHandle when permitted, and always merges
 * known sitemap entries, pending local edits, current page assets/fragments, and core config paths.
 *
 * @param {{ additionalPaths?: string[], knownFragments?: string[], query?: string }} [opts]
 * @returns {Promise<{ files: Array<{ path: string, category: string }>, fromDirectory: boolean }>}
 */
export async function listEditableSiteFiles({
  additionalPaths = [],
  knownFragments = [],
  query = "",
} = {}) {
  const discovered = new Set();
  let fromDirectory = false;

  let dirHandle = null;

  // 1. Connected Master Directory recursive scan (all text site files)
  try {
    dirHandle = await getStoredDirHandle();
    if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
      const dirPaths = await scanDirectoryTextPaths(dirHandle);
      dirPaths.forEach((p) => discovered.add(p));
      fromDirectory = true;
    } else {
      dirHandle = null;
    }
  } catch (err) {
    console.warn("Directory text scan warning:", err);
  }

  // 2. Always include core site metadata/config/feed files & sitemap sequence
  const siteConfig = await loadSiteConfig().catch(() => null);
  const sysFolder = resolveConfiguredSystemFolder(siteConfig);
  const sitemapUrl = resolveConfiguredSitemapUrlPath(siteConfig);
  const sitemapXmlUrl = "/" + resolveSitemapXmlFilePath(siteConfig);
  const atomRaw = String(siteConfig?.atom?.path || "feed.xml").trim().replace(/^\/+/, "");
  const atomUrl = "/" + (atomRaw || "feed.xml");

  const baselinePaths = [
    "/index.html",
    sitemapXmlUrl,
    atomUrl,
    sitemapUrl,
    `/${sysFolder}/site/assets/nav.html`,
    `/${sysFolder}/site/assets/footer.html`,
    `/${sysFolder}/site/assets/sidebar.html`,
    `/${sysFolder}/site/assets/site.css`,
    `/${sysFolder}/site/blank/style.css`,
  ];
  baselinePaths.forEach((p) => discovered.add(p));

  if (typeof window !== "undefined") {
    const cur = window.location.pathname;
    const normCur = cur === "/" ? "/index.html" : cur.endsWith("/") ? `${cur}index.html` : cur;
    discovered.add(normCur);
  }

  try {
    const candidates = getSitemapPathCandidates(siteConfig);
    let activeEntries = [];

    for (const candPath of candidates) {
      let html = await readLocalPersistedText(candPath).catch(() => null);
      if (typeof html !== "string" && dirHandle) {
        html = await readFileFromDir(dirHandle, candPath.replace(/^\/+/, "")).catch(() => null);
      }
      if (typeof html !== "string" && typeof fetch === "function") {
        try {
          const res = await fetchWithTimeout(candPath, { cache: "no-store", timeoutMs: 4000 });
          if (res.ok) html = await res.text();
        } catch {}
      }
      if (typeof html === "string") {
        discovered.add(candPath);
        const parsed = parseSitemapEntries(html, sysFolder);
        if (Array.isArray(parsed?.active) && parsed.active.length > 0) {
          activeEntries = parsed.active;
          break;
        }
      }
    }

    if (activeEntries.length === 0) {
      const seq = await getSitemapSequence();
      activeEntries = Array.isArray(seq) ? seq : (seq?.active || []);
    }

    activeEntries.forEach((entry) => {
      const rawLoc = typeof entry === "string" ? entry : entry?.loc;
      const clean = sanitizeSitePath(rawLoc, "/");
      if (clean.ok) discovered.add(clean.path);
    });
  } catch {}

  try {
    const existingCache = await getSiteCache();
    if (existingCache?.pages) {
      Object.keys(existingCache.pages).forEach((p) => {
        const clean = sanitizeSitePath(p, "/");
        if (clean.ok) discovered.add(clean.path);
      });
    }
  } catch {}

  try {
    getPendingChanges().forEach((entry) => {
      if (entry?.path) {
        const clean = sanitizeSitePath(entry.path, "/");
        if (clean.ok) discovered.add(clean.path);
      }
    });
  } catch {}

  // 3. Collect additional explicit paths (page links, CSS @imports, include-html srcs)
  for (const p of additionalPaths) {
    const clean = sanitizeSitePath(p, typeof window !== "undefined" ? window.location.pathname : "/");
    if (clean.ok) discovered.add(clean.path);
  }

  // 4. Live document stylesheet, script, rel="up", and same-site page links
  if (typeof document !== "undefined") {
    document
      .querySelectorAll('link[rel="stylesheet"][href], link[rel="up"][href], script[src], a[href]')
      .forEach((el) => {
        if (el.hasAttribute("data-woosh-artifact") || el.closest("[data-woosh-artifact]")) return;
        const attr = el.getAttribute("href") || el.getAttribute("src");
        const resolved = resolveSameSiteLink(attr, window.location.pathname);
        if (resolved.ok && isTextEditablePath(resolved.path)) {
          discovered.add(resolved.path);
        }
      });
  }

  return {
    files: filterEditableSiteFiles(Array.from(discovered), { query, knownFragments }),
    fromDirectory,
  };
}


