/**
 * @file sitemap-generator.js
 * @description Sitemap Generator Library for WOOSH CMS.
 * Handles website discovery, HTML sitemap parsing/building for the configured HTML sitemap
 * (default `/sitemap.html`), and derives `sitemap.xml` and `feed.xml` from it as single source of truth.
 * @license AGPL-3.0-only
 */

import {
    loadSiteConfig,
    checkOnlineSitemapChanged,
    extractLastUpdatedFromSitemap,
    resolveConfiguredSitemapRelPath,
    resolveConfiguredSitemapUrlPath,
    resolveConfiguredSystemFolder,
    DEFAULT_SITEMAP_PATH,
    STANDARD_SITEMAP_XML_PATH,
    STANDARD_ATOM_FEED_PATH,
} from "./siteConfigStore.js";
import { saveFileSmart, readFileFromDir } from "./fileIO.js";
import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import { readLocalPersistedText } from "./persistStore.js";
import { saveIdbSiteConfig, saveIdbSiteStructure } from "./idbStore.js";
import { escapeXml, formatReadableDate, resolveCanonicalBaseUrl } from "./utils.js";
import { fetchWithTimeout, fetchWithRetry } from "./net.js";

export { checkOnlineSitemapChanged, extractLastUpdatedFromSitemap };

/**
 * Resolves the HTML sitemap path relative to the served website root
 * (e.g. `"sitemap.html"` when configured as `"/sitemap.html"`, or `"_WOOSH_/sitemap.html"`).
 * @param {Object|null} [config=null]
 * @returns {string}
 */
export function resolveSitemapFilePath(config = null) {
    return resolveConfiguredSitemapRelPath(config);
}

/**
 * Resolves the standard XML sitemap path relative to the served website root (`"sitemap.xml"`).
 * @returns {string}
 */
export function resolveSitemapXmlFilePath() {
    return STANDARD_SITEMAP_XML_PATH;
}

/**
 * Resolves the standard Atom feed path relative to the served website root (`"feed.xml"`).
 * @returns {string}
 */
export function resolveAtomFeedFilePath() {
    return STANDARD_ATOM_FEED_PATH;
}

/**
 * Checks whether a path or URL resides inside the configured system folder.
 * @param {string} loc - Relative path or full URL.
 * @param {string|null} [systemFolder=null] - Name of the system folder.
 * @returns {boolean}
 */
export function isSystemFolderPath(loc, systemFolder = null) {
    if (!loc) return false;
    let cleanLoc = loc;
    try {
        if (/^https?:\/\//i.test(loc)) {
            cleanLoc = new URL(loc).pathname;
        }
    } catch (e) {}
    cleanLoc = cleanLoc.replace(/^\/+/, "");
    const cleanSys = resolveConfiguredSystemFolder(systemFolder ? { systemFolder } : null);
    return cleanLoc === cleanSys || cleanLoc.startsWith(`${cleanSys}/`);
}

/**
 * Discovers the website tree by following rel links, strictly ignoring files in the system folder.
 * @param {string} startUrl - The URL to start discovery from.
 * @param {boolean} deepScan - Whether to fetch discovered pages to find more links.
 * @param {string|null} [systemFolder=null] - Name of the system folder to ignore.
 * @returns {Promise<Set<string>>} - A set of discovered URLs.
 */
export async function discoverSite(startUrl, deepScan = false, systemFolder = null) {
    const visited = new Set();
    const queue = [startUrl];
    const siteUrls = new Set();

    while (queue.length > 0) {
        const url = queue.shift();
        if (visited.has(url)) continue;
        visited.add(url);

        try {
            let doc;
            const pathName = new URL(url, window.location.origin).pathname;
            if (isSystemFolderPath(pathName, systemFolder)) {
                continue;
            }

            if (url === window.location.href) {
                doc = document;
            } else if (deepScan) {
                const response = await fetchWithTimeout(url, { timeoutMs: 6000 });
                if (!response.ok) continue;
                const html = await response.text();
                const parser = new DOMParser();
                doc = parser.parseFromString(html, 'text/html');
            } else {
                siteUrls.add(url);
                continue;
            }

            siteUrls.add(url);

            const relLinks = doc.querySelectorAll('link[rel="up"], nav a, .sitemap-list a');
            for (const link of relLinks) {
                const href = link.getAttribute('href');
                if (href) {
                    const absoluteUrl = new URL(href, url).href;
                    const destPath = new URL(absoluteUrl).pathname;
                    if (isSystemFolderPath(destPath, systemFolder)) {
                        continue;
                    }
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
 * Automatically excludes files in the configured system folder.
 * @param {string} htmlText - The raw sitemap HTML.
 * @param {string} [systemFolder=null] - Optional override for system folder name.
 * @returns {Map<string, Object>} - A map of page data objects.
 */
export function parseSitemapHtml(htmlText, systemFolder = null) {
    const siteIndex = new Map();
    if (!htmlText) return siteIndex;

    try {
        if (typeof DOMParser !== "undefined") {
            const parser = new DOMParser();
            const doc = parser.parseFromString(htmlText, "text/html");
            const sysFolder = systemFolder || doc.querySelector('meta[name="system-folder"]')?.getAttribute("content") || resolveConfiguredSystemFolder();
            let links = doc.querySelectorAll("#sitemap-nav a, .sitemap-list a, nav a");
            if (links.length === 0) {
                links = doc.querySelectorAll("main a[href], ul li a[href], ol li a[href]");
            }
            
            links.forEach((a) => {
                let href = (a.getAttribute("href") || "").trim();
                if (!href || href.startsWith("#") || /^(mailto:|tel:|javascript:)/i.test(href)) return;
                if (/^https?:\/\//i.test(href)) {
                    try {
                        const parsedUrl = new URL(href);
                        if (typeof window !== "undefined" && window.location?.origin && parsedUrl.origin !== window.location.origin) {
                            return;
                        }
                        href = parsedUrl.pathname || "/";
                    } catch {
                        return;
                    }
                }
                if (isSystemFolderPath(href, sysFolder)) return;

                const parentLi = a.closest("li")?.parentElement?.closest("li");
                const parentLink = parentLi?.querySelector(":scope > a[href]");
                const rawParentHref = parentLink?.getAttribute("href") || null;
                const parentHref =
                    rawParentHref && !isSystemFolderPath(rawParentHref, sysFolder)
                        ? rawParentHref
                        : null;

                const title = a.textContent.trim() || href;
                const description = a.getAttribute("data-description") || "";
                const lastmod = a.getAttribute("data-lastmod") || new Date().toISOString();
                const changefreq = a.getAttribute("data-changefreq") || "weekly";
                const priority = parseFloat(a.getAttribute("data-priority") || "0.8");

                siteIndex.set(href, {
                    loc: href,
                    title,
                    description,
                    parentHref,
                    lastmod,
                    changefreq,
                    priority,
                    isDraft: false
                });
            });

            // Parse commented draft URLs (e.g., <!-- DRAFT: <li><a href="...">...</a></li> -->)
            const drafts = [];
            const navEl = doc.querySelector("#sitemap-nav, .sitemap-list, nav") || doc.body;
            if (navEl) {
                const iterator = doc.createNodeIterator(navEl, NodeFilter.SHOW_COMMENT, null);
                let commentNode;
                while ((commentNode = iterator.nextNode())) {
                    const commentText = (commentNode.nodeValue || "").trim();
                    if (commentText.includes("<a") || commentText.includes("DRAFT")) {
                        const parsedCommentDoc = parser.parseFromString(`<div>${commentText}</div>`, "text/html");
                        const draftLink = parsedCommentDoc.querySelector("a");
                        if (draftLink) {
                            const href = draftLink.getAttribute("href");
                            if (href && !isSystemFolderPath(href, sysFolder)) {
                                const title = draftLink.textContent.trim() || href;
                                const description = draftLink.getAttribute("data-description") || "";
                                const lastmod = draftLink.getAttribute("data-lastmod") || new Date().toISOString();
                                const changefreq = draftLink.getAttribute("data-changefreq") || "weekly";
                                const priority = parseFloat(draftLink.getAttribute("data-priority") || "0.8");
                                drafts.push({
                                    loc: href,
                                    title,
                                    description,
                                    lastmod,
                                    changefreq,
                                    priority,
                                    isDraft: true
                                });
                            }
                        }
                    }
                }
            }
            siteIndex.drafts = drafts;
        } else {
            // Regex fallback for non-browser/Node environments
            const sysMatch = /<meta\s+name=["']system-folder["']\s+content=["']([^"']*)["']/i.exec(htmlText);
            const sysFolder = systemFolder || (sysMatch && sysMatch[1]) || resolveConfiguredSystemFolder();

            const draftRegex = /<!--\s*DRAFT:\s*<li><a\s+[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>.*?-->/gi;
            const drafts = [];
            let dMatch;
            while ((dMatch = draftRegex.exec(htmlText)) !== null) {
                const href = dMatch[1];
                if (isSystemFolderPath(href, sysFolder)) continue;
                const title = dMatch[2].replace(/<[^>]+>/g, "").trim() || href;
                drafts.push({ loc: href, title, isDraft: true });
            }
            siteIndex.drafts = drafts;

            const htmlWithoutComments = htmlText.replace(/<!--[\s\S]*?-->/g, "");
            const linkRegex = /<li[^>]*>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi;
            let match;
            while ((match = linkRegex.exec(htmlWithoutComments)) !== null) {
                const fullTag = match[0];
                const href = match[1];
                if (isSystemFolderPath(href, sysFolder)) continue;
                const rawTitle = match[2].replace(/<[^>]+>/g, "").trim();
                const descMatch = /data-description=["']([^"']*)["']/i.exec(fullTag);
                const lastmodMatch = /data-lastmod=["']([^"']*)["']/i.exec(fullTag);
                const freqMatch = /data-changefreq=["']([^"']*)["']/i.exec(fullTag);
                const prioMatch = /data-priority=["']([^"']*)["']/i.exec(fullTag);

                siteIndex.set(href, {
                    loc: href,
                    title: rawTitle || href,
                    description: descMatch ? descMatch[1] : "",
                    lastmod: lastmodMatch ? lastmodMatch[1] : new Date().toISOString(),
                    changefreq: freqMatch ? freqMatch[1] : "weekly",
                    priority: prioMatch ? parseFloat(prioMatch[1]) : 0.8,
                    isDraft: false
                });
            }
        }
    } catch (e) {
        console.warn("Failed to parse sitemap.html:", e);
    }
    return siteIndex;
}

/**
 * Convenience helper returning { active: Entry[], drafts: Entry[] } from sitemap HTML.
 * @param {string} htmlText
 * @param {string} [systemFolder=null]
 * @returns {{ active: Object[], drafts: Object[] }}
 */
export function parseSitemapEntries(htmlText, systemFolder = null) {
    const map = parseSitemapHtml(htmlText, systemFolder);
    const active = Array.from(map.values()).filter(e => !e.isDraft);
    const drafts = map.drafts || [];
    return { active, drafts };
}

/**
 * Builds _WOOSH_/sitemap.html HTML string from an array or Map of URLs.
 * Preserves custom sitemap sequence and writes drafts as comments.
 * @param {Map<string, Object>|Array<Object>} siteIndexMap - The map or array of URLs.
 * @param {Object} config - Configuration object.
 * @param {Array<Object>} [drafts=null] - Commented draft entries.
 * @returns {string} - The sitemap HTML content.
 */
export function buildSitemapHtmlFromMap(siteIndexMap, config = {}, drafts = null, lastUpdated = null) {
    const entries = Array.isArray(siteIndexMap) ? siteIndexMap : Array.from(siteIndexMap.values());
    const draftEntries = drafts || (siteIndexMap && siteIndexMap.drafts ? siteIndexMap.drafts : []);

    const title = config.name?.title || "WOOSH CMS";
    const desc = config.name?.description || "";
    const systemFolder = resolveConfiguredSystemFolder(config);
    const sitemapPath = resolveConfiguredSitemapUrlPath(config);
    const baseUrl = config.baseUrl || "";
    const domain = config.domain || "";
    const isoLastUpdated = lastUpdated || config.lastUpdated || new Date().toISOString();
    config.lastUpdated = isoLastUpdated;

    const resolvedConfig = {
        ...config,
        sitemap: {
            path: config.sitemap?.path || sitemapPath,
        },
        lastUpdated: isoLastUpdated,
    };

    const formattedDate = formatReadableDate(isoLastUpdated, isoLastUpdated);

    let jsonLdMetaTags = "";
    let globalJsonLdScript = "";
    if (config.jsonLd) {
        const jld = config.jsonLd;
        const jldType = jld.type || jld.parsed?.["@type"] || jld["@type"] || "";
        const jldName = jld.name || jld.parsed?.name || "";
        const pubType = jld.publisher?.type || jld.parsed?.publisher?.["@type"] || jld.publisher?.["@type"] || "";
        const pubName = jld.publisher?.name || jld.parsed?.publisher?.name || "";
        const pubLogo =
            typeof jld.publisher?.logo === "string"
                ? jld.publisher.logo
                : jld.publisher?.logo?.url || jld.parsed?.publisher?.logo?.url || jld.parsed?.publisher?.logo || "";
        const authorName = jld.author?.name || jld.parsed?.author?.name || "";

        if (jldType) jsonLdMetaTags += `\n        <meta name="jsonld-type" content="${escapeXml(jldType)}" />`;
        if (jldName) jsonLdMetaTags += `\n        <meta name="jsonld-name" content="${escapeXml(jldName)}" />`;
        if (pubType) jsonLdMetaTags += `\n        <meta name="jsonld-publisher-type" content="${escapeXml(pubType)}" />`;
        if (pubName) jsonLdMetaTags += `\n        <meta name="jsonld-publisher-name" content="${escapeXml(pubName)}" />`;
        if (pubLogo) jsonLdMetaTags += `\n        <meta name="jsonld-publisher-logo" content="${escapeXml(pubLogo)}" />`;
        if (authorName) jsonLdMetaTags += `\n        <meta name="jsonld-author-name" content="${escapeXml(authorName)}" />`;

        let ldStr = "";
        if (typeof jld.raw === "string" && jld.raw.trim()) {
            ldStr = jld.raw.trim();
        } else if (jld.parsed) {
            ldStr = JSON.stringify(jld.parsed, null, 2);
        } else {
            ldStr = JSON.stringify(jld, null, 2);
        }
        globalJsonLdScript = `\n        <script id="woosh-global-jsonld" type="application/ld+json">\n${ldStr}\n        </script>`;
    }

    const draftLocSet = new Set(
        (draftEntries || []).filter(d => d?.loc).map(d => normalizeSitemapPath(d.loc))
    );

    let listItems = "";
    for (const entry of entries) {
        if (!entry?.loc || entry.isDraft || entry.isUnlisted || entry.isUnlinked) continue;
        const loc = entry.loc;
        if (isSystemFolderPath(loc, systemFolder)) continue;
        if (draftLocSet.has(normalizeSitemapPath(loc))) continue;

        const entryTitle = entry.title || loc.split("/").pop() || loc;
        const lastmod = entry.lastmod || new Date().toISOString();
        const priority = (entry.priority !== undefined ? entry.priority : 0.8).toFixed(1);
        const changefreq = entry.changefreq || "weekly";
        const descAttr = entry.description ? ` data-description="${escapeXml(entry.description)}"` : "";
        const descPara = entry.description ? `\n                        <p class="sitemap-desc" style="margin: 4px 0 0; font-size: 0.9rem; color: var(--text-muted, #3b5946);">${escapeXml(entry.description)}</p>` : "";

        listItems += `                    <li style="margin: 14px 0; padding-bottom: 12px; border-bottom: 1px solid var(--border);">
                        <a href="${loc}" data-lastmod="${lastmod}" data-priority="${priority}" data-changefreq="${changefreq}"${descAttr}>${escapeXml(entryTitle)}</a>${descPara}
                    </li>\n`;
    }

    if (draftEntries && draftEntries.length > 0) {
        listItems += `\n                    <!-- ── DRAFT & EXCLUDED PAGES (Commented out for resuscitation) ── -->\n`;
        for (const draft of draftEntries) {
            const loc = draft.loc;
            if (isSystemFolderPath(loc, systemFolder)) continue;

            const entryTitle = draft.title || loc.split("/").pop() || loc;
            const lastmod = draft.lastmod || new Date().toISOString();
            const priority = (draft.priority !== undefined ? draft.priority : 0.8).toFixed(1);
            const changefreq = draft.changefreq || "weekly";
            const descAttr = draft.description ? ` data-description="${escapeXml(draft.description)}"` : "";
            listItems += `                    <!-- DRAFT: <li><a href="${loc}" data-lastmod="${lastmod}" data-priority="${priority}" data-changefreq="${changefreq}"${descAttr}>${escapeXml(entryTitle)}</a></li> -->\n`;
        }
    }

    return `<!doctype html>
<html lang="it">
    <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Sitemap &amp; Configuration - ${escapeXml(title)}</title>
        <meta name="description" content="Site configuration and sitemap navigation source of truth for WOOSH CMS." />
        <meta name="site-title" content="${escapeXml(title)}" />
        <meta name="site-description" content="${escapeXml(desc)}" />
        <meta name="sitemap-path" content="${escapeXml(resolvedConfig.sitemap.path)}" />
        <meta name="base-url" content="${escapeXml(baseUrl)}" />
        <meta name="domain" content="${escapeXml(domain)}" />
        <meta name="last-updated" content="${escapeXml(isoLastUpdated)}" />${jsonLdMetaTags}${globalJsonLdScript}

        <style>
            :root {
                --primary: #1b7a43;
                --bg: #f4f8f5;
                --card-bg: #ffffff;
                --text: #23382b;
                --text-muted: #3b5946;
                --border: #cde2d3;
            }
            @media (prefers-color-scheme: dark) {
                :root:not([data-theme="light"]) {
                    --primary: #5fe082;
                    --bg: #0b1410;
                    --card-bg: #122019;
                    --text: #c8ebd0;
                    --text-muted: #8fb89b;
                    --border: #1e3629;
                }
            }
            [data-theme="dark"] {
                --primary: #5fe082;
                --bg: #0b1410;
                --card-bg: #122019;
                --text: #c8ebd0;
                --text-muted: #8fb89b;
                --border: #1e3629;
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
                box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.08), 0 2px 4px -1px rgba(0, 0, 0, 0.04);
                border: 1px solid var(--border);
            }
            h1 {
                color: var(--primary);
                margin-top: 0;
                font-size: 28px;
            }
            .subtitle {
                color: var(--text-muted);
                margin-bottom: 8px;
            }
            .sitemap-updated {
                font-size: 0.85rem;
                color: var(--text-muted);
                margin: 0 0 24px;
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
                background: rgba(180, 83, 9, 0.12);
                border: 1px solid #f59e0b;
                color: var(--text);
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
            <p class="subtitle">Official sitemap and navigation index for this WOOSH CMS site.</p>
            <p class="sitemap-updated">Last update: <time datetime="${escapeXml(isoLastUpdated)}">${escapeXml(formattedDate)}</time></p>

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
        if (typeof DOMParser !== "undefined") {
            const parser = new DOMParser();
            const doc = parser.parseFromString(xmlString, "application/xml");
            if (doc.querySelector("parsererror")) {
                console.warn("Invalid XML encountered while parsing sitemap.xml");
                return siteIndex;
            }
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
                    priority: Number.isFinite(priority) ? priority : 0.8
                });
            });
        } else {
            // Regex fallback for Node environment
            const urlRegex = /<url>([\s\S]*?)<\/url>/gi;
            let match;
            while ((match = urlRegex.exec(xmlString)) !== null) {
                const block = match[1];
                const locMatch = /<loc>(.*?)<\/loc>/i.exec(block);
                if (!locMatch) continue;
                const loc = locMatch[1].trim();
                const lastmodMatch = /<lastmod>(.*?)<\/lastmod>/i.exec(block);
                const freqMatch = /<changefreq>(.*?)<\/changefreq>/i.exec(block);
                const prioMatch = /<priority>(.*?)<\/priority>/i.exec(block);

                let relativeLoc = loc;
                try {
                    if (/^https?:\/\//i.test(loc)) {
                        relativeLoc = new URL(loc).pathname;
                    }
                } catch (e) {}

                siteIndex.set(relativeLoc, {
                    loc: relativeLoc,
                    title: relativeLoc.split("/").pop() || relativeLoc,
                    lastmod: lastmodMatch ? lastmodMatch[1].trim() : new Date().toISOString(),
                    changefreq: freqMatch ? freqMatch[1].trim() : "weekly",
                    priority: prioMatch ? parseFloat(prioMatch[1].trim()) : 0.8
                });
            }
        }
    } catch (e) {
        console.warn("Failed to parse sitemap.xml:", e);
    }
    return siteIndex;
}

/**
 * Builds standard XML sitemap string (sitemaps.org standard) from a Map or Array of URLs.
 * Strictly excludes draft entries (including commented drafts from sitemap.html),
 * unlisted/unlinked entries, and system folder paths while preserving entry order.
 * @param {Map<string, Object>|Array<Object>} siteIndexMap
 * @param {Object} config
 * @param {Array<Object>|null} [drafts=null]
 * @returns {string} XML string
 */
export function buildSitemapXmlFromMap(siteIndexMap, config = {}, drafts = null) {
    const systemFolder = resolveConfiguredSystemFolder(config);
    const baseUrl = resolveCanonicalBaseUrl(config);
    const entries = Array.isArray(siteIndexMap) ? siteIndexMap : Array.from(siteIndexMap.values());
    const draftList = drafts || (siteIndexMap && siteIndexMap.drafts ? siteIndexMap.drafts : []);
    const draftLocSet = new Set(
        draftList.filter(d => d?.loc).map(d => normalizeSitemapPath(d.loc))
    );

    const seenPaths = new Set();
    const activeEntries = [];
    for (const e of entries) {
        if (!e || !e.loc) continue;
        if (e.isDraft || e.isUnlisted || e.isUnlinked) continue;
        if (isSystemFolderPath(e.loc, systemFolder)) continue;
        const norm = normalizeSitemapPath(e.loc);
        if (draftLocSet.has(norm) || seenPaths.has(norm)) continue;
        seenPaths.add(norm);
        activeEntries.push(e);
    }

    let urlNodes = "";
    for (const entry of activeEntries) {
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
    const title = config.name?.title || "WOOSH CMS";
    const desc = config.name?.description || "";
    const baseUrl = resolveCanonicalBaseUrl(config);
    const atomPath = STANDARD_ATOM_FEED_PATH;
    const feedSelfUrl = toAbsoluteUrl(atomPath, baseUrl);
    const siteHomeUrl = toAbsoluteUrl("/", baseUrl) || (baseUrl || "/");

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
 * @param {Map<string, Object>|Array<Object>} siteIndexMap
 * @param {Object} config
 * @param {Array<Object>|null} [drafts=null]
 * @returns {Promise<Object>}
 */
export async function generateSitemapXml(siteIndexMap, config, drafts = null) {
    const targetFile = resolveSitemapXmlFilePath(config);
    const suggestedFilename = targetFile.split("/").pop() || "sitemap.xml";
    const xmlContent = buildSitemapXmlFromMap(siteIndexMap, config, drafts);
    const types = [
        {
            description: "XML Sitemap",
            accept: { "application/xml": [".xml"], "text/xml": [".xml"] },
        },
    ];
    return await saveFileSmart(targetFile, xmlContent, suggestedFilename, types, {
        kind: "sitemap-xml",
        isDependent: true,
    });
}

/**
 * Saves Atom 1.0 feed (e.g. feed.xml).
 * @param {Map<string, Object>} siteIndexMap
 * @param {Object} config
 * @returns {Promise<Object>}
 */
export async function generateAtomFeed(siteIndexMap, config) {
    const targetFile = STANDARD_ATOM_FEED_PATH;
    const suggestedFilename = STANDARD_ATOM_FEED_PATH;
    const feedXml = buildAtomFeedFromMap(siteIndexMap, config);
    const types = [
        {
            description: "Atom Feed",
            accept: { "application/atom+xml": [".xml", ".atom"], "application/xml": [".xml"] },
        },
    ];
    return await saveFileSmart(targetFile, feedXml, suggestedFilename, types, {
        kind: "feed",
        isDependent: true,
    });
}

// ── Full sitemap & feed generation workflow ──────────────────────────────────
/**
 * Runs the complete sitemap and syndication feed generation cycle:
 * 1. Loads existing sitemap.html (if present) and skips paths inside systemFolder.
 * 2. Upserts current page entry (with title, date, priority, description) into sitemap.html.
 * 3. Saves sitemap.html locally.
 * 4. Always generates and saves standard sitemap.xml and Atom feed (feed.xml).
 */
export async function generateSitemap(pageOverride = null) {
  try {
    const config = await loadSiteConfig();
    if (!config) return;

    const systemFolder = resolveConfiguredSystemFolder(config);
    const sitemapFile = resolveSitemapFilePath(config);
    const sitemapUrl = `/${sitemapFile}`;

    // 1. Load existing configured sitemap.html
    let siteIndexMap = new Map();
    try {
      const existingHtml = await _readSiteTextFile(sitemapUrl);
      if (existingHtml) {
        siteIndexMap = parseSitemapHtml(existingHtml, systemFolder);
      }
    } catch (e) {
      console.log("Starting new sitemap index.");
    }

    // Determine target page path, title, and description
    const currentPath =
      pageOverride?.path ||
      (typeof window !== "undefined" ? window.location.pathname : "") ||
      "/index.html";

    // Strictly ignore files in the system folder
    if (isSystemFolderPath(currentPath, systemFolder)) {
      console.log("Current page is inside system folder; ignoring sitemap addition:", currentPath);
      return;
    }

    // Purge any existing system folder entries from the index map
    for (const key of Array.from(siteIndexMap.keys())) {
      if (isSystemFolderPath(key, systemFolder)) {
        siteIndexMap.delete(key);
      }
    }
    if (siteIndexMap.drafts) {
      siteIndexMap.drafts = siteIndexMap.drafts.filter((d) => !isSystemFolderPath(d.loc, systemFolder));
    }

    const docRef = typeof document !== "undefined" ? document : null;
    const pageTitle =
      pageOverride?.title || docRef?.title || currentPath.split("/").pop() || "Page";
    const pageDesc =
      typeof pageOverride?.description === "string"
        ? pageOverride.description
        : docRef?.head?.querySelector('meta[name="description"]')?.getAttribute("content") || "";

    // A page is root only when it has NO up-link at all (i.e. it IS the top).
    // Pages whose up-link points to "/" or "index.html" are children of root.
    const upLink = pageOverride ? null : docRef?.head?.querySelector('link[rel="up"]');
    const upHref = upLink ? upLink.getAttribute("href") : null;
    const isRoot = typeof pageOverride?.isRoot === "boolean" ? pageOverride.isRoot : !upHref;
    const nowIso = new Date().toISOString();

    const normCurrent = normalizeSitemapPath(currentPath);
    const pageStatus = String(
      pageOverride?.status ??
        (docRef?.head?.querySelector('meta[name="woosh-status"]')?.getAttribute("content") || "")
    )
      .trim()
      .toLowerCase();

    siteIndexMap.drafts = siteIndexMap.drafts || [];
    const existingDraftIdx = siteIndexMap.drafts.findIndex(
      (d) => normalizeSitemapPath(d.loc) === normCurrent
    );

    // Match existing active key by normalized path (e.g. "/" <-> "/index.html")
    let matchedKey = null;
    for (const k of siteIndexMap.keys()) {
      if (normalizeSitemapPath(k) === normCurrent) {
        matchedKey = k;
        break;
      }
    }

    const isDraftPage =
      pageStatus === "draft" ||
      (existingDraftIdx !== -1 && pageStatus !== "published");

    if (isDraftPage) {
      // Keep draft pages out of active sitemap.html & sitemap.xml
      if (matchedKey !== null) {
        siteIndexMap.delete(matchedKey);
      }
      const prevDraft = existingDraftIdx !== -1 ? siteIndexMap.drafts[existingDraftIdx] : null;
      const draftEntry = {
        loc: prevDraft?.loc || normCurrent,
        title: pageTitle,
        description: pageDesc,
        lastmod: nowIso,
        changefreq: prevDraft?.changefreq || (isRoot ? "daily" : "weekly"),
        priority: prevDraft?.priority ?? (isRoot ? 1.0 : 0.8),
        isDraft: true,
      };
      if (existingDraftIdx !== -1) {
        siteIndexMap.drafts[existingDraftIdx] = draftEntry;
      } else {
        siteIndexMap.drafts.push(draftEntry);
      }
    } else {
      // Published/active page: remove from drafts if present and update active entry in-place
      if (existingDraftIdx !== -1) {
        siteIndexMap.drafts.splice(existingDraftIdx, 1);
      }
      const targetKey = matchedKey || normCurrent;
      const prevActive = matchedKey ? siteIndexMap.get(matchedKey) : null;
      siteIndexMap.set(targetKey, {
        loc: targetKey,
        title: pageTitle,
        description: pageDesc,
        lastmod: nowIso,
        changefreq: prevActive?.changefreq || (isRoot ? "daily" : "weekly"),
        priority: prevActive?.priority ?? (isRoot ? 1.0 : 0.8),
        isDraft: false,
      });
    }

    // 2. Build updated HTML sitemap with current lastUpdated
    config.lastUpdated = nowIso;
    const sitemapHtml = buildSitemapHtmlFromMap(siteIndexMap, config, siteIndexMap.drafts, nowIso);

    // 3. Save configured sitemap.html locally using saveFileSmart
    const types = [
      {
        description: "HTML Sitemap",
        accept: { "text/html": [".html"] },
      },
    ];
    const suggestedSitemapName = sitemapFile.split("/").pop() || "sitemap.html";
    await saveFileSmart(sitemapFile, sitemapHtml, suggestedSitemapName, types, {
      kind: "sitemap",
      isDependent: true,
    });

    // 4. Derive and save standard sitemap.xml from the sitemap.html source-of-truth index
    try {
      await generateSitemapXml(siteIndexMap, config, siteIndexMap.drafts);
    } catch (err) {
      console.warn("sitemap.xml generation failed:", err.message);
    }

    // 5. Save standard Atom feed (feed.xml)
    try {
      await generateAtomFeed(siteIndexMap, config);
    } catch (err) {
      console.warn("Atom feed generation failed:", err.message);
    }

    // 5.5 Update IndexedDB config + site structure mirror without extra fetches
    try {
      const activeList = Array.from(siteIndexMap.values()).filter((e) => !e.isDraft);
      const draftList = siteIndexMap.drafts || [];
      await Promise.all([
        saveIdbSiteConfig(config).catch(() => {}),
        saveIdbSiteStructure({
          sitemapPath: sitemapUrl,
          systemFolder,
          lastUpdated: nowIso,
          active: activeList,
          drafts: draftList,
          allPaths: [...activeList, ...draftList].map((e) => e.loc).filter(Boolean),
          syncedAt: Date.now(),
        }).catch(() => {}),
      ]);
    } catch {}

    // 6. Notify external add-ons that sitemap artifacts have been regenerated
    if (typeof document !== "undefined" && typeof CustomEvent === "function") {
      document.dispatchEvent(
        new CustomEvent("woosh:sitemap-generated", {
          bubbles: true,
          composed: true,
          detail: {
            count: siteIndexMap.size,
            sitemapHtmlPath: sitemapFile,
            sitemapXmlPath: STANDARD_SITEMAP_XML_PATH,
            atomPath: STANDARD_ATOM_FEED_PATH,
            lastUpdated: nowIso,
          },
        })
      );
    }
  } catch (err) {
    console.error("Sitemap generation error:", err);
  }
}

/**
 * Normalizes a URL/path into standard leading-slash pathname.
 * e.g. "index.html" -> "/index.html", "/" -> "/index.html", "/news/" -> "/news/index.html"
 * @param {string} p
 * @returns {string}
 */
export function normalizeSitemapPath(p) {
  if (!p) return "/index.html";
  let clean = p.startsWith("/") ? p : `/${p}`;
  if (clean === "/") return "/index.html";
  if (clean.endsWith("/")) return `${clean}index.html`;
  return clean;
}

/**
 * Loads the active sitemap entries in exact custom order.
 * @returns {Promise<{ active: Object[], drafts: Object[] }>}
 */
export async function getSitemapSequence() {
  try {
    const config = await loadSiteConfig().catch(() => null);
    const sysFolder = resolveConfiguredSystemFolder(config);
    const configuredRel = resolveSitemapFilePath(config);
    const candidates = [];
    const addCand = (rel) => {
      if (rel && !candidates.includes(rel)) candidates.push(rel);
    };

    addCand(configuredRel);
    addCand("sitemap.html");
    addCand(`${sysFolder}/sitemap.html`);

    for (const rel of candidates) {
      const html = await _readSiteTextFile(`/${rel}`);
      if (!html) continue;
      const parsed = parseSitemapEntries(html, sysFolder);
      if ((parsed.active && parsed.active.length > 0) || rel === configuredRel) {
        return parsed;
      }
    }

    const sitemapUrl = new URL("../sitemap.html", import.meta.url).href;
    const res = await fetchWithRetry(sitemapUrl, { timeoutMs: 5000, retries: 1 });
    if (!res.ok) return { active: [], drafts: [] };
    const html = await res.text();
    return parseSitemapEntries(html, sysFolder);
  } catch (err) {
    console.warn("Could not load sitemap sequence:", err);
    return { active: [], drafts: [] };
  }
}

/**
 * Infers the preceding (prev) and succeeding (next) page relative to the current page
 * based strictly on their positions in the sitemap.
 *
 * @param {string} [currentPath=window.location.pathname] - Current page path
 * @returns {Promise<{ prev: Object|null, next: Object|null, index: number, total: number, current: Object|null }>}
 */
export async function getAdjacentPages(currentPath = (typeof window !== "undefined" ? window.location.pathname : "/index.html")) {
  const { active } = await getSitemapSequence();
  if (!active || active.length === 0) {
    return { prev: null, next: null, index: -1, total: 0, current: null };
  }

  const target = normalizeSitemapPath(currentPath);
  const idx = active.findIndex((entry) => normalizeSitemapPath(entry.loc) === target);

  if (idx === -1) {
    return { prev: null, next: null, index: -1, total: active.length, current: null };
  }

  return {
    prev: idx > 0 ? active[idx - 1] : null,
    next: idx < active.length - 1 ? active[idx + 1] : null,
    index: idx,
    total: active.length,
    current: active[idx],
  };
}

/**
 * Loads the active sitemap entries using the configured HTML sitemap (`sitemap.html`)
 * as the single source of truth, deriving sitemap.xml entry metadata from it.
 * Falls back to reading `sitemap.xml` only when `sitemap.html` returns no active entries.
 *
 * @returns {Promise<Array<Object>>}
 */
export async function getSitemapXmlSequence() {
  try {
    const { active: htmlEntries } = await getSitemapSequence();
    if (Array.isArray(htmlEntries) && htmlEntries.length > 0) {
      return htmlEntries;
    }
  } catch (err) {
    console.warn("Could not read sitemap.html sequence, falling back to sitemap.xml:", err);
  }

  try {
    const config = await loadSiteConfig().catch(() => null);
    const xmlRel = resolveSitemapXmlFilePath(config);
    const xmlPaths = xmlRel === "sitemap.xml" ? ["/sitemap.xml"] : [`/${xmlRel}`, "/sitemap.xml"];

    for (const relUrl of xmlPaths) {
      const xmlText = await _readSiteTextFile(relUrl);
      if (xmlText && xmlText.includes("<urlset")) {
        const xmlMap = parseSitemapXml(xmlText);
        const entries = Array.from(xmlMap.values());
        if (entries.length > 0) return entries;
      }
    }
  } catch (err) {
    console.warn("Could not read fallback sitemap.xml:", err);
  }

  return [];
}

/**
 * Extracts <title> and <meta name="description"> from an HTML string.
 * @param {string} html
 * @returns {{ title: string, description: string }}
 */
function _extractMetaFromHtmlString(html) {
  if (!html) return { title: "", description: "" };
  try {
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const title = (doc.querySelector("title")?.textContent || "").trim();
      const description = (
        doc.head?.querySelector('meta[name="description"]')?.getAttribute("content") || ""
      ).trim();
      return { title, description };
    }
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const descMatch =
      /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(html) ||
      /<meta\s+[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(html);
    return {
      title: titleMatch ? titleMatch[1].trim() : "",
      description: descMatch ? descMatch[1].trim() : "",
    };
  } catch {
    return { title: "", description: "" };
  }
}

/**
 * Reads a site file via fetch (cache-busted) with fallback to connected File System directory handle.
 * @param {string} sitePath
 * @returns {Promise<string|null>}
 */
async function _readSiteTextFile(sitePath) {
  const cleanUrlPath = sitePath.startsWith("/") ? sitePath : `/${sitePath}`;
  try {
    const localText = await readLocalPersistedText(cleanUrlPath);
    if (typeof localText === "string") {
      return localText;
    }
  } catch {}

  try {
    const res = await fetchWithRetry(cleanUrlPath, { cache: "no-cache", timeoutMs: 5000, retries: 1 });
    if (res.ok) {
      return await res.text();
    }
  } catch {}

  try {
    const dirHandle = await getStoredDirHandle();
    if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
      return await readFileFromDir(dirHandle, cleanUrlPath);
    }
  } catch {}

  return null;
}

/**
 * Reindexes _WOOSH_/sitemap.html entries from sitemap.xml.
 * Useful when _WOOSH_/ is replaced during a CMS update and _WOOSH_/sitemap.html
 * needs to be rebuilt from the surviving root sitemap.xml.
 *
 * @param {Object} [options={}]
 * @param {string|null} [options.xmlText=null] - Optional raw XML string override.
 * @param {string|null} [options.xmlPath=null] - Optional path to sitemap.xml.
 * @param {Array<Object>|null} [options.existingEntries=null] - Optional existing active entries for metadata fallback.
 * @param {Array<Object>|null} [options.existingDrafts=null] - Optional existing draft entries to preserve.
 * @param {Object|null} [options.config=null] - Optional site config override.
 * @param {boolean} [options.fetchPageMeta=true] - Whether to fetch each HTML page for title/description.
 * @param {boolean} [options.save=false] - Whether to write _WOOSH_/sitemap.html immediately.
 * @returns {Promise<{ entries: Object[], drafts: Object[], config: Object, count: number, saved: boolean, xmlPath: string }>}
 */
export async function reindexSitemapFromXml(options = {}) {
  const {
    xmlText = null,
    xmlPath = null,
    existingEntries = null,
    existingDrafts = null,
    config = null,
    fetchPageMeta = true,
    save = false,
  } = options;

  const loadedConfig = config || (await loadSiteConfig());
  const resolvedConfig = loadedConfig || {
    name: { title: "WOOSH CMS", description: "" },
    sitemap: { path: DEFAULT_SITEMAP_PATH },
  };

  const systemFolder = resolveConfiguredSystemFolder(resolvedConfig);
  const targetXmlRel = xmlPath
    ? String(xmlPath).replace(/^\/+/, "")
    : resolveSitemapXmlFilePath(resolvedConfig);
  const targetXmlUrl = `/${targetXmlRel}`;

  let rawXml = xmlText;
  let usedXmlPath = targetXmlUrl;
  if (!rawXml) {
    rawXml = await _readSiteTextFile(targetXmlUrl);
    if (!rawXml && targetXmlUrl !== "/sitemap.xml") {
      rawXml = await _readSiteTextFile("/sitemap.xml");
      if (rawXml) usedXmlPath = "/sitemap.xml";
    }
  }

  if (!rawXml) {
    throw new Error(`Could not load ${targetXmlUrl}. Make sure sitemap.xml exists at the site root.`);
  }

  const xmlMap = parseSitemapXml(rawXml);
  if (xmlMap.size === 0) {
    throw new Error(`No <url> entries found in ${usedXmlPath}.`);
  }

  const targetSitemapFile = resolveSitemapFilePath(resolvedConfig);

  // Load existing sitemap.html entries/drafts if not supplied
  let fallbackEntries = existingEntries;
  let fallbackDrafts = existingDrafts;
  if (!fallbackEntries || !fallbackDrafts) {
    try {
      let html = await _readSiteTextFile(`/${targetSitemapFile}`);
      if (!html && targetSitemapFile !== "sitemap.html") {
        html = await _readSiteTextFile("/sitemap.html");
      }
      if (!html && targetSitemapFile !== `${systemFolder}/sitemap.html`) {
        html = await _readSiteTextFile(`/${systemFolder}/sitemap.html`);
      }
      if (!html) {
        const sitemapUrl = new URL("../sitemap.html", import.meta.url).href;
        const res = await fetchWithTimeout(sitemapUrl, { cache: "no-cache", timeoutMs: 5000 });
        if (res.ok) html = await res.text();
      }
      if (html) {
        const parsed = parseSitemapEntries(html, systemFolder);
        if (!fallbackEntries) fallbackEntries = parsed.active || [];
        if (!fallbackDrafts) fallbackDrafts = parsed.drafts || [];
      }
    } catch {}
  }

  fallbackEntries = fallbackEntries || [];
  fallbackDrafts = fallbackDrafts || [];

  const existingMetaMap = new Map();
  for (const item of [...fallbackDrafts, ...fallbackEntries]) {
    if (!item?.loc) continue;
    existingMetaMap.set(normalizeSitemapPath(item.loc), item);
  }

  // Build ordered unique entries from sitemap.xml
  const seenPaths = new Set();
  const rawEntries = [];
  for (const xmlEntry of xmlMap.values()) {
    const normLoc = normalizeSitemapPath(xmlEntry.loc);
    if (isSystemFolderPath(normLoc, systemFolder)) continue;
    if (seenPaths.has(normLoc)) continue;
    seenPaths.add(normLoc);
    rawEntries.push({ ...xmlEntry, loc: normLoc });
  }

  // Enrich titles and descriptions from actual HTML files (in small concurrent batches)
  const enrichedEntries = new Array(rawEntries.length);
  const batchSize = 6;

  for (let i = 0; i < rawEntries.length; i += batchSize) {
    const batch = rawEntries.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (entry, offset) => {
        const idx = i + offset;
        const prevMeta = existingMetaMap.get(entry.loc);
        let title = prevMeta?.title || "";
        let description = prevMeta?.description || "";

        if (fetchPageMeta) {
          const html = await _readSiteTextFile(entry.loc);
          if (html) {
            const extracted = _extractMetaFromHtmlString(html);
            if (extracted.title) title = extracted.title;
            if (extracted.description) description = extracted.description;
          }
        }

        if (!title) {
          const slug = entry.loc.replace(/^\//, "").replace(/\/index\.html$/i, "").replace(/\.html$/i, "");
          title = slug || "Home";
        }

        enrichedEntries[idx] = {
          loc: entry.loc,
          title,
          description,
          lastmod: entry.lastmod || new Date().toISOString(),
          changefreq: entry.changefreq || "weekly",
          priority: Number.isFinite(entry.priority) ? entry.priority : 0.8,
          isDraft: false,
        };
      })
    );
  }

  // Keep only drafts not reactivated by sitemap.xml
  const remainingDrafts = fallbackDrafts.filter(
    (d) => d?.loc && !seenPaths.has(normalizeSitemapPath(d.loc)) && !isSystemFolderPath(d.loc, systemFolder)
  );

  let saved = false;
  if (save) {
    const nowIso = new Date().toISOString();
    resolvedConfig.lastUpdated = nowIso;
    const sitemapHtml = buildSitemapHtmlFromMap(enrichedEntries, resolvedConfig, remainingDrafts, nowIso);
    const types = [
      {
        description: "HTML Sitemap",
        accept: { "text/html": [".html"] },
      },
    ];
    const suggestedName = targetSitemapFile.split("/").pop() || "sitemap.html";
    await saveFileSmart(targetSitemapFile, sitemapHtml, suggestedName, types, {
      kind: "sitemap",
      isDependent: true,
    });
    saved = true;

    if (typeof document !== "undefined" && typeof CustomEvent === "function") {
      document.dispatchEvent(
        new CustomEvent("woosh:sitemap-generated", {
          bubbles: true,
          composed: true,
          detail: {
            count: enrichedEntries.length,
            sitemapHtmlPath: targetSitemapFile,
            sitemapXmlPath: usedXmlPath,
            lastUpdated: nowIso,
            reindexedFromXml: true,
          },
        })
      );
    }
  }

  return {
    entries: enrichedEntries,
    drafts: remainingDrafts,
    config: resolvedConfig,
    count: enrichedEntries.length,
    saved,
    xmlPath: usedXmlPath,
    targetSitemapPath: `/${targetSitemapFile}`,
  };
}
