/**
 * @file SvgIcon.js
 * @module woosh/plugins/site/SvgIcon
 * @description Vanilla Site Web Component (`<svg-icon>`) that fetches and inlines an external SVG file,
 * making it fully styleable via CSS `color` / `currentColor`.
 *
 * ## Key features
 * - **External SVG loading** via the `src` attribute (any URL the browser can fetch).
 * - **Inline replacement**: the `<svg-icon>` element is replaced in-place by the
 *   raw `<svg>` it fetches, so normal CSS rules (color, width, height …) apply
 *   directly without Shadow DOM penetration issues.
 * - **CSS currentColor theming**: because the SVG is inlined, setting `color` on
 *   a parent or directly on the resulting `<svg>` via a class is enough to recolour
 *   both `fill="currentColor"` and `stroke="currentColor"` paths — compatible with
 *   {@link ThemeSwitcher} and any `[data-theme]` / `@media (prefers-color-scheme)`
 *   approach.
 * - **Accessibility**: when `aria-label` is present the label and `role="img"` are
 *   forwarded to the inlined `<svg>`; otherwise `aria-hidden="true"` is set so
 *   screen readers skip decorative icons.
 *
 * ## Ionicons ionicon-fill-none / stroke icons
 * Ionicons outline SVGs use CSS classes (`ionicon-fill-none`, `ionicon-stroke-width`)
 * instead of inline `fill`/`stroke` attributes.  To style them correctly, include
 * the following global rules (already present in `config.css` and `assets/site.css`):
 *
 * ```css
 * .icon {
 *   width: 1.25rem;
 *   height: 1.25rem;
 *   color: var(--text-color, currentColor);
 *   display: inline-block;
 *   vertical-align: middle;
 * }
 *
 * svg.ionicon { stroke: currentColor; }
 * svg .ionicon-fill-none { fill: none; }
 * svg .ionicon-stroke-width { stroke-width: var(--ionicon-stroke-width, 32px); }
 * ```
 *
 * @example <caption>Decorative icon inside a button (hidden from screen readers)</caption>
 * <button class="btn">
 *   <svg-icon src="/_WOOSH_/ionicons/svg/save.svg" class="icon"></svg-icon>
 *   <span>Save</span>
 * </button>
 *
 * @example <caption>Informative icon in a link (accessible label)</caption>
 * <a href="/settings">
 *   <svg-icon src="/_WOOSH_/ionicons/svg/settings.svg"
 *             class="icon"
 *             aria-label="Settings"></svg-icon>
 * </a>
 *
 * @example <caption>Driving colour with CSS for light/dark themes</caption>
 * <!-- HTML -->
 * <svg-icon src="/_WOOSH_/ionicons/svg/moon.svg" class="icon theme-icon"></svg-icon>
 *
 * <!-- CSS -->
 * .theme-icon { color: var(--text-color); }
 *
 * @license AGPL-3.0-only
 */

/**
 * `<svg-icon>` — inline SVG icon web component.
 *
 * Fetches the SVG file pointed to by the `src` attribute and replaces itself in
 * the DOM with the resulting `<svg>` element.  All CSS classes and the `src`
 * value are resolved relative to the current page URL.
 *
 * **Observed attributes**: `src`, `aria-label`
 *
 * @customElement svg-icon
 * @extends HTMLElement
 *
 * @attr {string} src - URL (absolute or relative to the page) of the `.svg` file to load.
 * @attr {string} [aria-label] - Accessible label for informative icons.
 *   When present, forwards the label and `role="img"` to the inlined `<svg>`.
 *   When absent, marks the `<svg>` with `aria-hidden="true"` (decorative).
 *
 * @fires load - Not fired by this component; the DOM replacement happens synchronously
 *   after the await resolves. Consumers can use `MutationObserver` on the parent
 *   if they need to react to the replacement.
 */
import { registerWooshPlugin } from "../../lib/engine.js";
import { fetchWithTimeout } from "../../lib/net.js";

/** @type {Map<string, Promise<string|null>>} */
const svgTextCache = new Map();

function getSvgTextCached(src) {
    let cacheKey = src;
    try {
        const base = typeof window !== "undefined" ? window.location.href : "http://localhost/";
        cacheKey = new URL(src, base).href;
    } catch {}

    if (svgTextCache.has(cacheKey)) {
        return svgTextCache.get(cacheKey);
    }

    const promise = (async () => {
        const response = await fetchWithTimeout(src, { timeoutMs: 6000 });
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

export class SvgIcon extends HTMLElement {
    /**
     * Called by the browser when the element is first inserted into the document.
     *
     * Reads the `src` attribute, fetches the SVG file (deduplicated per URL), transfers
     * accessibility attributes, and replaces this element with the inlined `<svg>` node.
     *
     * @returns {Promise<void>} Resolves once the icon has been fetched and inserted,
     *   or immediately if `src` is absent or the fetch fails.
     */
    async connectedCallback() {
        const src = this.getAttribute('src');
        if (!src) return;
        const loadToken = Symbol('svg-load');
        this._loadToken = loadToken;

        try {
            const svgText = await getSvgTextCached(src);
            if (!svgText || !this.isConnected || this._loadToken !== loadToken) return;

            const parser = new DOMParser();
            const doc = parser.parseFromString(svgText, 'image/svg+xml');
            if (doc.querySelector('parsererror')) return;
            const svg = doc.querySelector('svg');

            if (svg) {
                // Transfer accessible labels/roles to the SVG element
                if (this.hasAttribute('aria-label')) {
                    svg.setAttribute('aria-label', this.getAttribute('aria-label'));
                    svg.setAttribute('role', 'img');
                } else if (!this.hasAttribute('role')) {
                    // Hide by default if no label was provided (decorative)
                    svg.setAttribute('aria-hidden', 'true');
                }

                // Forward CSS classes from <svg-icon> to the inlined <svg>
                if (this.className) {
                    svg.classList.add(...this.className.trim().split(/\s+/));
                }
                // Forward inline style if any
                if (this.getAttribute('style')) {
                    svg.setAttribute('style',
                        (svg.getAttribute('style') || '') + ';' + this.getAttribute('style'));
                }

                // Replace tag with raw inline SVG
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

registerWooshPlugin({
  id: "site-svg-icon",
  category: "site",
  tagName: "svg-icon",
  description: "Inline external SVG icon loader with currentColor theming.",
});
