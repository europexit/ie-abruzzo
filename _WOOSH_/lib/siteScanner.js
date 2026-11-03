/**
 * @file siteScanner.js
 * @description Scans the multi-page static site (the source of truth) either via directory handle or HTTP fetch crawling,
 * extracts structural rel links and metadata, and caches the site structure in localStorage.
 */

import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import { readFileFromDir, resolvePath } from "./fileIO.js";

const CACHE_KEY = "woosh-site-cache";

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
    prev: getRel("prev"),
    next: getRel("next"),
    status,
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
        const res = await fetch(currentPath);
        if (!res.ok) continue;
        const html = await res.text();
        doc = parser.parseFromString(html, "text/html");
      }

      const info = extractPageInfo(doc, currentPath);
      pages.set(currentPath, info);

      // Add discovered rel links
      [info.up, info.prev, info.next].forEach((relHref) => {
        if (relHref && !relHref.startsWith("http:") && !relHref.startsWith("https:")) {
          const resolved = "/" + resolvePath(currentPath, relHref);
          if (!visited.has(resolved)) {
            queue.push(resolved);
          }
        }
      });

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
    const existingCache = getSiteCache();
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
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (e) {
    console.warn("Failed to write site cache to localStorage:", e);
  }

  console.log(`✅ Site scan complete. Discovered ${Object.keys(pagesObj).length} pages and ${cache.drafts.length} drafts.`);
  return cache;
}

/**
 * Returns the site cache object stored in localStorage.
 * @returns {Object|null}
 */
export function getSiteCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

/**
 * Registers a new draft path in the site cache.
 * @param {string} draftPath
 */
export function registerDraftInCache(draftPath) {
  const cache = getSiteCache() || { pages: {}, drafts: [], lastSync: Date.now() };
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
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (e) {}
}

/**
 * Removes a draft from the drafts list in cache once published.
 * @param {string} draftPath
 */
export function markDraftPublishedInCache(draftPath) {
  const cache = getSiteCache();
  if (cache) {
    cache.drafts = cache.drafts.filter((d) => d !== draftPath);
    if (cache.pages[draftPath]) {
      cache.pages[draftPath].status = "published";
    }
    cache.lastSync = Date.now();
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (e) {}
  }
}
