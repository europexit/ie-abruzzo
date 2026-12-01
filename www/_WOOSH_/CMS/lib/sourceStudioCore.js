/**
 * @file sourceStudioCore.js
 * @module woosh/cms/lib/sourceStudioCore
 * @description Pure logic, path confinement, stylesheet/fragment discovery, body HTML
 * extraction/merging, and validation utilities for `<woosh-source-studio>`.
 * Zero external dependencies; runs in both browser ESM and Node.js tests.
 * @license AGPL-3.0-only
 */

import { resolvePath } from "../../lib/fileIO.js";

export const EDITABLE_TEXT_EXTENSIONS = new Set([
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "json",
  "xml",
  "atom",
  "txt",
  "md",
  "svg",
  "webmanifest",
  "toml",
  "yml",
  "yaml",
  "csv",
]);

export const IGNORED_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  ".playwright-cli",
  ".well-known",
]);

const RUNTIME_STYLE_IDS = new Set([
  "woosh-structural-fallback-css",
  "pagemesh-search-structural-style",
  "woosh-block-editor-global-styles",
  "woosh-form-editor-global-styles",
]);

/**
 * Checks whether a path's file extension belongs to an editable text format.
 * Rejects binaries, fonts, raster images, archives, and hidden dotfiles.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isTextEditablePath(filePath) {
  const clean = String(filePath || "").split("?")[0].split("#")[0].trim();
  if (!clean) return false;
  const parts = clean.split("/").filter(Boolean);
  if (parts.length === 0) return false;

  for (const seg of parts) {
    if (IGNORED_DIR_NAMES.has(seg) || seg.startsWith(".")) {
      return false;
    }
  }

  const filename = parts[parts.length - 1];
  if (!filename.includes(".")) return false;
  const ext = filename.split(".").pop().toLowerCase();
  return EDITABLE_TEXT_EXTENSIONS.has(ext);
}

/**
 * Resolves and validates a candidate site path against traversal, backslashes,
 * control characters, hidden directories, and external origins.
 *
 * @param {string} rawPath
 * @param {string} [currentPagePath="/"]
 * @returns {{ ok: boolean, path?: string, siteRelPath?: string, error?: string }}
 */
export function sanitizeSitePath(rawPath, currentPagePath = "/") {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "File path is required." };
  }

  if (trimmed.includes("\\") || /[\x00-\x1f]/.test(trimmed)) {
    return { ok: false, error: "Path contains invalid characters." };
  }

  // Strip query/hash only after rejecting non-site schemes
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:") ||
    lower.startsWith("#")
  ) {
    return { ok: false, error: "Only relative or same-site file paths are supported." };
  }

  const noQuery = trimmed.split("?")[0].split("#")[0].trim();
  if (!noQuery) {
    return { ok: false, error: "File path is required." };
  }

  // Reject any explicit traversal segments or unsafe segment names before resolution
  const rawSegments = noQuery.split("/").filter(Boolean);
  for (const seg of rawSegments) {
    if (seg === ".." || IGNORED_DIR_NAMES.has(seg) || (seg !== "." && seg.startsWith("."))) {
      return { ok: false, error: `Unsafe or restricted path segment: "${seg}"` };
    }
  }

  // Check if relative `..` escapes root
  if (noQuery.includes("..")) {
    return { ok: false, error: 'Parent traversal ("..") is not permitted.' };
  }

  const baseDir = String(currentPagePath || "/").split("?")[0].split("#")[0] || "/";
  const rel = resolvePath(baseDir, noQuery);
  if (!rel) {
    return { ok: false, error: "Path resolved to empty site root." };
  }

  const resolvedParts = rel.split("/").filter(Boolean);
  for (const seg of resolvedParts) {
    if (seg === "." || seg === ".." || seg.startsWith(".") || IGNORED_DIR_NAMES.has(seg)) {
      return { ok: false, error: `Restricted path segment: "${seg}"` };
    }
  }

  return {
    ok: true,
    path: "/" + resolvedParts.join("/"),
    siteRelPath: resolvedParts.join("/"),
  };
}

/**
 * Lightweight HTML attribute reader for a tag attribute chunk.
 * @param {string} attrChunk
 * @returns {Record<string, string>}
 */
function parseTagAttributes(attrChunk = "") {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrChunk)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = val;
  }
  return attrs;
}

/**
 * Discovers `<include-html src="...">` partials from raw HTML markup.
 *
 * @param {string} htmlString
 * @param {string} [pagePath="/"]
 * @returns {Array<{ src: string, resolvedPath: string, siteRelPath: string, shadow: string, filterTag: string, filterRegexp: string }>}
 */
export function discoverFragmentsFromHtml(htmlString, pagePath = "/") {
  const html = String(htmlString || "");
  const tagRegex = /<include-html\b([^>]*)>/gi;
  const seen = new Set();
  const out = [];

  let match;
  while ((match = tagRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const src = String(attrs.src || "").trim();
    if (!src) continue;
    const sanitized = sanitizeSitePath(src, pagePath);
    if (!sanitized.ok || seen.has(sanitized.path)) continue;
    seen.add(sanitized.path);
    out.push({
      src,
      resolvedPath: sanitized.path,
      siteRelPath: sanitized.siteRelPath,
      shadow: attrs.shadow || "",
      filterTag: attrs["filter-tag"] || "",
      filterRegexp: attrs["filter-regexp"] || "",
    });
  }

  return out;
}

/**
 * Extracts local `@import` stylesheet targets referenced within a CSS string.
 *
 * @param {string} cssText
 * @param {string} [cssSitePath="/"]
 * @returns {Array<{ raw: string, resolvedPath: string, siteRelPath: string }>}
 */
export function extractCssImportUrls(cssText, cssSitePath = "/") {
  const text = String(cssText || "");
  // Strip block comments first to avoid commented-out imports
  const noComments = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const importRegex = /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)|"([^"]+)"|'([^']+)')/gi;
  const seen = new Set();
  const results = [];

  const baseDir = cssSitePath.includes("/")
    ? cssSitePath.substring(0, cssSitePath.lastIndexOf("/") + 1)
    : "/";

  let match;
  while ((match = importRegex.exec(noComments)) !== null) {
    const raw = (match[1] || match[2] || match[3] || match[4] || match[5] || "").trim();
    if (!raw) continue;
    // Note: resolve CSS-relative parent segments manually when inside CSS folder before sanitizing
    let resolvedRaw = raw;
    if (!raw.startsWith("/") && !/^https?:/i.test(raw) && !raw.startsWith("//")) {
      const baseParts = baseDir.split("/").filter(Boolean);
      for (const seg of raw.split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") baseParts.pop();
        else baseParts.push(seg);
      }
      resolvedRaw = "/" + baseParts.join("/");
    }

    const sanitized = sanitizeSitePath(resolvedRaw, baseDir);
    if (!sanitized.ok || seen.has(sanitized.path)) continue;
    seen.add(sanitized.path);
    results.push({
      raw,
      resolvedPath: sanitized.path,
      siteRelPath: sanitized.siteRelPath,
    });
  }

  return results;
}

/**
 * Discovers linked `<link rel="stylesheet">` entries and authored inline `<style>` tags from raw HTML.
 *
 * @param {string} htmlString
 * @param {string} [pagePath="/"]
 * @returns {{ links: Array<{ href: string, resolvedPath: string, siteRelPath: string, media: string }>, inlineStyles: Array<{ id: string, content: string, index: number }> }}
 */
export function discoverStylesheetsFromHtml(htmlString, pagePath = "/") {
  const html = String(htmlString || "");
  const linkRegex = /<link\b([^>]*)>/gi;
  const seenLinks = new Set();
  const links = [];

  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const rel = String(attrs.rel || "").toLowerCase().split(/\s+/);
    if (!rel.includes("stylesheet")) continue;
    if ("data-woosh-artifact" in attrs) continue;
    const href = String(attrs.href || "").trim();
    if (!href) continue;

    const sanitized = sanitizeSitePath(href, pagePath);
    if (!sanitized.ok || seenLinks.has(sanitized.path)) continue;
    seenLinks.add(sanitized.path);
    links.push({
      href,
      resolvedPath: sanitized.path,
      siteRelPath: sanitized.siteRelPath,
      media: attrs.media || "",
    });
  }

  const inlineStyles = [];
  const styleRegex = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
  let styleIdx = 0;
  while ((match = styleRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    if ("data-woosh-artifact" in attrs) continue;
    if (attrs.id && RUNTIME_STYLE_IDS.has(attrs.id)) continue;
    inlineStyles.push({
      id: attrs.id || `inline-style-${styleIdx + 1}`,
      content: String(match[2] || "").replace(/^\n+|\n+$/g, ""),
      index: styleIdx++,
    });
  }

  return { links, inlineStyles };
}

/**
 * Extracts raw innerHTML of `<body>...</body>` from a full HTML document string.
 * Strips any transient fragment wrapper comments or CMS artifact tags if present.
 *
 * @param {string} htmlString
 * @returns {string}
 */
export function extractCleanBodyFromHtml(htmlString) {
  const html = String(htmlString || "");
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const rawBody = bodyMatch ? bodyMatch[1] : html;
  return stripTransientCmsMarkersFromHtml(rawBody).trim();
}

/**
 * Removes transient CMS custom element tags and runtime fragment comment markers from HTML text.
 *
 * @param {string} htmlString
 * @returns {string}
 */
export function stripTransientCmsMarkersFromHtml(htmlString) {
  let out = String(htmlString || "");
  out = out.replace(/<!--\s*woosh-fragment-(?:start|end):[^>]*-->/gi, "");
  out = out.replace(
    /<(woosh-ui|woosh-meta-plugin|woosh-head-editor|woosh-page-actions|woosh-cf-publisher|woosh-git-persister|woosh-source-studio)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ""
  );
  return out;
}

/**
 * Validates raw `<body>` HTML markup and emits authoring diagnostics (non-blocking warnings).
 *
 * @param {string} bodyHtml
 * @returns {{ valid: boolean, blockEditorCount: number, scriptCount: number, warnings: string[] }}
 */
export function validateBodyMarkup(bodyHtml) {
  const html = String(bodyHtml ?? "");
  const warnings = [];

  const blockEditors = html.match(/<block-editor\b[^>]*>/gi) || [];
  const blockEditorCount = blockEditors.length;
  if (blockEditorCount === 0) {
    warnings.push(
      'No <block-editor> container found. Editor Mode inline block editing requires one <block-editor id="woosh-editable-content"> element.'
    );
  } else if (blockEditorCount > 1) {
    warnings.push(
      `Found ${blockEditorCount} <block-editor> tags. WOOSH supports only ONE <block-editor> per page.`
    );
  }

  const scripts = html.match(/<script\b[^>]*>/gi) || [];
  const scriptCount = scripts.length;
  if (scriptCount > 0) {
    warnings.push(`Contains ${scriptCount} inline/external <script> tag(s) in <body>.`);
  }

  const checkedTags = ["header", "main", "article", "aside", "footer", "nav", "block-editor"];
  for (const tag of checkedTags) {
    const opens = (html.match(new RegExp(`<${tag}\\b[^>]*>`, "gi")) || []).length;
    const closes = (html.match(new RegExp(`</${tag}\\s*>`, "gi")) || []).length;
    if (opens !== closes) {
      warnings.push(
        `Tag count mismatch for <${tag}>: ${opens} opening vs ${closes} closing.`
      );
    }
  }

  return {
    valid: html.trim().length > 0,
    blockEditorCount,
    scriptCount,
    warnings,
  };
}

/**
 * Categorizes a site-relative/site-absolute text path into a semantic group.
 *
 * @param {string} filePath
 * @returns {"fragment"|"stylesheet"|"page"|"script"|"config"|"other"}
 */
export function categorizeSiteFilePath(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (
    lower.includes("/assets/") && (lower.endsWith(".html") || lower.endsWith(".htm"))
  ) {
    return "fragment";
  }
  if (lower.endsWith(".css")) return "stylesheet";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "page";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "script";
  if (
    lower.endsWith(".json") ||
    lower.endsWith(".xml") ||
    lower.endsWith(".atom") ||
    lower.endsWith(".toml") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml")
  ) {
    return "config";
  }
  return "other";
}

/**
 * Deduplicates, filters out non-text/restricted files, categorizes, and sorts site files.
 *
 * @param {string[]} paths
 * @param {{ query?: string, knownFragments?: Iterable<string> }} [opts]
 * @returns {Array<{ path: string, category: string }>}
 */
export function filterEditableSiteFiles(paths = [], opts = {}) {
  const query = String(opts.query || "").trim().toLowerCase();
  const fragmentSet = new Set(Array.from(opts.knownFragments || []));
  const byPath = new Map();

  for (const raw of paths) {
    const clean = sanitizeSitePath(raw, "/");
    if (!clean.ok) continue;
    if (!isTextEditablePath(clean.path)) continue;
    if (query && !clean.path.toLowerCase().includes(query)) continue;

    if (!byPath.has(clean.path)) {
      const category = fragmentSet.has(clean.path)
        ? "fragment"
        : categorizeSiteFilePath(clean.path);
      byPath.set(clean.path, { path: clean.path, category });
    }
  }

  const orderWeight = {
    fragment: 0,
    stylesheet: 1,
    page: 2,
    config: 3,
    script: 4,
    other: 5,
  };

  return Array.from(byPath.values()).sort((a, b) => {
    const wDiff = (orderWeight[a.category] ?? 9) - (orderWeight[b.category] ?? 9);
    if (wDiff !== 0) return wDiff;
    return a.path.localeCompare(b.path);
  });
}

/**
 * Computes compact code editor metrics for the footer bar.
 *
 * @param {string} text
 * @returns {{ lines: number, chars: number, bytes: number }}
 */
export function computeCodeEditorStats(text = "") {
  const str = String(text ?? "");
  const lines = str === "" ? 1 : str.split("\n").length;
  const chars = str.length;
  let bytes = chars;
  try {
    if (typeof TextEncoder !== "undefined") {
      bytes = new TextEncoder().encode(str).byteLength;
    }
  } catch {}
  return { lines, chars, bytes };
}
