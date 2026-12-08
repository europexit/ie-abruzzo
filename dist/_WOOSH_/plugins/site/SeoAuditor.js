/**
 * @file SeoAuditor.js
 * @module woosh/plugins/site/SeoAuditor
 * @description Pure, zero-dependency Vanilla Web Component (`<seo-auditor>`) and standalone
 * SEO analysis utilities (`runSeoAudit`, `formatSeoReportMarkdown`, `escapeHtml`).
 *
 * Designed as a generic, framework-agnostic Web Component that works on any plain HTML page
 * with zero coupling to the Woosh Base Engine or CMS. Visibility is controlled declaratively
 * via `enabled`, `active`, or `?seo=true` (and programmatically via `.active`, `.openPanel()`,
 * `.closePanel()`, and `.refreshAudit()`), allowing external adapters such as
 * `/_WOOSH_/plugins/woosh/SeoAuditorAdapter.js` to integrate Woosh DOM events without
 * modifying this component.
 *
 * @customElement seo-auditor
 * @fires CustomEvent#seo-audit - Dispatched on the element whenever an audit executes (`detail: audit`).
 * @fires CustomEvent#seo-panel-open - Dispatched when the audit modal opens.
 * @fires CustomEvent#seo-panel-close - Dispatched when the audit modal closes.
 *
 * @example
 * <!-- Standalone vanilla usage (no Woosh runtime required) -->
 * <script type="module" src="/_WOOSH_/plugins/site/SeoAuditor.js"></script>
 * <seo-auditor enabled floating></seo-auditor>
 *
 * @license AGPL-3.0-only
 */

/**
 * Escapes HTML special characters for safe template interpolation.
 *
 * @param {string} str - Raw string value.
 * @returns {string} HTML-escaped string.
 */
export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Executes a full on-page SEO inspection across `<head>`, headings, social tags,
 * Schema.org JSON-LD, images, technical directives, and anchor phrasing.
 *
 * @param {Document} [doc=document] - Target HTML document to inspect.
 * @returns {{
 *   score: number,
 *   passedCount: number,
 *   warnCount: number,
 *   errorCount: number,
 *   checks: Array<{ cat: string, name: string, status: "pass"|"warn"|"error"|"info", detail: string, impact: number }>,
 *   suggestions: Array<{ severity: "error"|"warn"|"info", text: string }>,
 *   url: string,
 *   timestamp: string
 * }} Complete audit summary, score (0–100), checks, and prioritized suggestions.
 */
export function runSeoAudit(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) {
    throw new Error("runSeoAudit requires a DOM Document.");
  }

  const checks = [];
  const suggestions = [];

  // ── 1. Page Title ──────────────────────────────────────────────────────────
  const titleEl = doc.querySelector("title");
  const titleText = (titleEl ? titleEl.textContent : doc.title || "").trim();
  const titleLen = titleText.length;

  if (!titleText) {
    checks.push({
      cat: "Meta",
      name: "Page Title",
      status: "error",
      detail: "Missing <title> tag or title is empty.",
      impact: 15,
    });
    suggestions.push({
      severity: "error",
      text: "Add a concise, descriptive <title> tag between 30 and 60 characters with primary keywords.",
    });
  } else if (titleLen < 30) {
    checks.push({
      cat: "Meta",
      name: "Page Title",
      status: "warn",
      detail: `Title is too short (${titleLen} chars): "${titleText}"`,
      impact: 5,
    });
    suggestions.push({
      severity: "warn",
      text: `Expand the page title (currently ${titleLen} chars). Search engines display up to 60 characters.`,
    });
  } else if (titleLen > 65) {
    checks.push({
      cat: "Meta",
      name: "Page Title",
      status: "warn",
      detail: `Title is too long (${titleLen} chars, may truncate): "${titleText}"`,
      impact: 5,
    });
    suggestions.push({
      severity: "warn",
      text: `Shorten the page title (currently ${titleLen} chars) to 60 chars or less to prevent truncation in search result snippets.`,
    });
  } else {
    checks.push({
      cat: "Meta",
      name: "Page Title",
      status: "pass",
      detail: `Optimal length (${titleLen} chars): "${titleText}"`,
      impact: 0,
    });
  }

  // ── 2. Meta Description ────────────────────────────────────────────────────
  const descMeta = doc.querySelector('meta[name="description"]');
  const descText = (descMeta ? descMeta.getAttribute("content") || "" : "").trim();
  const descLen = descText.length;

  if (!descText) {
    checks.push({
      cat: "Meta",
      name: "Meta Description",
      status: "error",
      detail: 'Missing <meta name="description"> tag.',
      impact: 15,
    });
    suggestions.push({
      severity: "error",
      text: 'Add a compelling <meta name="description"> (120–160 chars) summarizing the page value proposition.',
    });
  } else if (descLen < 100) {
    checks.push({
      cat: "Meta",
      name: "Meta Description",
      status: "warn",
      detail: `Meta description is short (${descLen} chars): "${descText}"`,
      impact: 5,
    });
    suggestions.push({
      severity: "warn",
      text: `Expand the meta description (currently ${descLen} chars). 120–160 characters provides ideal snippet context.`,
    });
  } else if (descLen > 165) {
    checks.push({
      cat: "Meta",
      name: "Meta Description",
      status: "warn",
      detail: `Meta description is long (${descLen} chars, may truncate in SERPs).`,
      impact: 3,
    });
    suggestions.push({
      severity: "warn",
      text: `Trim the meta description (currently ${descLen} chars) to under 160 characters so it fits within Google search snippets.`,
    });
  } else {
    checks.push({
      cat: "Meta",
      name: "Meta Description",
      status: "pass",
      detail: `Optimal length (${descLen} chars).`,
      impact: 0,
    });
  }

  // ── 3. Canonical Link ──────────────────────────────────────────────────────
  const canonicalLink = doc.querySelector('link[rel="canonical"]');
  const canonicalHref = canonicalLink ? canonicalLink.getAttribute("href") : null;

  if (!canonicalHref) {
    checks.push({
      cat: "Meta",
      name: "Canonical Link",
      status: "warn",
      detail: 'Missing <link rel="canonical"> link tag.',
      impact: 8,
    });
    suggestions.push({
      severity: "warn",
      text: 'Specify a canonical URL (<link rel="canonical" href="...">) to prevent duplicate content issues.',
    });
  } else {
    const isAbsolute = /^https?:\/\//i.test(canonicalHref);
    checks.push({
      cat: "Meta",
      name: "Canonical Link",
      status: isAbsolute ? "pass" : "warn",
      detail: isAbsolute
        ? `Valid canonical URL: ${canonicalHref}`
        : `Canonical URL is relative (${canonicalHref}); absolute URLs are recommended.`,
      impact: isAbsolute ? 0 : 3,
    });
    if (!isAbsolute) {
      suggestions.push({
        severity: "warn",
        text: "Convert your canonical link to an absolute URL with domain and protocol.",
      });
    }
  }

  // ── 4. Headings Structure (H1 - H6) ─────────────────────────────────────────
  const h1List = doc.querySelectorAll("h1");
  const h2Count = doc.querySelectorAll("h2").length;
  const h3Count = doc.querySelectorAll("h3").length;
  const h4Count = doc.querySelectorAll("h4").length;

  if (h1List.length === 0) {
    checks.push({
      cat: "Structure",
      name: "Main Heading (H1)",
      status: "error",
      detail: "No <h1> element found on the page.",
      impact: 12,
    });
    suggestions.push({
      severity: "error",
      text: "Add a single primary <h1> element containing the target topic or page keyword.",
    });
  } else if (h1List.length > 1) {
    checks.push({
      cat: "Structure",
      name: "Main Heading (H1)",
      status: "warn",
      detail: `Found ${h1List.length} <h1> tags. A single <h1> per page is standard practice.`,
      impact: 5,
    });
    suggestions.push({
      severity: "warn",
      text: "Consider having only one <h1> per page and using <h2> for secondary section titles.",
    });
  } else {
    const h1Text = h1List[0].textContent.trim();
    checks.push({
      cat: "Structure",
      name: "Main Heading (H1)",
      status: "pass",
      detail: `Single <h1> present: "${h1Text.substring(0, 50)}${h1Text.length > 50 ? "..." : ""}"`,
      impact: 0,
    });
  }

  checks.push({
    cat: "Structure",
    name: "Subheadings Hierarchy",
    status: h2Count > 0 ? "pass" : "info",
    detail: `Heading distribution: H1: ${h1List.length}, H2: ${h2Count}, H3: ${h3Count}, H4: ${h4Count}`,
    impact: 0,
  });

  // ── 5. OpenGraph Tags ──────────────────────────────────────────────────────
  const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content");
  const ogDesc = doc.querySelector('meta[property="og:description"]')?.getAttribute("content");
  const ogImage = doc.querySelector('meta[property="og:image"]')?.getAttribute("content");
  const ogType = doc.querySelector('meta[property="og:type"]')?.getAttribute("content");

  const missingOg = [];
  if (!ogTitle) missingOg.push("og:title");
  if (!ogDesc) missingOg.push("og:description");
  if (!ogImage) missingOg.push("og:image");
  if (!ogType) missingOg.push("og:type");

  if (missingOg.length === 0) {
    checks.push({
      cat: "Social",
      name: "OpenGraph Metadata",
      status: "pass",
      detail: "All primary OpenGraph tags present (title, description, image, type).",
      impact: 0,
    });
  } else if (missingOg.length >= 3) {
    checks.push({
      cat: "Social",
      name: "OpenGraph Metadata",
      status: "warn",
      detail: `Missing OpenGraph tags: ${missingOg.join(", ")}`,
      impact: 8,
    });
    suggestions.push({
      severity: "warn",
      text: `Add missing OpenGraph tags (${missingOg.join(", ")}) for rich preview cards when shared on Facebook, LinkedIn, Slack, etc.`,
    });
  } else {
    checks.push({
      cat: "Social",
      name: "OpenGraph Metadata",
      status: "warn",
      detail: `Partially configured. Missing: ${missingOg.join(", ")}`,
      impact: 4,
    });
  }

  // ── 6. Twitter Card Tags ───────────────────────────────────────────────────
  const twCard = doc.querySelector('meta[name="twitter:card"]')?.getAttribute("content");
  const twTitle = doc.querySelector('meta[name="twitter:title"]')?.getAttribute("content");

  if (twCard) {
    checks.push({
      cat: "Social",
      name: "Twitter Card",
      status: "pass",
      detail: `Twitter card defined (${twCard}) with ${twTitle ? "custom title" : "standard title"}.`,
      impact: 0,
    });
  } else {
    checks.push({
      cat: "Social",
      name: "Twitter Card",
      status: "info",
      detail: "No twitter:card tag found (platforms will fall back to OpenGraph).",
      impact: 2,
    });
    suggestions.push({
      severity: "info",
      text: 'Add <meta name="twitter:card" content="summary_large_image"> for optimal display on X/Twitter.',
    });
  }

  // ── 7. Structured Data (Schema.org JSON-LD) ────────────────────────────────
  const jsonLdScripts = doc.querySelectorAll('script[type="application/ld+json"]');
  const hasRelUp = Boolean(doc.querySelector('link[rel~="up"][href]'));
  let breadcrumbItemCount = 0;

  if (jsonLdScripts.length === 0) {
    checks.push({
      cat: "Schema",
      name: "Structured Data (JSON-LD)",
      status: "warn",
      detail: "No Schema.org JSON-LD script tags found.",
      impact: 10,
    });
    suggestions.push({
      severity: "warn",
      text: "Add Schema.org JSON-LD structured data (e.g., WebSite, WebPage, Article, Organization) for Google Rich Snippets.",
    });
  } else {
    let validCount = 0;
    const detectedTypes = [];

    const inspectBreadcrumbNode = (node) => {
      if (!node || typeof node !== "object") return;
      const t = node["@type"];
      const isBc = Array.isArray(t) ? t.includes("BreadcrumbList") : t === "BreadcrumbList";
      if (isBc && Array.isArray(node.itemListElement)) {
        breadcrumbItemCount = Math.max(breadcrumbItemCount, node.itemListElement.length);
      } else if (node.breadcrumb && typeof node.breadcrumb === "object" && Array.isArray(node.breadcrumb.itemListElement)) {
        breadcrumbItemCount = Math.max(breadcrumbItemCount, node.breadcrumb.itemListElement.length);
      }
    };

    jsonLdScripts.forEach((script) => {
      try {
        const parsed = JSON.parse(script.textContent || "{}");
        validCount++;
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        entries.forEach((entry) => {
          if (!entry || typeof entry !== "object") return;
          if (entry["@type"]) detectedTypes.push(entry["@type"]);
          inspectBreadcrumbNode(entry);
          if (Array.isArray(entry["@graph"])) {
            entry["@graph"].forEach((item) => {
              if (!item || typeof item !== "object") return;
              if (item["@type"]) detectedTypes.push(item["@type"]);
              inspectBreadcrumbNode(item);
            });
          }
        });
      } catch (_) {}
    });

    if (validCount > 0) {
      checks.push({
        cat: "Schema",
        name: "Structured Data (JSON-LD)",
        status: "pass",
        detail: `Valid JSON-LD detected (${validCount} block(s)). Types: ${detectedTypes.join(", ") || "Custom"}`,
        impact: 0,
      });
    } else {
      checks.push({
        cat: "Schema",
        name: "Structured Data (JSON-LD)",
        status: "error",
        detail: "JSON-LD script tag contains invalid or unparseable JSON syntax.",
        impact: 8,
      });
      suggestions.push({
        severity: "error",
        text: 'Fix syntax error inside <script type="application/ld+json">.',
      });
    }
  }

  if (breadcrumbItemCount > 0) {
    checks.push({
      cat: "Schema",
      name: "BreadcrumbList (JSON-LD)",
      status: "pass",
      detail: `BreadcrumbList JSON-LD present with ${breadcrumbItemCount} item(s).`,
      impact: 0,
    });
  } else if (hasRelUp) {
    checks.push({
      cat: "Schema",
      name: "BreadcrumbList (JSON-LD)",
      status: "warn",
      detail: 'Page declares <link rel="up"> without a Schema.org BreadcrumbList in JSON-LD.',
      impact: 4,
    });
    suggestions.push({
      severity: "warn",
      text: 'Add a Schema.org BreadcrumbList node to JSON-LD (or auto-populate from rel="up" in the CMS) for <jsonld-breadcrumblist> and search rich results.',
    });
  } else {
    checks.push({
      cat: "Schema",
      name: "BreadcrumbList (JSON-LD)",
      status: "info",
      detail: "No BreadcrumbList JSON-LD found (optional for top-level standalone pages).",
      impact: 0,
    });
  }

  // ── 8. Images and Alt Attributes ───────────────────────────────────────────
  const images = Array.from(doc.querySelectorAll("img"));
  const missingAlt = images.filter((img) => !img.hasAttribute("alt"));
  const emptyAlt = images.filter((img) => img.getAttribute("alt") === "");

  if (images.length === 0) {
    checks.push({
      cat: "Images",
      name: "Image Optimization",
      status: "info",
      detail: "No <img> elements found on the page.",
      impact: 0,
    });
  } else if (missingAlt.length > 0) {
    checks.push({
      cat: "Images",
      name: "Image Alt Attributes",
      status: "warn",
      detail: `${missingAlt.length} of ${images.length} image(s) completely lack an 'alt' attribute.`,
      impact: Math.min(10, missingAlt.length * 3),
    });
    suggestions.push({
      severity: "warn",
      text: `Provide informative alt attributes on all ${missingAlt.length} images lacking alt text to improve accessibility and image SEO.`,
    });
  } else {
    checks.push({
      cat: "Images",
      name: "Image Alt Attributes",
      status: "pass",
      detail: `All ${images.length} images have 'alt' attributes (${emptyAlt.length} decorative empty alt).`,
      impact: 0,
    });
  }

  // ── 9. Technical & Mobile (Language, Viewport, Robots) ──────────────────────
  const htmlLang = doc.documentElement?.getAttribute("lang");
  if (!htmlLang) {
    checks.push({
      cat: "Technical",
      name: "HTML Lang Attribute",
      status: "warn",
      detail: "Missing 'lang' attribute on <html> element.",
      impact: 5,
    });
    suggestions.push({
      severity: "warn",
      text: 'Add a lang attribute to your <html> tag (e.g. <html lang="it"> or <html lang="en">).',
    });
  } else {
    checks.push({
      cat: "Technical",
      name: "HTML Lang Attribute",
      status: "pass",
      detail: `Language declared: lang="${htmlLang}"`,
      impact: 0,
    });
  }

  const viewportMeta = doc.querySelector('meta[name="viewport"]');
  if (!viewportMeta) {
    checks.push({
      cat: "Technical",
      name: "Mobile Viewport",
      status: "error",
      detail: 'Missing <meta name="viewport"> tag. Critical for mobile indexing.',
      impact: 15,
    });
    suggestions.push({
      severity: "error",
      text: 'Add <meta name="viewport" content="width=device-width, initial-scale=1.0"> for mobile friendliness.',
    });
  } else {
    checks.push({
      cat: "Technical",
      name: "Mobile Viewport",
      status: "pass",
      detail: "Mobile responsive viewport meta tag configured.",
      impact: 0,
    });
  }

  const robotsMeta = doc.querySelector('meta[name="robots"]')?.getAttribute("content");
  if (robotsMeta && robotsMeta.toLowerCase().includes("noindex")) {
    checks.push({
      cat: "Technical",
      name: "Robots Meta Tag",
      status: "warn",
      detail: `Warning: page contains 'noindex' directive: "${robotsMeta}"`,
      impact: 10,
    });
    suggestions.push({
      severity: "warn",
      text: "Page is currently marked as 'noindex'. Ensure this is intentional before publishing to public search engines.",
    });
  } else {
    checks.push({
      cat: "Technical",
      name: "Robots Indexing",
      status: "pass",
      detail: "Search engines are permitted to index this page.",
      impact: 0,
    });
  }

  // ── 10. Links Quality & Anchor Text ────────────────────────────────────────
  const links = Array.from(doc.querySelectorAll("a[href]"));
  const genericWords = ["click here", "clicca qui", "here", "qui", "read more", "leggi di più", "link", "more"];
  const genericAnchors = links.filter((a) => {
    const text = a.textContent.trim().toLowerCase();
    return genericWords.includes(text);
  });

  if (genericAnchors.length > 0) {
    checks.push({
      cat: "Links",
      name: "Anchor Text Quality",
      status: "warn",
      detail: `${genericAnchors.length} link(s) use generic anchor text (e.g. "click here", "read more").`,
      impact: 4,
    });
    suggestions.push({
      severity: "warn",
      text: "Replace generic anchor text with descriptive keywords describing the linked destination.",
    });
  } else {
    checks.push({
      cat: "Links",
      name: "Anchor Text Quality",
      status: "pass",
      detail: `Analyzed ${links.length} links; descriptive anchor phrasing used.`,
      impact: 0,
    });
  }

  // ── Score Computation ──────────────────────────────────────────────────────
  let totalDeductions = 0;
  let passedCount = 0;
  let warnCount = 0;
  let errorCount = 0;

  checks.forEach((c) => {
    if (c.status === "pass") passedCount++;
    if (c.status === "warn") {
      warnCount++;
      totalDeductions += c.impact;
    }
    if (c.status === "error") {
      errorCount++;
      totalDeductions += c.impact;
    }
  });

  const score = Math.max(0, Math.min(100, 100 - totalDeductions));

  return {
    score,
    passedCount,
    warnCount,
    errorCount,
    checks,
    suggestions,
    url: typeof window !== "undefined" ? window.location.href : "",
    timestamp: new Date().toLocaleTimeString(),
  };
}

/**
 * Formats an audit object produced by {@link runSeoAudit} as copyable Markdown.
 *
 * @param {ReturnType<typeof runSeoAudit>} audit - Audit results object.
 * @param {string} [pathname] - Target path shown in report heading.
 * @returns {string} Formatted Markdown report.
 */
export function formatSeoReportMarkdown(
  audit,
  pathname = typeof window !== "undefined" ? window.location.pathname : "/"
) {
  if (!audit) return "";
  return [
    `# SEO Audit Report for ${pathname}`,
    `Score: ${audit.score}/100`,
    `Passed: ${audit.passedCount} | Warnings: ${audit.warnCount} | Errors: ${audit.errorCount}`,
    ``,
    `## Suggestions:`,
    ...audit.suggestions.map((s, i) => `${i + 1}. [${s.severity.toUpperCase()}] ${s.text}`),
    ``,
    `## Detailed Checks:`,
    ...audit.checks.map((c) => `- [${c.status.toUpperCase()}] ${c.name} (${c.cat}): ${c.detail}`),
  ].join("\n");
}

/**
 * Checks whether a URL uses `http:` or `https:` and targets a publicly routable host
 * (excluding localhost, loopback, `.local`/`.internal`, and private IP ranges).
 *
 * @param {string} rawUrl - Candidate page URL.
 * @returns {boolean} True when Google PageSpeed Insights can plausibly reach the URL.
 */
export function isPublicHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".test") ||
    host.endsWith(".lan") ||
    host.endsWith(".home")
  ) {
    return false;
  }

  // Private IPv6 (ULA fc00::/7 or link-local fe80::/10) or single-label hostname
  if (host.includes(":")) {
    return !/^(fc|fd|fe8|fe9|fea|feb)/i.test(host);
  }
  if (!host.includes(".")) {
    return false;
  }

  // Private/reserved IPv4 ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Computes tailored Lighthouse guidance for the current browser and page URL.
 *
 * @param {string} [targetUrl] - Current page URL.
 * @param {Navigator|null} [nav] - Navigator object for browser/platform detection.
 * @returns {{
 *   browserLabel: string,
 *   hasDevToolsLighthouse: boolean,
 *   shortcut: string,
 *   isPublicUrl: boolean,
 *   psiUrl: string|null,
 *   cliCommand: string|null,
 *   badgeText: string,
 *   guidanceText: string,
 *   privateUrlNote: string|null
 * }}
 */
export function getLighthouseGuidance(
  targetUrl = typeof window !== "undefined" ? window.location.href : "",
  nav = typeof navigator !== "undefined" ? navigator : null
) {
  const ua = String(nav?.userAgent || "");
  const brands = Array.isArray(nav?.userAgentData?.brands)
    ? nav.userAgentData.brands.map((b) => b?.brand || "").join(" ")
    : "";
  const platform = String(nav?.userAgentData?.platform || nav?.platform || ua);
  const isMac = /Mac|iPhone|iPad|iPod/i.test(platform);
  const isFirefox = /Firefox|FxiOS/i.test(ua);
  const isBrave = Boolean(nav?.brave) || /Brave/i.test(`${brands} ${ua}`);
  const isEdge = /Edg\//i.test(ua) || /Microsoft Edge/i.test(brands);
  const isOpera = /OPR\//i.test(ua) || /Opera/i.test(brands);
  const isChromium =
    !isFirefox &&
    (isBrave ||
      isEdge ||
      isOpera ||
      /Chrome|Chromium|CriOS/i.test(ua) ||
      /Chromium|Google Chrome/i.test(brands));

  let browserLabel = "this browser";
  if (isBrave) browserLabel = "Brave";
  else if (isEdge) browserLabel = "Edge";
  else if (isOpera) browserLabel = "Opera";
  else if (isChromium) browserLabel = "Chrome";
  else if (isFirefox) browserLabel = "Firefox";
  else if (/Safari\//i.test(ua)) browserLabel = "Safari";

  const shortcut = isMac ? "Cmd + Option + I" : "F12 or Ctrl + Shift + I";
  const isPublicUrl = isPublicHttpUrl(targetUrl);

  let httpHref = null;
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      httpHref = parsed.href;
    }
  } catch {
    httpHref = null;
  }

  const psiUrl = isPublicUrl && httpHref
    ? `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(httpHref)}`
    : null;
  const cliCommand = httpHref
    ? `npx lighthouse "${httpHref.replace(/"/g, '\\"')}" --view`
    : null;

  return {
    browserLabel,
    hasDevToolsLighthouse: isChromium,
    shortcut,
    isPublicUrl,
    psiUrl,
    cliCommand,
    badgeText: isChromium ? "DevTools Ready" : "External / CLI",
    guidanceText: isChromium
      ? `Open ${browserLabel} DevTools (${shortcut}) → Lighthouse tab → Analyze page load for Core Web Vitals, accessibility, best practices, and crawlability.`
      : `Built-in Lighthouse is unavailable in ${browserLabel} DevTools. Use Chrome/Brave/Edge DevTools, run Lighthouse via CLI, or test public URLs with PageSpeed Insights.`,
    privateUrlNote: !isPublicUrl
      ? "Current URL is local or private, so online PageSpeed Insights cannot crawl it directly."
      : null,
  };
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Standalone interactive on-page SEO auditing Web Component.
 * @extends HTMLElement
 */
export class SeoAuditor extends BaseHTMLElement {
  static get observedAttributes() {
    return ["enabled", "active", "floating"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._isOpen = false;
    this._externalActive = false;
    this._lastAudit = null;
    this._keydownHandler = null;
  }

  /**
   * Programmatic active state used by external adapters (e.g., Woosh Edit Mode)
   * or via the standard `active` HTML attribute.
   * @returns {boolean}
   */
  get active() {
    if (this._externalActive) return true;
    return this.hasAttribute("active") && this.getAttribute("active") !== "false";
  }

  /** @param {boolean} val */
  set active(val) {
    const next = Boolean(val);
    if (this._externalActive !== next) {
      this._externalActive = next;
      this.render();
    }
  }

  /** @returns {boolean} Whether the modal audit dialog is currently open. */
  get isOpen() {
    return this._isOpen;
  }

  /** @returns {ReturnType<typeof runSeoAudit>|null} Most recent audit results. */
  get lastAudit() {
    return this._lastAudit;
  }

  connectedCallback() {
    this.render();
    this._setupEvents();
  }

  disconnectedCallback() {
    if (this._keydownHandler) {
      window.removeEventListener("keydown", this._keydownHandler);
      this._keydownHandler = null;
    }
  }

  attributeChangedCallback() {
    this.render();
  }

  /**
   * Evaluates whether the component trigger should be displayed in standalone mode:
   * visible when `enabled` / `active` attribute/property is set, or `?seo=true` is present.
   * @protected
   * @returns {boolean}
   */
  _shouldBeVisible() {
    if (this.hasAttribute("enabled") && this.getAttribute("enabled") !== "false") {
      return true;
    }
    if (this.active) {
      return true;
    }
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("seo") === "true") {
        return true;
      }
    } catch (_) {}
    return false;
  }

  _setupEvents() {
    if (!this._keydownHandler) {
      this._keydownHandler = (e) => {
        if (e.key === "Escape" && this._isOpen) {
          this.closePanel();
        }
      };
      window.addEventListener("keydown", this._keydownHandler);
    }
  }

  /**
   * Opens the audit panel and executes a fresh scan.
   */
  openPanel() {
    this._isOpen = true;
    this._lastAudit = this.runAudit();
    this.render();
    this.dispatchEvent(new CustomEvent("seo-panel-open", { bubbles: true, composed: true }));
  }

  /**
   * Closes the audit modal dialog.
   */
  closePanel() {
    if (!this._isOpen) return;
    this._isOpen = false;
    this.render();
    this.dispatchEvent(new CustomEvent("seo-panel-close", { bubbles: true, composed: true }));
  }

  /**
   * Re-runs the audit and re-renders the UI if the audit panel is currently open.
   * Useful for external event adapters (e.g., after a CMS save event).
   */
  refreshAudit() {
    if (this._isOpen) {
      this._lastAudit = this.runAudit();
      this.render();
    }
  }

  /**
   * Runs {@link runSeoAudit} on `document` and emits `seo-audit`.
   * @returns {ReturnType<typeof runSeoAudit>}
   */
  runAudit() {
    const result = runSeoAudit(document);
    this._lastAudit = result;
    this.dispatchEvent(
      new CustomEvent("seo-audit", {
        bubbles: true,
        composed: true,
        detail: result,
      })
    );
    return result;
  }

  render() {
    if (!this._shouldBeVisible()) {
      this.shadowRoot.innerHTML = "";
      this.style.display = "none";
      return;
    }

    this.style.display = "";
    const isFloating = this.hasAttribute("floating") || this.getAttribute("position") === "fixed";

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          --seo-bg: var(--bg-color, #f4f8f5);
          --seo-surface: var(--surface-color, #ffffff);
          --seo-surface-alt: var(--btn-bg, #eaf3ed);
          --seo-text: var(--text-color, #23382b);
          --seo-heading: var(--heading-color, #122218);
          --seo-muted: #3b5946;
          --seo-border: var(--border-color, #cde2d3);
          --seo-accent: var(--link-color, #1b7a43);
          --seo-accent-hover: #156235;
          --seo-accent-contrast: #ffffff;
          --seo-accent-soft: rgba(27, 122, 67, 0.1);
          --seo-accent-border: #a7d5b8;
          --seo-warn: #b45309;
          --seo-warn-bg: #fefce8;
          --seo-warn-border: #fde047;
          --seo-warn-text: #713f12;
          --seo-danger: #b91c1c;
          --seo-danger-bg: #fef2f2;
          --seo-danger-border: #fca5a5;
          --seo-backdrop: rgba(11, 20, 16, 0.68);
          display: inline-block;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 14px;
          line-height: 1.4;
          box-sizing: border-box;
          color: var(--seo-text);
        }

        :host-context([data-theme="dark"]) {
          --seo-bg: var(--bg-color, #0b1410);
          --seo-surface: var(--surface-color, #122019);
          --seo-surface-alt: var(--btn-bg, #16291f);
          --seo-text: var(--text-color, #c8ebd0);
          --seo-heading: var(--heading-color, #e2f8e8);
          --seo-muted: #8fb89b;
          --seo-border: var(--border-color, #1e3629);
          --seo-accent: var(--link-color, #5fe082);
          --seo-accent-hover: #7ae898;
          --seo-accent-contrast: #0b1410;
          --seo-accent-soft: rgba(95, 224, 130, 0.14);
          --seo-accent-border: rgba(95, 224, 130, 0.38);
          --seo-warn: #fbbf24;
          --seo-warn-bg: rgba(180, 83, 9, 0.18);
          --seo-warn-border: rgba(251, 191, 36, 0.45);
          --seo-warn-text: #fde68a;
          --seo-danger: #f87171;
          --seo-danger-bg: rgba(185, 28, 28, 0.16);
          --seo-danger-border: rgba(248, 113, 113, 0.45);
          --seo-backdrop: rgba(5, 10, 8, 0.8);
        }

        *, *::before, *::after {
          box-sizing: border-box;
        }

        button:focus-visible,
        a:focus-visible {
          outline: 2px solid var(--seo-accent);
          outline-offset: 2px;
        }

        .seo-trigger-wrapper {
          display: inline-block;
        }

        .seo-trigger-wrapper.floating {
          position: fixed;
          bottom: 20px;
          right: 20px;
          z-index: 99990;
        }

        .seo-trigger-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          font-size: 13px;
          font-weight: 500;
          color: var(--seo-heading);
          background-color: var(--seo-surface-alt);
          border: 1px solid var(--seo-border);
          border-radius: 6px;
          cursor: pointer;
          text-decoration: none;
          white-space: nowrap;
          transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
          box-shadow: 0 1px 3px rgba(0,0,0,0.06);
        }

        .seo-trigger-btn:hover {
          background-color: var(--seo-accent-soft);
          border-color: var(--seo-accent);
          color: var(--seo-accent);
        }

        .seo-trigger-wrapper.floating .seo-trigger-btn {
          padding: 8px 14px;
          background-color: var(--seo-surface);
          border-color: var(--seo-accent);
          color: var(--seo-accent);
          box-shadow: 0 4px 12px rgba(0,0,0,0.18);
        }

        .seo-modal-overlay {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: var(--seo-backdrop);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 99999;
          padding: 16px;
        }

        .seo-panel {
          background: var(--seo-surface);
          border: 1px solid var(--seo-border);
          border-radius: 8px;
          width: 100%;
          max-width: 680px;
          max-height: 88vh;
          display: flex;
          flex-direction: column;
          box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.25), 0 10px 10px -5px rgba(0, 0, 0, 0.12);
          overflow: hidden;
        }

        .seo-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 14px 18px;
          background: var(--seo-bg);
          border-bottom: 1px solid var(--seo-border);
        }

        .seo-title-group {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .seo-title {
          margin: 0;
          font-size: 16px;
          font-weight: 600;
          color: var(--seo-heading);
        }

        .score-badge {
          display: inline-flex;
          align-items: center;
          padding: 2px 8px;
          border-radius: 4px;
          font-size: 12px;
          font-weight: 700;
        }

        .score-good { background: var(--seo-accent-soft); color: var(--seo-accent); border: 1px solid var(--seo-accent-border); }
        .score-fair { background: var(--seo-warn-bg); color: var(--seo-warn); border: 1px solid var(--seo-warn-border); }
        .score-poor { background: var(--seo-danger-bg); color: var(--seo-danger); border: 1px solid var(--seo-danger-border); }

        .seo-header-actions {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .btn-icon {
          background: var(--seo-surface);
          border: 1px solid var(--seo-border);
          border-radius: 4px;
          padding: 4px 8px;
          font-size: 12px;
          cursor: pointer;
          color: var(--seo-muted);
          display: inline-flex;
          align-items: center;
          gap: 4px;
          white-space: nowrap;
        }

        .btn-icon:hover {
          background: var(--seo-surface-alt);
          border-color: var(--seo-accent);
          color: var(--seo-heading);
        }

        .btn-close {
          background: transparent;
          border: none;
          font-size: 18px;
          cursor: pointer;
          color: var(--seo-muted);
          padding: 2px 6px;
          border-radius: 4px;
        }

        .btn-close:hover {
          background: var(--seo-danger-bg);
          color: var(--seo-danger);
        }

        .seo-body {
          padding: 16px 18px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }

        .seo-summary-bar {
          display: flex;
          gap: 10px;
          background: var(--seo-bg);
          padding: 10px 14px;
          border-radius: 6px;
          border: 1px solid var(--seo-border);
          font-size: 13px;
          flex-wrap: wrap;
        }

        .stat-item {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-weight: 500;
        }

        .stat-passed { color: var(--seo-accent); }
        .stat-warn { color: var(--seo-warn); }
        .stat-error { color: var(--seo-danger); }

        .suggestions-box {
          border: 1px solid var(--seo-warn-border);
          background: var(--seo-warn-bg);
          border-radius: 6px;
          padding: 12px 14px;
        }
        .suggestions-box--good {
          border-color: var(--seo-accent-border);
          background: var(--seo-accent-soft);
        }

        .suggestions-title {
          font-weight: 600;
          font-size: 13px;
          color: var(--seo-warn);
          margin-bottom: 6px;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .suggestions-box--good .suggestions-title {
          color: var(--seo-accent);
        }
        .suggestions-good-detail {
          font-size: 13px;
          color: var(--seo-text);
        }

        .suggestions-list {
          margin: 0;
          padding-left: 20px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }

        .suggestions-list li {
          font-size: 13px;
          color: var(--seo-warn-text);
        }

        .suggestions-list li.sugg-error {
          color: var(--seo-danger);
          font-weight: 500;
        }

        .checks-section h4 {
          margin: 0 0 8px 0;
          font-size: 14px;
          font-weight: 600;
          color: var(--seo-heading);
        }

        .checks-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .check-card {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 8px 12px;
          border-radius: 6px;
          background: var(--seo-surface);
          border: 1px solid var(--seo-border);
          font-size: 13px;
        }

        .check-card.check-pass { border-left: 4px solid var(--seo-accent); }
        .check-card.check-warn { border-left: 4px solid var(--seo-warn); background: var(--seo-warn-bg); }
        .check-card.check-error { border-left: 4px solid var(--seo-danger); background: var(--seo-danger-bg); }
        .check-card.check-info { border-left: 4px solid var(--seo-accent); }

        .check-icon {
          font-weight: 700;
          font-size: 14px;
          margin-top: 1px;
        }

        .icon-pass { color: var(--seo-accent); }
        .icon-warn { color: var(--seo-warn); }
        .icon-error { color: var(--seo-danger); }
        .icon-info { color: var(--seo-accent); }

        .check-content {
          flex: 1;
        }

        .check-header {
          display: flex;
          justify-content: space-between;
          font-weight: 600;
          margin-bottom: 2px;
        }

        .check-cat {
          font-size: 11px;
          text-transform: uppercase;
          color: var(--seo-muted);
          letter-spacing: 0.5px;
        }

        .check-detail {
          color: var(--seo-muted);
          word-break: break-word;
        }

        .seo-footer {
          padding: 10px 18px;
          background: var(--seo-bg);
          border-top: 1px solid var(--seo-border);
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 12px;
          color: var(--seo-muted);
        }

        .lighthouse-box {
          border: 1px solid var(--seo-accent-border);
          background: var(--seo-accent-soft);
          border-radius: 6px;
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .lighthouse-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }

        .lighthouse-title {
          font-weight: 600;
          font-size: 13px;
          color: var(--seo-heading);
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .lighthouse-badge {
          font-size: 11px;
          font-weight: 600;
          padding: 2px 7px;
          border-radius: 4px;
          background: var(--seo-surface);
          color: var(--seo-accent);
          border: 1px solid var(--seo-accent-border);
        }

        .lighthouse-desc {
          margin: 0;
          font-size: 12.5px;
          color: var(--seo-text);
          line-height: 1.45;
        }

        .lighthouse-note {
          margin: 0;
          font-size: 12px;
          color: var(--seo-muted);
          font-style: italic;
        }

        .lighthouse-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .lh-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 5px 10px;
          font-size: 12px;
          font-weight: 500;
          border-radius: 4px;
          border: 1px solid var(--seo-accent-border);
          background: var(--seo-surface);
          color: var(--seo-accent);
          cursor: pointer;
          text-decoration: none;
          white-space: nowrap;
        }

        .lh-btn:hover {
          background: var(--seo-surface-alt);
          border-color: var(--seo-accent);
          color: var(--seo-heading);
        }

        .lh-btn-primary {
          background: var(--seo-accent);
          border-color: var(--seo-accent);
          color: var(--seo-accent-contrast);
        }

        .lh-btn-primary:hover {
          background: var(--seo-accent-hover);
          border-color: var(--seo-accent-hover);
          color: var(--seo-accent-contrast);
        }

        @media (max-width: 640px), (pointer: coarse) {
          .seo-trigger-btn,
          .btn-icon,
          .btn-close,
          .lh-btn {
            min-height: 44px;
            min-width: 44px;
          }
        }
      </style>

      <div class="seo-trigger-wrapper ${isFloating ? "floating" : ""}">
        <button type="button" class="seo-trigger-btn" id="btn-trigger" aria-haspopup="dialog" aria-expanded="${this._isOpen}">
          🔍 <span>SEO Analysis</span>
        </button>
      </div>

      ${this._isOpen ? this._renderModalHtml() : ""}
    `;

    this._bindDomListeners();
  }

  _renderModalHtml() {
    const a = this._lastAudit || this.runAudit();
    const lh = getLighthouseGuidance();
    const scoreClass = a.score >= 85 ? "score-good" : a.score >= 60 ? "score-fair" : "score-poor";
    const scoreLabel = a.score >= 85 ? "Good" : a.score >= 60 ? "Needs Work" : "Poor";

    return `
      <div class="seo-modal-overlay" id="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="seo-modal-title">
        <div class="seo-panel">
          <div class="seo-header">
            <div class="seo-title-group">
              <h3 class="seo-title" id="seo-modal-title">SEO Audit &amp; Suggestions</h3>
              <span class="score-badge ${scoreClass}">${a.score}/100 • ${scoreLabel}</span>
            </div>
            <div class="seo-header-actions">
              <button type="button" class="btn-icon" id="btn-rescan" title="Re-run SEO analysis">🔄 Re-scan</button>
              <button type="button" class="btn-icon" id="btn-copy" title="Copy markdown summary">📋 Copy</button>
              <button type="button" class="btn-close" id="btn-close" aria-label="Close SEO Panel">✕</button>
            </div>
          </div>

          <div class="seo-body">
            <div class="seo-summary-bar">
              <span class="stat-item stat-passed">✔ ${a.passedCount} Passed</span>
              <span class="stat-item stat-warn">⚠ ${a.warnCount} Warnings</span>
              <span class="stat-item stat-error">✖ ${a.errorCount} Errors</span>
            </div>

            ${
              a.suggestions.length > 0
                ? `
              <div class="suggestions-box">
                <div class="suggestions-title">💡 Actionable Improvements (${a.suggestions.length})</div>
                <ul class="suggestions-list">
                  ${a.suggestions
                    .map((s) => `<li class="${s.severity === "error" ? "sugg-error" : ""}">${escapeHtml(s.text)}</li>`)
                    .join("")}
                </ul>
              </div>
            `
                : `<div class="suggestions-box suggestions-box--good">
                <div class="suggestions-title">✔ Excellent SEO Hygiene</div>
                <div class="suggestions-good-detail">All primary on-page SEO parameters are configured effectively.</div>
              </div>`
            }

            <div class="checks-section">
              <h4>Inspection Results (${a.checks.length})</h4>
              <div class="checks-list">
                ${a.checks
                  .map((c) => {
                    const icon = c.status === "pass" ? "✔" : c.status === "warn" ? "⚠" : c.status === "error" ? "✖" : "ℹ";
                    return `
                      <div class="check-card check-${escapeHtml(c.status)}">
                        <span class="check-icon icon-${escapeHtml(c.status)}">${icon}</span>
                        <div class="check-content">
                          <div class="check-header">
                            <span>${escapeHtml(c.name)}</span>
                            <span class="check-cat">${escapeHtml(c.cat)}</span>
                          </div>
                          <div class="check-detail">${escapeHtml(c.detail)}</div>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </div>

            <div class="lighthouse-box" id="lighthouse-guidance">
              <div class="lighthouse-header">
                <div class="lighthouse-title">⚡ Deep Audit with Lighthouse</div>
                <span class="lighthouse-badge">${escapeHtml(lh.badgeText)}</span>
              </div>
              <p class="lighthouse-desc">${escapeHtml(lh.guidanceText)}</p>
              ${lh.privateUrlNote ? `<p class="lighthouse-note">${escapeHtml(lh.privateUrlNote)}</p>` : ""}
              ${
                lh.psiUrl || lh.cliCommand
                  ? `
                <div class="lighthouse-actions">
                  ${
                    lh.psiUrl
                      ? `<a class="lh-btn lh-btn-primary" href="${escapeHtml(lh.psiUrl)}" target="_blank" rel="noopener noreferrer">Run PageSpeed Insights ↗</a>`
                      : ""
                  }
                  ${
                    lh.cliCommand
                      ? `<button type="button" class="lh-btn" id="btn-copy-lh-cli" title="${escapeHtml(lh.cliCommand)}">📋 Copy Lighthouse CLI</button>`
                      : ""
                  }
                </div>
              `
                  : ""
              }
            </div>
          </div>

          <div class="seo-footer">
            <span>Target: ${escapeHtml(window.location.pathname)}</span>
            <span>Audited at ${escapeHtml(a.timestamp)}</span>
          </div>
        </div>
      </div>
    `;
  }

  _bindDomListeners() {
    const triggerBtn = this.shadowRoot.getElementById("btn-trigger");
    if (triggerBtn) {
      triggerBtn.addEventListener("click", () => this.openPanel());
    }

    if (this._isOpen) {
      const closeBtn = this.shadowRoot.getElementById("btn-close");
      if (closeBtn) closeBtn.addEventListener("click", () => this.closePanel());

      const backdrop = this.shadowRoot.getElementById("modal-backdrop");
      if (backdrop) {
        backdrop.addEventListener("click", (e) => {
          if (e.target === backdrop) this.closePanel();
        });
      }

      const rescanBtn = this.shadowRoot.getElementById("btn-rescan");
      if (rescanBtn) {
        rescanBtn.addEventListener("click", () => {
          this._lastAudit = this.runAudit();
          this.render();
        });
      }

      const copyBtn = this.shadowRoot.getElementById("btn-copy");
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          const a = this._lastAudit;
          if (!a) return;
          const report = formatSeoReportMarkdown(a, window.location.pathname);

          navigator.clipboard
            .writeText(report)
            .then(() => {
              copyBtn.textContent = "✔ Copied!";
              setTimeout(() => {
                copyBtn.textContent = "📋 Copy";
              }, 1500);
            })
            .catch(() => {});
        });
      }

      const copyLhBtn = this.shadowRoot.getElementById("btn-copy-lh-cli");
      if (copyLhBtn) {
        copyLhBtn.addEventListener("click", () => {
          const lh = getLighthouseGuidance();
          if (!lh.cliCommand || !navigator?.clipboard?.writeText) return;
          navigator.clipboard
            .writeText(lh.cliCommand)
            .then(() => {
              copyLhBtn.textContent = "✔ Copied!";
              setTimeout(() => {
                copyLhBtn.textContent = "📋 Copy Lighthouse CLI";
              }, 1500);
            })
            .catch(() => {});
        });
      }
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("seo-auditor")) {
  customElements.define("seo-auditor", SeoAuditor);
}
