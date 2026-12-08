/**
 * @fileoverview Module for handling site configuration loading, saving, and persistence via the configured HTML sitemap (default `/sitemap.html`).
 * The configured `sitemap.html` is the consolidated single source of truth for site configuration and navigation.
 * @license AGPL-3.0-only
 */

import { createNSStore } from "./async-nsstore.js";
import { saveFileSmart, readFileFromDir } from "./fileIO.js";
import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import { readLocalPersistedText } from "./persistStore.js";
import { formatReadableDate, resolveBaseUrl } from "./utils.js";
import { fetchWithRetry, fetchWithTimeout } from "./net.js";

export const DEFAULT_SYSTEM_FOLDER = "_WOOSH_";
export const DEFAULT_SITEMAP_PATH = "/sitemap.html";
export const DEFAULT_SITEMAP_REL_PATH = "sitemap.html";
const CONFIG_POINTER_KEY = "woosh.siteConfigPointer";

let siteConfigStoreInstance = null;

const getSiteConfigStore = (storeNamespace) => {
  if (
    !siteConfigStoreInstance ||
    siteConfigStoreInstance.namespace !== storeNamespace
  ) {
    siteConfigStoreInstance = createNSStore({
      storage: typeof sessionStorage !== "undefined" ? sessionStorage : null,
      namespace: storeNamespace,
    });
  }
  return siteConfigStoreInstance;
};

/**
 * Infers the active system folder name from a module URL inside `<systemFolder>/(lib|CMS|plugins)/...`.
 * Falls back to empty string when the URL does not match that layout.
 *
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {string}
 */
export function detectSystemFolderFromModuleUrl(moduleUrl = import.meta.url) {
  try {
    const pathname = new URL(moduleUrl, "http://localhost/").pathname || "";
    const match = /\/([^/]+)\/(?:lib|CMS|plugins)(?:\/|$)/i.exec(pathname);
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

/**
 * Returns the rooted URL prefix for the active system folder (e.g. `"/_WOOSH_"`).
 *
 * @param {Object|null} [config=null]
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {string}
 */
export function getSystemRootPrefix(config = null, moduleUrl = import.meta.url) {
  return `/${resolveConfiguredSystemFolder(config, moduleUrl)}`;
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

function readSiteConfigPointer() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(CONFIG_POINTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeSiteConfigPointer(configData) {
  try {
    if (typeof localStorage === "undefined" || !configData) return;
    const pointer = {
      sitemapPath: resolveConfiguredSitemapUrlPath(configData),
      systemFolder: resolveConfiguredSystemFolder(configData),
      sitemapXmlPath: configData.sitemapXml?.path || "sitemap.xml",
      atomPath: configData.atom?.path || "feed.xml",
    };
    localStorage.setItem(CONFIG_POINTER_KEY, JSON.stringify(pointer));
  } catch {}
}

/**
 * Extracts configuration object from a sitemap.html text/DOM representation.
 * @param {string} htmlText
 * @returns {Object|null}
 */
export function extractConfigFromSitemapHtml(htmlText) {
  if (!htmlText) return null;
  const detectedSys = detectSystemFolderFromModuleUrl() || DEFAULT_SYSTEM_FOLDER;
  try {
    if (typeof DOMParser !== "undefined") {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlText, "text/html");

      // 1. Try script tag with ID #woosh-site-config
      const scriptEl = doc.getElementById("woosh-site-config");
      if (scriptEl && scriptEl.textContent.trim()) {
        try {
          const parsed = JSON.parse(scriptEl.textContent.trim());
          if (parsed && typeof parsed === "object") {
            if (!parsed.systemFolder) {
              parsed.systemFolder = detectedSys;
            }
            if (!parsed.sitemap) {
              parsed.sitemap = { path: DEFAULT_SITEMAP_PATH, autoGenerate: true };
            } else if (!parsed.sitemap.path) {
              parsed.sitemap.path = DEFAULT_SITEMAP_PATH;
            }
            if (!parsed.atom) {
              parsed.atom = { path: "feed.xml", autoGenerate: true };
            }
            if (!parsed.jsonLd) {
              const globalScript = doc.getElementById("woosh-global-jsonld");
              if (globalScript && globalScript.textContent.trim()) {
                try {
                  parsed.jsonLd = JSON.parse(globalScript.textContent.trim());
                } catch (e) {
                  parsed.jsonLd = { raw: globalScript.textContent.trim() };
                }
              }
            }
            return parsed;
          }
        } catch (e) {
          console.warn("Failed to parse #woosh-site-config JSON in sitemap.html:", e);
        }
      }

      // 2. Fallback: Parse meta tags
      const getMeta = (name) => doc.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || "";
      const siteTitle = getMeta("site-title") || doc.title || "WOOSH CMS";
      const siteDesc = getMeta("site-description");
      const systemFolder = getMeta("system-folder") || detectedSys;
      const sitemapPath = getMeta("sitemap-path") || DEFAULT_SITEMAP_PATH;
      const baseUrl = getMeta("base-url");
      const domain = getMeta("domain");
      const autoGenStr = getMeta("sitemap-autogenerate");
      const sitemapXmlPath = getMeta("sitemap-xml-path") || "sitemap.xml";
      const sitemapXmlAutoGenStr = getMeta("sitemap-xml-autogenerate");
      const atomPath = getMeta("atom-path") || "feed.xml";
      const atomAutoGenStr = getMeta("atom-autogenerate");
      const version = getMeta("version") || "2.0.0";
      const lastUpdatedMeta = getMeta("last-updated");

      return {
        name: { title: siteTitle, description: siteDesc },
        systemFolder,
        sitemap: { path: sitemapPath, autoGenerate: autoGenStr !== "false" },
        sitemapXml: { path: sitemapXmlPath, autoGenerate: sitemapXmlAutoGenStr !== "false" },
        atom: { path: atomPath, autoGenerate: atomAutoGenStr !== "false" },
        baseUrl,
        domain,
        version,
        lastUpdated: lastUpdatedMeta || "",
      };
    } else {
      // Regex fallback for Node/testing environment
      const scriptMatch = /<script\s+id=["']woosh-site-config["'][^>]*>([\s\S]*?)<\/script>/i.exec(htmlText);
      if (scriptMatch && scriptMatch[1].trim()) {
        try {
          const parsed = JSON.parse(scriptMatch[1].trim());
          if (parsed && typeof parsed === "object") {
            if (!parsed.systemFolder) parsed.systemFolder = detectedSys;
            if (!parsed.sitemap) parsed.sitemap = { path: DEFAULT_SITEMAP_PATH, autoGenerate: true };
            else if (!parsed.sitemap.path) parsed.sitemap.path = DEFAULT_SITEMAP_PATH;
            return parsed;
          }
        } catch (e) {}
      }
      const getMetaRegex = (name) => {
        const m = new RegExp(`<meta\\s+name=["']${name}["']\\s+content=["']([^"']*)["']`, "i").exec(htmlText);
        return m ? m[1] : "";
      };
      return {
        name: { title: getMetaRegex("site-title") || "WOOSH CMS", description: getMetaRegex("site-description") },
        systemFolder: getMetaRegex("system-folder") || detectedSys,
        sitemap: {
          path: getMetaRegex("sitemap-path") || DEFAULT_SITEMAP_PATH,
          autoGenerate: getMetaRegex("sitemap-autogenerate") !== "false",
        },
        sitemapXml: { path: getMetaRegex("sitemap-xml-path") || "sitemap.xml", autoGenerate: getMetaRegex("sitemap-xml-autogenerate") !== "false" },
        atom: { path: getMetaRegex("atom-path") || "feed.xml", autoGenerate: getMetaRegex("atom-autogenerate") !== "false" },
        baseUrl: getMetaRegex("base-url"),
        domain: getMetaRegex("domain"),
        version: getMetaRegex("version") || "2.0.0",
        lastUpdated: getMetaRegex("last-updated"),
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
        const jsonM = /"lastUpdated"\s*:\s*"([^"]+)"/i.exec(htmlOrDoc);
        if (jsonM) return jsonM[1];
        const timeM = /<time[^>]*datetime=["']([^"']+)["']/i.exec(htmlOrDoc);
        if (timeM) return timeM[1];
        return null;
      }
    } else {
      doc = htmlOrDoc;
    }

    const meta = doc.querySelector('meta[name="last-updated"]');
    if (meta?.getAttribute("content")) return meta.getAttribute("content");

    const cfgScript = doc.getElementById("woosh-site-config");
    if (cfgScript && cfgScript.textContent.trim()) {
      try {
        const parsed = JSON.parse(cfgScript.textContent.trim());
        if (parsed?.lastUpdated) return parsed.lastUpdated;
      } catch (e) {}
    }

    const timeEl = doc.querySelector(".sitemap-updated time, #sitemap-last-updated time, time");
    if (timeEl?.getAttribute("datetime")) return timeEl.getAttribute("datetime");
    if (timeEl?.textContent?.trim()) return timeEl.textContent.trim();
  } catch (e) {
    console.warn("Could not extract last-updated from sitemap:", e);
  }
  return null;
}

/**
 * Injects/updates configuration data inside sitemap.html HTML text.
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
  const resolvedSysFolder = resolveConfiguredSystemFolder(configData);
  const resolvedSitemapUrl = configData.sitemap?.path
    ? resolveConfiguredSitemapUrlPath(configData)
    : DEFAULT_SITEMAP_PATH;

  configData.systemFolder = resolvedSysFolder;
  configData.sitemap = {
    ...(configData.sitemap || {}),
    path: configData.sitemap?.path || resolvedSitemapUrl,
    autoGenerate: configData.sitemap?.autoGenerate !== false,
  };
  configData.lastUpdated = isoLastUpdated;

  // Update script tag
  let scriptEl = doc.getElementById("woosh-site-config");
  if (!scriptEl) {
    scriptEl = doc.createElement("script");
    scriptEl.id = "woosh-site-config";
    scriptEl.type = "application/json";
    head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(configData, null, 2);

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
  setMeta("system-folder", resolvedSysFolder);
  setMeta("sitemap-path", configData.sitemap.path);
  setMeta("base-url", configData.baseUrl || "");
  setMeta("domain", configData.domain || "");
  setMeta("sitemap-autogenerate", configData.sitemap?.autoGenerate !== false);
  setMeta("sitemap-xml-path", configData.sitemapXml?.path || "sitemap.xml");
  setMeta("sitemap-xml-autogenerate", configData.sitemapXml?.autoGenerate !== false);
  setMeta("atom-path", configData.atom?.path || "feed.xml");
  setMeta("version", configData.version || "2.0.0");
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

  // Global JSON-LD Script tag in sitemap.html
  if (configData.jsonLd) {
    let globalLdScript = doc.getElementById("woosh-global-jsonld");
    if (!globalLdScript) {
      globalLdScript = doc.createElement("script");
      globalLdScript.id = "woosh-global-jsonld";
      globalLdScript.setAttribute("type", "application/ld+json");
      head.appendChild(globalLdScript);
    }
    let ldContent = "";
    if (typeof configData.jsonLd.raw === "string" && configData.jsonLd.raw.trim()) {
      ldContent = configData.jsonLd.raw.trim();
    } else if (configData.jsonLd.parsed) {
      ldContent = JSON.stringify(configData.jsonLd.parsed, null, 2);
    } else {
      ldContent = JSON.stringify(configData.jsonLd, null, 2);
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
    const baseUrl = resolveBaseUrl(activeConfig);
    if (!baseUrl) {
      return { hasChanged: false, reason: "no_base_url" };
    }

    const sitemapRel = resolveConfiguredSitemapRelPath(activeConfig);
    let onlineUrl;
    try {
      onlineUrl = new URL(sitemapRel, baseUrl).href;
    } catch {
      return { hasChanged: false, reason: "invalid_url" };
    }

    // Skip self-check if pointing to the exact current page URL
    if (typeof window !== "undefined" && window.location) {
      if (onlineUrl === window.location.href) {
        return { hasChanged: false, reason: "same_page" };
      }
    }

    console.log(`Checking online sitemap status at ${onlineUrl}...`);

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
      return { hasChanged: false, reason };
    }

    if (!response.ok) {
      return { hasChanged: false, reason: `http_${response.status}` };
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
          };
        } else if (onlineTime < localTime) {
          // Local is ahead of online; not an online update conflict
          return { hasChanged: false, onlineUrl, onlineDate, localDate, baseUrl };
        }
      } else if (onlineDate !== localDate) {
        return {
          hasChanged: true,
          onlineUrl,
          onlineDate,
          localDate,
          baseUrl,
          reason: "different_datestring",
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
        };
      }
    }

    return { hasChanged: false, onlineUrl, onlineDate, localDate, baseUrl };
  } catch (err) {
    console.warn("Online sitemap check error:", err);
    return { hasChanged: false, reason: err.message };
  }
}

/**
 * Loads the site configuration from the configured HTML sitemap (default `/sitemap.html`),
 * checking any remembered custom sitemap location first and falling back to `<systemFolder>/sitemap.html`
 * or nsStore cache only if the primary sitemap file is not yet present.
 * @returns {Promise<Object|null>}
 */
async function loadSiteConfig() {
  const store = getSiteConfigStore("siteconfig");
  let cachedConfig = null;
  try {
    cachedConfig = await store?.getItem("config");
  } catch {}

  const pointer = readSiteConfigPointer();
  const detectedSys = detectSystemFolderFromModuleUrl() || DEFAULT_SYSTEM_FOLDER;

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
    const clean = p.startsWith("/") ? p : `/${p.replace(/^\/+/, "")}`;
    if (!candidates.includes(clean)) candidates.push(clean);
  };

  // 1. Check remembered custom sitemap path from pointer or cached session config
  if (pointer?.sitemapPath) {
    addCandidate(resolveConfiguredSitemapUrlPath({ sitemap: { path: pointer.sitemapPath } }));
  }
  if (cachedConfig?.sitemap?.path) {
    addCandidate(resolveConfiguredSitemapUrlPath(cachedConfig));
  }

  // 2. Canonical default sitemap path at website root
  addCandidate(DEFAULT_SITEMAP_PATH);

  // 3. Legacy fallback inside runtime system folder (only if primary sitemap doesn't exist)
  addCandidate(`/${detectedSys}/sitemap.html`);

  for (const candPath of candidates) {
    const htmlText = await readSitemapCandidateText(candPath, { dirHandle });
    if (!htmlText) continue;

    let config = extractConfigFromSitemapHtml(htmlText);
    if (!config) continue;

    // If a fallback file points to a custom sitemap location that exists, prefer that location as source of truth
    const declaredUrl = resolveConfiguredSitemapUrlPath(config);
    if (declaredUrl && declaredUrl !== candPath && !candidates.includes(declaredUrl)) {
      const targetHtml = await readSitemapCandidateText(declaredUrl, { dirHandle });
      if (targetHtml) {
        const targetCfg = extractConfigFromSitemapHtml(targetHtml);
        if (targetCfg) {
          config = targetCfg;
        }
      }
    }

    try {
      await store.setItem("config", config);
    } catch {}
    writeSiteConfigPointer(config);
    return config;
  }

  // Fallback: Read from nsStore if available
  if (cachedConfig) {
    return cachedConfig;
  }

  return null;
}

/**
 * Saves the provided configuration data into the configured HTML sitemap file
 * (default `/sitemap.html`), updating `woosh.siteConfigPointer` and `nsStore`.
 * @param {Object} configData
 * @returns {Promise<{success: boolean, path?: string, method?: string, targets?: string[]}>}
 */
async function saveSiteConfig(configData) {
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
  let existingHtml = "";
  const readCandidates = [targetUrl];
  if (prevPointer?.sitemapPath && !readCandidates.includes(prevPointer.sitemapPath)) {
    readCandidates.push(prevPointer.sitemapPath);
  }
  if (!readCandidates.includes(DEFAULT_SITEMAP_PATH)) {
    readCandidates.push(DEFAULT_SITEMAP_PATH);
  }
  const legacySysUrl = `/${sysFolder}/sitemap.html`;
  if (!readCandidates.includes(legacySysUrl)) {
    readCandidates.push(legacySysUrl);
  }

  for (const cand of readCandidates) {
    const found = await readSitemapCandidateText(cand, { dirHandle });
    if (found) {
      existingHtml = found;
      break;
    }
  }

  // Update HTML with new config data
  const updatedHtml = injectConfigIntoSitemapHtml(existingHtml, configData);
  const suggestedName = targetRel.split("/").pop() || "sitemap.html";
  const types = [{ description: "HTML Sitemap", accept: { "text/html": [".html"] } }];

  const res = await saveFileSmart(targetRel, updatedHtml, suggestedName, types, {
    kind: "sitemap",
    isDependent: true,
  });

  // Persist pointer and session cache
  writeSiteConfigPointer(configData);
  try {
    const store = getSiteConfigStore("siteconfig");
    if (store && configData) {
      await store.setItem("config", configData);
    }
  } catch (err) {
    console.warn("⚠️ Could not save to nsStore:", err.message);
  }

  return {
    success: true,
    path: targetUrl,
    method: res.savedDirectly ? "fsapi" : "download",
    targets: res.targets,
  };
}

export {
  loadSiteConfig,
  saveSiteConfig,
  getSiteConfigStore,
};

