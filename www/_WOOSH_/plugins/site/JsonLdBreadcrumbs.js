/**
 * @file JsonLdBreadcrumbs.js
 * @module woosh/plugins/site/JsonLdBreadcrumbs
 * @description Vanilla Site Web Component (`<jsonld-breadcrumblist>`) that parses
 * Schema.org `BreadcrumbList` structured data from `<script type="application/ld+json">`
 * in `<head>` (including unified `@graph` nodes and standalone `BreadcrumbList` blocks)
 * and renders an accessible `<nav aria-label="Breadcrumb"><ol>` trail.
 *
 * Keeps in sync automatically via a `MutationObserver` on `document.head` and
 * optional `woosh:meta-updated` events without requiring any runtime fetches.
 *
 * @license AGPL-3.0-only
 * @customElement jsonld-breadcrumblist
 *
 * @example
 * <jsonld-breadcrumblist></jsonld-breadcrumblist>
 *
 * @example
 * <jsonld-breadcrumblist separator="→"></jsonld-breadcrumblist>
 *
 * @property {string} [separator="›"] - Separator character between crumbs
 *
 * @cssproperty [--breadcrumb-gap=0.35em] - Gap between crumbs and separators
 * @cssproperty [--breadcrumb-color=inherit] - Link color
 * @cssproperty [--breadcrumb-current-color=inherit] - Color of the current page label
 * @cssproperty [--breadcrumb-separator-color=#999] - Separator color
 * @cssproperty [--breadcrumb-font-size=0.9em] - Font size
 */

import { registerWooshPlugin } from "../../lib/engine.js";

function hasType(node, typeName) {
    if (!node || typeof node !== "object") return false;
    const t = node["@type"];
    if (Array.isArray(t)) return t.includes(typeName);
    return t === typeName;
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

/**
 * Extracts and sorts normalized breadcrumb items from a parsed JSON-LD payload.
 *
 * @param {any} parsed
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function extractBreadcrumbListFromJsonLd(parsed) {
    const listNode = findBreadcrumbListNode(parsed);
    if (!listNode) return [];

    const rawElements = Array.isArray(listNode.itemListElement)
        ? listNode.itemListElement
        : listNode.itemListElement && typeof listNode.itemListElement === "object"
          ? [listNode.itemListElement]
          : [];

    const normalized = [];
    rawElements.forEach((el, idx) => {
        if (!el || typeof el !== "object") return;
        const name = extractItemName(el, el.item);
        if (!name) return;
        const item = extractItemUrl(el.item);
        const posNum = Number(el.position);
        const position = Number.isFinite(posNum) && posNum > 0 ? posNum : idx + 1;
        normalized.push({ position, name, item, _order: idx });
    });

    normalized.sort((a, b) => (a.position !== b.position ? a.position - b.position : a._order - b._order));
    return normalized.map(({ position, name, item }) => ({ position, name, item }));
}

/**
 * Reads all `<script type="application/ld+json">` tags in `doc.head` (falling back
 * to `doc`) and returns the first valid non-empty `BreadcrumbList` item array.
 *
 * @param {Document} [doc=document]
 * @returns {Array<{ position: number, name: string, item: string }>}
 */
export function readBreadcrumbItemsFromDocument(doc = typeof document !== "undefined" ? document : null) {
    if (!doc) return [];
    const headScripts = doc.head
        ? Array.from(doc.head.querySelectorAll('script[type="application/ld+json"]:not(#woosh-global-jsonld)'))
        : [];
    const scripts = headScripts.length > 0
        ? headScripts
        : Array.from(doc.querySelectorAll('script[type="application/ld+json"]:not(#woosh-global-jsonld)'));

    for (const script of scripts) {
        const raw = (script.textContent || "").trim();
        if (!raw) continue;
        try {
            const parsed = JSON.parse(raw);
            const items = extractBreadcrumbListFromJsonLd(parsed);
            if (items.length > 0) return items;
        } catch {
            // Ignore malformed JSON-LD script blocks
        }
    }
    return [];
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * JSON-LD `BreadcrumbList` navigation Web Component.
 * @extends HTMLElement
 */
export class JsonLdBreadcrumbs extends BaseHTMLElement {
    static get observedAttributes() {
        return ["separator"];
    }

    constructor() {
        super();
        this._observer = null;
        this._onMetaUpdated = null;
        this._lastSignature = null;
    }

    connectedCallback() {
        this.render();
        this._setupObservers();
    }

    disconnectedCallback() {
        if (this._observer) {
            this._observer.disconnect();
            this._observer = null;
        }
        if (this._onMetaUpdated && typeof document !== "undefined") {
            document.removeEventListener("woosh:meta-updated", this._onMetaUpdated);
            this._onMetaUpdated = null;
        }
        this._lastSignature = null;
    }

    attributeChangedCallback() {
        if (this.isConnected) {
            this.render({ force: true });
        }
    }

    _setupObservers() {
        if (typeof document === "undefined") return;
        if (this._observer) {
            this._observer.disconnect();
        }
        if (document.head && typeof MutationObserver !== "undefined") {
            this._observer = new MutationObserver(() => {
                this.render();
            });
            this._observer.observe(document.head, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
        if (!this._onMetaUpdated) {
            this._onMetaUpdated = () => this.render({ force: true });
            document.addEventListener("woosh:meta-updated", this._onMetaUpdated);
        }
    }

    render({ force = false } = {}) {
        const separator = this.getAttribute("separator") || "›";
        const items = readBreadcrumbItemsFromDocument(typeof document !== "undefined" ? document : null);
        const signature = JSON.stringify({ separator, items });

        if (!force && signature === this._lastSignature) {
            return;
        }
        this._lastSignature = signature;

        if (items.length === 0) {
            this.innerHTML = "";
            return;
        }

        const crumbs = items.map((entry, idx) => ({
            label: entry.name,
            href: entry.item,
            current: idx === items.length - 1,
        }));

        this._doRender(crumbs, separator);
    }

    /**
     * Render the breadcrumbs into light DOM.
     * @param {Array<{label:string, href:string, current:boolean}>} crumbs
     * @param {string} separator
     */
    _doRender(crumbs, separator) {
        this.innerHTML = "";
        const nav = document.createElement("nav");
        nav.setAttribute("aria-label", "Breadcrumb");
        nav.classList.add("woosh-breadcrumbs-area");

        const ol = document.createElement("ol");
        ol.style.cssText = `
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--breadcrumb-gap, 0.35em);
      font-size: var(--breadcrumb-font-size, 0.9em);
    `;

        crumbs.forEach((crumb, i) => {
            const li = document.createElement("li");
            li.style.cssText = "display: flex; align-items: center; gap: var(--breadcrumb-gap, 0.35em);";

            if (crumb.current) {
                const span = document.createElement("span");
                span.setAttribute("aria-current", "page");
                span.textContent = crumb.label;
                span.style.color = "var(--breadcrumb-current-color, inherit)";
                span.style.fontWeight = "600";
                li.appendChild(span);
            } else if (crumb.href) {
                const a = document.createElement("a");
                a.href = crumb.href;
                a.textContent = crumb.label;
                a.style.color = "var(--breadcrumb-color, inherit)";
                a.style.textDecoration = "none";
                li.appendChild(a);
            } else {
                const span = document.createElement("span");
                span.textContent = crumb.label;
                span.style.color = "var(--breadcrumb-color, inherit)";
                li.appendChild(span);
            }

            if (i < crumbs.length - 1) {
                const sep = document.createElement("span");
                sep.setAttribute("aria-hidden", "true");
                sep.textContent = " " + separator + " ";
                sep.style.color = "var(--breadcrumb-separator-color, #999)";
                li.appendChild(sep);
            }

            ol.appendChild(li);
        });

        nav.appendChild(ol);
        this.appendChild(nav);
    }
}

if (typeof customElements !== "undefined" && !customElements.get("jsonld-breadcrumblist")) {
    customElements.define("jsonld-breadcrumblist", JsonLdBreadcrumbs);
}

registerWooshPlugin({
    id: "site-jsonld-breadcrumbs",
    category: "site",
    tagName: "jsonld-breadcrumblist",
    description: "Schema.org JSON-LD BreadcrumbList navigation component.",
});
