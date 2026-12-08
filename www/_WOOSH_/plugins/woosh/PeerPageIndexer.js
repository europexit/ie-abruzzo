/**
 * @file PeerPageIndexer.js
 * @module woosh/plugins/woosh/PeerPageIndexer
 * @description WOOSH Hybrid Web Component (`<peer-page-indexer>`) that indexes peer
 * pages sharing the same parent `link[rel="up"]` destination in `sitemap.xml`,
 * clearing caches and re-rendering on `woosh:sitemap-generated` / `woosh:after-publish`.
 *
 * @customElement peer-page-indexer
 * @listens woosh:sitemap-generated - Clears peer cache and re-renders listing.
 * @listens woosh:after-publish - Refreshes listing after publish completion.
 * @license AGPL-3.0-only
 */

import { getSitemapXmlSequence, normalizeSitemapPath, isSystemFolderPath } from "../../lib/sitemap-generator.js";
import { loadSiteConfig, resolveConfiguredSystemFolder } from "../../lib/siteConfigStore.js";
import { onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../lib/engine.js";
import { fetchWithRetry, runWithConcurrency } from "../../lib/net.js";

/**
 * In-memory cache for resolved link rel="up" destinations to minimize network requests.
 * Only populated on confirmed DOM/2xx parses or definitive 404/410 responses.
 * @type {Map<string, string|null>}
 */
const relUpCache = new Map();

/**
 * In-memory cache for fetched HTML page titles.
 * @type {Map<string, string>}
 */
const pageTitleCache = new Map();

/**
 * Resolves the absolute normalized path of link[rel="up"] for a given page URL.
 * Distinguishes definitive resolution from transient network/5xx failures so
 * transient errors do not poison `relUpCache`.
 *
 * @param {string} pagePath - Normalized pathname (e.g. "/foo/bar/a/index.html")
 * @returns {Promise<{ ok: boolean, relUp: string|null }>}
 */
async function resolvePageRelUp(pagePath) {
    const norm = normalizeSitemapPath(pagePath);
    if (relUpCache.has(norm)) {
        return { ok: true, relUp: relUpCache.get(norm) };
    }

    const currentNorm = typeof window !== "undefined" ? normalizeSitemapPath(window.location.pathname) : "";

    // If checking current page, read directly from live document head
    if (norm === currentNorm && typeof document !== "undefined") {
        const upLink = document.head.querySelector('link[rel="up"]');
        if (!upLink) {
            relUpCache.set(norm, null);
            return { ok: true, relUp: null };
        }
        const href = upLink.getAttribute("href");
        if (!href) {
            relUpCache.set(norm, null);
            return { ok: true, relUp: null };
        }
        try {
            const resolved = new URL(href, window.location.href).pathname;
            const normResolved = normalizeSitemapPath(resolved);
            relUpCache.set(norm, normResolved);
            return { ok: true, relUp: normResolved };
        } catch (e) {
            relUpCache.set(norm, null);
            return { ok: true, relUp: null };
        }
    }

    // Fetch page HTML to inspect link rel="up"
    try {
        const pageUrl = new URL(norm, window.location.origin).href;
        const res = await fetchWithRetry(pageUrl, { timeoutMs: 6000, retries: 1 });
        if (!res.ok) {
            if (res.status === 404 || res.status === 410) {
                relUpCache.set(norm, null);
            }
            return { ok: false, relUp: null };
        }
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, "text/html");

        // Cache title if found
        const titleEl = doc.querySelector("title");
        if (titleEl && titleEl.textContent.trim()) {
            pageTitleCache.set(norm, titleEl.textContent.trim());
        }

        const upLink = doc.head?.querySelector('link[rel="up"]');
        if (!upLink) {
            relUpCache.set(norm, null);
            return { ok: true, relUp: null };
        }
        const href = upLink.getAttribute("href");
        if (!href) {
            relUpCache.set(norm, null);
            return { ok: true, relUp: null };
        }

        const resolved = new URL(href, pageUrl).pathname;
        const normResolved = normalizeSitemapPath(resolved);
        relUpCache.set(norm, normResolved);
        return { ok: true, relUp: normResolved };
    } catch (err) {
        console.warn(`[peer-page-indexer] Could not resolve rel="up" for ${norm}:`, err);
        return { ok: false, relUp: null };
    }
}

/**
 * Tests whether candidatePath is on the same hierarchical level and parent directory as targetPath.
 * Example: foo/bar/a/index.html matches foo/bar/[sibling]/index.html.
 * 
 * @param {string} candidatePath 
 * @param {string} targetPath 
 * @returns {boolean}
 */
function isSameLevelCandidate(candidatePath, targetPath) {
    const normCand = normalizeSitemapPath(candidatePath);
    const normTarget = normalizeSitemapPath(targetPath);

    const candSegs = normCand.replace(/^\//, "").split("/");
    const targetSegs = normTarget.replace(/^\//, "").split("/");

    // Must have identical directory depth (number of segments)
    if (candSegs.length !== targetSegs.length) return false;

    // Filenames must match (e.g. both index.html)
    if (candSegs[candSegs.length - 1] !== targetSegs[targetSegs.length - 1]) return false;

    // Parent directory prefix must match:
    // E.g. for foo/bar/a/index.html, parent prefix is foo/bar/
    if (targetSegs.length >= 2) {
        for (let i = 0; i < targetSegs.length - 2; i++) {
            if (candSegs[i] !== targetSegs[i]) return false;
        }
    }

    return true;
}

/**
 * @file PeerPageIndexer.js
 * @description Web component that indexes peer pages on the SAME LEVEL across sibling folders
 * that share the same link rel="up" destination.
 * 
 * Complements Indexer.js (which indexes files in the same folder).
 * Order is strictly determined by their position in sitemap.xml.
 * 
 * @customElement peer-page-indexer
 * @license AGPL-3.0-only
 * 
 * @property {string} [target] - Target page to find peers for (e.g. "foo/bar/a/index.html"). Defaults to current page.
 * @property {string} [format="grid"] - Display format: "grid" (default) or "list".
 * @property {boolean} [exclude-current="false"] - Exclude the currently viewed page from the list.
 * @property {boolean} [reverse="false"] - Reverse the sitemap order.
 * 
 * @example
 * <!-- Basic usage: find peer sections at the same level as target -->
 * <peer-page-indexer target="/news/a/index.html"></peer-page-indexer>
 */
export class PeerPageIndexer extends HTMLElement {
    #unsubs = [];

    connectedCallback() {
        this._refresh();
        if (this.#unsubs.length === 0) {
            const onUpdate = () => {
                relUpCache.clear();
                pageTitleCache.clear();
                this._refresh();
            };
            this.#unsubs.push(
                onWooshEvent(WOOSH_EVENTS.SITEMAP_GENERATED, onUpdate),
                onWooshEvent(WOOSH_EVENTS.AFTER_PUBLISH, onUpdate),
            );
        }
    }

    disconnectedCallback() {
        this.#unsubs.forEach((fn) => fn());
        this.#unsubs = [];
    }

    /**
     * Resolves matching peer pages from sitemap.xml and updates the rendered grid/list.
     * @returns {Promise<void>}
     */
    async _refresh() {
        this.innerHTML = `<span class="indexer-loading" aria-live="polite" style="color: var(--primary-color, #0056b3); font-style: italic;">🔍 Finding peer pages...</span>`;

        try {
            const currentPath = typeof window !== "undefined" ? normalizeSitemapPath(window.location.pathname) : "/index.html";
            const targetAttr = this.getAttribute("target");
            const targetPath = targetAttr ? normalizeSitemapPath(targetAttr) : currentPath;

            // 1. Resolve target page's rel="up" destination
            const targetRes = await resolvePageRelUp(targetPath);
            if (!this.isConnected) return;
            if (!targetRes.ok) {
                this.innerHTML = `<!-- peer-page-indexer: Could not resolve target page ${targetPath} -->`;
                return;
            }
            const targetRelUp = targetRes.relUp;

            // 2. Load active pages from configured sitemap.html source of truth
            const siteConfig = await loadSiteConfig().catch(() => null);
            const sysFolder = resolveConfiguredSystemFolder(siteConfig);
            const sitemapEntries = await getSitemapXmlSequence();
            if (!this.isConnected) return;
            if (!sitemapEntries || sitemapEntries.length === 0) {
                this.innerHTML = `<!-- peer-page-indexer: No active pages in sitemap -->`;
                return;
            }

            // 3. Filter same-level candidates first, then resolve rel="up" with bounded concurrency
            const candidateEntries = [];
            for (const entry of sitemapEntries) {
                const candPath = normalizeSitemapPath(entry.loc);
                if (isSystemFolderPath(candPath, sysFolder)) continue;
                if (!isSameLevelCandidate(candPath, targetPath)) continue;
                candidateEntries.push({ entry, candPath });
            }

            const resolvedCandidates = await runWithConcurrency(
                candidateEntries,
                async ({ entry, candPath }) => {
                    const candRes = await resolvePageRelUp(candPath);
                    if (!candRes.ok || candRes.relUp !== targetRelUp) {
                        return null;
                    }
                    return {
                        ...entry,
                        loc: candPath,
                        title: pageTitleCache.get(candPath) || entry.title || candPath.split("/").slice(-2)[0] || candPath,
                    };
                },
                4
            );
            if (!this.isConnected) return;

            const matchingPeers = resolvedCandidates.filter(Boolean);

            // 4. Exclude current page if requested
            const shouldExcludeCurrent = this.getAttribute("exclude-current") === "true";
            let resultPeers = matchingPeers;
            if (shouldExcludeCurrent) {
                resultPeers = resultPeers.filter((p) => p.loc !== currentPath);
            }

            // 5. Reverse order if requested
            const isReverse = this.hasAttribute("reverse") && this.getAttribute("reverse") !== "false";
            if (isReverse) {
                resultPeers.reverse();
            }

            if (resultPeers.length === 0) {
                this.innerHTML = `<!-- peer-page-indexer: No peer pages found on the same level -->`;
                return;
            }

            // 6. Render UI
            const format = (this.getAttribute("format") || "grid").toLowerCase();
            this._render(resultPeers, currentPath, format);
        } catch (error) {
            console.error("[peer-page-indexer] Error:", error);
            if (this.isConnected) {
                this.innerHTML = `<!-- peer-page-indexer failed: ${error.message} -->`;
            }
        }
    }

    _render(peers, currentPath, format) {
        const container = document.createElement("div");
        container.className = "peer-indexer-container";

        const ul = document.createElement("ul");
        ul.className = "woosh-peer-indexer-list";

        if (format === "list") {
            ul.style.cssText = `
                list-style: disc;
                padding-left: 1.5rem;
                margin: 1rem 0;
            `;
        } else {
            ul.style.cssText = `
                list-style: none;
                padding: 0;
                margin: 1rem 0;
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
                gap: 1rem;
            `;
        }

        for (const peer of peers) {
            const li = document.createElement("li");
            const isCurrent = peer.loc === currentPath;

            if (format === "list") {
                li.style.margin = "0.5rem 0";
                if (isCurrent) li.classList.add("current-peer");

                const a = document.createElement("a");
                a.href = peer.loc;
                a.textContent = peer.title;
                if (isCurrent) {
                    a.setAttribute("aria-current", "page");
                    a.style.fontWeight = "bold";
                }
                li.appendChild(a);

                if (peer.description) {
                    const desc = document.createElement("span");
                    desc.textContent = ` — ${peer.description}`;
                    desc.style.fontSize = "0.85em";
                    desc.style.opacity = "0.75";
                    li.appendChild(desc);
                }
            } else {
                li.className = "peer-card";
                li.style.cssText = `
                    background: var(--surface-color, #ffffff);
                    border-radius: 8px;
                    border: 1px solid ${isCurrent ? "var(--link-color, #1b7a43)" : "var(--border-color, #cde2d3)"};
                    box-shadow: ${isCurrent ? "0 0 0 1px var(--link-color, #1b7a43)" : "none"};
                    transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s;
                    display: flex;
                    flex-direction: column;
                `;

                if (isCurrent) {
                    li.classList.add("current-peer");
                }

                li.onmouseenter = () => {
                    li.style.transform = "translateY(-2px)";
                    li.style.boxShadow = "0 4px 12px rgba(11, 20, 16, 0.12)";
                };
                li.onmouseleave = () => {
                    li.style.transform = "translateY(0)";
                    li.style.boxShadow = isCurrent ? "0 0 0 1px var(--link-color, #1b7a43)" : "none";
                };

                const a = document.createElement("a");
                a.href = peer.loc;
                a.style.cssText = `
                    display: block;
                    padding: 1.1rem;
                    text-decoration: none;
                    color: var(--text-color, #23382b);
                    height: 100%;
                    box-sizing: border-box;
                `;
                if (isCurrent) {
                    a.setAttribute("aria-current", "page");
                }

                const titleHeading = document.createElement("div");
                titleHeading.style.cssText = `
                    font-weight: 600;
                    font-size: 1.05rem;
                    color: ${isCurrent ? "var(--link-color, #1b7a43)" : "inherit"};
                    margin-bottom: 0.35rem;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                `;
                titleHeading.textContent = peer.title;

                if (isCurrent) {
                    const currentBadge = document.createElement("span");
                    currentBadge.textContent = "Current";
                    currentBadge.style.cssText = `
                        font-size: 0.7rem;
                        background: var(--link-color, #1b7a43);
                        color: var(--bg-color, #ffffff);
                        padding: 2px 6px;
                        border-radius: 4px;
                        text-transform: uppercase;
                        letter-spacing: 0.5px;
                    `;
                    titleHeading.appendChild(currentBadge);
                }

                a.appendChild(titleHeading);

                if (peer.description) {
                    const desc = document.createElement("div");
                    desc.textContent = peer.description;
                    desc.style.cssText = `
                        font-size: 0.85rem;
                        color: var(--text-muted, #3b5946);
                        line-height: 1.4;
                    `;
                    a.appendChild(desc);
                }

                li.appendChild(a);
            }

            ul.appendChild(li);
        }

        container.appendChild(ul);
        this.innerHTML = "";
        this.appendChild(container);
    }
}

if (typeof customElements !== "undefined" && !customElements.get("peer-page-indexer")) {
    customElements.define("peer-page-indexer", PeerPageIndexer);
}

registerWooshPlugin({
    id: "woosh-peer-page-indexer",
    category: "woosh",
    tagName: "peer-page-indexer",
    description: "Sibling-folder rel='up' indexer reacting to sitemap/publish events.",
});
