/**
 * @file breadcrumbJsonLd.js
 * @module woosh/cms/lib/breadcrumbJsonLd
 * @description Shared Schema.org `BreadcrumbList` JSON-LD utilities for WOOSH CMS:
 * - Parse & normalize `BreadcrumbList` from `@graph` or standalone JSON-LD / HTML strings
 * - Build canonical `BreadcrumbList` `@graph` nodes & merge them into JSON-LD objects
 * - Auto-populate a page's `BreadcrumbList` from its `<link rel="up">` parent page
 *   (handling same-origin HTML parsing, missing-parent warnings, and cross-site
 *   `<link rel="up" title="...">` fallbacks without CORS fetches)
 *
 * @license AGPL-3.0-only
 */

import { readLocalPersistedText } from "../../lib/persistStore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { readFileFromDir } from "../../lib/fileIO.js";
import { fetchWithTimeout } from "../../lib/net.js";
import { resolveCanonicalBaseUrl } from "../../lib/utils.js";

function hasType(node, typeName) {
  if (!node || typeof node !== "object") return false;
  const t = node["@type"];
  if (Array.isArray(t)) return t.includes(typeName);
  return t === typeName;
}

function extractItemUrl(rawItem) {
  if (!rawItem) return "";
  if (typeof rawItem === "string") return rawItem.trim();
  if (typeof rawItem === "object") {
    const candidate = rawItem["@id"] || rawItem.url || rawItem.id || "";
    return typeof candidate === "string" ? candidate.trim() : "";
  }
  return "";
}

function extractItemName(el, rawItem) {
  const direct = typeof el?.name === "string" ? el.name.trim() : "";
  if (direct) return direct;
  if (rawItem && typeof rawItem === "object" && typeof rawItem.name === "string") {
    return rawItem.name.trim();
  }
  return "";
}

function findBreadcrumbListNode(parsed) {
  if (!parsed || typeof parsed !== "object") return null;

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const found = findBreadcrumbListNode(entry);
      if (found) return found;
    }
    return null;
  }

  if (hasType(parsed, "BreadcrumbList")) {
    return parsed;
  }

  if (Array.isArray(parsed["@graph"])) {
    for (const node of parsed["@graph"]) {
      if (hasType(node, "BreadcrumbList")) {
        return node;
      }
    }
    for (const node of parsed["@graph"]) {
      if (node && typeof node.breadcrumb === "object" && Array.isArray(node.breadcrumb.itemListElement)) {
        return node.breadcrumb;
      }
    }
  }

  if (parsed.breadcrumb && typeof parsed.breadcrumb === "object" && Array.isArray(parsed.breadcrumb.itemListElement)) {
    return parsed.breadcrumb;
  }

  return null;
}

/**
 * Normalizes an array of breadcrumb items into sorted 1-based `{ position, name, item }`.
 *
 * @param {Array<Object>} rawItems
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function normalizeBreadcrumbItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const normalized = [];
  rawItems.forEach((el, idx) => {
    if (!el || typeof el !== "object") return;
    const name = extractItemName(el, el.item);
    if (!name) return;
    const item = extractItemUrl(el.item);
    const posNum = Number(el.position);
    const position = Number.isFinite(posNum) && posNum > 0 ? posNum : idx + 1;
    normalized.push({ position, name, item, _order: idx });
  });

  normalized.sort((a, b) => (a.position !== b.position ? a.position - b.position : a._order - b._order));
  return normalized.map((entry, idx) => ({
    position: idx + 1,
    name: entry.name,
    item: entry.item,
  }));
}

/**
 * Extracts normalized `BreadcrumbList` items from a parsed JSON-LD object/graph.
 *
 * @param {any} parsed
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function extractBreadcrumbItems(parsed) {
  const listNode = findBreadcrumbListNode(parsed);
  if (!listNode) return [];

  const rawElements = Array.isArray(listNode.itemListElement)
    ? listNode.itemListElement
    : listNode.itemListElement && typeof listNode.itemListElement === "object"
      ? [listNode.itemListElement]
      : [];

  return normalizeBreadcrumbItems(rawElements);
}

/**
 * Extracts normalized `BreadcrumbList` items from an HTML string's JSON-LD scripts.
 *
 * @param {string} htmlString
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function extractBreadcrumbItemsFromHtml(htmlString) {
  const html = String(htmlString || "");
  if (!html.trim()) return [];

  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const scripts = doc.querySelectorAll('script[type="application/ld+json"]:not(#woosh-global-jsonld)');
      for (const script of scripts) {
        const raw = (script.textContent || "").trim();
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          const items = extractBreadcrumbItems(parsed);
          if (items.length > 0) return items;
        } catch {}
      }
      return [];
    } catch {}
  }

  // Regex fallback for Node / non-DOM environments
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRe.exec(html))) {
    const attrs = match[1] || "";
    if (!/type\s*=\s*["']application\/ld\+json["']/i.test(attrs)) continue;
    if (/id\s*=\s*["']woosh-global-jsonld["']/i.test(attrs)) continue;
    const raw = (match[2] || "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const items = extractBreadcrumbItems(parsed);
      if (items.length > 0) return items;
    } catch {}
  }

  return [];
}

/**
 * Builds a Schema.org `BreadcrumbList` JSON-LD node for `@graph`.
 * Returns `null` if `items` is empty.
 *
 * @param {Array<{ position?: number, name: string, item?: string }>} items
 * @param {string} [pageUrl=""]
 * @returns {Object|null}
 */
export function buildBreadcrumbListNode(items, pageUrl = "") {
  const normalized = normalizeBreadcrumbItems(items);
  if (normalized.length === 0) return null;

  const cleanPageUrl = String(pageUrl || "").trim();
  const breadcrumbId = cleanPageUrl ? `${cleanPageUrl}#breadcrumb` : "#breadcrumb";

  return {
    "@type": "BreadcrumbList",
    "@id": breadcrumbId,
    itemListElement: normalized.map((entry, idx) => {
      const listItem = {
        "@type": "ListItem",
        position: idx + 1,
        name: entry.name,
      };
      if (entry.item) {
        listItem.item = entry.item;
      }
      return listItem;
    }),
  };
}

/**
 * Merges a `BreadcrumbList` node into an existing JSON-LD object (upgrading flat
 * page objects to `@graph` when needed) and links `pageNode.breadcrumb`.
 *
 * @param {Object} parsedJsonLd
 * @param {Array<{ position?: number, name: string, item?: string }>} items
 * @param {string} [pageUrl=""]
 * @returns {Object}
 */
export function mergeBreadcrumbListIntoJsonLd(parsedJsonLd, items, pageUrl = "") {
  const clone =
    parsedJsonLd && typeof parsedJsonLd === "object"
      ? JSON.parse(JSON.stringify(parsedJsonLd))
      : { "@context": "https://schema.org", "@graph": [] };

  const normalized = normalizeBreadcrumbItems(items);
  const breadcrumbNode = buildBreadcrumbListNode(normalized, pageUrl);

  if (!Array.isArray(clone["@graph"])) {
    // Convert single object or BreadcrumbList into @graph while keeping existing page node
    const graphNodes = [];
    if (clone && typeof clone === "object" && !Array.isArray(clone)) {
      const rest = { ...clone };
      delete rest["@context"];
      if (!hasType(rest, "BreadcrumbList") && Object.keys(rest).length > 0) {
        graphNodes.push(rest);
      }
    }
    clone["@context"] = clone["@context"] || "https://schema.org";
    clone["@graph"] = graphNodes;
    for (const k of Object.keys(clone)) {
      if (k !== "@context" && k !== "@graph") delete clone[k];
    }
  }

  // Remove any previous BreadcrumbList nodes
  clone["@graph"] = clone["@graph"].filter((node) => !hasType(node, "BreadcrumbList"));

  const pageNode =
    clone["@graph"].find(
      (n) => n && !hasType(n, "WebSite") && !hasType(n, "Organization") && !hasType(n, "BreadcrumbList")
    ) || clone["@graph"].find((n) => n && hasType(n, "WebPage"));

  if (breadcrumbNode) {
    if (pageNode) {
      pageNode.breadcrumb = { "@id": breadcrumbNode["@id"] };
    }
    clone["@graph"].push(breadcrumbNode);
  } else if (pageNode && "breadcrumb" in pageNode) {
    delete pageNode.breadcrumb;
  }

  return clone;
}

/**
 * Cleans a raw HTML `<title>` for use as a concise breadcrumb label by stripping
 * trailing ` | Site Name` or ` - Site Name` suffixes when present.
 *
 * @param {string} rawTitle
 * @returns {string}
 */
export function cleanBreadcrumbTitle(rawTitle) {
  let label = String(rawTitle || "").trim();
  if (!label) return "";
  if (label.includes(" | ")) label = label.split(" | ")[0].trim();
  if (label.includes(" - ")) label = label.split(" - ")[0].trim();
  return label;
}

function normalizeUrlComparisonKey(rawUrl, origin = "") {
  const val = String(rawUrl || "").trim();
  if (!val) return "";
  try {
    const base = origin || "https://woosh.invalid";
    const parsed = new URL(val, base);
    let p = parsed.pathname || "/";
    if (p === "/index.html" || p === "/index.htm") p = "/";
    else p = p.replace(/\/index\.html?$/i, "/");
    return `${parsed.origin}${p}`;
  } catch {
    return val;
  }
}

/**
 * Appends or updates the current page as the final `ListItem` in a parent's
 * `BreadcrumbList`, avoiding duplicate trailing entries when already present.
 *
 * @param {Array<{ position?: number, name: string, item?: string }>} parentItems
 * @param {{ currentTitle: string, currentUrl: string, currentOrigin?: string }} opts
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function appendCurrentPageCrumb(
  parentItems,
  { currentTitle = "", currentUrl = "", currentOrigin = "" } = {}
) {
  const base = normalizeBreadcrumbItems(parentItems).map((x) => ({ ...x }));
  const cleanTitle = String(currentTitle || "").trim() || deriveSlugTitle(currentUrl) || "Page";
  const cleanUrl = String(currentUrl || "").trim();

  const currentKey = normalizeUrlComparisonKey(cleanUrl, currentOrigin);
  if (base.length > 0 && currentKey) {
    const lastKey = normalizeUrlComparisonKey(base[base.length - 1].item, currentOrigin);
    if (lastKey && lastKey === currentKey) {
      base.pop();
    }
  }

  base.push({
    position: base.length + 1,
    name: cleanTitle,
    item: cleanUrl,
  });

  return base.map((entry, idx) => ({
    position: idx + 1,
    name: entry.name,
    item: entry.item,
  }));
}

function deriveSlugTitle(rawPath) {
  const clean = String(rawPath || "").split("?")[0].split("#")[0].trim();
  const seg = clean.split("/").filter(Boolean).pop() || "";
  const stem = seg.replace(/\.(html?|htm|xhtml)$/i, "").replace(/[-_]+/g, " ").trim();
  if (!stem || stem.toLowerCase() === "index") return "Home";
  return stem.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Resolves the canonical / item URL for a page path using canonical override,
 * siteConfig `baseUrl`, or a clean path fallback.
 *
 * @param {Object} [opts={}]
 * @returns {string}
 */
export function resolvePageItemUrl({
  canonical = "",
  siteConfig = null,
  pathname = "/",
} = {}) {
  const cleanCanonical = String(canonical || "").trim();
  if (cleanCanonical) return cleanCanonical;

  const cleanPath = String(pathname || "/").startsWith("/")
    ? String(pathname || "/")
    : `/${String(pathname || "")}`;

  const resolvedBase = resolveCanonicalBaseUrl(siteConfig);
  if (resolvedBase) {
    return `${resolvedBase.replace(/\/$/, "")}${cleanPath}`;
  }
  return cleanPath;
}

/**
 * Reads a same-origin HTML page from local persisted storage, connected Master
 * Directory, or HTTP fetch.
 *
 * @param {string} pagePath
 * @returns {Promise<string|null>}
 */
export async function readSitePageHtml(pagePath) {
  const normPath = pagePath.startsWith("/") ? pagePath : `/${pagePath}`;
  const candidates = [normPath];
  if (normPath.endsWith("/")) {
    candidates.push(`${normPath}index.html`);
  }

  for (const cand of candidates) {
    try {
      const persisted = await readLocalPersistedText(cand);
      if (typeof persisted === "string" && persisted.trim()) {
        return persisted;
      }
    } catch {}
  }

  try {
    const dirHandle = await getStoredDirHandle();
    if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
      for (const cand of candidates) {
        const text = await readFileFromDir(dirHandle, cand.replace(/^\/+/, ""));
        if (typeof text === "string" && text.trim()) return text;
      }
    }
  } catch {}

  try {
    const res = await fetchWithTimeout(normPath, { cache: "no-cache", timeoutMs: 6000 });
    if (res.ok) {
      return await res.text();
    }
  } catch {}

  return null;
}

function normalizePathForCompare(rawPath) {
  let p = String(rawPath || "/").split("?")[0].split("#")[0].trim() || "/";
  if (!p.startsWith("/")) p = `/${p}`;
  if (p === "/index.html" || p === "/index.htm") return "/";
  return p.replace(/\/index\.html?$/i, "/");
}

/**
 * Auto-populates a page's `BreadcrumbList` items from its `<link rel="up">` parent.
 *
 * - Cross-origin `rel="up"`: avoids CORS fetch; uses the `<link rel="up" title="...">`
 *   attribute (or hostname fallback) as the parent item and appends the current page.
 * - Same-origin `rel="up"`: loads the parent HTML and copies its `BreadcrumbList` before
 *   appending the current page; if the parent has no `BreadcrumbList`, returns a clear
 *   warning (`ok: false`, `reason: "missing-parent-breadcrumblist"`).
 *
 * @param {Object} opts
 * @param {string} [opts.upHref=""]
 * @param {string} [opts.upTitle=""]
 * @param {string} [opts.currentTitle=""]
 * @param {string} [opts.currentUrl=""]
 * @param {string} [opts.currentPathname="/"]
 * @param {string} [opts.currentOrigin=""]
 * @param {(path: string) => Promise<string|null>} [opts.readParentHtmlFn=readSitePageHtml]
 * @returns {Promise<{
 *   ok: boolean,
 *   source?: string,
 *   reason?: string,
 *   parentPath?: string,
 *   items: Array<{ position: number, name: string, item: string }>,
 *   warning: string|null
 * }>}
 */
export async function resolveBreadcrumbListFromRelUp({
  upHref = "",
  upTitle = "",
  currentTitle = "",
  currentUrl = "",
  currentPathname = typeof window !== "undefined" ? window.location.pathname : "/",
  currentOrigin = typeof window !== "undefined" ? window.location.origin : "",
  readParentHtmlFn = readSitePageHtml,
} = {}) {
  const rawUp = String(upHref || "").trim();
  const cleanTitle = cleanBreadcrumbTitle(currentTitle) || String(currentTitle || "").trim() || deriveSlugTitle(currentPathname);
  const resolvedCurrentUrl = String(currentUrl || "").trim() || currentPathname || "/";

  if (!rawUp) {
    return {
      ok: false,
      reason: "no-rel-up",
      items: [],
      warning: 'No <link rel="up"> is set on this page. Set a parent link first or add BreadcrumbList items manually.',
    };
  }

  const baseOrigin = currentOrigin || "https://woosh.local";
  const currentBase = `${baseOrigin}${currentPathname.startsWith("/") ? currentPathname : `/${currentPathname}`}`;
  let parsedUp;
  try {
    parsedUp = new URL(rawUp, currentBase);
  } catch {
    return {
      ok: false,
      reason: "invalid-rel-up",
      items: [],
      warning: `Parent link "${rawUp}" is not a valid URL.`,
    };
  }

  const isExplicitAbsolute = /^https?:\/\//i.test(rawUp);
  const isCrossOrigin = isExplicitAbsolute && Boolean(currentOrigin) && parsedUp.origin !== currentOrigin;

  if (isCrossOrigin) {
    const cleanUpTitle = String(upTitle || "").trim();
    const parentLabel = cleanUpTitle || parsedUp.hostname;
    const items = appendCurrentPageCrumb(
      [{ position: 1, name: parentLabel, item: parsedUp.href }],
      {
        currentTitle: cleanTitle,
        currentUrl: resolvedCurrentUrl,
        currentOrigin,
      }
    );
    return {
      ok: true,
      source: "cross-site-rel-up",
      items,
      warning: cleanUpTitle
        ? null
        : `Cross-site <link rel="up"> has no title attribute; used "${parsedUp.hostname}" as the parent label.`,
    };
  }

  const parentPathname = parsedUp.pathname || "/";
  const normCurrent = normalizePathForCompare(currentPathname);
  const normParent = normalizePathForCompare(parentPathname);

  // Root page pointing to itself via rel="up" (e.g. / -> /)
  if (normParent === normCurrent) {
    const rootLabel = cleanTitle || String(upTitle || "").trim() || "Home";
    return {
      ok: true,
      source: "self-root",
      parentPath: parentPathname,
      items: [{ position: 1, name: rootLabel, item: resolvedCurrentUrl }],
      warning: null,
    };
  }

  const parentHtml = await readParentHtmlFn(parentPathname);
  if (!parentHtml) {
    return {
      ok: false,
      reason: "fetch-failed",
      parentPath: parentPathname,
      items: [],
      warning: `Could not load parent page "${parentPathname}" to read its JSON-LD BreadcrumbList.`,
    };
  }

  const parentItems = extractBreadcrumbItemsFromHtml(parentHtml);
  if (parentItems.length === 0) {
    return {
      ok: false,
      reason: "missing-parent-breadcrumblist",
      parentPath: parentPathname,
      items: [],
      warning: `Parent page "${parentPathname}" does not have a JSON-LD BreadcrumbList yet. Populate the parent page's BreadcrumbList first, or add items manually.`,
    };
  }

  const items = appendCurrentPageCrumb(parentItems, {
    currentTitle: cleanTitle,
    currentUrl: resolvedCurrentUrl,
    currentOrigin,
  });

  return {
    ok: true,
    source: "parent-breadcrumblist",
    parentPath: parentPathname,
    items,
    warning: null,
  };
}
