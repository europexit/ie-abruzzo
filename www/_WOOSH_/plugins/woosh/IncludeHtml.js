/**
 * @file IncludeHtml.js
 * @module woosh/plugins/woosh/IncludeHtml
 * @description WOOSH Hybrid Web Component (`<include-html>`) that fetches and injects
 * external HTML partials cleanly on built sites while registering an automatic
 * `woosh:before-save` / `woosh:before-publish` / `woosh:before-download` barrier
 * so live serialization waits for pending includes when `Orig` mode is off.
 *
 * @license AGPL-3.0-only
 * @customElement include-html
 * @listens woosh:before-save - Barriers live-DOM serialization on pending includes when `!renderOriginal`.
 *
 * @example
 * <!-- Basic usage - replaces the component with content -->
 * <include-html src="/assets/nav.html"></include-html>
 *
 * @example
 * <!-- With shadow DOM (open) -->
 * <include-html src="sidebar.html" shadow="open"></include-html>
 *
 * @example
 * <!-- With shadow DOM (closed) -->
 * <include-html src="/assets/footer.html" shadow="closed"></include-html>
 *
 * @example
 * <!-- Without shadow DOM but keeping component tags -->
 * <include-html src="content.html" shadow="none"></include-html>
 *
 * @example
 * <!-- Filter content by HTML tag -->
 * <include-html src="page.html" filter-tag="main"></include-html>
 *
 * @example
 * <!-- Filter content by regular expression -->
 * <include-html src="data.html" filter-regexp="<div class=\"content\">([\s\S]*?)<\/div>"></include-html>
 *
 * @property {string} src - The URI of the HTML file to include. Required.
 * @property {'open'|'closed'|'none'} [shadow] - Shadow DOM mode:
 *   - 'open': Attaches an open shadow DOM
 *   - 'closed': Attaches a closed shadow DOM
 *   - 'none': No shadow DOM, content is added as innerHTML (retains component tags)
 *   - undefined: No shadow DOM, content replaces the component (removes component tags)
 * @property {string} [filter-tag] - Optional tag name to extract content from (e.g., 'main', 'article').
 *   If specified, only the content inside the first matching tag will be included.
 *   The tag and its attributes are included in the output.
 * @property {string} [filter-regexp] - Optional regular expression pattern to extract content.
 *   If specified, the first capturing group of the first match will be used as the content.
 *   The pattern is case-insensitive. Use this for more complex content extraction.
 *   Note: If both filter-tag and filter-regexp are provided, filter-tag is applied first.
 *
 * @fires IncludeHtml#load - When the content is successfully loaded
 * @fires IncludeHtml#error - When there's an error loading the content
 *
 * @note Script tags in the included HTML are ignored by the browser for security reasons.
 *       Use the `<script>` tag directly in your HTML if you need to include scripts.
 */

import { registerLifecycleHook } from "../../lib/lifecycleRegistry.js";
import { registerWooshPlugin, WOOSH_EVENTS, isEditMode, isStaticExportContext } from "../../lib/engine.js";
import { readLocalPersistedText } from "../../lib/persistStore.js";
import { fetchWithRetry } from "../../lib/net.js";
import {
  loadSiteConfig,
  getSystemRootPrefix,
  resolveConfiguredSitemapUrlPath,
} from "../../lib/siteConfigStore.js";

const FRAGMENT_REGISTRY_KEY = "__wooshFragmentRegistry";

function isEntryConnected(entry) {
  if (!entry) return false;
  if (entry.element) return Boolean(entry.element.isConnected);
  if (entry.startMarker) return Boolean(entry.startMarker.isConnected);
  return Boolean(entry.parentElement?.isConnected);
}

function getFragmentRegistry() {
  const root = typeof globalThis !== "undefined" ? globalThis : window;
  if (!Array.isArray(root[FRAGMENT_REGISTRY_KEY])) {
    root[FRAGMENT_REGISTRY_KEY] = [];
  } else {
    root[FRAGMENT_REGISTRY_KEY] = root[FRAGMENT_REGISTRY_KEY].filter(isEntryConnected);
  }
  return root[FRAGMENT_REGISTRY_KEY];
}

function resolveFragmentPathname(src) {
  if (!src) return "";
  try {
    const base = typeof window !== "undefined" ? window.location.href : "http://localhost/";
    return new URL(src, base).pathname;
  } catch {
    return src.startsWith("/") ? src : "/" + src;
  }
}

/**
 * Returns active tracked `<include-html>` instances/regions for CMS inspection.
 * @returns {Array<Object>}
 */
export function getTrackedIncludes() {
  return getFragmentRegistry().filter((entry) => {
    const host = entry.element || entry.parentElement;
    return host && host.isConnected;
  });
}

/**
 * Extracts filtered content from an HTML string based on the provided filters.
 * @private
 * @param {Object} params - Filtering parameters
 * @param {string} params.html - The HTML string to process
 * @param {string} [params.tagname] - Optional tag name to extract content from
 * @param {string} [params.regexp] - Optional regular expression pattern for content extraction
 * @returns {string} The filtered content, or the original HTML if no filters match
 */
function extractBodyContent({html, regexp, tagname, systemRoot = "/_WOOSH_", sitemapUrl = "/sitemap.html"}) {
  let extracted = html;
  if (tagname) {
    const safeTag = tagname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const reg = new RegExp(`<${safeTag}[^>]*>([\\s\\S]*?)<\\/${safeTag}>`, "i");
    const match = extracted.match(reg);
    if (match) {
      extracted = match[1];
    }
  }
  if (regexp) {
    try {
      const reg = new RegExp(regexp, "i");
      const match = extracted.match(reg);
      if (match) {
        extracted = match[1];
      }
    } catch (err) {
      console.warn("IncludeHtml invalid filter-regexp:", err);
    }
  }
  if (sitemapUrl && sitemapUrl !== "/_WOOSH_/sitemap.html") {
    extracted = extracted.replace(/\/_WOOSH_\/sitemap\.html/g, sitemapUrl);
  }
  if (systemRoot && systemRoot !== "/_WOOSH_") {
    extracted = extracted.replace(/\/_WOOSH_\//g, `${systemRoot}/`);
  }
  return extracted;
}

function replaceRangeWithHtml(startMarker, endMarker, html) {
  const parent = startMarker?.parentNode;
  if (!parent || !endMarker || endMarker.parentNode !== parent) return false;

  let cur = startMarker.nextSibling;
  while (cur && cur !== endMarker) {
    const next = cur.nextSibling;
    cur.remove();
    cur = next;
  }

  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  parent.insertBefore(tpl.content, endMarker);
  return true;
}

/**
 * @class IncludeHtml
 * @extends HTMLElement
 * @see {@link https://developer.mozilla.org/en-US/docs/Web/Web_Components/Using_custom_elements|MDN: Using custom elements}
 */
export class IncludeHtml extends HTMLElement {
  static get observedAttributes() {
    return ["src", "filter-tag", "filter-regexp"];
  }

  /**
   * Creates an instance of IncludeHtml.
   */
  constructor() {
    super();
    this._shadowRoot = null;
    this._src = null;
    this._abortController = null;
    this._onOnline = null;
    this._failed = false;
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue !== newValue && this.isConnected && this._loaded !== undefined) {
      this.reload();
    }
  }

  /**
   * Called when the element is added to the DOM.
   * Fetches and includes the specified HTML content.
   * @fires IncludeHtml#load - When content is successfully loaded
   * @fires IncludeHtml#error - When there's an error loading content
   */
  connectedCallback() {
    const shadowMode = this.getAttribute("shadow");
    if (shadowMode === "open" || shadowMode === "closed") {
      if (!this._shadowRoot) {
        this._shadowRoot = this.attachShadow({ mode: shadowMode });
      }
    }
    this.reload();
  }

  /**
   * Fetches and renders the partial HTML from `src`, safely retrying transient errors
   * and binding an online recovery listener if the request fails while disconnected/offline.
   * @returns {Promise<void>}
   */
  async reload() {
    const src = this.getAttribute("src");
    const shadowMode = this.getAttribute("shadow");
    const tag = this.getAttribute("filter-tag");
    const regexp = this.getAttribute("filter-regexp");
    const target = shadowMode === "none" ? this : this._shadowRoot || this;

    this._detachOnlineRetry();

    if (!src) {
      this._loaded = true;
      this._failed = false;
      target.innerHTML = "<!-- No source specified -->";
      return;
    }

    this._loaded = false;
    this._failed = false;
    this._src = src;
    this._abortController?.abort();
    const controller = new AbortController();
    this._abortController = controller;

    const resolvedPath = resolveFragmentPathname(src);

    try {
      let html = null;
      if ((isEditMode() || isStaticExportContext()) && resolvedPath) {
        const localOverride = await readLocalPersistedText(resolvedPath).catch(() => null);
        if (typeof localOverride === "string") {
          html = localOverride;
        }
      }

      if (html === null) {
        const response = await fetchWithRetry(src, {
          signal: controller.signal,
          timeoutMs: 8000,
          retries: 1,
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} (${response.statusText || "Failed to load"})`);
        }
        html = await response.text();
      }

      if (!this.isConnected || this._abortController !== controller) return;
      const siteConfig = await loadSiteConfig().catch(() => null);
      const systemRoot = getSystemRootPrefix(siteConfig, import.meta.url);
      const sitemapUrl = resolveConfiguredSitemapUrlPath(siteConfig);
      const content = extractBodyContent({ html, tagname: tag, regexp, systemRoot, sitemapUrl });
      this._loaded = true;
      this._failed = false;

      const registry = getFragmentRegistry();

      // Replace host tag only when unshadowed and shadow is not "none";
      // ShadowRoot and shadow="none" always receive innerHTML.
      if (shadowMode === "none" || this._shadowRoot) {
        target.innerHTML = content;
        const entry = {
          src,
          resolvedPath,
          shadow: shadowMode || "",
          filterTag: tag || "",
          filterRegexp: regexp || "",
          element: this,
          parentElement: this.parentElement,
          updateContent: (rawHtml) => {
            if (!this.isConnected) return false;
            target.innerHTML = extractBodyContent({ html: rawHtml, tagname: tag, regexp, systemRoot, sitemapUrl });
            return true;
          },
        };
        const existingIdx = registry.findIndex((item) => item.element === this);
        if (existingIdx >= 0) registry[existingIdx] = entry;
        else registry.push(entry);
      } else {
        const parent = this.parentElement;
        if (isEditMode() && parent) {
          const startMarker = document.createComment(`woosh-fragment-start:${resolvedPath}`);
          const endMarker = document.createComment(`woosh-fragment-end:${resolvedPath}`);
          parent.insertBefore(startMarker, this);
          parent.insertBefore(endMarker, this);
          this.remove();
          replaceRangeWithHtml(startMarker, endMarker, content);
          registry.push({
            src,
            resolvedPath,
            shadow: "",
            filterTag: tag || "",
            filterRegexp: regexp || "",
            element: null,
            parentElement: parent,
            startMarker,
            endMarker,
            updateContent: (rawHtml) => {
              const nextContent = extractBodyContent({ html: rawHtml, tagname: tag, regexp, systemRoot, sitemapUrl });
              return replaceRangeWithHtml(startMarker, endMarker, nextContent);
            },
          });
        } else {
          this.outerHTML = content;
        }
      }

      this.dispatchEvent(new CustomEvent('load', {
        bubbles: true,
        composed: true,
        detail: { src, tag, regexp }
      }));
    } catch (error) {
      if (error?.name === "AbortError" && !error?.isTimeout) return;
      if (this._abortController !== controller) return;
      this._loaded = true;
      this._failed = true;
      if (this.isConnected) {
        target.innerHTML = "<!-- Error loading content -->";
        this._attachOnlineRetry();
      }
      console.error(`IncludeHtml load error for ${src}:`, error);
      this.dispatchEvent(new CustomEvent('error', {
        bubbles: true,
        composed: true,
        detail: { src, error }
      }));
    }
  }

  _attachOnlineRetry() {
    if (typeof window === "undefined" || this._onOnline) return;
    this._onOnline = () => {
      this._detachOnlineRetry();
      if (this.isConnected && this._failed) {
        this.reload();
      }
    };
    window.addEventListener("online", this._onOnline, { once: true });
  }

  _detachOnlineRetry() {
    if (typeof window !== "undefined" && this._onOnline) {
      window.removeEventListener("online", this._onOnline);
      this._onOnline = null;
    }
  }

  /**
   * Called when the element is removed from the DOM.
   */
  disconnectedCallback() {
    this._abortController?.abort();
    this._abortController = null;
    this._detachOnlineRetry();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("include-html")) {
  customElements.define("include-html", IncludeHtml);
}

// Listen for live fragment edits from Admin Source Studio
if (typeof document !== "undefined" && !globalThis.__wooshIncludeFragmentListenerBound) {
  globalThis.__wooshIncludeFragmentListenerBound = true;
  document.addEventListener(WOOSH_EVENTS.FRAGMENT_UPDATED, (e) => {
    const targetPath = resolveFragmentPathname(e.detail?.path || "");
    const nextHtml = e.detail?.content;
    if (!targetPath || typeof nextHtml !== "string") return;

    for (const entry of getFragmentRegistry()) {
      if (entry.resolvedPath === targetPath && typeof entry.updateContent === "function") {
        entry.updateContent(nextHtml);
      }
    }
  });
}

// Self-register lifecycle barrier for non-Original (live DOM) serialization
if (typeof document !== "undefined") {
  registerLifecycleHook({
    id: "woosh-include-html-ready",
    phase: [
      WOOSH_EVENTS.BEFORE_SAVE,
      WOOSH_EVENTS.BEFORE_PUBLISH,
      WOOSH_EVENTS.BEFORE_DOWNLOAD,
    ],
    selector: "include-html[src]",
    waitForEvent: ["load", "error"],
    eventTarget: "element",
    timeoutMs: 4000,
    when: ({ renderOriginal }) => !renderOriginal,
    isPending: (el) => el && !el._loaded,
  });
}

registerWooshPlugin({
  id: "woosh-include-html",
  category: "woosh",
  tagName: "include-html",
  description: "External HTML partial loader with CMS serialization barrier.",
});
