/**
 * @fileoverview Module for handling site configuration loading, saving, and persistence via _WOOSH_/sitemap.html.
 * _WOOSH_/sitemap.html is the consolidated single source of truth for site configuration and navigation.
 */

import { createNSStore } from "./nsstore.js";
import { saveFileSmart } from "./fileIO.js";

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
 * Extracts configuration object from a sitemap.html text/DOM representation.
 * @param {string} htmlText
 * @returns {Object|null}
 */
export function extractConfigFromSitemapHtml(htmlText) {
  if (!htmlText) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, "text/html");

    // 1. Try script tag with ID #woosh-site-config
    const scriptEl = doc.getElementById("woosh-site-config");
    if (scriptEl && scriptEl.textContent.trim()) {
      try {
        const parsed = JSON.parse(scriptEl.textContent.trim());
        if (parsed && typeof parsed === "object") {
          // Ensure atom and sitemapXml defaults are present if not explicitly set
          if (!parsed.atom) {
            parsed.atom = { path: "feed.xml", autoGenerate: true };
          }
          // Extract global JSON-LD from separate script tag if not in config JSON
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
    const siteTitle = getMeta("site-title") || doc.title || "Woosh Smartpage";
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

    return {
      name: {
        title: siteTitle,
        description: siteDesc,
      },
      systemFolder,
      sitemap: {
        path: "_WOOSH_/sitemap.html",
        autoGenerate: autoGenStr !== "false",
      },
      sitemapXml: {
        path: sitemapXmlPath,
        autoGenerate: sitemapXmlAutoGenStr !== "false",
      },
      atom: {
        path: atomPath,
        autoGenerate: atomAutoGenStr !== "false",
      },
      baseUrl,
      domain,
      version,
    };
  } catch (err) {
    console.error("Error extracting config from sitemap.html:", err);
    return null;
  }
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
 * Step 1 Workflow: Checks the official remote sitemap.html (using baseUrl)
 * to verify if someone updated the site in the meantime.
 * @param {string} [localSitemapHtml=null]
 * @returns {Promise<boolean>} True if safe to proceed, false if user aborted.
 */
export async function checkOfficialSitemapConflict(localSitemapHtml = null) {
  try {
    const store = getSiteConfigStore("siteconfig");
    const currentConfig = store?.getItem("config");
    const baseUrl = currentConfig?.baseUrl;
    if (!baseUrl) return true;

    let officialUrl;
    try {
      officialUrl = new URL("_WOOSH_/sitemap.html", baseUrl).href;
    } catch {
      return true;
    }

    // Skip self-check if official URL is identical to current window location
    if (officialUrl === window.location.href) return true;

    console.log(`Checking official sitemap at ${officialUrl}...`);
    const response = await fetch(officialUrl, { cache: "no-cache" });
    if (!response.ok) return true;

    const remoteHtml = await response.text();

    let localHtml = localSitemapHtml;
    if (!localHtml) {
      const sitemapPath = new URL("../sitemap.html", import.meta.url).href;
      const localRes = await fetch(sitemapPath, { cache: "no-cache" });
      if (localRes.ok) localHtml = await localRes.text();
    }

    if (localHtml && remoteHtml) {
      const normLocal = localHtml.replace(/\s+/g, " ").trim();
      const normRemote = remoteHtml.replace(/\s+/g, " ").trim();

      if (normLocal !== normRemote) {
        const proceed = confirm(
          `⚠️ Warning: Somebody updated the site in the meantime!\n\n` +
          `The official version of sitemap.html on the server (${officialUrl}) is different from your local version.\n\n` +
          `Do you want to proceed with saving anyway?`
        );
        if (!proceed) return false;
      }
    }
  } catch (err) {
    console.warn("Could not verify official sitemap version:", err.message);
  }
  return true;
}

/**
 * Loads the site configuration from _WOOSH_/sitemap.html, falling back to nsstore.
 * @returns {Promise<Object|null>}
 */
async function loadSiteConfig() {
  try {
    const sitemapPath = new URL("../sitemap.html", import.meta.url).href;
    console.log(`Attempting to fetch sitemap.html from: ${sitemapPath}`);
    const response = await fetch(sitemapPath);
    if (!response.ok) throw new Error("Failed to load sitemap.html");
    const htmlText = await response.text();
    const config = extractConfigFromSitemapHtml(htmlText);
    if (config) {
      // Store in nsStore cache
      const store = getSiteConfigStore("siteconfig");
      store.setItem("config", config);
      return config;
    }
  } catch (err) {
    console.warn("⚠️ Could not load sitemap.html from file system:", err.message);
  }

  // Fallback: Read from nsStore
  try {
    const store = getSiteConfigStore("siteconfig");
    if (store && store.getItem("config")) {
      console.log("✅ Falling back to reading site-config from nsStore.");
      return store.getItem("config");
    }
  } catch (e) {}

  return null;
}

/**
 * Saves the provided configuration data by updating _WOOSH_/sitemap.html.
 * Workflow:
 * 1. Check official sitemap.html for changes and warn if conflict.
 * 2. Save config data into _WOOSH_/sitemap.html locally.
 * @param {Object} configData
 * @returns {Promise<{success: boolean, method?: string, aborted?: boolean}>}
 */
async function saveSiteConfig(configData) {
  // Step 1: Check official sitemap
  const safe = await checkOfficialSitemapConflict();
  if (!safe) {
    console.log("💾 Save configuration aborted by user due to conflict.");
    return { success: false, aborted: true };
  }

  // Step 2: Read existing sitemap.html
  let existingHtml = "";
  try {
    const sitemapPath = new URL("../sitemap.html", import.meta.url).href;
    const res = await fetch(sitemapPath);
    if (res.ok) existingHtml = await res.text();
  } catch (e) {}

  // Update HTML with new config data
  const updatedHtml = injectConfigIntoSitemapHtml(existingHtml, configData);

  // Save sitemap.html using saveFileSmart
  const targetPath = "_WOOSH_/sitemap.html";
  const types = [{ description: "HTML Sitemap", accept: { "text/html": [".html"] } }];

  const res = await saveFileSmart(targetPath, updatedHtml, "sitemap.html", types);

  // Update nsStore
  try {
    const store = getSiteConfigStore("siteconfig");
    if (store && configData) {
      store.setItem("config", configData);
    }
  } catch (err) {
    console.warn("⚠️ Could not save to nsStore:", err.message);
  }

  return { success: true, method: res.savedDirectly ? "fsapi" : "download" };
}

export {
  loadSiteConfig,
  saveSiteConfig,
  getSiteConfigStore,
};
