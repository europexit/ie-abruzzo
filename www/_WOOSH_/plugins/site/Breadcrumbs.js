/**
 * @file Breadcrumbs.js
 * @module woosh/plugins/site/Breadcrumbs
 * @description Vanilla Site Web Component (`<auto-breadcrumbs>`) that automatically
 * generates breadcrumb navigation from the current page URL path and `<title>`.
 *
 * Each path segment becomes a clickable link, with the last segment
 * shown as the current page (non-linked). Segments are humanized:
 * hyphens/underscores become spaces, words are title-cased.
 *
 * @license AGPL-3.0-only
 * @customElement auto-breadcrumbs
 *
 * @example
 * <!-- Basic usage — breadcrumbs derived from URL path -->
 * <auto-breadcrumbs></auto-breadcrumbs>
 *
 * @example
 * <!-- With a custom root label -->
 * <auto-breadcrumbs root-label="🏠 Home"></auto-breadcrumbs>
 *
 * @example
 * <!-- With a separator attribute -->
 * <auto-breadcrumbs separator="→"></auto-breadcrumbs>
 *
 * @example
 * <!-- Override the current page label (instead of deriving from URL) -->
 * <auto-breadcrumbs current="My Custom Title"></auto-breadcrumbs>
 *
 * @property {string} [root-label="Home"] - Label for the root "/" link
 * @property {string} [separator="›"] - Separator character between crumbs
 * @property {string} [current] - Override label for the current (last) breadcrumb.
 *   If omitted, derived from the last URL path segment or <title>.
 * @property {string} [root-href="/"] - href for the root link
 *
 * @cssproperty [--breadcrumb-gap=0.35em] - Gap between crumbs and separators
 * @cssproperty [--breadcrumb-color=inherit] - Link color
 * @cssproperty [--breadcrumb-current-color=inherit] - Color of the current page label
 * @cssproperty [--breadcrumb-separator-color=#999] - Separator color
 * @cssproperty [--breadcrumb-font-size=0.9em] - Font size
 */

import { registerWooshPlugin } from "../../lib/engine.js";

/**
 * Automated breadcrumb navigation Web Component.
 * @extends HTMLElement
 */
export class Breadcrumbs extends HTMLElement {
    constructor() {
        super();
        this._observer = null;
    }

    connectedCallback() {
        this.render();
        this._setupObserver();
    }

    disconnectedCallback() {
        if (this._observer) {
            this._observer.disconnect();
        }
    }

    _setupObserver() {
        if (this._observer) {
            this._observer.disconnect();
        }
        this._observer = new MutationObserver(() => {
            this.render();
        });

        const titleTag = document.head.querySelector('title');
        if (titleTag) {
            this._observer.observe(titleTag, {
                characterData: true,
                childList: true,
                subtree: true
            });
        }
    }

    render() {
        const rootLabel = this.getAttribute('root-label') || 'Home';
        const rootHref = this.getAttribute('root-href') || '/';
        const separator = this.getAttribute('separator') || '›';
        const overrideCurrent = this.getAttribute('current');

        // Parse path segments from the URL
        const path = window.location.pathname;
        const segments = path.split('/').filter(s => s.length > 0);

        // Remove trailing index.html / index.htm if present
        if (segments.length > 0) {
            const last = segments[segments.length - 1];
            if (/^index\.(html?|htm)$/i.test(last)) {
                segments.pop();
            }
        }

        // Also strip .html/.htm extensions from segments
        const cleanSegments = segments.map(s => s.replace(/\.(html?|htm)$/i, ''));

        // Build crumbs array: [{label, href}, ...]
        const crumbs = [];

        // Root crumb
        crumbs.push({ label: rootLabel, href: rootHref, current: false });

        // Intermediate crumbs
        let accumulated = '';
        for (let i = 0; i < cleanSegments.length; i++) {
            accumulated += '/' + segments[i]; // use original segment for href (preserves extension)
            const isLast = i === cleanSegments.length - 1;

            // For the last segment, check if it's a directory index
            let href = accumulated;
            if (isLast && !segments[i].includes('.')) {
                // Could be a directory — link to dir/
                href = accumulated + '/';
            }

            let label;
            if (isLast) {
                // For the last crumb, prioritize: override attribute > document.title > humanized slug
                label = overrideCurrent || document.title || this._humanize(cleanSegments[i]);
                // Clean up title if it contains site separator (heuristic)
                if (label.includes(' | ')) label = label.split(' | ')[0];
                if (label.includes(' - ')) label = label.split(' - ')[0];
            } else {
                label = this._humanize(cleanSegments[i]);
            }

            crumbs.push({
                label: label,
                href: href,
                current: isLast
            });
        }

        // If we only have root and the path is "/" with no segments,
        // show just the root as current
        if (cleanSegments.length === 0) {
            crumbs[0].current = true;
        }

        // Internal _doRender
        this._doRender(crumbs, separator);
    }

    /**
     * Turn a URL slug into a human-readable label.
     * "my-cool-page" → "My Cool Page"
     * @param {string} slug
     * @returns {string}
     */
    _humanize(slug) {
        return slug
            .replace(/[-_]/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());
    }

    /**
     * Render the breadcrumbs into the element.
     * @param {Array<{label:string, href:string, current:boolean}>} crumbs
     * @param {string} separator
     */
    _doRender(crumbs, separator) {
        this.innerHTML = '';
        // Build with light DOM so page styles can affect it
        const nav = document.createElement('nav');
        nav.setAttribute('aria-label', 'Breadcrumb');
        nav.classList.add('woosh-breadcrumbs-area');

        const ol = document.createElement('ol');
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
            const li = document.createElement('li');
            li.style.cssText = 'display: flex; align-items: center; gap: var(--breadcrumb-gap, 0.35em);';

            if (crumb.current) {
                const span = document.createElement('span');
                span.setAttribute('aria-current', 'page');
                span.textContent = crumb.label;
                span.style.color = 'var(--breadcrumb-current-color, inherit)';
                span.style.fontWeight = '600';
                li.appendChild(span);
            } else {
                const a = document.createElement('a');
                a.href = crumb.href;
                a.textContent = crumb.label;
                a.style.color = 'var(--breadcrumb-color, inherit)';
                a.style.textDecoration = 'none';
                li.appendChild(a);
            }

            // Add separator after non-last items
            if (i < crumbs.length - 1) {
                const sep = document.createElement('span');
                sep.setAttribute('aria-hidden', 'true');
                sep.textContent = ' ' + separator + ' ';
                sep.style.color = 'var(--breadcrumb-separator-color, #999)';
                li.appendChild(sep);
            }

            ol.appendChild(li);
        });

        nav.appendChild(ol);
        this.appendChild(nav);
    }
}

if (typeof customElements !== "undefined" && !customElements.get("auto-breadcrumbs")) {
    customElements.define("auto-breadcrumbs", Breadcrumbs);
}

registerWooshPlugin({
    id: "site-breadcrumbs",
    category: "site",
    tagName: "auto-breadcrumbs",
    description: "Automatic URL-derived breadcrumb navigation.",
});
