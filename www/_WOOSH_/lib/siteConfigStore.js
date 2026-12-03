/**
 * @fileoverview Module for handling site configuration loading, saving, and persistence via _WOOSH_/sitemap.html.
 * _WOOSH_/sitemap.html is the consolidated single source of truth for site configuration and navigation.
 * @license AGPL-3.0-only
 */

import { createNSStore } from "./async-nsstore.js";
import { saveFileSmart } from "./fileIO.js";
import { readLocalPersistedText } from "./persistStore.js";
import { formatReadableDate, resolveBaseUrl } from "./utils.js";
import { fetchWithRetry, fetchWithTimeout } from "./net.js";

let siteConfigStoreInstance = null;

const getSiteConfigStore = (storeNamespace) => {
  if (
    !siteConfigStoreInstance ||
    siteConfigStoreInstance.namespace !== storeNamespace
  ) {
    siteConfigStoreInstance = createNSStore({
      storage: sessionStorage,
      namespace: storeNamespace,
    });
  }
  return siteConfigStoreInstance;
};

/**
 * Normalizes `config.sitemap.path` to a path relative to the served website root
 * (e.g. `"/sitemap.html"` -> `"sitemap.html"`, `"/_WOOSH_/sitemap.html"` -> `"_WOOSH_/sitemap.html"`).
 *
 * @param {Object|null} [config=null]
 * @returns {string}
 */
export function resolveConfiguredSitemapRelPath(config = null) {
  const sysFolder =
    String(config?.systemFolder || "_WOOSH_")
      .trim()
      .replace(/^\/+|\/+$/g, "") || "_WOOSH_";
  const defaultRel = `${sysFolder}/sitemap.html`;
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
 * Extracts configuration object from a sitemap.html text/DOM representation.
 * @param {string} htmlText
 * @returns {Object|null}
 */
export function extractConfigFromSitemapHtml(htmlText) {
  if (!htmlText) return null;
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
      const systemFolder = getMeta("system-folder") || "_WOOSH_";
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
        sitemap: { path: "_WOOSH_/sitemap.html", autoGenerate: autoGenStr !== "false" },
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
          if (parsed && typeof parsed === "object") return parsed;
        } catch (e) {}
      }
      const getMetaRegex = (name) => {
        const m = new RegExp(`<meta\\s+name=["']${name}["']\\s+content=["']([^"']*)["']`, "i").exec(htmlText);
        return m ? m[1] : "";
      };
      return {
        name: { title: getMetaRegex("site-title") || "WOOSH CMS", description: getMetaRegex("site-description") },
        systemFolder: getMetaRegex("system-folder") || "_WOOSH_",
        sitemap: { path: "_WOOSH_/sitemap.html", autoGenerate: getMetaRegex("sitemap-autogenerate") !== "false" },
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

  // Ensure lastUpdated is populated
  const isoLastUpdated = configData.lastUpdated || new Date().toISOString();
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
  setMeta("system-folder", configData.systemFolder || "_WOOSH_");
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
      p.setAttribute("style", "margin: 4px 0 20px; font-size: 0.85rem; color: var(--text-muted, #64748b);");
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

    // 2. Fetch or resolve local sitemap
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
      if (!localHtml) {
        try {
          const localSitemapUrl = new URL("../sitemap.html", import.meta.url).href;
          const localRes = await fetchWithTimeout(localSitemapUrl, { cache: "no-cache", timeoutMs: 4000 });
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
 * Loads the site configuration from _WOOSH_/sitemap.html, falling back to nsstore.
 * @returns {Promise<Object|null>}
 */
async function loadSiteConfig() {
  try {
    const localHtml = await readLocalPersistedText("_WOOSH_/sitemap.html");
    if (localHtml) {
      const localCfg = extractConfigFromSitemapHtml(localHtml);
      if (localCfg) {
        const store = getSiteConfigStore("siteconfig");
        await store.setItem("config", localCfg);
        return localCfg;
      }
    }
  } catch {}

  try {
    const sitemapPath = new URL("../sitemap.html", import.meta.url).href;
    console.log(`Attempting to fetch sitemap.html from: ${sitemapPath}`);
    const response = await fetchWithRetry(sitemapPath, { timeoutMs: 6000, retries: 1 });
    if (!response.ok) throw new Error("Failed to load sitemap.html");
    const htmlText = await response.text();
    const config = extractConfigFromSitemapHtml(htmlText);
    if (config) {
      // Store in nsStore cache
      const store = getSiteConfigStore("siteconfig");
      await store.setItem("config", config);
      return config;
    }
  } catch (err) {
    console.warn("⚠️ Could not load sitemap.html from file system:", err.message);
  }

  // Fallback: check root /sitemap.html in case site config was placed at web root
  try {
    const rootLocalHtml = await readLocalPersistedText("/sitemap.html");
    if (rootLocalHtml) {
      const rootCfg = extractConfigFromSitemapHtml(rootLocalHtml);
      if (rootCfg) {
        const store = getSiteConfigStore("siteconfig");
        await store.setItem("config", rootCfg);
        return rootCfg;
      }
    }
    const rootRes = await fetchWithRetry("/sitemap.html", { timeoutMs: 5000, retries: 1 });
    if (rootRes.ok) {
      const rootCfg = extractConfigFromSitemapHtml(await rootRes.text());
      if (rootCfg) {
        const store = getSiteConfigStore("siteconfig");
        await store.setItem("config", rootCfg);
        return rootCfg;
      }
    }
  } catch {}

  // Fallback: Read from nsStore
  try {
    const store = getSiteConfigStore("siteconfig");
    const cached = await store?.getItem("config");
    if (cached) {
      console.log("✅ Falling back to reading site-config from nsStore.");
      return cached;
    }
  } catch (e) {}

  return null;
}

/**
 * Saves the provided configuration data by updating _WOOSH_/sitemap.html (and mirroring to
 * a custom website-root sitemap path if configured) and refreshing the sessionStorage config cache.
 * @param {Object} configData
 * @returns {Promise<{success: boolean, method?: string}>}
 */
async function saveSiteConfig(configData) {
  // Read existing _WOOSH_/sitemap.html (prefer locally persisted copy first)
  let existingHtml = "";
  try {
    const localHtml = await readLocalPersistedText("_WOOSH_/sitemap.html");
    if (localHtml) {
      existingHtml = localHtml;
    } else {
      const sitemapPath = new URL("../sitemap.html", import.meta.url).href;
      const res = await fetchWithTimeout(sitemapPath, { timeoutMs: 5000 });
      if (res.ok) existingHtml = await res.text();
    }
  } catch (e) {}

  // Update HTML with new config data
  const updatedHtml = injectConfigIntoSitemapHtml(existingHtml, configData);

  // Always save global config source at _WOOSH_/sitemap.html
  const targetPath = "_WOOSH_/sitemap.html";
  const types = [{ description: "HTML Sitemap", accept: { "text/html": [".html"] } }];

  const res = await saveFileSmart(targetPath, updatedHtml, "sitemap.html", types, {
    kind: "config",
    isDependent: true,
  });

  // If sitemap.path points to another site-root path (e.g. "/sitemap.html"), keep it in sync too
  const configuredRel = resolveConfiguredSitemapRelPath(configData);
  if (configuredRel && configuredRel !== "_WOOSH_/sitemap.html") {
    try {
      let customExisting = await readLocalPersistedText(`/${configuredRel}`);
      if (!customExisting) {
        const customRes = await fetchWithTimeout(`/${configuredRel}`, { cache: "no-cache", timeoutMs: 5000 }).catch(() => null);
        if (customRes?.ok) customExisting = await customRes.text();
      }
      const updatedCustomHtml = injectConfigIntoSitemapHtml(
        customExisting || existingHtml,
        configData
      );
      await saveFileSmart(configuredRel, updatedCustomHtml, "sitemap.html", types, {
        kind: "sitemap",
        isDependent: true,
      });
    } catch (err) {
      console.warn(`Could not sync configured sitemap ${configuredRel}:`, err?.message || err);
    }
  }

  // Update nsStore
  try {
    const store = getSiteConfigStore("siteconfig");
    if (store && configData) {
      await store.setItem("config", configData);
    }
  } catch (err) {
    console.warn("⚠️ Could not save to nsStore:", err.message);
  }

  return { success: true, method: res.savedDirectly ? "fsapi" : "download", targets: res.targets };
}

export {
  loadSiteConfig,
  saveSiteConfig,
  getSiteConfigStore,
};
