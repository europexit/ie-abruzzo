/**
 * @file MetaFallbacks.js
 * @module woosh/plugins/woosh/meta-fallbacks/MetaFallbacks
 * @description WOOSH Hybrid Web Component (`<meta-fallbacks>`).
 * Populates empty Open Graph, Twitter, canonical, and JSON-LD meta tags
 * with sensible fallback values derived from the rendered page when mounted
 * or invoked via `applyMetaFallbacks()`, and registers with the Base Engine.
 *
 * @customElement meta-fallbacks
 * @license AGPL-3.0-only
 */

import { registerWooshPlugin } from "../../../engine/WooshBaseEngine.js";

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Pure helper applying fallback fields onto a parsed JSON-LD object or `@graph`.
 * @param {object} ld
 * @param {{ pageTitle: string, pageDescription: string, pageUrl: string }} ctx
 * @returns {object}
 */
export function fillJsonLdFallbackFields(ld, { pageTitle, pageDescription, pageUrl }) {
  if (!ld || typeof ld !== "object") return ld;
  if (Array.isArray(ld["@graph"])) {
    const isGraphType = (node, type) => {
      const t = node && node["@type"];
      return Array.isArray(t) ? t.includes(type) : t === type;
    };
    const pageNode =
      ld["@graph"].find(
        (n) =>
          n &&
          !isGraphType(n, "WebSite") &&
          !isGraphType(n, "Organization") &&
          !isGraphType(n, "BreadcrumbList")
      ) || ld["@graph"].find((n) => n && isGraphType(n, "WebPage"));
    if (pageNode) {
      if (!pageNode.headline && !pageNode.name) pageNode.headline = pageTitle;
      if (!pageNode.description) pageNode.description = pageDescription;
      if (!pageNode.url) pageNode.url = pageUrl;
    }
    return ld;
  }
  if (!ld.headline && !ld.name) ld.headline = pageTitle;
  if (!ld.description) ld.description = pageDescription;
  if (!ld.mainEntityOfPage && !ld.url) ld.mainEntityOfPage = pageUrl;
  return ld;
}

/**
 * Applies runtime metadata fallbacks to empty head meta/link/JSON-LD tags.
 */
export function applyMetaFallbacks() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const pageTitle = document.title || "Web page";
  const pageUrl = window.location.href;
  const descriptionMeta = document.querySelector('meta[name="description"]');
  const pageDescription = descriptionMeta?.content || pageTitle;

  const ogMap = {
    "og:title": pageTitle,
    "og:description": pageDescription,
    "og:url": pageUrl,
  };

  for (const [property, fallback] of Object.entries(ogMap)) {
    const el = document.querySelector(`meta[property="${property}"]`);
    if (el && !el.content) {
      el.content = fallback;
    }
  }

  const ogImage = document.querySelector('meta[property="og:image"]');
  if (ogImage && !ogImage.content) {
    const mainEl = document.querySelector("main") || document.querySelector("article") || document.body;
    const candidates = mainEl ? mainEl.querySelectorAll("img[src]") : [];
    for (const img of candidates) {
      if (img.naturalWidth >= 300 || img.width >= 300 || (!img.naturalWidth && !img.closest("nav, header, footer"))) {
        try {
          ogImage.content = new URL(img.src, pageUrl).href;
        } catch {
          ogImage.content = img.src;
        }
        break;
      }
    }
  }

  const twMap = {
    "twitter:title": pageTitle,
    "twitter:description": pageDescription,
    "twitter:url": pageUrl,
  };

  for (const [property, fallback] of Object.entries(twMap)) {
    const el = document.querySelector(`meta[name="${property}"], meta[property="${property}"]`);
    if (el && !el.content) {
      el.content = fallback;
    }
  }

  const twCard = document.querySelector('meta[name="twitter:card"]');
  if (twCard && !twCard.content) {
    const ogImg = document.querySelector('meta[property="og:image"]');
    twCard.content = ogImg && ogImg.content ? "summary_large_image" : "summary";
  }

  const canonical = document.querySelector('link[rel="canonical"]');
  if (canonical && !canonical.getAttribute("href")?.trim()) {
    canonical.setAttribute("href", pageUrl);
  }

  document.querySelectorAll('link[rel="up"]').forEach((link) => {
    if (!link.getAttribute("href")) {
      link.remove();
    }
  });

  const ldScript = document.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)');
  if (ldScript) {
    try {
      const ld = JSON.parse(ldScript.textContent);
      fillJsonLdFallbackFields(ld, { pageTitle, pageDescription, pageUrl });
      ldScript.textContent = "\n" + JSON.stringify(ld, null, 2) + "\n";
    } catch {}
  }
}

/**
 * Optional declarative Web Component host for {@link applyMetaFallbacks}.
 * @extends HTMLElement
 */
export class MetaFallbacks extends BaseHTMLElement {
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
