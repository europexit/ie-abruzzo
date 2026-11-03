/**
 * A web component that includes HTML content from an external file.
 * This is useful for static content where scripts, templates, and slots would be overkill.
 *
 * @license AGPL-3.0-only
 * @customElement include-html
 *
 * @example
 * <!-- Basic usage - replaces the component with content -->
 * <include-html src="/assets/include/header.html"></include-html>
 *
 * @example
 * <!-- With shadow DOM (open) -->
 * <include-html src="sidebar.html" shadow="open"></include-html>
 *
 * @example
 * <!-- With shadow DOM (closed) -->
 * <include-html src="/assets/include/footer.html" shadow="closed"></include-html>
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
    const reg = new RegExp(`<${tagname}[^>]*>([\\s\\S]*?)<\\/${tagname}>`, "i");
    const match = extracted.match(reg);
    if (match) {
      extracted = match[1];
    }
  }
  if (regexp) {
    const reg = new RegExp(regexp, "i");
    const match = extracted.match(reg);
    if (match) {
      extracted = match[1];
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
      this._src = src;

      fetch(src)
        .then(response => response.text())
        .then(html => {
          const params = { html, tagname: tag, regexp };

          // Use outerHTML for default case (no shadow, removes component tags)
          // Use innerHTML for "none" mode (retains component tags)
          if (shadowMode === "none") {
            target.innerHTML = extractBodyContent(params);
          } else {
            target.outerHTML = extractBodyContent(params);
          }

          this.dispatchEvent(new CustomEvent('load', {
            bubbles: true,
            composed: true,
            detail: { src, tag, regexp }
          }));
        })
        .catch(error => {
          target.innerHTML = "<!-- Error loading content -->";
          console.error(`IncludeHtml load error for ${src}:`, error);
          this.dispatchEvent(new CustomEvent('error', {
            bubbles: true,
            composed: true,
            detail: { src, error }
          }));
        });
    } else {
      target.innerHTML = "<!-- No source specified -->";
    }
  }

  /**
   * Called when the element is removed from the DOM.
   */
  disconnectedCallback() {
    if (this._shadowRoot) {
      this._shadowRoot.disconnect();
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("include-html")) {
  customElements.define("include-html", IncludeHtml);
}
