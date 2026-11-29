/**
 * @file syncMetadata.js
 * @module woosh/cms/lib/syncMetadata
 * @description Metadata synchronization utilities for Woosh SmartPage CMS:
 *   1. syncMetadata()            — bulk-copies live <head> tags and unified JSON-LD graph into target Document.
 *   2. readPageMeta()            — reads live <head> (meta tags and Schema.org @graph) into a clean values object.
 *   3. applyPageMeta()           — writes core values back to live <head>, building OpenGraph, Twitter Cards, and Schema.org @graph.
 *   4. buildUnifiedSchemaGraph() — compiles global WebSite, Organization, and page entity into an interconnected @graph.
 *   5. autofillMeta()            — fills default dates, canonical, and card types from core title/description.
 * @license AGPL-3.0-only
 */

import { resolveBaseUrl } from "../../lib/utils.js";

// ── Shared Helpers ─────────────────────────────────────────────────────────

export { resolveBaseUrl };

const KNOWN_META_SELECTORS = [
  'meta[name="description"]',
  'meta[name="author"]',
  'meta[property="article:author"]',
  'meta[property="og:title"]',
  'meta[property="og:description"]',
  'meta[property="og:image"]',
  'meta[property="og:type"]',
  'meta[name="twitter:card"]',
  'meta[name="twitter:title"]',
  'meta[property="twitter:title"]',
  'meta[name="twitter:description"]',
  'meta[property="twitter:description"]',
  'meta[name="twitter:image"]',
  'meta[property="twitter:image"]',
  'meta[property="article:published_time"]',
  'meta[name="date"]',
  'meta[property="og:url"]',
  'meta[name="twitter:url"]',
];

/**
 * Reads href from a `<link rel="…">` in `document.head`.
 * @param {string} rel - The rel attribute value.
 * @returns {string} The href value, or "".
 */
function getLinkRelHref(rel, doc = document) {
  const el = doc.head.querySelector(`link[rel="${rel}"]`);
  return el ? el.getAttribute("href") || "" : "";
}

// ── syncMetadata ───────────────────────────────────────────────────────────
/**
 * Synchronizes SEO, OpenGraph, and unified JSON-LD metadata from the live page context to target document.
 * @param {Document} targetDoc - The Document object representing the page being saved/processed.
 */
export function syncMetadata(targetDoc) {
  // 1. Lang & Title
  if (document.documentElement && targetDoc.documentElement) {
    targetDoc.documentElement.lang = document.documentElement.lang || "it";
  }
  targetDoc.title = document.title;

  function updateMeta(attr, value, content, isProperty = false) {
    if (content === null || content === undefined) return;
    const selector = isProperty
      ? `meta[property="${value}"]`
      : `meta[${attr}="${value}"]`;
    let meta = targetDoc.head.querySelector(selector);

    if (!meta && content.trim()) {
      meta = targetDoc.createElement("meta");
      meta.setAttribute(isProperty ? "property" : attr, value);
      targetDoc.head.appendChild(meta);
    }
    if (meta) {
      meta.setAttribute("content", content.trim());
    }
  }

  // 2. SEO / Social / Custom Metas
  const knownNames = [
    "description",
    "keywords",
    "author",
    "twitter:card",
    "twitter:title",
    "twitter:description",
    "twitter:image",
    "twitter:url",
    "date",
  ];
  const knownProperties = [
    "og:title",
    "og:description",
    "og:image",
    "og:url",
    "og:type",
    "article:published_time",
    "article:author",
    "article:section",
  ];

  knownNames.forEach((n) => {
    const liveMeta = document.head.querySelector(`meta[name="${n}"]`);
    updateMeta("name", n, liveMeta ? liveMeta.getAttribute("content") : "");
  });

  knownProperties.forEach((p) => {
    const liveMeta = document.head.querySelector(`meta[property="${p}"]`);
    updateMeta("property", p, liveMeta ? liveMeta.getAttribute("content") : "", true);
  });

  const handledSelectors = new Set([
    ...knownNames.map((n) => `meta[name="${n}"]`),
    ...knownProperties.map((p) => `meta[property="${p}"]`),
  ]);

  document.head.querySelectorAll("meta").forEach((liveMeta) => {
    const name = liveMeta.getAttribute("name");
    const property = liveMeta.getAttribute("property");
    const content = liveMeta.getAttribute("content");

    if (name && name !== "viewport" && !liveMeta.hasAttribute("charset")) {
      const sel = `meta[name="${name}"]`;
      if (!handledSelectors.has(sel)) {
        updateMeta("name", name, content || "");
        handledSelectors.add(sel);
      }
    } else if (property) {
      const sel = `meta[property="${property}"]`;
      if (!handledSelectors.has(sel)) {
        updateMeta("property", property, content || "", true);
        handledSelectors.add(sel);
      }
    }
  });

  // Remove any custom meta tags in targetDoc that are NOT in live doc
  targetDoc.head.querySelectorAll("meta").forEach((targetMeta) => {
    const name = targetMeta.getAttribute("name");
    const property = targetMeta.getAttribute("property");
    if (name && name !== "viewport" && !targetMeta.hasAttribute("charset")) {
      const sel = `meta[name="${name}"]`;
      if (!handledSelectors.has(sel)) targetMeta.remove();
    } else if (property) {
      const sel = `meta[property="${property}"]`;
      if (!handledSelectors.has(sel)) targetMeta.remove();
    }
  });

  // 3. Links (canonical, up) - Page sequence is inferred by Sitemap position
  ["canonical", "up"].forEach((rel) => {
    const liveLink = document.head.querySelector(`link[rel="${rel}"]`);
    let tLink = targetDoc.head.querySelector(`link[rel="${rel}"]`);
    const href = liveLink ? liveLink.getAttribute("href") : "";

    if (!tLink && href) {
      tLink = targetDoc.createElement("link");
      tLink.setAttribute("rel", rel);
      targetDoc.head.appendChild(tLink);
    }
    if (tLink) {
      tLink.setAttribute("href", href);
      const title = liveLink ? liveLink.getAttribute("title") : "";
      if (title) tLink.setAttribute("title", title);
    }
  });

  // 4. JSON-LD Structured Data (prefer unified graph)
  const liveJsonLd = document.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );
  const targetScript = targetDoc.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );

  if (liveJsonLd) {
    if (targetScript) {
      targetScript.id = liveJsonLd.id || "woosh-jsonld-graph";
      targetScript.textContent = liveJsonLd.textContent;
    } else {
      const newNode = targetDoc.createElement("script");
      newNode.setAttribute("type", "application/ld+json");
      if (liveJsonLd.id) newNode.id = liveJsonLd.id;
      newNode.textContent = liveJsonLd.textContent;
      targetDoc.head.appendChild(newNode);
    }
  } else if (targetScript) {
    targetScript.remove();
  }

  // 5. Base tag (<base href="...">)
  const liveBase = document.head.querySelector("base");
  let tBase = targetDoc.head.querySelector("base");
  const baseHref = liveBase ? liveBase.getAttribute("href") : "";

  if (baseHref && baseHref.trim()) {
    if (!tBase) {
      tBase = targetDoc.createElement("base");
      targetDoc.head.insertBefore(tBase, targetDoc.head.firstChild);
    }
    tBase.setAttribute("href", baseHref.trim());
  } else if (tBase) {
    tBase.remove();
  }
}

// ── JSON-LD & Schema.org Graph Engine ──────────────────────────────────────

/**
 * Parses the live JSON-LD <script> tag into structured fields.
 * Supports both modern interconnected `@graph` schema and legacy flat schema.
 *
 * @param {Document} [doc=document]
 * @returns {Object} Structured metadata properties.
 */
export function parseJsonLd(doc = document) {
  const empty = {
    type: "WebPage",
    headline: "",
    image: "",
    description: "",
    authorType: "Person",
    authorName: "",
    publisherType: "Organization",
    publisherName: "",
    datePublished: "",
    inLanguage: "",
    _extra: {},
  };

  const scriptEl = doc.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );
  if (!scriptEl) return empty;

  try {
    const raw = JSON.parse(scriptEl.textContent.trim());
    const result = { ...empty };

    let pageNode = null;
    let websiteNode = null;
    let orgNode = null;

    if (raw && Array.isArray(raw["@graph"])) {
      // Find the page-specific node in the graph (any entity other than WebSite and Organization)
      pageNode = raw["@graph"].find(
        (node) => node && node["@type"] !== "WebSite" && node["@type"] !== "Organization",
      );
      // Fallback: If not found, look for WebPage or WebSite
      if (!pageNode) {
        pageNode = raw["@graph"].find((node) => node && node["@type"] === "WebPage") ||
                   raw["@graph"].find((node) => node && node["@type"] === "WebSite") ||
                   raw["@graph"][0];
      }
      websiteNode = raw["@graph"].find((node) => node && node["@type"] === "WebSite");
      orgNode = raw["@graph"].find((node) => node && node["@type"] === "Organization");
    } else if (raw && typeof raw === "object") {
      pageNode = raw;
    }

    if (!pageNode) return empty;

    result.type = pageNode["@type"] || "WebPage";
    result.headline = pageNode.headline || pageNode.name || "";
    result.image = typeof pageNode.image === "string" ? pageNode.image : (pageNode.image?.url || "");
    result.description = pageNode.description || "";
    result.datePublished = pageNode.datePublished || "";
    result.inLanguage = pageNode.inLanguage || "";

    if (pageNode.author) {
      if (typeof pageNode.author === "object") {
        result.authorType = pageNode.author["@type"] || "Person";
        result.authorName = pageNode.author.name || "";
      } else if (typeof pageNode.author === "string") {
        result.authorType = "Person";
        result.authorName = pageNode.author;
      }
    }

    if (pageNode.publisher) {
      if (typeof pageNode.publisher === "object") {
        result.publisherType = pageNode.publisher["@type"] || "Organization";
        result.publisherName = pageNode.publisher.name || "";
      } else if (typeof pageNode.publisher === "string") {
        result.publisherName = pageNode.publisher;
      }
    } else if (orgNode) {
      result.publisherType = orgNode["@type"] || "Organization";
      result.publisherName = orgNode.name || "";
    }

    // Collect extra unmapped properties from pageNode
    const formKeys = new Set([
      "@context",
      "@type",
      "@id",
      "isPartOf",
      "headline",
      "name",
      "image",
      "description",
      "author",
      "publisher",
      "datePublished",
      "inLanguage",
      "url",
      "mainEntityOfPage",
    ]);
    const extra = {};
    for (const [key, value] of Object.entries(pageNode)) {
      if (!formKeys.has(key)) {
        extra[key] = value;
      }
    }
    result._extra = extra;

    return result;
  } catch (e) {
    console.warn("Could not parse JSON-LD:", e);
    return empty;
  }
}

/**
 * Builds an interconnected Schema.org @graph connecting the global WebSite,
 * Publisher/Organization, and the specific Page entity.
 *
 * @param {Object} meta - Page metadata values.
 * @param {Object} [siteConfig=null] - Site configuration from siteConfigStore / sitemap.html.
 * @returns {Object} Valid Schema.org graph object.
 */
export function buildUnifiedSchemaGraph(meta, siteConfig = null) {
  const resolvedBase = resolveBaseUrl(siteConfig) || window.location.origin || "";
  const cleanBase = resolvedBase.replace(/\/$/, "");

  const siteTitle = siteConfig?.name?.title || document.title || "Woosh SmartPage CMS";
  const siteDesc = siteConfig?.name?.description || "";

  // Publisher details
  const publisherName = siteConfig?.jsonLd?.publisher?.name ||
                        (meta.authorType === "Organization" && meta.authorName ? meta.authorName : siteTitle);
  const publisherType = siteConfig?.jsonLd?.publisher?.["@type"] || "Organization";
  const publisherLogo = siteConfig?.jsonLd?.publisher?.logo || null;

  // Canonical page URL
  const pathname = window.location.pathname.startsWith("/")
    ? window.location.pathname
    : "/" + window.location.pathname;
  const canonicalUrl = meta.canonical?.trim() ||
    (cleanBase ? `${cleanBase}${pathname}` : window.location.href);

  // Determine Page Type
  const pageType = meta.type || meta.jsonLd?.type || "WebPage";
  const pageSlug = pageType.toLowerCase();

  const websiteId = cleanBase ? `${cleanBase}/#website` : "#website";
  const organizationId = cleanBase ? `${cleanBase}/#organization` : "#organization";
  const pageId = `${canonicalUrl}#${pageSlug}`;

  // 1. WebSite node
  const websiteNode = {
    "@type": "WebSite",
    "@id": websiteId,
    "url": cleanBase ? `${cleanBase}/` : "/",
    "name": siteTitle,
    ...(siteDesc ? { "description": siteDesc } : {}),
    "publisher": { "@id": organizationId },
    ...(meta.lang ? { "inLanguage": meta.lang } : {}),
  };

  // 2. Organization / Publisher node
  const orgNode = {
    "@type": publisherType,
    "@id": organizationId,
    "name": publisherName,
    "url": cleanBase ? `${cleanBase}/` : "/",
  };

  if (publisherLogo) {
    const logoUrl = typeof publisherLogo === "string" ? publisherLogo : publisherLogo.url;
    if (logoUrl) {
      const fullLogoUrl = logoUrl.startsWith("http") || !cleanBase
        ? logoUrl
        : `${cleanBase}${logoUrl.startsWith("/") ? "" : "/"}${logoUrl}`;
      orgNode.logo = {
        "@type": "ImageObject",
        "url": fullLogoUrl,
      };
    }
  }

  // 3. Page node
  const headline = meta.title || meta.jsonLd?.headline || "";
  const desc = meta.desc || meta.jsonLd?.description || "";
  const image = meta.image || meta.ogImage || meta.jsonLd?.image || "";
  const datePublished = meta.date || meta.jsonLd?.datePublished || "";

  const pageNode = {
    "@type": pageType,
    "@id": pageId,
    "url": canonicalUrl,
    "isPartOf": { "@id": websiteId },
    ...(headline ? { "headline": headline, "name": headline } : {}),
    ...(desc ? { "description": desc } : {}),
    ...(meta.lang ? { "inLanguage": meta.lang } : {}),
    ...(datePublished ? { "datePublished": datePublished } : {}),
    "publisher": { "@id": organizationId },
  };

  if (image) {
    const fullImageUrl = image.startsWith("http") || !cleanBase
      ? image
      : `${cleanBase}${image.startsWith("/") ? "" : "/"}${image}`;
    pageNode.image = fullImageUrl;
  }

  if (meta.authorName) {
    pageNode.author = {
      "@type": meta.authorType || "Person",
      "name": meta.authorName,
    };
  }

  // Merge extra unmapped properties if preserved
  if (meta.jsonLd?._extra && typeof meta.jsonLd._extra === "object") {
    for (const [k, v] of Object.entries(meta.jsonLd._extra)) {
      if (!(k in pageNode)) {
        pageNode[k] = v;
      }
    }
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
      websiteNode,
      orgNode,
      pageNode,
    ],
  };
}

// ── readPageMeta ───────────────────────────────────────────────────────────
/**
 * Reads the live document's <head> and returns a clean values object
 * for the simplified Meta overlay form fields.
 *
 * @returns {Object} Keyed metadata values.
 */
export function readPageMeta() {
  const get = (selector) => {
    const el = document.head.querySelector(selector);
    return el ? el.getAttribute("content") : "";
  };

  const jsonLd = parseJsonLd(document);
  const title = document.title || "";
  const desc = get('meta[name="description"]');
  const ogTitle = get('meta[property="og:title"]');
  const ogDesc = get('meta[property="og:description"]');
  const ogImage = get('meta[property="og:image"]');
  const ogType = get('meta[property="og:type"]');
  const twCard = get('meta[name="twitter:card"]');
  const twTitle = get('meta[name="twitter:title"]') || get('meta[property="twitter:title"]');
  const twDesc = get('meta[name="twitter:description"]') || get('meta[property="twitter:description"]');
  const twImage = get('meta[name="twitter:image"]') || get('meta[property="twitter:image"]');
  const date = get('meta[property="article:published_time"]') ||
               get('meta[name="date"]') ||
               jsonLd.datePublished || "";
  const authorName = get('meta[name="author"]') ||
                     get('meta[property="article:author"]') ||
                     jsonLd.authorName || "";

  // Primary image derives from ogImage, twImage, or jsonLd image
  const image = ogImage || twImage || jsonLd.image || "";

  // Content type
  let type = jsonLd.type || (ogType === "article" ? "Article" : "WebPage");

  const customMeta = [];
  document.head.querySelectorAll("meta").forEach((meta) => {
    const name = meta.getAttribute("name");
    const property = meta.getAttribute("property");
    const content = meta.getAttribute("content") || "";

    if (!name && !property) return;
    if (name === "viewport" || meta.hasAttribute("charset")) return;

    const isKnown = KNOWN_META_SELECTORS.some((sel) => meta.matches(sel));
    if (!isKnown) {
      customMeta.push({ name: name || "", property: property || "", content });
    }
  });

  return {
    // ── Core fields (asked once) ──
    title,
    desc,
    image,
    type,
    authorName,
    authorType: jsonLd.authorType || "Person",
    date,
    lang: document.documentElement.lang || "it",
    canonical: getLinkRelHref("canonical"),

    // ── Overrides / Advanced fields ──
    ogTitle,
    ogDesc,
    ogImage,
    twCard,
    twTitle,
    twDesc,
    up: getLinkRelHref("up"),
    customMeta,
    jsonLd,
  };
}

// ── applyPageMeta ──────────────────────────────────────────────────────────
/**
 * Writes values back to the live document's <head>.
 * Updates title, meta description, OpenGraph, Twitter Cards, navigation links,
 * and compiles the unified Schema.org @graph.
 *
 * @param {Object} v - The values object collected from the form.
 * @param {Object} [siteConfig=null] - Site configuration from siteConfigStore / sitemap.html.
 */
export function applyPageMeta(v, siteConfig = null) {
  const updateMeta = (attr, value, content, isProperty = false) => {
    const selector = isProperty
      ? `meta[property="${value}"]`
      : `meta[${attr}="${value}"]`;
    let meta = document.head.querySelector(selector);
    if (content && content.trim()) {
      if (!meta) {
        meta = document.createElement("meta");
        meta.setAttribute(isProperty ? "property" : attr, value);
        document.head.appendChild(meta);
      }
      meta.setAttribute("content", content.trim());
    } else if (meta) {
      meta.remove();
    }
  };

  const updateLinkRel = (rel, href) => {
    let link = document.head.querySelector(`link[rel="${rel}"]`);
    if (href && href.trim()) {
      if (!link) {
        link = document.createElement("link");
        link.setAttribute("rel", rel);
        document.head.appendChild(link);
      }
      link.setAttribute("href", href.trim());
    } else if (link) {
      link.remove();
    }
  };

  const coreTitle = v.title?.trim() || "";
  const coreDesc = v.desc?.trim() || "";
  const coreImage = v.image?.trim() || "";
  const finalOgTitle = v.ogTitle?.trim() || coreTitle;
  const finalOgDesc = v.ogDesc?.trim() || coreDesc;
  const finalOgImage = v.ogImage?.trim() || coreImage;
  const finalTwTitle = v.twTitle?.trim() || coreTitle;
  const finalTwDesc = v.twDesc?.trim() || coreDesc;
  const finalTwCard = v.twCard?.trim() || (finalOgImage ? "summary_large_image" : "summary");
  const isArticle = ["Article", "BlogPosting", "NewsArticle"].includes(v.type);

  if (coreTitle) document.title = coreTitle;
  if (v.lang?.trim()) document.documentElement.lang = v.lang.trim();

  // Basic SEO
  updateMeta("name", "description", coreDesc);
  updateMeta("name", "author", v.authorName?.trim() || "");

  // Open Graph
  updateMeta("property", "og:title", finalOgTitle, true);
  updateMeta("property", "og:description", finalOgDesc, true);
  updateMeta("property", "og:image", finalOgImage, true);
  updateMeta("property", "og:type", isArticle ? "article" : "website", true);
  updateMeta("property", "og:url", v.canonical?.trim() || "", true);

  // Twitter Cards
  updateMeta("name", "twitter:card", finalTwCard);
  updateMeta("name", "twitter:title", finalTwTitle);
  updateMeta("name", "twitter:description", finalTwDesc);
  updateMeta("name", "twitter:image", finalOgImage);
  updateMeta("name", "twitter:url", v.canonical?.trim() || "");

  // Publication date
  if (v.date?.trim()) {
    updateMeta("property", "article:published_time", v.date.trim(), true);
    updateMeta("name", "date", v.date.trim());
  } else {
    updateMeta("property", "article:published_time", "", true);
    updateMeta("name", "date", "");
  }

  // Navigation Links (canonical, up) - Page order is inferred by Sitemap position
  updateLinkRel("canonical", v.canonical || "");
  updateLinkRel("up", v.up || "");

  // Build & inject Unified Schema.org @graph
  const graphData = buildUnifiedSchemaGraph(v, siteConfig);
  let jsonScript = document.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );
  if (!jsonScript) {
    jsonScript = document.createElement("script");
    jsonScript.setAttribute("type", "application/ld+json");
    jsonScript.id = "woosh-jsonld-graph";
    document.head.appendChild(jsonScript);
  } else {
    jsonScript.id = "woosh-jsonld-graph";
  }
  jsonScript.textContent = "\n" + JSON.stringify(graphData, null, 2) + "\n";

  // Clean custom metas and re-add specified ones
  document.head.querySelectorAll("meta").forEach((meta) => {
    const name = meta.getAttribute("name");
    const property = meta.getAttribute("property");
    if (!name && !property) return;
    if (name === "viewport" || meta.hasAttribute("charset")) return;

    const isKnown = KNOWN_META_SELECTORS.some((sel) => meta.matches(sel));
    if (!isKnown) {
      meta.remove();
    }
  });

  if (v.customMeta && Array.isArray(v.customMeta)) {
    v.customMeta.forEach((cm) => {
      if (!cm.name && !cm.property) return;
      const meta = document.createElement("meta");
      if (cm.name) meta.setAttribute("name", cm.name);
      if (cm.property) meta.setAttribute("property", cm.property);
      meta.setAttribute("content", cm.content || "");
      document.head.appendChild(meta);
    });
  }
}

// ── autofillMeta ───────────────────────────────────────────────────────────
/**
 * Fills empty social / date fields from core title and description.
 * Mutates values object in-place and returns it.
 *
 * @param {Object} v - A values object from readPageMeta().
 * @param {string} baseUrl - Base URL for canonical URL generation.
 * @returns {Object} The mutated values object.
 */
export function autofillMeta(v, baseUrl = "") {
  const title = v.title?.trim() || "";
  const desc = v.desc?.trim() || "";
  const today = new Date().toISOString().split("T")[0];

  if (!v.canonical?.trim() && baseUrl) {
    const pathname = location.pathname.startsWith("/") ? location.pathname : "/" + location.pathname;
    v.canonical = baseUrl.replace(/\/$/, "") + pathname;
  }

  if (!v.date?.trim() && (title || desc)) {
    v.date = today;
  }

  if (!v.type?.trim()) {
    v.type = "WebPage";
  }

  if (!v.twCard?.trim()) {
    v.twCard = (v.image?.trim() || v.ogImage?.trim()) ? "summary_large_image" : "summary";
  }

  return v;
}
