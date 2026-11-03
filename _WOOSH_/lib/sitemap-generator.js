/**
 * @file sitemap-generator.js
 * @description Sitemap Generator Library for WOOSH SmartPage.
 * Handles website discovery, HTML sitemap parsing/building for _WOOSH_/sitemap.html,
 * and the full generate-and-save workflow invoked after page saves.
 */

import { loadSiteConfig, checkOfficialSitemapConflict } from "./siteConfigStore.js";
import { saveFileSmart } from "./fileIO.js";

/**
 * Discovers the website tree by following rel links.
 * @param {string} startUrl - The URL to start discovery from.
 * @param {boolean} deepScan - Whether to fetch discovered pages to find more links.
 * @returns {Promise<Set<string>>} - A set of discovered URLs.
 */
export async function discoverSite(startUrl, deepScan = false) {
    const visited = new Set();
    const queue = [startUrl];
    const siteUrls = new Set();

    while (queue.length > 0) {
        const url = queue.shift();
        if (visited.has(url)) continue;
        visited.add(url);

        try {
            let doc;
            if (url === window.location.href) {
                doc = document;
            } else if (deepScan) {
                const response = await fetch(url);
                if (!response.ok) continue;
                const html = await response.text();
                const parser = new DOMParser();
                doc = parser.parseFromString(html, 'text/html');
            } else {
                siteUrls.add(url);
                continue;
            }

            siteUrls.add(url);

            const relLinks = doc.querySelectorAll('link[rel="next"], link[rel="prev"], link[rel="up"]');
            for (const link of relLinks) {
                const href = link.getAttribute('href');
                if (href) {
                    const absoluteUrl = new URL(href, url).href;
                    if (new URL(absoluteUrl).origin === window.location.origin) {
                        if (!visited.has(absoluteUrl)) {
                            queue.push(absoluteUrl);
                        }
                    }
                }
            }
        } catch (err) {
            console.warn(`Could not process ${url}:`, err);
        }
    }

    return siteUrls;
}

/**
 * Helper to escape special characters for XML/HTML.
 * @param {*} unsafe 
 * @returns {string}
 */
function escapeXml(unsafe) {
    if (unsafe === null || unsafe === undefined) return "";
    return String(unsafe)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

/**
 * Helper to resolve relative path or URL to absolute URL.
 * @param {string} loc
 * @param {string} baseUrl
 * @returns {string}
 */
function toAbsoluteUrl(loc, baseUrl) {
    if (!loc) return "";
    if (/^https?:\/\//i.test(loc)) return loc;
    if (!baseUrl) {
        if (typeof window !== "undefined" && window.location?.origin) {
            try {
                return new URL(loc, window.location.origin).href;
            } catch (e) {}
        }
        return loc;
    }
    const cleanBase = baseUrl.replace(/\/$/, "");
    const cleanLoc = loc.startsWith("/") ? loc : `/${loc}`;
    return `${cleanBase}${cleanLoc}`;
}

/**
 * Parses an existing _WOOSH_/sitemap.html string into a Map of relative path -> Entry.
 * @param {string} htmlText - The raw sitemap HTML.
 * @returns {Map<string, Object>} - A map of page data objects.
 */
export function parseSitemapHtml(htmlText) {
    const siteIndex = new Map();
    if (!htmlText) return siteIndex;

    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlText, "text/html");
        const links = doc.querySelectorAll("#sitemap-nav a, .sitemap-list a, nav a");
        
        links.forEach((a) => {
            const href = a.getAttribute("href");
            if (!href) return;

            const title = a.textContent.trim() || href;
            const description = a.getAttribute("data-description") || "";
            const lastmod = a.getAttribute("data-lastmod") || new Date().toISOString();
            const changefreq = a.getAttribute("data-changefreq") || "weekly";
            const priority = parseFloat(a.getAttribute("data-priority") || "0.8");

            siteIndex.set(href, {
                loc: href,
                title,
                description,
                lastmod,
                changefreq,
                priority
            });
        });
    } catch (e) {
        console.warn("Failed to parse sitemap.html:", e);
    }
    return siteIndex;
}

/**
 * Builds _WOOSH_/sitemap.html HTML string from a Map of URLs.
 * @param {Map<string, Object>} siteIndexMap - The map of URLs to include.
 * @param {Object} config - Configuration object.
 * @returns {string} - The sitemap HTML content.
 */
export function buildSitemapHtmlFromMap(siteIndexMap, config = {}) {
    const entries = Array.from(siteIndexMap.values());
    entries.sort((a, b) => a.loc.localeCompare(b.loc));

    const title = config.name?.title || "Woosh Smartpage";
    const desc = config.name?.description || "";
    const systemFolder = config.systemFolder || "_WOOSH_";
    const baseUrl = config.baseUrl || "";
    const domain = config.domain || "";
    const autoGen = config.sitemap?.autoGenerate !== false;
    const sitemapXmlPath = config.sitemapXml?.path || "sitemap.xml";
    const sitemapXmlAutoGen = config.sitemapXml?.autoGenerate !== false;
    const atomPath = config.atom?.path || "feed.xml";
    const atomAutoGen = config.atom?.autoGenerate !== false;
    const version = config.version || "2.0.0";

    const jsonConfig = JSON.stringify(config, null, 2);

    let globalJsonLdScript = "";
    if (config.jsonLd) {
        let ldStr = "";
        if (typeof config.jsonLd.raw === "string" && config.jsonLd.raw.trim()) {
            ldStr = config.jsonLd.raw.trim();
        } else if (config.jsonLd.parsed) {
            ldStr = JSON.stringify(config.jsonLd.parsed, null, 2);
        } else {
            ldStr = JSON.stringify(config.jsonLd, null, 2);
        }
        globalJsonLdScript = `\n        <script id="woosh-global-jsonld" type="application/ld+json">\n${ldStr}\n        </script>`;
    }

    let listItems = "";
    for (const entry of entries) {
        const loc = entry.loc;
        const entryTitle = entry.title || loc.split("/").pop() || loc;
        const lastmod = entry.lastmod || new Date().toISOString();
        const priority = (entry.priority !== undefined ? entry.priority : 0.8).toFixed(1);
        const changefreq = entry.changefreq || "weekly";
        const descAttr = entry.description ? ` data-description="${escapeXml(entry.description)}"` : "";

        listItems += `                    <li>
                        <a href="${loc}" data-lastmod="${lastmod}" data-priority="${priority}" data-changefreq="${changefreq}"${descAttr}>${escapeXml(entryTitle)}</a>
                        <span class="meta-info">Priority: ${priority}</span>
                    </li>\n`;
    }

    return `<!doctype html>
<html lang="it">
    <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Sitemap &amp; Configuration - ${escapeXml(title)}</title>
        <meta name="description" content="Site configuration and sitemap navigation source of truth for WOOSH SmartPage." />
        <meta name="site-title" content="${escapeXml(title)}" />
        <meta name="site-description" content="${escapeXml(desc)}" />
        <meta name="system-folder" content="${escapeXml(systemFolder)}" />
        <meta name="base-url" content="${escapeXml(baseUrl)}" />
        <meta name="domain" content="${escapeXml(domain)}" />
        <meta name="sitemap-autogenerate" content="${autoGen}" />
        <meta name="sitemap-xml-path" content="${escapeXml(sitemapXmlPath)}" />
        <meta name="sitemap-xml-autogenerate" content="${sitemapXmlAutoGen}" />
        <meta name="atom-path" content="${escapeXml(atomPath)}" />
        <meta name="atom-autogenerate" content="${atomAutoGen}" />
        <meta name="version" content="${escapeXml(version)}" />

        <script id="woosh-site-config" type="application/json">
${jsonConfig}
        </script>${globalJsonLdScript}

        <style>
            :root {
                --primary: #6366f1;
                --bg: #f8fafc;
                --card-bg: #ffffff;
                --text: #1e293b;
                --text-muted: #64748b;
                --border: #e2e8f0;
            }
            body {
                font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
                background-color: var(--bg);
                color: var(--text);
                margin: 0;
                padding: 40px 20px;
                line-height: 1.6;
            }
            .container {
                max-width: 800px;
                margin: 0 auto;
                background: var(--card-bg);
                padding: 32px;
                border-radius: 12px;
                box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -1px rgba(0, 0, 0, 0.03);
                border: 1px solid var(--border);
            }
            h1 {
                color: var(--primary);
                margin-top: 0;
                font-size: 28px;
            }
            .subtitle {
                color: var(--text-muted);
                margin-bottom: 24px;
            }
            ul.sitemap-list {
                list-style: none;
                padding: 0;
                margin: 0;
            }
            ul.sitemap-list li {
                padding: 12px 16px;
                border-bottom: 1px solid var(--border);
                display: flex;
                justify-content: space-between;
                align-items: center;
            }
            ul.sitemap-list li:last-child {
                border-bottom: none;
            }
            ul.sitemap-list a {
                color: var(--primary);
                font-weight: 600;
                text-decoration: none;
            }
            ul.sitemap-list a:hover {
                text-decoration: underline;
            }
            .meta-info {
                font-size: 12px;
                color: var(--text-muted);
            }
            .noscript-banner {
                background: #fef3c7;
                border-left: 4px solid #f59e0b;
                color: #92400e;
                padding: 12px 16px;
                border-radius: 6px;
                margin-bottom: 20px;
                font-size: 14px;
            }
        </style>
    </head>
    <body>
        <div class="container">
            <noscript>
                <div class="noscript-banner">
                    ⚠️ <strong>Dynamic navigation unavailable:</strong> You are viewing the static site map. Use the links below to navigate the site.
                </div>
            </noscript>

            <h1>🗺️ Woosh Site Map &amp; Navigation</h1>
            <p class="subtitle">Official sitemap and navigation index for this WOOSH SmartPage site.</p>

            <nav id="sitemap-nav">
                <ul class="sitemap-list">
${listItems}                </ul>
            </nav>
        </div>
    </body>
</html>`;
}

/**
 * Parses a standard sitemap.xml into a Map of relative path -> Entry.
 * @param {string} xmlString
 * @returns {Map<string, Object>}
 */
export function parseSitemapXml(xmlString) {
    const siteIndex = new Map();
    if (!xmlString) return siteIndex;
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(xmlString, "application/xml");
        const urls = doc.querySelectorAll("url");
        urls.forEach((urlNode) => {
            const loc = urlNode.querySelector("loc")?.textContent?.trim();
            if (!loc) return;
            const lastmod = urlNode.querySelector("lastmod")?.textContent?.trim() || new Date().toISOString();
            const changefreq = urlNode.querySelector("changefreq")?.textContent?.trim() || "weekly";
            const priority = parseFloat(urlNode.querySelector("priority")?.textContent?.trim() || "0.8");
            
            let relativeLoc = loc;
            try {
                if (/^https?:\/\//i.test(loc)) {
                    relativeLoc = new URL(loc).pathname;
                }
            } catch (e) {}

            siteIndex.set(relativeLoc, {
                loc: relativeLoc,
                title: relativeLoc.split("/").pop() || relativeLoc,
                lastmod,
                changefreq,
                priority
            });
        });
    } catch (e) {
        console.warn("Failed to parse sitemap.xml:", e);
    }
    return siteIndex;
}

/**
 * Builds standard XML sitemap string (sitemaps.org standard) from a Map of URLs.
 * @param {Map<string, Object>} siteIndexMap
 * @param {Object} config
 * @returns {string} XML string
 */
export function buildSitemapXmlFromMap(siteIndexMap, config = {}) {
    const baseUrl = config.baseUrl || (config.domain ? `https://${config.domain}` : "");
    const entries = Array.from(siteIndexMap.values());
    entries.sort((a, b) => a.loc.localeCompare(b.loc));

    let urlNodes = "";
    for (const entry of entries) {
        const locUrl = toAbsoluteUrl(entry.loc, baseUrl);
        const lastmod = entry.lastmod ? new Date(entry.lastmod).toISOString() : new Date().toISOString();
        const changefreq = entry.changefreq || "weekly";
        const priority = (entry.priority !== undefined ? entry.priority : 0.8).toFixed(1);

        urlNodes += `  <url>\n    <loc>${escapeXml(locUrl)}</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n    <changefreq>${escapeXml(changefreq)}</changefreq>\n    <priority>${priority}</priority>\n  </url>\n`;
    }

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlNodes}</urlset>\n`;
}

/**
 * Builds standard Atom 1.0 XML syndication feed string from a Map of URLs.
 * @param {Map<string, Object>} siteIndexMap
 * @param {Object} config
 * @returns {string} Atom XML string
 */
export function buildAtomFeedFromMap(siteIndexMap, config = {}) {
    const title = config.name?.title || "Woosh Smartpage";
    const desc = config.name?.description || "";
    const baseUrl = config.baseUrl || (config.domain ? `https://${config.domain}` : "");
    const atomPath = config.atom?.path || "feed.xml";
    const feedSelfUrl = toAbsoluteUrl(atomPath, baseUrl);
    const siteHomeUrl = toAbsoluteUrl("/", baseUrl) || (baseUrl || "http://localhost/");

    const entries = Array.from(siteIndexMap.values());
    // Sort chronologically by lastmod descending (most recent updates first)
    entries.sort((a, b) => {
        const dateA = new Date(a.lastmod || 0).getTime();
        const dateB = new Date(b.lastmod || 0).getTime();
        return dateB - dateA;
    });

    const latestMod = entries.length > 0 && entries[0].lastmod
        ? new Date(entries[0].lastmod).toISOString()
        : new Date().toISOString();

    let entryXml = "";
    for (const entry of entries) {
        const entryUrl = toAbsoluteUrl(entry.loc, baseUrl);
        const entryTitle = entry.title || entry.loc.split("/").pop() || entry.loc;
        const entryDate = entry.lastmod ? new Date(entry.lastmod).toISOString() : latestMod;
        const summary = entry.description ? `\n    <summary>${escapeXml(entry.description)}</summary>` : "";

        entryXml += `  <entry>\n    <title>${escapeXml(entryTitle)}</title>\n    <link href="${escapeXml(entryUrl)}" rel="alternate" type="text/html" />\n    <id>${escapeXml(entryUrl)}</id>\n    <updated>${escapeXml(entryDate)}</updated>${summary}\n  </entry>\n`;
    }

    const subtitleNode = desc ? `\n  <subtitle>${escapeXml(desc)}</subtitle>` : "";

    return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n  <title>${escapeXml(title)}</title>${subtitleNode}\n  <link href="${escapeXml(feedSelfUrl)}" rel="self" type="application/atom+xml" />\n  <link href="${escapeXml(siteHomeUrl)}" rel="alternate" type="text/html" />\n  <id>${escapeXml(siteHomeUrl)}</id>\n  <updated>${escapeXml(latestMod)}</updated>\n  <author>\n    <name>${escapeXml(title)}</name>\n  </author>\n${entryXml}</feed>\n`;
}

/**
 * Saves standard search engine sitemap.xml.
 * @param {Map<string, Object>} siteIndexMap
 * @param {Object} config
 * @returns {Promise<Object>}
 */
export async function generateSitemapXml(siteIndexMap, config) {
    const targetFile = config.sitemapXml?.path || "sitemap.xml";
    const suggestedFilename = targetFile.split("/").pop() || "sitemap.xml";
    const xmlContent = buildSitemapXmlFromMap(siteIndexMap, config);
    const types = [
        {
            description: "XML Sitemap",
            accept: { "application/xml": [".xml"], "text/xml": [".xml"] },
        },
    ];
    return await saveFileSmart(targetFile, xmlContent, suggestedFilename, types);
}

/**
 * Saves Atom 1.0 feed (e.g. feed.xml).
 * @param {Map<string, Object>} siteIndexMap
 * @param {Object} config
 * @returns {Promise<Object>}
 */
export async function generateAtomFeed(siteIndexMap, config) {
    const targetFile = config.atom?.path || "feed.xml";
    const suggestedFilename = targetFile.split("/").pop() || "feed.xml";
    const feedXml = buildAtomFeedFromMap(siteIndexMap, config);
    const types = [
        {
            description: "Atom Feed",
            accept: { "application/atom+xml": [".xml", ".atom"], "application/xml": [".xml"] },
        },
    ];
    return await saveFileSmart(targetFile, feedXml, suggestedFilename, types);
}

// ── Full sitemap & feed generation workflow ──────────────────────────────────
/**
 * Runs the complete sitemap and syndication feed generation cycle:
 * 1. Checks site config for auto-generation.
 * 2. Checks official remote sitemap.html for conflicts (baseUrl check).
 * 3. Upserts current page entry (with title, date, priority, description) into sitemap.html.
 * 4. Saves _WOOSH_/sitemap.html locally.
 * 5. Generates and saves standard sitemap.xml if configured.
 * 6. Generates and saves Atom feed (feed.xml) if configured.
 */
export async function generateSitemap() {
  try {
    const config = await loadSiteConfig();
    if (!config || config.sitemap?.autoGenerate === false) return;

    // Step 1: Check official sitemap version conflict
    const safe = await checkOfficialSitemapConflict();
    if (!safe) {
      console.log("Sitemap generation cancelled due to conflict warning.");
      return;
    }

    const sitemapFile = "_WOOSH_/sitemap.html";
    const sitemapUrl = new URL("../sitemap.html", import.meta.url).href;

    // 1. Fetch existing sitemap.html
    let siteIndexMap = new Map();
    try {
      const response = await fetch(sitemapUrl);
      if (response.ok) {
        const existingHtml = await response.text();
        siteIndexMap = parseSitemapHtml(existingHtml);
      }
    } catch (e) {
      console.log("Starting new sitemap index.");
    }

    // Determine current page path, title, and description
    const currentPath = window.location.pathname || "/index.html";
    const pageTitle = document.title || currentPath.split("/").pop() || "Page";
    const pageDesc = document.head?.querySelector('meta[name="description"]')?.getAttribute("content") || "";

    // A page is root only when it has NO up-link at all (i.e. it IS the top).
    // Pages whose up-link points to "/" or "index.html" are children of root.
    const upLink = document.head?.querySelector('link[rel="up"]');
    const upHref = upLink ? upLink.getAttribute("href") : null;
    const isRoot = !upHref;

    siteIndexMap.set(currentPath, {
      loc: currentPath,
      title: pageTitle,
      description: pageDesc,
      lastmod: new Date().toISOString(),
      changefreq: isRoot ? "daily" : "weekly",
      priority: isRoot ? 1.0 : 0.8,
    });

    // 2. Build updated HTML sitemap
    const sitemapHtml = buildSitemapHtmlFromMap(siteIndexMap, config);

    // 3. Save sitemap.html locally using saveFileSmart
    const types = [
      {
        description: "HTML Sitemap",
        accept: { "text/html": [".html"] },
      },
    ];
    await saveFileSmart(sitemapFile, sitemapHtml, "sitemap.html", types);

    // 4. Save standard sitemap.xml if autoGenerate is enabled
    if (config.sitemapXml?.autoGenerate !== false) {
      try {
        await generateSitemapXml(siteIndexMap, config);
      } catch (err) {
        console.warn("sitemap.xml generation failed:", err.message);
      }
    }

    // 5. Save Atom feed if autoGenerate is enabled
    if (config.atom?.autoGenerate !== false) {
      try {
        await generateAtomFeed(siteIndexMap, config);
      } catch (err) {
        console.warn("Atom feed generation failed:", err.message);
      }
    }

    // 6. Advisory check for rel="prev" — warn if the previous page doesn't
    //    reciprocate with a rel="next" pointing back to us.
    const prevLink = document.head?.querySelector('link[rel="prev"]');
    if (prevLink) {
      const prevUrl = prevLink.getAttribute("href");
      const currentFileName = currentPath.split("/").pop() || "index.html";
      if (prevUrl && siteIndexMap.has(prevUrl)) {
        console.log(
          `Advisory: This page declares rel="prev" → ${prevUrl}. ` +
          `Ensure that page has rel="next" → ${currentFileName}.`
        );
      }
    }
  } catch (err) {
    console.error("Sitemap generation error:", err);
  }
}
