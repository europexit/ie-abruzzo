/**
 * @file syncMetadata.js
 * @description Metadata utilities for Woosh SmartPage.
 *
 * Provides three layers of metadata handling:
 *   1. syncMetadata()  — bulk-copies live <head> tags into a target Document
 *                         (used during HTML serialization / save).
 *   2. readPageMeta()  — reads live <head> into a plain values object
 *                         (used to populate the Meta overlay fields).
 *   3. applyPageMeta() — writes a values object back to the live <head>
 *                         (used when the user clicks "Apply" in the overlay).
 *   4. autofillMeta()  — fills empty social/date fields from title + desc.
 */

// ── Shared Helpers ─────────────────────────────────────────────────────────

/**
 * Derives the site base URL from a config object.
 * Prefers `config.baseUrl`, falls back to `https://<config.domain>`.
 * Returns an empty string if neither is set.
 *
 * @param {Object} config - Site configuration (from loadSiteConfig()).
 * @returns {string} The resolved base URL (no trailing slash), or "".
 */
export function resolveBaseUrl(config) {
  if (!config) return "";
  if (config.baseUrl) return config.baseUrl.replace(/\/$/, "");
  if (config.domain) return `https://${config.domain}`;
  return "";
}

/**
 * Reads href from a `<link rel="…">` in `document.head`.
 * @param {string} rel - The rel attribute value.
 * @returns {string} The href value, or "".
 */
function getLinkRelHref(rel) {
  const el = document.head.querySelector(`link[rel="${rel}"]`);
  return el ? el.getAttribute("href") || "" : "";
}

// ── syncMetadata (existing) ────────────────────────────────────────────────
/**
 * Synchronizes SEO and OpenGraph metadata from the live page context to the target document.
 * @param {Document} targetDoc - The Document object representing the page being saved/processed.
 */
export function syncMetadata(targetDoc) {
  // 1. Lang & Title
  if (document.documentElement && targetDoc.documentElement) {
    targetDoc.documentElement.lang = document.documentElement.lang;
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

  const handledSelectors = new Set([...knownNames.map(n => `meta[name="${n}"]`), ...knownProperties.map(p => `meta[property="${p}"]`)]);
  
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

  // 3. Links (canonical, prev, next, up)
  ["canonical", "prev", "next", "up"].forEach((rel) => {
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

  // 4. JSON-LD Structured Data (page-specific)
  const liveJsonLd = document.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );
  const targetScript = targetDoc.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );

  if (liveJsonLd) {
    if (targetScript) {
      targetScript.textContent = liveJsonLd.textContent;
    } else {
      const newNode = document.createElement("script");
      newNode.setAttribute("type", "application/ld+json");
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

// ── JSON-LD Helpers ────────────────────────────────────────────────────────

/**
 * Parses the live JSON-LD <script> tag into a structured object for the form.
 * Returns individual fields plus `_extra` for any properties not mapped to form fields.
 */
function parseJsonLd() {
  const empty = {
    type: "",
    headline: "",
    image: "",
    description: "",
    authorType: "",
    authorName: "",
    publisherType: "",
    publisherName: "",
    _extra: {},
  };

  const scriptEl = document.head.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)');
  if (!scriptEl) return empty;

  try {
    const data = JSON.parse(scriptEl.textContent);
    const result = { ...empty };

    result.type = data["@type"] || "";
    result.headline = data.headline || "";
    result.image = data.image || "";
    result.description = data.description || "";

    if (data.author && typeof data.author === "object") {
      result.authorType = data.author["@type"] || "";
      result.authorName = data.author.name || "";
    }
    if (data.publisher && typeof data.publisher === "object") {
      result.publisherType = data.publisher["@type"] || "";
      result.publisherName = data.publisher.name || "";
    }

    // Collect everything else into _extra
    const formKeys = new Set([
      "@context", "@type", "headline", "image", "description", "author", "publisher",
    ]);
    const extra = {};
    for (const [key, value] of Object.entries(data)) {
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
 * Reconstructs a JSON-LD data object from the structured form fields,
 * merging back any _extra properties that were not part of the form.
 *
 * @param {Object} jld - The structured jsonLd object from the form.
 * @returns {Object|null} The JSON-LD data object, or null if nothing meaningful.
 */
function buildJsonLdData(jld) {
  const hasContent = jld.type || jld.headline || jld.image || jld.description ||
    jld.authorName || jld.publisherName ||
    (jld._extra && Object.keys(jld._extra).length > 0);

  if (!hasContent) return null;

  const data = { "@context": "https://schema.org" };

  if (jld.type) data["@type"] = jld.type;
  if (jld.headline) data.headline = jld.headline;
  if (jld.image) data.image = jld.image;
  if (jld.description) data.description = jld.description;

  if (jld.authorName) {
    data.author = {
      "@type": jld.authorType || "Person",
      name: jld.authorName,
    };
  }

  if (jld.publisherName) {
    data.publisher = {
      "@type": jld.publisherType || "Organization",
      name: jld.publisherName,
    };
  }

  // Merge extra properties back in
  if (jld._extra && typeof jld._extra === "object") {
    for (const [key, value] of Object.entries(jld._extra)) {
      if (!(key in data)) {
        data[key] = value;
      }
    }
  }

  return data;
}

// ── readPageMeta ───────────────────────────────────────────────────────────
/**
 * Reads the live document's <head> and returns a plain values object
 * suitable for populating the Meta overlay form fields.
 *
 * @returns {Object} Keyed metadata values (all strings, except jsonLd which is an object).
 */
export function readPageMeta() {
  const get = (selector) => {
    const el = document.head.querySelector(selector);
    return el ? el.getAttribute("content") : "";
  };

  const knownSelectors = [
    'meta[name="description"]',
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[property="og:image"]',
    'meta[name="twitter:card"]',
    'meta[name="twitter:title"]',
    'meta[property="twitter:title"]',
    'meta[name="twitter:description"]',
    'meta[property="twitter:description"]',
    'meta[property="article:published_time"]',
    'meta[name="date"]',
    'meta[property="og:url"]',
    'meta[name="twitter:url"]'
  ];

  const customMeta = [];
  document.head.querySelectorAll('meta').forEach(meta => {
    const name = meta.getAttribute('name');
    const property = meta.getAttribute('property');
    const content = meta.getAttribute('content') || '';
    
    if (!name && !property) return;
    if (name === 'viewport' || meta.hasAttribute('charset')) return;
    
    const isKnown = knownSelectors.some(sel => meta.matches(sel));
    if (!isKnown) {
       customMeta.push({ name: name || '', property: property || '', content });
    }
  });

  return {
    title: document.title || "",
    canonical: getLinkRelHref("canonical"),
    lang: document.documentElement.lang || "",
    desc: get('meta[name="description"]'),
    ogTitle: get('meta[property="og:title"]'),
    ogDesc: get('meta[property="og:description"]'),
    ogImage: get('meta[property="og:image"]'),
    twCard:
      get('meta[name="twitter:card"]'),
    twTitle:
      get('meta[name="twitter:title"]') ||
      get('meta[property="twitter:title"]'),
    twDesc:
      get('meta[name="twitter:description"]') ||
      get('meta[property="twitter:description"]'),
    date:
      get('meta[property="article:published_time"]') ||
      get('meta[name="date"]'),
    jsonLd: parseJsonLd(),
    prev: getLinkRelHref("prev"),
    next: getLinkRelHref("next"),
    up: getLinkRelHref("up"),
    customMeta
  };
}

// ── applyPageMeta ──────────────────────────────────────────────────────────
/**
 * Writes a values object back to the live document's <head>.
 * Creates, updates, or removes <meta> and <link rel="…"> tags as needed.
 *
 * @param {Object} v - A values object with the same keys as readPageMeta() returns.
 */
export function applyPageMeta(v) {
  /** Helper: set or remove a <meta> tag in document.head */
  const updateMeta = (attr, value, content, isProperty = false) => {
    const selector = isProperty
      ? `meta[property="${value}"]`
      : `meta[${attr}="${value}"]`;
    let meta = document.head.querySelector(selector);
    if (content.trim()) {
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

  /** Helper: set or remove a <link rel="…"> tag in document.head */
  const updateLinkRel = (rel, href) => {
    let link = document.head.querySelector(`link[rel="${rel}"]`);
    if (href.trim()) {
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

  const finalOgTitle = v.ogTitle.trim() || v.title.trim();
  const finalOgDesc = v.ogDesc.trim() || v.desc.trim();

  if (v.title.trim()) document.title = v.title.trim();
  if (v.lang.trim()) document.documentElement.lang = v.lang.trim();

  updateMeta("name", "description", v.desc);
  updateMeta("property", "og:title", finalOgTitle, true);
  updateMeta("property", "og:description", finalOgDesc, true);
  updateMeta("property", "og:image", v.ogImage || "", true);
  updateMeta("name", "twitter:card", v.twCard || "");
  if (v.canonical && v.canonical.trim()) {
    updateMeta("property", "og:url", v.canonical.trim(), true);
    updateMeta("name", "twitter:url", v.canonical.trim());
  }
  updateMeta("name", "twitter:title", v.twTitle);
  updateMeta("name", "twitter:description", v.twDesc);
  updateMeta("property", "article:published_time", v.date, true);

  // JSON-LD — reconstruct from structured fields
  const oldJsonLd = document.head.querySelector(
    'script[type="application/ld+json"]:not(#woosh-global-jsonld)',
  );
  const jsonLdData = buildJsonLdData(v.jsonLd);

  if (jsonLdData) {
    const jsonStr = JSON.stringify(jsonLdData, null, 2);
    if (oldJsonLd) {
      oldJsonLd.textContent = "\n" + jsonStr + "\n";
    } else {
      const newScript = document.createElement("script");
      newScript.setAttribute("type", "application/ld+json");
      newScript.textContent = "\n" + jsonStr + "\n";
      document.head.appendChild(newScript);
    }
  } else if (oldJsonLd) {
    oldJsonLd.remove();
  }

  updateLinkRel("canonical", v.canonical || "");
  updateLinkRel("prev", v.prev);
  updateLinkRel("next", v.next);
  updateLinkRel("up", v.up);

  const knownSelectors = [
    'meta[name="description"]',
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[property="og:image"]',
    'meta[name="twitter:card"]',
    'meta[name="twitter:title"]',
    'meta[property="twitter:title"]',
    'meta[name="twitter:description"]',
    'meta[property="twitter:description"]',
    'meta[property="article:published_time"]',
    'meta[name="date"]',
    'meta[property="og:url"]',
    'meta[name="twitter:url"]'
  ];

  document.head.querySelectorAll('meta').forEach(meta => {
    const name = meta.getAttribute('name');
    const property = meta.getAttribute('property');
    if (!name && !property) return;
    if (name === 'viewport' || meta.hasAttribute('charset')) return;
    
    const isKnown = knownSelectors.some(sel => meta.matches(sel));
    if (!isKnown) {
      meta.remove();
    }
  });

  if (v.customMeta && Array.isArray(v.customMeta)) {
    v.customMeta.forEach(cm => {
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
 * Fills empty social / date fields from the title and description values.
 * Also attempts to patch empty JSON-LD fields.
 *
 * Mutates the supplied values object in-place AND returns it for convenience.
 *
 * @param {Object} v - A values object with the same keys as readPageMeta().
 * @param {string} baseUrl - Optional base URL to use for canonical generation.
 * @returns {Object} The mutated values object.
 */
export function autofillMeta(v, baseUrl = "") {
  const title = v.title.trim();
  const desc = v.desc.trim();
  const today = new Date().toISOString().split("T")[0];

  // Autofill Canonical URL if missing and baseUrl is provided
  if (!v.canonical?.trim() && baseUrl) {
    v.canonical = baseUrl + location.pathname;
  }

  // Social fields — fill from title / desc if available
  if (title) {
    if (!v.ogTitle.trim()) v.ogTitle = title;
    if (!v.twTitle.trim()) v.twTitle = title;
  }
  if (desc) {
    if (!v.ogDesc.trim()) v.ogDesc = desc;
    if (!v.twDesc.trim()) v.twDesc = desc;
  }

  if (!v.date.trim() && (title || desc)) v.date = today;

  // twitter:card defaults to summary_large_image if og:image exists
  if (!v.twCard.trim()) {
    v.twCard = v.ogImage?.trim() ? "summary_large_image" : "summary";
  }

  // JSON-LD structured autofill
  if (v.jsonLd && typeof v.jsonLd === "object") {
    const jld = v.jsonLd;
    if (!jld.type) jld.type = "Article";
    if (!jld.headline && title) jld.headline = title;
    if (!jld.description && desc) jld.description = desc;
    if (!jld.image && v.ogImage?.trim()) jld.image = v.ogImage.trim();
  }

  return v;
}
