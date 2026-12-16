/**
 * @file SvgIcon.js
 * @module woosh/plugins/vanilla/svg-icon/SvgIcon
 * @description Standalone Vanilla Web Component (`<svg-icon>`) that fetches and inlines an
 * external SVG file, making it fully styleable via CSS `color` / `currentColor`.
 *
 * @customElement svg-icon
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/** @type {Map<string, Promise<string|null>>} */
const svgTextCache = new Map();

/**
 * Resolves a cache key URL for an icon `src`.
 * @param {string} src
 * @param {string} [baseUrl="http://localhost/"]
 * @returns {string}
 */
export function resolveSvgCacheKey(src, baseUrl = "http://localhost/") {
  try {
    return new URL(String(src || ""), baseUrl).href;
  } catch {
    return String(src || "");
  }
}

async function fetchSvgWithTimeout(url, timeoutMs = 6000) {
  if (typeof AbortController !== "function") {
    return fetch(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getSvgTextCached(src) {
  const base = typeof window !== "undefined" ? window.location.href : "http://localhost/";
  const cacheKey = resolveSvgCacheKey(src, base);

  if (svgTextCache.has(cacheKey)) {
    return svgTextCache.get(cacheKey);
  }

  const promise = (async () => {
    const response = await fetchSvgWithTimeout(src, 6000);
    if (!response.ok) {
      svgTextCache.delete(cacheKey);
      return null;
    }
    return await response.text();
  })().catch((err) => {
    svgTextCache.delete(cacheKey);
    throw err;
  });

  svgTextCache.set(cacheKey, promise);
  return promise;
}

/**
 * `<svg-icon>` inline external SVG loader component.
 * @extends HTMLElement
 */
export class SvgIcon extends BaseHTMLElement {
  async connectedCallback() {
    const src = this.getAttribute("src");
    if (!src) return;
    const loadToken = Symbol("svg-load");
    this._loadToken = loadToken;

    try {
      const svgText = await getSvgTextCached(src);
      if (!svgText || !this.isConnected || this._loadToken !== loadToken) return;

      const parser = new DOMParser();
      const doc = parser.parseFromString(svgText, "image/svg+xml");
      if (doc.querySelector("parsererror")) return;
      const svg = doc.querySelector("svg");

      if (svg) {
        if (this.hasAttribute("aria-label")) {
          svg.setAttribute("aria-label", this.getAttribute("aria-label"));
          svg.setAttribute("role", "img");
        } else if (!this.hasAttribute("role")) {
          svg.setAttribute("aria-hidden", "true");
        }

        if (this.className) {
          svg.classList.add(...this.className.trim().split(/\s+/));
        }
        if (this.getAttribute("style")) {
          svg.setAttribute("style", (svg.getAttribute("style") || "") + ";" + this.getAttribute("style"));
        }

        this.replaceWith(svg);
      }
    } catch (err) {
      console.error(`Failed to load SVG: ${src}`, err);
    }
  }

  disconnectedCallback() {
    this._loadToken = null;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("svg-icon")) {
  customElements.define("svg-icon", SvgIcon);
}
