/**
 * @fileoverview Module for handling site configuration loading, saving, and persistence via the configured HTML sitemap (default `/sitemap.html`).
 * The configured `sitemap.html` is the consolidated single source of truth for site configuration and navigation.
 * @license AGPL-3.0-only
 */

import { saveFileSmart, readFileFromDir } from "./fileIO.js";
import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import { readLocalPersistedText } from "./persistStore.js";
import {
  clearIdbSiteConfig,
  getIdbSiteConfig,
  getIdbSiteStructure,
  saveIdbSiteConfig,
  saveIdbSiteStructure,
} from "./idbStore.js";
import { formatReadableDate, resolveBaseUrl, resolveCanonicalBaseUrl, detectEditingOriginContext } from "./utils.js";
import { fetchWithRetry, fetchWithTimeout } from "./net.js";

export const DEFAULT_SYSTEM_FOLDER = "_WOOSH_";
export const DEFAULT_SITEMAP_PATH = "/sitemap.html";
export const DEFAULT_SITEMAP_REL_PATH = "sitemap.html";
export const STANDARD_SITEMAP_XML_PATH = "sitemap.xml";
export const STANDARD_ATOM_FEED_PATH = "feed.xml";
export const SITE_CONFIG_STORAGE_KEY = "woosh.siteConfig";
export const CONFIG_POINTER_KEY = "woosh.siteConfigPointer";

export { detectEditingOriginContext, resolveCanonicalBaseUrl };

/**
 * Infers the active system folder name from a module URL inside `<systemFolder>/(engine|lib|CMS|plugins)/...`.
 * Falls back to empty string when the URL does not match that layout.
 *
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {string}
 */
export function detectSystemFolderFromModuleUrl(moduleUrl = import.meta.url) {
  try {
    const pathname = new URL(moduleUrl, "http://localhost/").pathname || "";
    const match = /\/([^/]+)\/(?:engine|lib|CMS|plugins)(?:\/|$)/i.exec(pathname);
    const candidate = match ? match[1].trim() : "";
    if (
      candidate &&
      candidate !== "." &&
      candidate !== ".." &&
      candidate.toLowerCase() !== "www" &&
      !candidate.includes("\\")
    ) {
      return candidate;
    }
  } catch {}
  return "";
}

/**
 * Resolves the active system folder name from `config.systemFolder`, module URL, or `"_WOOSH_"`.
 *
 * @param {Object|null} [config=null]
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {string}
 */
export function resolveConfiguredSystemFolder(config = null, moduleUrl = import.meta.url) {
  const raw = config?.systemFolder ? String(config.systemFolder).trim().replace(/^\/+|\/+$/g, "") : "";
  if (raw && !raw.includes("..") && !raw.includes("\\") && !raw.startsWith(".")) {
    return raw;
  }
  return detectSystemFolderFromModuleUrl(moduleUrl) || DEFAULT_SYSTEM_FOLDER;
}

function escapeRegExpForPath(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns true if `moduleUrl` is served from an HTTP(S) origin different from `locationLike`.
 *
 * @param {string} [moduleUrl=""]
 * @param {Location|string|null} [locationLike]
 * @returns {boolean}
 */
export function isExternalModuleOrigin(
  moduleUrl = "",
  locationLike = typeof window !== "undefined" ? window.location : null
) {
  if (!moduleUrl || !/^https?:\/\//i.test(String(moduleUrl))) return false;
  let hostOrigin = "";
  try {
    if (typeof locationLike === "string" && /^https?:\/\//i.test(locationLike)) {
      hostOrigin = new URL(locationLike).origin;
    } else if (locationLike && typeof locationLike.origin === "string" && locationLike.origin !== "null") {
      hostOrigin = locationLike.origin;
    } else if (locationLike && typeof locationLike.href === "string" && /^https?:\/\//i.test(locationLike.href)) {
      hostOrigin = new URL(locationLike.href).origin;
    }
  } catch {}
  if (!hostOrigin) return false;
  try {
    return new URL(moduleUrl).origin !== hostOrigin;
  } catch {
    return false;
  }
}

/**
 * Returns the rooted URL prefix for the active system folder (e.g. `"/_WOOSH_"`).
 * When the active module URL was imported from an external origin (different from `window.location.origin`),
 * or `config.systemBaseUrl` is set, returns the full external base URL ending at the system folder
 * (e.g. `"https://cdn.example.com/_WOOSH_"`) so CMS assets, icons, and manifests load from that external origin.
 *
 * @param {Object|null} [config=null]
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {string}
 */
export function getSystemRootPrefix(
  config = null,
  moduleUrl = import.meta.url,
  locationLike = typeof window !== "undefined" ? window.location : null
) {
  const explicitBase = config?.systemBaseUrl ? String(config.systemBaseUrl).trim().replace(/\/+$/, "") : "";
  if (explicitBase && /^https?:\/\//i.test(explicitBase)) {
    return explicitBase;
  }

  const sysFolder = resolveConfiguredSystemFolder(config, moduleUrl);

  if (
    moduleUrl &&
    /^https?:\/\//i.test(String(moduleUrl)) &&
    isExternalModuleOrigin(moduleUrl, locationLike)
  ) {
    try {
      const parsed = new URL(moduleUrl);
      const sysMatch = new RegExp(`^((?:.*/)?${escapeRegExpForPath(sysFolder)})(?:/|$)`, "i").exec(parsed.pathname);
      if (sysMatch) {
        return `${parsed.origin}${sysMatch[1].replace(/\/+$/, "")}`;
      }
      const layoutMatch = /^((?:.*\/)?[^/]+)\/(?:engine|lib|CMS|plugins)(?:\/|$)/i.exec(parsed.pathname);
      if (layoutMatch) {
        return `${parsed.origin}${layoutMatch[1].replace(/\/+$/, "")}`;
      }
      const rootGuess = parsed.pathname.replace(/\/woosh\.js$/i, "").replace(/\/+$/, "");
      return rootGuess ? `${parsed.origin}${rootGuess}` : `${parsed.origin}/${sysFolder}`;
    } catch {}
  }

  return `/${sysFolder}`;
}

/**
 * Resolves the target URL for the CMS toolbar Config button.
 * When `WooshEngine.js` is imported from an external CDN/CMS origin, resolves
 * `config.html` on the **host site's own origin** (`/<systemFolder>/CMS/config.html`)
 * instead of navigating to the remote module host whose `localStorage`, OPFS, and
 * `/sitemap.html` belong to a different origin.
 *
 * @param {Object} [opts={}]
 * @param {string} [opts.moduleUrl=import.meta.url]
 * @param {Location|string|null} [opts.locationLike]
 * @param {Object|null} [opts.config=null]
 * @returns {{ url: string, localPath: string, isCrossOrigin: boolean }}
 */
export function resolveToolbarConfigTarget({
  moduleUrl = import.meta.url,
  locationLike = typeof window !== "undefined" ? window.location : null,
  config = null,
} = {}) {
  const sysFolder = resolveConfiguredSystemFolder(config, moduleUrl);
  const localPath = `/${sysFolder}/CMS/config.html`;
  const isCrossOrigin = isExternalModuleOrigin(moduleUrl, locationLike);

  let hostOrigin = "";
  let hostHref = "";
  try {
    if (typeof locationLike === "string" && /^https?:\/\//i.test(locationLike)) {
      const parsed = new URL(locationLike);
      hostOrigin = parsed.origin;
      hostHref = parsed.href;
    } else if (locationLike) {
      if (typeof locationLike.origin === "string" && locationLike.origin !== "null") {
        hostOrigin = locationLike.origin;
      }
      if (typeof locationLike.href === "string" && /^https?:\/\//i.test(locationLike.href)) {
        hostHref = locationLike.href;
        if (!hostOrigin) hostOrigin = new URL(hostHref).origin;
      }
    }
  } catch {}

  if (!isCrossOrigin) {
    try {
      const resolved = new URL("../config.html", moduleUrl).href;
      return { url: resolved, localPath, isCrossOrigin: false };
    } catch {
      const fallback = hostOrigin ? new URL(localPath, hostOrigin).href : localPath;
      return { url: fallback, localPath, isCrossOrigin: false };
    }
  }

  let url = localPath;
  if (hostOrigin || hostHref) {
    try {
      url = new URL(localPath, hostOrigin || hostHref).href;
    } catch {
      url = localPath;
    }
  }
  return { url, localPath, isCrossOrigin: true };
}

/**
 * Verifies that a local-origin `config.html` endpoint actually serves WOOSH Site
 * Configuration rather than a 404 or an SPA catch-all `index.html` fallback.
 *
 * @param {string} localConfigUrl
 * @param {typeof fetch|null} [fetchImpl=null]
 * @returns {Promise<boolean>}
 */
export async function probeLocalConfigPage(localConfigUrl, fetchImpl = null) {
  if (!localConfigUrl) return false;
  try {
    const res = fetchImpl
      ? await fetchImpl(localConfigUrl, { method: "GET", cache: "no-store" })
      : await fetchWithTimeout(localConfigUrl, { method: "GET", cache: "no-store", timeoutMs: 3000 });
    if (!res || !res.ok) return false;
    const ct = String(res.headers?.get?.("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/html") && !ct.includes("application/xhtml")) {
      return false;
    }
    const html = typeof res.text === "function" ? await res.text() : "";
    return /\bwoosh-config-page\b/i.test(html) && /\bid=["']edit-mode-toggle["']/i.test(html);
  } catch {
    return false;
  }
}

/**
 * Normalizes `config.sitemap.path` to a path relative to the served website root
 * (e.g. `"/sitemap.html"` -> `"sitemap.html"`, `"/_WOOSH_/sitemap.html"` -> `"_WOOSH_/sitemap.html"`).
 * Defaults to `"sitemap.html"`.
 *
 * @param {Object|null} [config=null]
 * @returns {string}
 */
export function resolveConfiguredSitemapRelPath(config = null) {
  const defaultRel = DEFAULT_SITEMAP_REL_PATH;
  const raw = config?.sitemap?.path ? String(config.sitemap.path).trim() : "";
  if (
    !raw ||
    raw.includes("\\") ||
    raw.includes("..") ||
    /^https?:\/\//i.test(raw) ||
    raw.startsWith("//")
  ) {
    return defaultRel;
  }
  const clean = raw.split("?")[0].split("#")[0].replace(/^\/+/, "");
  if (!clean || clean.endsWith("/")) return defaultRel;
  return clean;
}

/**
 * Normalizes `config.sitemap.path` to a leading-slash URL pathname (default `"/sitemap.html"`).
 *
 * @param {Object|null} [config=null]
 * @returns {string}
 */
export function resolveConfiguredSitemapUrlPath(config = null) {
  return `/${resolveConfiguredSitemapRelPath(config)}`;
}

export function readSiteConfigPointer(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    if (!storage) return null;
    const raw = storage.getItem(CONFIG_POINTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSiteConfigPointer(configData, storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    if (!storage || !configData) return;
    const pointer = {
      sitemapPath: resolveConfiguredSitemapUrlPath(configData),
    };
    storage.setItem(CONFIG_POINTER_KEY, JSON.stringify(pointer));
  } catch {}
}

/**
 * Checks whether a parsed site config object contains valid WOOSH configuration metadata.
 * @param {unknown} config
 * @returns {boolean}
 */
export function isValidSiteConfigObject(config) {
  if (!config || typeof config !== "object") return false;
  const hasTitle = Boolean(String(config.name?.title || "").trim());
  const hasSitemap = Boolean(String(config.sitemap?.path || "").trim());
  return hasTitle || hasSitemap;
}

/**
 * Reads cached site configuration synchronously from `localStorage` (`woosh.siteConfig`).
 * @param {Pick<Storage, "getItem">|null} [storage]
 * @returns {Object|null}
 */
export function getCachedSiteConfig(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    if (!storage) return null;
    const raw = storage.getItem(SITE_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidSiteConfigObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Caches full site configuration into `localStorage` (`woosh.siteConfig`) alongside pointer metadata.
 * @param {Object} configData
 * @param {Pick<Storage, "setItem">|null} [storage]
 * @returns {Object|null}
 */
export function cacheSiteConfig(configData, storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!isValidSiteConfigObject(configData)) return null;
  try {
    if (storage) {
      storage.setItem(SITE_CONFIG_STORAGE_KEY, JSON.stringify(configData));
      writeSiteConfigPointer(configData, storage);
    }
  } catch {}
  return configData;
}

/**
 * Clears cached site configuration from `localStorage` (`woosh.siteConfig`).
 * @param {Pick<Storage, "removeItem">|null} [storage]
 */
export function clearCachedSiteConfig(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    storage?.removeItem(SITE_CONFIG_STORAGE_KEY);
  } catch {}
  clearIdbSiteConfig().catch(() => {});
}

const CORE_CONFIG_META_NAMES = [
  "site-title",
  "sitemap-path",
  "base-url",
  "domain",
];

function extractMetaMapFromHtmlRegex(htmlText) {
  const map = new Map();
  const metaTagRe = /<meta\b([^>]*?)\/?>/gi;
  let match;
  while ((match = metaTagRe.exec(htmlText)) !== null) {
    const attrs = match[1];
    const nameMatch = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!nameMatch) continue;
    const name = String(nameMatch[1] ?? nameMatch[2] ?? "").trim().toLowerCase();
    if (!name) continue;
    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const content = contentMatch ? String(contentMatch[1] ?? contentMatch[2] ?? "") : "";
    if (!map.has(name)) {
      map.set(name, content);
    }
  }
  return map;
}

/**
 * Checks whether an HTML document declares explicit WOOSH site configuration `<meta>` tags.
 * Prevents generic/unrelated HTML or 404 fallback pages from masquerading as `sitemap.html`.
 *
 * @param {string} htmlText
 * @returns {boolean}
 */
export function hasSitemapConfigMetaTags(htmlText) {
  if (!htmlText || typeof htmlText !== "string") return false;
  try {
    if (typeof DOMParser !== "undefined") {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlText, "text/html");
      const foundViaDom = CORE_CONFIG_META_NAMES.some((name) =>
        Boolean(doc.querySelector(`meta[name="${name}"]`))
      );
      if (foundViaDom) return true;
    }
  } catch {}
  const metaMap = extractMetaMapFromHtmlRegex(htmlText);
  return CORE_CONFIG_META_NAMES.some((name) => metaMap.has(name));
}

function buildJsonLdFromMetaAndScript({
  globalLdRaw = "",
  jsonldType = "",
  jsonldName = "",
  publisherType = "",
  publisherName = "",
  publisherLogo = "",
  authorName = "",
} = {}) {
  let parsedJsonLd = null;
  if (globalLdRaw && globalLdRaw.trim()) {
    try {
      parsedJsonLd = JSON.parse(globalLdRaw.trim());
    } catch {}
  }

  const hasMetaFields = Boolean(
    jsonldType || jsonldName || publisherType || publisherName || publisherLogo || authorName
  );
  if (!globalLdRaw && !hasMetaFields) return undefined;

  const resolvedType = jsonldType || parsedJsonLd?.["@type"] || "WebSite";
  const resolvedName = jsonldName || parsedJsonLd?.name || "";
  const resolvedPubType = publisherType || parsedJsonLd?.publisher?.["@type"] || "Organization";
  const resolvedPubName = publisherName || parsedJsonLd?.publisher?.name || "";
  const resolvedPubLogo =
    publisherLogo ||
    (typeof parsedJsonLd?.publisher?.logo === "string"
      ? parsedJsonLd.publisher.logo
      : parsedJsonLd?.publisher?.logo?.url) ||
    "";
  const resolvedAuthorName = authorName || parsedJsonLd?.author?.name || "";

  const out = {
    type: resolvedType,
    name: resolvedName,
    publisher: {
      type: resolvedPubType,
      name: resolvedPubName,
      ...(resolvedPubLogo ? { logo: resolvedPubLogo } : {}),
    },
    ...(resolvedAuthorName ? { author: { name: resolvedAuthorName } } : {}),
  };

  if (parsedJsonLd && typeof parsedJsonLd === "object") {
    out.parsed = parsedJsonLd;
    out.raw = globalLdRaw.trim();
  } else if (globalLdRaw && globalLdRaw.trim()) {
    out.raw = globalLdRaw.trim();
  }

  return out;
}

/**
 * Extracts site configuration strictly from custom `<meta>` tags (single source of truth)
 * plus optional `#woosh-global-jsonld` Schema.org script inside `sitemap.html`.
 *
 * @param {string} htmlText
 * @param {{ requireMetaTags?: boolean }} [options]
 * @returns {Object|null}
 */
export function extractConfigFromSitemapHtml(htmlText, { requireMetaTags = false } = {}) {
  if (!htmlText) return null;
  try {
    if (typeof DOMParser !== "undefined") {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlText, "text/html");

      const hasCoreMeta = CORE_CONFIG_META_NAMES.some((name) =>
        Boolean(doc.querySelector(`meta[name="${name}"]`))
      );

      // Regex fallback check if DOMParser shim is partial
      const regexMap = extractMetaMapFromHtmlRegex(htmlText);
      const hasAnyCore =
        hasCoreMeta || CORE_CONFIG_META_NAMES.some((name) => regexMap.has(name));
      if (requireMetaTags && !hasAnyCore) {
        return null;
      }

      const getMeta = (name) => {
        const el = doc.querySelector(`meta[name="${name}"]`);
        if (el) {
          const val = el.getAttribute("content");
          if (val !== null && val !== undefined) return val;
        }
        return regexMap.has(name) ? regexMap.get(name) : "";
      };

      const siteTitle = getMeta("site-title") || doc.title || "WOOSH CMS";
      const siteDesc = getMeta("site-description");
      const sitemapPath = getMeta("sitemap-path") || DEFAULT_SITEMAP_PATH;
      const baseUrl = getMeta("base-url");
      const domain = getMeta("domain");
      const lastUpdatedMeta = getMeta("last-updated");

      const globalScriptEl = doc.getElementById("woosh-global-jsonld");
      let globalLdRaw = globalScriptEl?.textContent || "";
      if (!globalLdRaw) {
        const globalMatch = /<script\s+id=["']woosh-global-jsonld["'][^>]*>([\s\S]*?)<\/script>/i.exec(htmlText);
        if (globalMatch) globalLdRaw = globalMatch[1] || "";
      }

      const jsonLd = buildJsonLdFromMetaAndScript({
        globalLdRaw,
        jsonldType: getMeta("jsonld-type"),
        jsonldName: getMeta("jsonld-name"),
        publisherType: getMeta("jsonld-publisher-type"),
        publisherName: getMeta("jsonld-publisher-name"),
        publisherLogo: getMeta("jsonld-publisher-logo"),
        authorName: getMeta("jsonld-author-name"),
      });

      return {
        name: { title: siteTitle, description: siteDesc },
        sitemap: { path: sitemapPath },
        baseUrl,
        domain,
        lastUpdated: lastUpdatedMeta || "",
        ...(jsonLd ? { jsonLd } : {}),
      };
    } else {
      // Regex fallback for Node/testing environment
      const metaMap = extractMetaMapFromHtmlRegex(htmlText);
      const hasCoreMeta = CORE_CONFIG_META_NAMES.some((name) => metaMap.has(name));
      if (requireMetaTags && !hasCoreMeta) {
        return null;
      }

      const getMetaRegex = (name) => (metaMap.has(name) ? metaMap.get(name) : "");
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlText);
      const fallbackTitle = titleMatch ? titleMatch[1].trim() : "";

      const globalMatch = /<script\s+id=["']woosh-global-jsonld["'][^>]*>([\s\S]*?)<\/script>/i.exec(htmlText);
      const jsonLd = buildJsonLdFromMetaAndScript({
        globalLdRaw: globalMatch ? globalMatch[1] : "",
        jsonldType: getMetaRegex("jsonld-type"),
        jsonldName: getMetaRegex("jsonld-name"),
        publisherType: getMetaRegex("jsonld-publisher-type"),
        publisherName: getMetaRegex("jsonld-publisher-name"),
        publisherLogo: getMetaRegex("jsonld-publisher-logo"),
        authorName: getMetaRegex("jsonld-author-name"),
      });

      return {
        name: {
          title: getMetaRegex("site-title") || fallbackTitle || "WOOSH CMS",
          description: getMetaRegex("site-description"),
        },
        sitemap: {
          path: getMetaRegex("sitemap-path") || DEFAULT_SITEMAP_PATH,
        },
        baseUrl: getMetaRegex("base-url"),
        domain: getMetaRegex("domain"),
        lastUpdated: getMetaRegex("last-updated"),
        ...(jsonLd ? { jsonLd } : {}),
      };
    }
  } catch (err) {
    console.error("Error extracting config from sitemap.html:", err);
    return null;
  }
}

/**
 * Extracts the last-updated ISO string from sitemap HTML text or DOM.
 * @param {string|Document} htmlOrDoc
 * @returns {string|null}
 */
export function extractLastUpdatedFromSitemap(htmlOrDoc) {
  if (!htmlOrDoc) return null;
  try {
    let doc;
    if (typeof htmlOrDoc === "string") {
      if (typeof DOMParser !== "undefined") {
        const parser = new DOMParser();
        doc = parser.parseFromString(htmlOrDoc, "text/html");
      } else {
        const metaM = /<meta\s+name=["']last-updated["']\s+content=["']([^"']+)["']/i.exec(htmlOrDoc);
        if (metaM) return metaM[1];
        const timeM = /<time[^>]*datetime=["']([^"']+)["']/i.exec(htmlOrDoc);
        if (timeM) return timeM[1];
        return null;
      }
    } else {
      doc = htmlOrDoc;
    }

    const meta = doc.querySelector('meta[name="last-updated"]');
    if (meta?.getAttribute("content")) return meta.getAttribute("content");

    const timeEl = doc.querySelector(".sitemap-updated time, #sitemap-last-updated time, time");
    if (timeEl?.getAttribute("datetime")) return timeEl.getAttribute("datetime");
    if (timeEl?.textContent?.trim()) return timeEl.textContent.trim();
  } catch (e) {
    console.warn("Could not extract last-updated from sitemap:", e);
  }
  return null;
}

/**
 * Injects/updates configuration data inside sitemap.html HTML text using custom `<meta>` tags
 * as the strict single source of truth.
 *
 * @param {string} htmlText - Original sitemap HTML.
 * @param {Object} configData - Config object to inject.
 * @returns {string} - Updated HTML string.
 */
export function injectConfigIntoSitemapHtml(htmlText, configData) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText || "<html><head></head><body></body></html>", "text/html");

  let head = doc.head;
  if (!head) {
    head = doc.createElement("head");
    doc.documentElement.appendChild(head);
  }

  // Ensure lastUpdated and resolved defaults are populated
  const isoLastUpdated = configData.lastUpdated || new Date().toISOString();
  const resolvedSitemapUrl = configData.sitemap?.path
    ? resolveConfiguredSitemapUrlPath(configData)
    : DEFAULT_SITEMAP_PATH;

  configData.sitemap = {
    path: configData.sitemap?.path || resolvedSitemapUrl,
  };
  configData.lastUpdated = isoLastUpdated;

  // Helper to set/update meta tag
  const setMeta = (name, value) => {
    if (value === undefined || value === null) return;
    let el = head.querySelector(`meta[name="${name}"]`);
    if (!el) {
      el = doc.createElement("meta");
      el.setAttribute("name", name);
      head.appendChild(el);
    }
    el.setAttribute("content", String(value));
  };

  setMeta("site-title", configData.name?.title || "");
  setMeta("site-description", configData.name?.description || "");
  setMeta("sitemap-path", configData.sitemap.path);
  setMeta("base-url", configData.baseUrl || "");
  setMeta("domain", configData.domain || "");
  setMeta("last-updated", isoLastUpdated);

  // Update visible visitor last update element if present
  const formattedDate = formatReadableDate(isoLastUpdated, isoLastUpdated);

  const timeEl = doc.querySelector(".sitemap-updated time, #sitemap-last-updated time");
  if (timeEl) {
    timeEl.setAttribute("datetime", isoLastUpdated);
    timeEl.textContent = formattedDate;
  } else {
    const parentContainer = doc.querySelector("main, .container, body");
    if (parentContainer) {
      const p = doc.createElement("p");
      p.className = "sitemap-updated";
      p.setAttribute("style", "margin: 4px 0 20px; font-size: 0.85rem; color: var(--text-muted, #3b5946);");
      p.innerHTML = `Last update: <time datetime="${isoLastUpdated}">${formattedDate}</time>`;
      const navEl = doc.querySelector("#sitemap-nav, .sitemap-list, nav");
      if (navEl && navEl.parentNode === parentContainer) {
        parentContainer.insertBefore(p, navEl);
      } else {
        parentContainer.appendChild(p);
      }
    }
  }

  // Global JSON-LD Script tag & meta tags in sitemap.html
  if (configData.jsonLd) {
    const jld = configData.jsonLd;
    const jldType = jld.type || jld.parsed?.["@type"] || jld["@type"] || "";
    const jldName = jld.name || jld.parsed?.name || "";
    const pubType = jld.publisher?.type || jld.parsed?.publisher?.["@type"] || jld.publisher?.["@type"] || "";
    const pubName = jld.publisher?.name || jld.parsed?.publisher?.name || "";
    const pubLogo =
      typeof jld.publisher?.logo === "string"
        ? jld.publisher.logo
        : jld.publisher?.logo?.url || jld.parsed?.publisher?.logo?.url || jld.parsed?.publisher?.logo || "";
    const authorName = jld.author?.name || jld.parsed?.author?.name || "";

    if (jldType) setMeta("jsonld-type", jldType);
    if (jldName) setMeta("jsonld-name", jldName);
    if (pubType) setMeta("jsonld-publisher-type", pubType);
    if (pubName) setMeta("jsonld-publisher-name", pubName);
    if (pubLogo) setMeta("jsonld-publisher-logo", pubLogo);
    if (authorName) setMeta("jsonld-author-name", authorName);

    let globalLdScript = doc.getElementById("woosh-global-jsonld");
    if (!globalLdScript) {
      globalLdScript = doc.createElement("script");
      globalLdScript.id = "woosh-global-jsonld";
      globalLdScript.setAttribute("type", "application/ld+json");
      head.appendChild(globalLdScript);
    }
    let ldContent = "";
    if (typeof jld.raw === "string" && jld.raw.trim()) {
      ldContent = jld.raw.trim();
    } else if (jld.parsed) {
      ldContent = JSON.stringify(jld.parsed, null, 2);
    } else {
      ldContent = JSON.stringify(jld, null, 2);
    }
    globalLdScript.textContent = "\n" + ldContent + "\n";
  }

  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}

async function readSitemapCandidateText(urlOrRelPath, { dirHandle = null } = {}) {
  const cleanUrl = urlOrRelPath.startsWith("/") || /^https?:\/\//i.test(urlOrRelPath) || /^file:\/\//i.test(urlOrRelPath)
    ? urlOrRelPath
    : `/${urlOrRelPath}`;

  if (cleanUrl.startsWith("/")) {
    try {
      const localHtml = await readLocalPersistedText(cleanUrl);
      if (typeof localHtml === "string" && localHtml.trim()) return localHtml;
    } catch {}
  }

  if (dirHandle && cleanUrl.startsWith("/")) {
    try {
      const fsText = await readFileFromDir(dirHandle, cleanUrl.replace(/^\/+/, ""));
      if (typeof fsText === "string" && fsText.trim()) return fsText;
    } catch {}
  }

  if (typeof fetch === "function") {
    try {
      const res = await fetchWithRetry(cleanUrl, { cache: "no-cache", timeoutMs: 5000, retries: 1 });
      if (res.ok) {
        const txt = await res.text();
        if (txt && txt.trim()) return txt;
      }
    } catch {}
  }

  return null;
}

/**
 * Checks whether the online sitemap.html has changed compared to the local sitemap.
 * Only attempts checking if a site URL (baseUrl or domain) is configured.
 * Non-blocking, fails gracefully on network / CORS / 404 errors.
 *
 * @param {Object} [config=null] - Site configuration.
 * @param {string} [localSitemapHtml=null] - Optional local sitemap HTML string.
 * @returns {Promise<{ hasChanged: boolean, onlineUrl?: string, onlineDate?: string, localDate?: string, baseUrl?: string, reason?: string }>}
 */
export async function checkOnlineSitemapChanged(config = null, localSitemapHtml = null) {
  try {
    const activeConfig = config || (await loadSiteConfig());
    const originContext = detectEditingOriginContext(activeConfig);

    // When editing directly at the site's own live address, skip remote self-check
    if (originContext.isOwnAddress && !originContext.isLocalDev) {
      return {
        hasChanged: false,
        reason: "own_live_address",
        originContext,
      };
    }

    const baseUrl = resolveBaseUrl(activeConfig);
    if (!baseUrl) {
      return { hasChanged: false, reason: "no_base_url", originContext };
    }

    const sitemapRel = resolveConfiguredSitemapRelPath(activeConfig);
    let onlineUrl;
    try {
      onlineUrl = new URL(sitemapRel, baseUrl).href;
    } catch {
      return { hasChanged: false, reason: "invalid_url", originContext };
    }

    // Skip self-check if pointing to the exact current page URL
    if (typeof window !== "undefined" && window.location) {
      if (onlineUrl === window.location.href) {
        return { hasChanged: false, reason: "same_page", originContext };
      }
    }

    console.log(`Checking online sitemap status at ${onlineUrl} (context: ${originContext.mode})...`);

    // 1. Fetch online sitemap.html with short bounded timeout so slow origins never stall saves
    let response;
    try {
      response = await fetchWithTimeout(onlineUrl, {
        cache: "no-cache",
        timeoutMs: 3500,
      });
    } catch (netErr) {
      const reason = netErr?.isTimeout ? "timeout" : "fetch_error";
      console.info(`Online sitemap check: unable to fetch online sitemap (${reason}):`, netErr.message);
      return { hasChanged: false, reason, originContext };
    }

    if (!response.ok) {
      return { hasChanged: false, reason: `http_${response.status}`, originContext };
    }

    const onlineHtml = await response.text();
    const onlineDate = extractLastUpdatedFromSitemap(onlineHtml) || response.headers.get("last-modified");

    // 2. Fetch or resolve local sitemap from configured path
    let localHtml = localSitemapHtml;
    if (!localHtml && typeof window !== "undefined") {
      try {
        localHtml = await readLocalPersistedText(`/${sitemapRel}`);
      } catch {}
      if (!localHtml) {
        try {
          const localRes = await fetchWithTimeout(`/${sitemapRel}`, { cache: "no-cache", timeoutMs: 4000 });
          if (localRes.ok) localHtml = await localRes.text();
        } catch (e) {}
      }
    }

    const localDate = activeConfig?.lastUpdated || (localHtml ? extractLastUpdatedFromSitemap(localHtml) : null);

    // 3. Compare datetime if available
    if (onlineDate && localDate) {
      const onlineTime = new Date(onlineDate).getTime();
      const localTime = new Date(localDate).getTime();
      if (!isNaN(onlineTime) && !isNaN(localTime)) {
        if (onlineTime > localTime) {
          console.warn(`Online sitemap is newer: online=${onlineDate}, local=${localDate}`);
          return {
            hasChanged: true,
            onlineUrl,
            onlineDate,
            localDate,
            baseUrl,
            reason: "newer_timestamp",
            originContext,
          };
        } else if (onlineTime < localTime) {
          // Local is ahead of online; not an online update conflict
          return { hasChanged: false, onlineUrl, onlineDate, localDate, baseUrl, originContext };
        }
      } else if (onlineDate !== localDate) {
        return {
          hasChanged: true,
          onlineUrl,
          onlineDate,
          localDate,
          baseUrl,
          reason: "different_datestring",
          originContext,
        };
      }
    }

    // 4. Fallback: compare normalized content if timestamps not present or equal
    if (onlineHtml && localHtml) {
      const normOnline = onlineHtml.replace(/\s+/g, " ").trim();
      const normLocal = localHtml.replace(/\s+/g, " ").trim();
      if (normOnline !== normLocal) {
        return {
          hasChanged: true,
          onlineUrl,
          onlineDate: onlineDate || "Unknown",
          localDate: localDate || "Unknown",
          baseUrl,
          reason: "content_mismatch",
          originContext,
        };
      }
    }

    return { hasChanged: false, onlineUrl, onlineDate, localDate, baseUrl, originContext };
  } catch (err) {
    console.warn("Online sitemap check error:", err);
    return { hasChanged: false, reason: err.message };
  }
}

/**
 * Discovers, parses (strictly from custom meta tags), and caches `sitemap.html` config.
 * Used by `config.html` auto-configuration and `loadSiteConfig()`.
 *
 * @param {Object} [options={}]
 * @param {Array<string>} [options.extraCandidates=[]] - Additional paths to probe first (e.g., `?sitemap=...` or user input).
 * @param {boolean} [options.requireMetaTags=true] - Require explicit WOOSH meta tags in the sitemap file.
 * @returns {Promise<{ found: boolean, config: Object|null, sourcePath: string|null, htmlText: string|null, candidatesTried: string[] }>}
 */
export async function discoverAndLoadSitemapConfig({
  extraCandidates = [],
  requireMetaTags = true,
} = {}) {
  const localCached = getCachedSiteConfig();
  const pointer = readSiteConfigPointer();

  let dirHandle = null;
  try {
    const h = await getStoredDirHandle();
    if (h && (await verifyDirPermission(h, false))) {
      dirHandle = h;
    }
  } catch {}

  const candidates = [];
  const addCandidate = (p) => {
    if (!p || typeof p !== "string") return;
    const trimmed = p.trim();
    if (!trimmed || trimmed.includes("..") || trimmed.includes("\\")) return;
    const clean = trimmed.startsWith("/") ? trimmed : `/${trimmed.replace(/^\/+/, "")}`;
    if (!candidates.includes(clean)) candidates.push(clean);
  };

  for (const extra of extraCandidates || []) {
    addCandidate(resolveConfiguredSitemapUrlPath({ sitemap: { path: extra } }));
  }

  // Remembered custom sitemap path from pointer or cached config
  if (pointer?.sitemapPath) {
    addCandidate(resolveConfiguredSitemapUrlPath({ sitemap: { path: pointer.sitemapPath } }));
  }
  if (localCached?.sitemap?.path) {
    addCandidate(resolveConfiguredSitemapUrlPath(localCached));
  }

  // Canonical default sitemap path at website root
  addCandidate(DEFAULT_SITEMAP_PATH);

  const candidatesTried = [];
  for (const candPath of candidates) {
    candidatesTried.push(candPath);
    const htmlText = await readSitemapCandidateText(candPath, { dirHandle });
    if (!htmlText) continue;

    let config = extractConfigFromSitemapHtml(htmlText, { requireMetaTags });
    if (!config) continue;

    let resolvedSource = candPath;
    let resolvedHtml = htmlText;

    // If a fallback file declares a custom sitemap location that exists, follow it as source of truth
    const declaredUrl = resolveConfiguredSitemapUrlPath(config);
    if (declaredUrl && declaredUrl !== candPath && !candidates.includes(declaredUrl)) {
      const targetHtml = await readSitemapCandidateText(declaredUrl, { dirHandle });
      if (targetHtml) {
        const targetCfg = extractConfigFromSitemapHtml(targetHtml, { requireMetaTags });
        if (targetCfg) {
          config = targetCfg;
          resolvedSource = declaredUrl;
          resolvedHtml = targetHtml;
        }
      }
    }

    cacheSiteConfig(config);
    saveIdbSiteConfig({
      config,
      sourcePath: resolvedSource,
      sitemapHtml: resolvedHtml,
    }).catch(() => {});
    return {
      found: true,
      config,
      sourcePath: resolvedSource,
      htmlText: resolvedHtml,
      candidatesTried,
    };
  }

  return {
    found: false,
    config: null,
    sourcePath: null,
    htmlText: null,
    candidatesTried,
  };
}

/**
 * Lightweight parser extracting active + draft page structure from `sitemap.html` HTML text
 * for offline IndexedDB awareness without introducing a circular dependency on sitemap-generator.
 *
 * @param {string} htmlText
 * @param {string} [systemFolder="_WOOSH_"]
 * @returns {{ active: Array<Object>, drafts: Array<Object>, allPaths: string[] }}
 */
export function parseSitemapStructureSummary(htmlText, systemFolder = DEFAULT_SYSTEM_FOLDER) {
  const active = [];
  const drafts = [];
  const seen = new Set();
  if (!htmlText) return { active, drafts, allPaths: [] };

  const cleanSys = String(systemFolder || DEFAULT_SYSTEM_FOLDER).replace(/^\/+|\/+$/g, "");
  const isSys = (loc) => {
    const clean = String(loc || "").replace(/^\/+/, "");
    return clean === cleanSys || clean.startsWith(`${cleanSys}/`);
  };

  const draftRegex = /<!--\s*DRAFT:\s*<li[^>]*>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>[\s\S]*?-->/gi;
  let dm;
  while ((dm = draftRegex.exec(htmlText)) !== null) {
    const href = dm[1];
    if (!href || isSys(href)) continue;
    const title = dm[2].replace(/<[^>]+>/g, "").trim() || href;
    if (!seen.has(href)) {
      seen.add(href);
      drafts.push({ loc: href, title, isDraft: true });
    }
  }

  const withoutComments = htmlText.replace(/<!--[\s\S]*?-->/g, "");
  const linkRegex = /<li[^>]*>\s*<a\s+([^>]*href=["']([^"']+)["'][^>]*)>(.*?)<\/a>/gi;
  let lm;
  while ((lm = linkRegex.exec(withoutComments)) !== null) {
    const attrs = lm[1] || "";
    const href = lm[2];
    if (!href || href.startsWith("#") || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
    if (isSys(href) || seen.has(href)) continue;
    seen.add(href);
    const title = (lm[3] || "").replace(/<[^>]+>/g, "").trim() || href;
    const descM = /\bdata-description=["']([^"']*)["']/i.exec(attrs);
    const lastM = /\bdata-lastmod=["']([^"']*)["']/i.exec(attrs);
    active.push({
      loc: href,
      title,
      description: descM ? descM[1] : "",
      lastmod: lastM ? lastM[1] : "",
      isDraft: false,
    });
  }

  return {
    active,
    drafts,
    allPaths: Array.from(seen),
  };
}

/**
 * Downloads (when needed or `forceRefresh: true`) `sitemap.html`, parses configuration
 * and complete site structure, and stores both in IndexedDB + `woosh.siteConfig` so
 * entering Edit Mode makes the editor aware of all pages offline.
 *
 * @param {Object} [options={}]
 * @param {boolean} [options.forceRefresh=true]
 * @param {Array<string>} [options.extraCandidates=[]]
 * @returns {Promise<{ found: boolean, config: Object|null, siteStructure: Object|null, sourcePath: string|null, htmlText: string|null }>}
 */
export async function downloadAndSyncSiteContext({
  forceRefresh = true,
  extraCandidates = [],
} = {}) {
  if (!forceRefresh) {
    const [idbRecord, idbStructure] = await Promise.all([
      getIdbSiteConfig().catch(() => null),
      getIdbSiteStructure().catch(() => null),
    ]);
    const idbCfg = idbRecord?.config || idbRecord;
    const localCfg = getCachedSiteConfig();
    const cfg = isValidSiteConfigObject(idbCfg) ? idbCfg : localCfg;
    if (cfg && idbStructure) {
      return {
        found: true,
        config: cfg,
        siteStructure: idbStructure,
        sourcePath: idbRecord?.sourcePath || resolveConfiguredSitemapUrlPath(cfg),
        htmlText: idbRecord?.sitemapHtml || null,
      };
    }
  }

  const discovery = await discoverAndLoadSitemapConfig({
    extraCandidates,
    requireMetaTags: true,
  });

  if (!discovery.found || !discovery.config) {
    const [idbRecord, idbStructure] = await Promise.all([
      getIdbSiteConfig().catch(() => null),
      getIdbSiteStructure().catch(() => null),
    ]);
    const idbCfg = idbRecord?.config || idbRecord;
    const cfg = isValidSiteConfigObject(idbCfg) ? idbCfg : getCachedSiteConfig();
    if (cfg) {
      cacheSiteConfig(cfg);
      return {
        found: true,
        config: cfg,
        siteStructure: idbStructure,
        sourcePath: idbRecord?.sourcePath || resolveConfiguredSitemapUrlPath(cfg),
        htmlText: idbRecord?.sitemapHtml || null,
      };
    }
    return {
      found: false,
      config: null,
      siteStructure: null,
      sourcePath: null,
      htmlText: null,
    };
  }

  const config = discovery.config;
  const sysFolder = resolveConfiguredSystemFolder(config);
  const parsedStruct = parseSitemapStructureSummary(discovery.htmlText || "", sysFolder);
  const siteStructure = {
    sitemapPath: discovery.sourcePath || resolveConfiguredSitemapUrlPath(config),
    systemFolder: sysFolder,
    lastUpdated: config.lastUpdated || "",
    active: parsedStruct.active,
    drafts: parsedStruct.drafts,
    allPaths: parsedStruct.allPaths,
    syncedAt: Date.now(),
  };

  await Promise.all([
    saveIdbSiteConfig({
      config,
      sourcePath: discovery.sourcePath || resolveConfiguredSitemapUrlPath(config),
      sitemapHtml: discovery.htmlText || null,
    }).catch(() => null),
    saveIdbSiteStructure(siteStructure).catch(() => null),
  ]);

  if (typeof document !== "undefined" && typeof CustomEvent === "function") {
    document.dispatchEvent(
      new CustomEvent("woosh:site-context-synced", {
        bubbles: true,
        composed: true,
        detail: {
          config,
          siteStructure,
          sourcePath: discovery.sourcePath,
        },
      })
    );
  }

  return {
    found: true,
    config,
    siteStructure,
    sourcePath: discovery.sourcePath,
    htmlText: discovery.htmlText,
  };
}

/**
 * Loads the site configuration.
 * Checks `localStorage["woosh.siteConfig"]` cache and IndexedDB first (unless `forceRefresh: true`),
 * then parses custom meta tags from the configured `sitemap.html` and updates caches.
 *
 * @param {{ forceRefresh?: boolean, requireMetaTags?: boolean }} [options={}]
 * @returns {Promise<Object|null>}
 */
async function loadSiteConfig({ forceRefresh = false, requireMetaTags = true } = {}) {
  if (!forceRefresh) {
    const cachedLocal = getCachedSiteConfig();
    if (cachedLocal) {
      return cachedLocal;
    }
    const idbRecord = await getIdbSiteConfig().catch(() => null);
    const idbCfg = idbRecord?.config || idbRecord;
    if (isValidSiteConfigObject(idbCfg)) {
      cacheSiteConfig(idbCfg);
      return idbCfg;
    }
  }

  const discovery = await discoverAndLoadSitemapConfig({ requireMetaTags });
  if (discovery.found && discovery.config) {
    return discovery.config;
  }

  return null;
}

/**
 * Saves the provided configuration data into the configured HTML sitemap file
 * (default `/sitemap.html`), updating `woosh.siteConfig`, `woosh.siteConfigPointer`, IndexedDB, and `nsStore`.
 * @param {Object} configData
 * @returns {Promise<{success: boolean, path?: string, method?: string, targets?: string[]}>}
 */
async function saveSiteConfig(configData, { initialHtml = "", directPublish = false } = {}) {
  const prevPointer = readSiteConfigPointer();
  const targetRel = resolveConfiguredSitemapRelPath(configData);
  const targetUrl = `/${targetRel}`;
  const sysFolder = resolveConfiguredSystemFolder(configData);

  let dirHandle = null;
  try {
    const h = await getStoredDirHandle();
    if (h && (await verifyDirPermission(h, false))) {
      dirHandle = h;
    }
  } catch {}

  // Read existing sitemap HTML (prefer target path, then previous/default paths to preserve page links on migration)
  let existingHtml = initialHtml || "";
  if (!existingHtml) {
    const readCandidates = [targetUrl];
    if (prevPointer?.sitemapPath && !readCandidates.includes(prevPointer.sitemapPath)) {
      readCandidates.push(prevPointer.sitemapPath);
    }
    if (!readCandidates.includes(DEFAULT_SITEMAP_PATH)) {
      readCandidates.push(DEFAULT_SITEMAP_PATH);
    }

    for (const cand of readCandidates) {
      const found = await readSitemapCandidateText(cand, { dirHandle });
      if (found) {
        existingHtml = found;
        break;
      }
    }
  }

  // Update HTML with new config data (meta tags + global JSON-LD only)
  const updatedHtml = injectConfigIntoSitemapHtml(existingHtml, configData);
  const suggestedName = targetRel.split("/").pop() || "sitemap.html";
  const types = [{ description: "HTML Sitemap", accept: { "text/html": [".html"] } }];

  const res = await saveFileSmart(targetRel, updatedHtml, suggestedName, types, {
    kind: "sitemap",
    isDependent: true,
    directPublish,
  });

  // Persist full config and pointer in localStorage + IndexedDB
  cacheSiteConfig(configData);
  const parsedStruct = parseSitemapStructureSummary(updatedHtml, sysFolder);
  await Promise.all([
    saveIdbSiteConfig({
      config: configData,
      sourcePath: targetUrl,
      sitemapHtml: updatedHtml,
    }).catch(() => {}),
    saveIdbSiteStructure({
      sitemapPath: targetUrl,
      systemFolder: sysFolder,
      lastUpdated: configData.lastUpdated || "",
      active: parsedStruct.active,
      drafts: parsedStruct.drafts,
      allPaths: parsedStruct.allPaths,
      syncedAt: Date.now(),
    }).catch(() => {}),
  ]);

  return {
    success: true,
    path: targetUrl,
    method: res.savedDirectly ? "fsapi" : "opfs",
    targets: res.targets,
  };
}

export {
  loadSiteConfig,
  saveSiteConfig,
};

