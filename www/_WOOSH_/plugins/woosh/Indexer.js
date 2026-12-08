/**
 * @file Indexer.js
 * @module woosh/plugins/woosh/Indexer
 * @description WOOSH Hybrid Web Component (`<dynamic-indexer>`) that builds an
 * ordered index of pages in the same folder using `sitemap.xml`, automatically
 * refreshing when `woosh:sitemap-generated` or `woosh:after-publish` fires.
 *
 * @customElement dynamic-indexer
 * @listens woosh:sitemap-generated - Refreshes listing when CMS updates sitemap.
 * @listens woosh:after-publish - Refreshes listing after publish completion.
 * @license AGPL-3.0-only
 *
 * @property {string} [folder] - Folder path to index (defaults to current page's folder).
 * @property {string} [start] - Optional URI of the first file to include.
 * @property {boolean} [reverse] - Render items in reverse sitemap order.
 * @property {boolean} [exclude-current] - Exclude current page (default: true).
 * @property {boolean} [exclude-index] - Exclude index.html when peers exist (default: true).
 */

import { getSitemapXmlSequence, normalizeSitemapPath, isSystemFolderPath } from "../../lib/sitemap-generator.js";
import { loadSiteConfig, resolveConfiguredSystemFolder } from "../../lib/siteConfigStore.js";
import { onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../lib/engine.js";

/**
 * Same-folder sitemap page indexer Web Component.
 * @extends HTMLElement
 */
export class Indexer extends HTMLElement {
    #unsubs = [];

    connectedCallback() {
        this._refresh();
        if (this.#unsubs.length === 0) {
            const onUpdate = () => this._refresh();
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
     * Fetches sitemap entries and renders the folder index.
     * @returns {Promise<void>}
     */
    async _refresh() {
        this.innerHTML = `<span class="indexer-loading" aria-live="polite">&#x23F3; Loading folder index...</span>`;

        try {
            const currentPath = typeof window !== "undefined" ? normalizeSitemapPath(window.location.pathname) : "/index.html";
            let targetFolder = this.getAttribute("folder");
            const startAttr = this.getAttribute("start");

            // Derive target folder
            if (!targetFolder && startAttr) {
                const normStart = normalizeSitemapPath(startAttr);
                const lastSlash = normStart.lastIndexOf("/");
                targetFolder = lastSlash !== -1 ? normStart.substring(0, lastSlash + 1) : "/";
            } else if (!targetFolder) {
                const lastSlash = currentPath.lastIndexOf("/");
                targetFolder = lastSlash !== -1 ? currentPath.substring(0, lastSlash + 1) : "/";
            }

            // Ensure folder has leading and trailing slash
            let cleanFolder = targetFolder.trim();
            if (!cleanFolder.startsWith("/")) cleanFolder = `/${cleanFolder}`;
            if (!cleanFolder.endsWith("/")) cleanFolder = `${cleanFolder}/`;

            // Load sitemap sequence derived from configured sitemap.html source of truth
            const siteConfig = await loadSiteConfig().catch(() => null);
            const sysFolder = resolveConfiguredSystemFolder(siteConfig);
            const sitemapEntries = await getSitemapXmlSequence();
            if (!sitemapEntries || sitemapEntries.length === 0) {
                this.innerHTML = `<!-- dynamic-indexer: No active pages found in sitemap -->`;
                return;
            }

            // Filter entries in the SAME folder:
            // Must start with cleanFolder, not be in system folder, AND have no additional subfolder slashes
            const folderEntries = sitemapEntries.filter((entry) => {
                const norm = normalizeSitemapPath(entry.loc);
                if (isSystemFolderPath(norm, sysFolder)) return false;
                if (!norm.startsWith(cleanFolder)) return false;
                const remainder = norm.substring(cleanFolder.length);
                // Exclude deeper subfolders
                return !remainder.includes("/");
            });

            if (folderEntries.length === 0) {
                this.innerHTML = `<!-- dynamic-indexer: No pages found in folder ${cleanFolder} -->`;
                return;
            }

            // Options: exclude-current and exclude-index
            const excludeCurrentAttr = this.getAttribute("exclude-current");
            const shouldExcludeCurrent = excludeCurrentAttr !== null ? excludeCurrentAttr === "true" : true;

            const excludeIndexAttr = this.getAttribute("exclude-index");
            const shouldExcludeIndex = excludeIndexAttr !== null ? excludeIndexAttr === "true" : (folderEntries.length > 1);

            let filtered = folderEntries.filter((entry) => {
                const norm = normalizeSitemapPath(entry.loc);
                if (shouldExcludeCurrent && norm === currentPath) return false;
                if (shouldExcludeIndex && norm.endsWith("/index.html") && norm !== currentPath) return false;
                return true;
            });

            // If start attribute is given, begin listing from that item
            if (startAttr) {
                const normStart = normalizeSitemapPath(startAttr);
                const startIdx = filtered.findIndex((e) => normalizeSitemapPath(e.loc) === normStart);
                if (startIdx !== -1) {
                    filtered = filtered.slice(startIdx);
                }
            }

            // Reverse order if requested
            const isReverse = this.hasAttribute("reverse") && this.getAttribute("reverse") !== "false";
            if (isReverse) {
                filtered.reverse();
            }

            if (filtered.length === 0) {
                this.innerHTML = `<!-- dynamic-indexer: No items remaining after filter in ${cleanFolder} -->`;
                return;
            }

            const ul = document.createElement("ul");
            ul.classList.add("woosh-dynamic-indexer-list");

            for (const item of filtered) {
                const li = document.createElement("li");
                li.classList.add("indexer-item");
                const normItem = normalizeSitemapPath(item.loc);

                if (normItem === currentPath) {
                    li.classList.add("current-page");
                }

                const a = document.createElement("a");
                a.href = item.loc;
                a.textContent = item.title || item.loc.split("/").pop() || item.loc;
                if (normItem === currentPath) {
                    a.setAttribute("aria-current", "page");
                }
                li.appendChild(a);

                if (item.description) {
                    const descSpan = document.createElement("span");
                    descSpan.classList.add("indexer-desc");
                    descSpan.textContent = item.description;
                    descSpan.style.cssText = "display: block; font-size: 0.85em; opacity: 0.75; margin-top: 2px;";
                    li.appendChild(descSpan);
                }

                ul.appendChild(li);
            }

            this.innerHTML = "";
            this.appendChild(ul);
        } catch (error) {
            console.error(`[dynamic-indexer] Error:`, error);
            this.innerHTML = `<!-- dynamic-indexer failed to load: ${error.message} -->`;
        }
    }
}

if (typeof customElements !== "undefined" && !customElements.get("dynamic-indexer")) {
    customElements.define("dynamic-indexer", Indexer);
}

registerWooshPlugin({
    id: "woosh-dynamic-indexer",
    category: "woosh",
    tagName: "dynamic-indexer",
    description: "Same-folder sitemap indexer refreshing on sitemap/publish events.",
});
