/**
 * @file MetaFallbacks.js
 * @module woosh/plugins/woosh/MetaFallbacks
 * @description WOOSH Hybrid Web Component & auto-runtime (`<meta-fallbacks>`).
 * Populates empty Open Graph, Twitter, canonical, and JSON-LD meta tags
 * with sensible fallback values derived from the rendered page.
 * Runs automatically on `DOMContentLoaded` and registers with the Base Engine.
 *
 * @customElement meta-fallbacks
 * @license AGPL-3.0-only
 */

import { registerWooshPlugin } from "../../lib/engine.js";

/**
 * Applies runtime metadata fallbacks to empty head meta/link/JSON-LD tags.
 */
export function applyMetaFallbacks() {
    const pageTitle = document.title || 'Web page';
    const pageUrl = window.location.href;
    const descriptionMeta = document.querySelector('meta[name="description"]');
    const pageDescription = descriptionMeta?.content || pageTitle;

    // ── Open Graph ──
    const ogMap = {
        'og:title': pageTitle,
        'og:description': pageDescription,
        'og:url': pageUrl,
    };

    for (const [property, fallback] of Object.entries(ogMap)) {
        const el = document.querySelector(`meta[property="${property}"]`);
        if (el && !el.content) {
            el.content = fallback;
        }
    }

    // ── OG Image fallback ──
    const ogImage = document.querySelector('meta[property="og:image"]');
    if (ogImage && !ogImage.content) {
        // Try to find a suitable image from the page content
        const mainEl = document.querySelector('main') || document.querySelector('article') || document.body;
        const candidates = mainEl.querySelectorAll('img[src]');
        for (const img of candidates) {
            // Prefer images that are likely content images (not icons/logos)
            if (img.naturalWidth >= 300 || img.width >= 300 || (!img.naturalWidth && !img.closest('nav, header, footer'))) {
                try {
                    ogImage.content = new URL(img.src, pageUrl).href;
                } catch {
                    ogImage.content = img.src;
                }
                break;
            }
        }
    }

    // ── Twitter ──
    const twMap = {
        'twitter:title': pageTitle,
        'twitter:description': pageDescription,
        'twitter:url': pageUrl,
    };

    for (const [property, fallback] of Object.entries(twMap)) {
        const el = document.querySelector(`meta[name="${property}"], meta[property="${property}"]`);
        if (el && !el.content) {
            el.content = fallback;
        }
    }

    // ── Twitter Card type fallback ──
    const twCard = document.querySelector('meta[name="twitter:card"]');
    if (twCard && !twCard.content) {
        // If og:image exists (and has content), use summary_large_image
        const ogImg = document.querySelector('meta[property="og:image"]');
        twCard.content = (ogImg && ogImg.content) ? 'summary_large_image' : 'summary';
    }

    // ── Canonical URL ──
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical && !canonical.getAttribute('href')?.trim()) {
        canonical.setAttribute('href', pageUrl);
    }

    // ── Keep rel="up" if valid ──
    document.querySelectorAll('link[rel="up"]').forEach(link => {
        if (!link.getAttribute('href')) {
            link.remove();
        }
    });

    // ── JSON-LD structured data (page-specific or unified graph) ──
    const ldScript = document.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)');
    if (ldScript) {
        try {
            const ld = JSON.parse(ldScript.textContent);
            if (ld && Array.isArray(ld['@graph'])) {
                const isGraphType = (node, type) => {
                    const t = node && node['@type'];
                    return Array.isArray(t) ? t.includes(type) : t === type;
                };
                const pageNode = ld['@graph'].find(n => n && !isGraphType(n, 'WebSite') && !isGraphType(n, 'Organization') && !isGraphType(n, 'BreadcrumbList'))
                              || ld['@graph'].find(n => n && isGraphType(n, 'WebPage'));
                if (pageNode) {
                    if (!pageNode.headline && !pageNode.name) pageNode.headline = pageTitle;
                    if (!pageNode.description) pageNode.description = pageDescription;
                    if (!pageNode.url) pageNode.url = pageUrl;
                }
                ldScript.textContent = '\n' + JSON.stringify(ld, null, 2) + '\n';
            } else if (ld && typeof ld === 'object') {
                if (!ld.headline && !ld.name) ld.headline = pageTitle;
                if (!ld.description) ld.description = pageDescription;
                if (!ld.mainEntityOfPage && !ld.url) ld.mainEntityOfPage = pageUrl;
                ldScript.textContent = '\n' + JSON.stringify(ld, null, 2) + '\n';
            }
        } catch (e) {
            // Malformed JSON-LD — leave as-is
        }
    }
}

/**
 * Optional declarative Web Component host for {@link applyMetaFallbacks}.
 * @extends HTMLElement
 */
export class MetaFallbacks extends HTMLElement {
    connectedCallback() {
        applyMetaFallbacks();
    }
}

if (typeof customElements !== "undefined" && !customElements.get("meta-fallbacks")) {
    customElements.define("meta-fallbacks", MetaFallbacks);
}

registerWooshPlugin({
    id: "woosh-meta-fallbacks",
    category: "woosh",
    tagName: "meta-fallbacks",
    description: "Runtime OpenGraph, Twitter, canonical, and JSON-LD fallbacks.",
});

// Run automatically when DOM is ready for backward-compatible pages without explicit tag
if (typeof document !== "undefined") {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyMetaFallbacks, { once: true });
    } else {
        applyMetaFallbacks();
    }
}
