/**
 * MetaFallbacks – WCAG 1.3.1 / 2.4.4
 *
 * Populates empty Open Graph, Twitter, canonical, and JSON-LD meta tags
 * with sensible fallback values derived from the page itself.
 *
 * Run once after DOMContentLoaded (imported for side effects).
 *
 * @license AGPL-3.0-only
 */

function applyMetaFallbacks() {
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
        const el = document.querySelector(`meta[property="${property}"]`);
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
    if (canonical && !canonical.href) {
        canonical.href = pageUrl;
    }

    // ── Empty rel links: remove if href is blank ──
    document.querySelectorAll('link[rel="prev"], link[rel="next"], link[rel="up"]').forEach(link => {
        if (!link.getAttribute('href')) {
            link.remove();
        }
    });

    // ── JSON-LD structured data (page-specific) ──
    const ldScript = document.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)');
    if (ldScript) {
        try {
            const ld = JSON.parse(ldScript.textContent);
            if (!ld.headline) ld.headline = pageTitle;
            if (!ld.description) ld.description = pageDescription;
            if (!ld.mainEntityOfPage) ld.mainEntityOfPage = pageUrl;
            ldScript.textContent = JSON.stringify(ld, null, 4);
        } catch (e) {
            // Malformed JSON-LD — leave as-is
        }
    }
}

// Run when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyMetaFallbacks, { once: true });
} else {
    applyMetaFallbacks();
}
