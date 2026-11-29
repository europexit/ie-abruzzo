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
import { registerWooshPlugin, WOOSH_EVENTS } from "../../lib/engine.js";

/**
 * Extracts filtered content from an HTML string based on the provided filters.
 * @private
 * @param {Object} params - Filtering parameters
 * @param {string} params.html - The HTML string to process
 * @param {string} [params.tagname] - Optional tag name to extract content from
 * @param {string} [params.regexp] - Optional regular expression pattern for content extraction
 * @returns {string} The filtered content, or the original HTML if no filters match
 */
function extractBodyContent({html, regexp, tagname}) {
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
  return extracted;
}

/**
 * @class IncludeHtml
 * @extends HTMLElement
 * @see {@link https://developer.mozilla.org/en-US/docs/Web/Web_Components/Using_custom_elements|MDN: Using custom elements}
 */
export class IncludeHtml extends HTMLElement {
  /**
   * Creates an instance of IncludeHtml.
   */
  constructor() {
    super();
    this._shadowRoot = null;
    this._src = null;
    this._abortController = null;
  }

  /**
   * Called when the element is added to the DOM.
   * Fetches and includes the specified HTML content.
   * @fires IncludeHtml#load - When content is successfully loaded
   * @fires IncludeHtml#error - When there's an error loading content
   */
  connectedCallback() {
    const src = this.getAttribute("src");
    const shadowMode = this.getAttribute("shadow");
    const tag = this.getAttribute("filter-tag");
    const regexp = this.getAttribute("filter-regexp");

    // Handle shadow DOM attachment
    if (shadowMode === "open" || shadowMode === "closed") {
      if (!this._shadowRoot) {
        this._shadowRoot = this.attachShadow({ mode: shadowMode });
      }
    }

    // Determine target for content insertion
    const target = shadowMode === "none" ? this : this._shadowRoot || this;

    if (src) {
      this._loaded = false;
      this._src = src;
      this._abortController?.abort();
      this._abortController = new AbortController();

      fetch(src, { signal: this._abortController.signal })
        .then(response => {
          if (!response.ok) {
            throw new Error(`HTTP ${response.status} (${response.statusText || "Failed to load"})`);
          }
          return response.text();
        })
        .then(html => {
          if (!this.isConnected) return;
          const content = extractBodyContent({ html, tagname: tag, regexp });
          this._loaded = true;

          // Replace host tag only when unshadowed and shadow is not "none";
          // ShadowRoot and shadow="none" always receive innerHTML.
          if (shadowMode === "none" || this._shadowRoot) {
            target.innerHTML = content;
          } else {
            this.outerHTML = content;
          }

          this.dispatchEvent(new CustomEvent('load', {
            bubbles: true,
            composed: true,
            detail: { src, tag, regexp }
          }));
        })
        .catch(error => {
          if (error?.name === "AbortError") return;
          this._loaded = true;
          if (this.isConnected) {
            target.innerHTML = "<!-- Error loading content -->";
          }
          console.error(`IncludeHtml load error for ${src}:`, error);
          this.dispatchEvent(new CustomEvent('error', {
            bubbles: true,
            composed: true,
            detail: { src, error }
          }));
        });
    } else {
      this._loaded = true;
      target.innerHTML = "<!-- No source specified -->";
    }
  }

  /**
   * Called when the element is removed from the DOM.
   */
  disconnectedCallback() {
    this._abortController?.abort();
    this._abortController = null;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("include-html")) {
  customElements.define("include-html", IncludeHtml);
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
