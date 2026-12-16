/**
 * @file socialPostCore.js
 * @module woosh/cms/lib/socialPostCore
 * @description Pure HTML parsing, clean semantic serialization, and HEAD metadata
 * autofill helpers for WOOSH CMS "Social" capability mode.
 *
 * Uses `data-social="..."` structural attributes (never `woosh-*` classes) so
 * persisted HTML survives `cleanCmsArtifacts()` intact and renders cleanly
 * when Edit Mode is turned OFF.
 *
 * @license AGPL-3.0-only
 */

import { isImageAsset, extractExtension } from "./assetUploaderCore.js";
import { resolveCanonicalBaseUrl } from "../../lib/utils.js";

/**
 * Escapes HTML special characters for safe text/attribute serialization.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Decodes common HTML entities back into plain text.
 * @param {string} value
 * @returns {string}
 */
export function decodeHtmlEntities(value) {
  return String(value ?? "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function parseAttributes(rawAttrs) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(String(rawAttrs || "")))) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function stripTagsToPlainText(rawHtml) {
  let s = String(rawHtml || "");
  s = s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|li|h[1-6]|blockquote|section|article|tr|pre)>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "- ");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtmlEntities(s);
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

/**
 * Normalizes a plain-text label from a file URL or href when no anchor label exists.
 * @param {string} href
 * @returns {string}
 */
export function deriveFileLabel(href) {
  const clean = String(href || "").split("?")[0].split("#")[0].trim();
  const tail = clean.split("/").filter(Boolean).pop() || clean || "Attachment";
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

/**
 * Determines whether a URL or file path represents an inline-displayable image.
 * @param {string} urlOrPath
 * @param {string} [mimeType=""]
 * @returns {boolean}
 */
export function isSocialImageAsset(urlOrPath, mimeType = "") {
  return isImageAsset(String(urlOrPath || ""), mimeType);
}

/**
 * Parses `<block-editor>` innerHTML into the canonical Social post model.
 * Handles both structured `data-social="..."` markup and general/imported HTML.
 *
 * @param {string} html
 * @returns {{
 *   topImage: { src: string, alt: string } | null,
 *   bodyText: string,
 *   bottomImages: Array<{ src: string, alt: string }>,
 *   bottomFiles: Array<{ href: string, label: string }>
 * }}
 */
export function parseSocialPostHtml(html) {
  const source = String(html || "").trim();
  if (!source) {
    return {
      topImage: null,
      bodyText: "",
      bottomImages: [],
      bottomFiles: [],
    };
  }

  let topImage = null;
  let bodyText = "";
  const bottomImages = [];
  const bottomFiles = [];

  const hasStructuredHero = /data-social\s*=\s*["']hero["']/i.test(source);
  const hasStructuredBody = /data-social\s*=\s*["']body["']/i.test(source);
  const hasStructuredAttachments = /data-social\s*=\s*["']attachments["']/i.test(source);

  if (hasStructuredHero || hasStructuredBody || hasStructuredAttachments) {
    const heroBlockMatch = source.match(
      /<figure\b[^>]*data-social\s*=\s*["']hero["'][^>]*>([\s\S]*?)<\/figure>/i
    );
    if (heroBlockMatch) {
      const imgMatch = heroBlockMatch[1].match(/<img\b([^>]*)>/i);
      if (imgMatch) {
        const attrs = parseAttributes(imgMatch[1]);
        if (attrs.src) {
          topImage = { src: attrs.src.trim(), alt: (attrs.alt || "").trim() };
        }
      }
    }

    const bodyMatch = source.match(
      /<pre\b[^>]*data-social\s*=\s*["']body["'][^>]*>([\s\S]*?)<\/pre>/i
    );
    if (bodyMatch) {
      bodyText = decodeHtmlEntities(
        bodyMatch[1].replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      );
    }

    const attachmentsImgMatch = source.match(
      /<div\b[^>]*data-social\s*=\s*["']attachments-images["'][^>]*>([\s\S]*?)<\/div>/i
    );
    if (attachmentsImgMatch) {
      const imgRe = /<img\b([^>]*)>/gi;
      let m;
      while ((m = imgRe.exec(attachmentsImgMatch[1]))) {
        const attrs = parseAttributes(m[1]);
        if (attrs.src) {
          bottomImages.push({ src: attrs.src.trim(), alt: (attrs.alt || "").trim() });
        }
      }
    }

    const attachmentsFilesMatch = source.match(
      /<div\b[^>]*data-social\s*=\s*["']attachments-files["'][^>]*>([\s\S]*?)<\/div>/i
    );
    if (attachmentsFilesMatch) {
      const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = linkRe.exec(attachmentsFilesMatch[1]))) {
        const attrs = parseAttributes(m[1]);
        if (attrs.href) {
          const label = stripTagsToPlainText(m[2]) || deriveFileLabel(attrs.href);
          bottomFiles.push({ href: attrs.href.trim(), label });
        }
      }
    }

    return { topImage, bodyText, bottomImages, bottomFiles };
  }

  // Fallback for general/imported HTML without data-social markers
  const foundImages = [];
  let remaining = source.replace(/<img\b([^>]*)>/gi, (_, rawAttrs) => {
    const attrs = parseAttributes(rawAttrs);
    if (attrs.src) {
      foundImages.push({ src: attrs.src.trim(), alt: (attrs.alt || "").trim() });
    }
    return "";
  });

  if (foundImages.length > 0) {
    topImage = foundImages[0];
    for (let i = 1; i < foundImages.length; i++) {
      bottomImages.push(foundImages[i]);
    }
  }

  // Extract downloadable / file links while preserving inline text links in text
  remaining = remaining.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, rawAttrs, inner) => {
    const attrs = parseAttributes(rawAttrs);
    const href = (attrs.href || "").trim();
    const label = stripTagsToPlainText(inner) || deriveFileLabel(href);
    const ext = extractExtension(href);
    if (
      href &&
      (attrs.download !== undefined ||
        (ext && !["html", "htm", "php", "asp", "aspx"].includes(ext) && !isSocialImageAsset(href)))
    ) {
      bottomFiles.push({ href, label });
      return "";
    }
    return label ? `${label}${href ? ` (${href})` : ""}` : full;
  });

  const preMatch = remaining.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i);
  if (preMatch && !remaining.replace(preMatch[0], "").replace(/<[^>]+>/g, "").trim()) {
    bodyText = decodeHtmlEntities(preMatch[1].replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
  } else {
    bodyText = stripTagsToPlainText(remaining);
  }

  return { topImage, bodyText, bottomImages, bottomFiles };
}

/**
 * Serializes the Social post model into clean, semantic `<block-editor>` Light DOM HTML.
 * Uses `data-social="..."` hooks only (zero `woosh-*` classes or CMS artifact attributes).
 *
 * @param {Object} model
 * @param {{ src: string, alt?: string } | null} [model.topImage]
 * @param {string} [model.bodyText]
 * @param {Array<{ src: string, alt?: string }>} [model.bottomImages]
 * @param {Array<{ href: string, label?: string }>} [model.bottomFiles]
 * @returns {string}
 */
export function buildSocialPostHtml({
  topImage = null,
  bodyText = "",
  bottomImages = [],
  bottomFiles = [],
} = {}) {
  const parts = [];

  if (topImage && typeof topImage.src === "string" && topImage.src.trim()) {
    const src = escapeHtml(topImage.src.trim());
    const alt = escapeHtml((topImage.alt || "").trim());
    parts.push(`<figure data-social="hero">\n  <img src="${src}" alt="${alt}">\n</figure>`);
  }

  const normalizedBody = String(bodyText ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  parts.push(`<pre data-social="body">${escapeHtml(normalizedBody)}</pre>`);

  const validImages = Array.isArray(bottomImages)
    ? bottomImages.filter((img) => img && typeof img.src === "string" && img.src.trim())
    : [];
  const validFiles = Array.isArray(bottomFiles)
    ? bottomFiles.filter((file) => file && typeof file.href === "string" && file.href.trim())
    : [];

  if (validImages.length > 0 || validFiles.length > 0) {
    const attachmentSections = [];
    if (validImages.length > 0) {
      const imgTags = validImages
        .map(
          (img) =>
            `    <img src="${escapeHtml(img.src.trim())}" alt="${escapeHtml((img.alt || "").trim())}">`
        )
        .join("\n");
      attachmentSections.push(`  <div data-social="attachments-images">\n${imgTags}\n  </div>`);
    }
    if (validFiles.length > 0) {
      const fileTags = validFiles
        .map((file) => {
          const href = file.href.trim();
          const label = (file.label || "").trim() || deriveFileLabel(href);
          return `    <a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
        })
        .join("\n");
      attachmentSections.push(`  <div data-social="attachments-files">\n${fileTags}\n  </div>`);
    }
    parts.push(`<div data-social="attachments">\n${attachmentSections.join("\n")}\n</div>`);
  }

  return parts.join("\n");
}

function truncateSmart(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace > Math.floor(maxLen * 0.5)) {
    return sliced.slice(0, lastSpace).trimEnd() + "\u2026";
  }
  return sliced.trimEnd() + "\u2026";
}

function deriveFallbackTitleFromPath(pathname = "/") {
  const clean = String(pathname || "/").split("?")[0].split("#")[0].trim();
  const base = clean.split("/").filter(Boolean).pop() || "";
  const stem = base.replace(/\.(html?|xhtml)$/i, "").replace(/[-_]+/g, " ").trim();
  if (!stem || stem.toLowerCase() === "index") return "";
  return stem.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Computes auto-filled basic metadata fields from the post body, top image,
 * site configuration, and user override flags.
 *
 * @param {Object} params
 * @param {string} [params.bodyText=""]
 * @param {string} [params.topImageSrc=""]
 * @param {Object} [params.currentMeta={}]
 * @param {Object|null} [params.siteConfig=null]
 * @param {string} [params.pathname="/"]
 * @param {string} [params.today] - YYYY-MM-DD override for deterministic testing
 * @param {{ title?: boolean, desc?: boolean, authorName?: boolean, date?: boolean }} [params.edited={}]
 * @returns {Object} Merged metadata object suitable for `applyPageMeta()` + auto tracking flags
 */
export function deriveSocialMetaDefaults({
  bodyText = "",
  topImageSrc = "",
  currentMeta = {},
  siteConfig = null,
  pathname = "/",
  today = new Date().toISOString().split("T")[0],
  edited = {},
} = {}) {
  const lines = String(bodyText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const firstLine = lines[0] || "";
  const autoTitle = truncateSmart(firstLine, 80) || deriveFallbackTitleFromPath(pathname);

  const restLines = lines.slice(1).join(" ");
  const excerptSource = restLines || String(bodyText || "").replace(/\s+/g, " ").trim();
  const autoDesc = truncateSmart(excerptSource, 160);

  const autoAuthor =
    String(
      siteConfig?.jsonLd?.author?.name ||
        siteConfig?.jsonLd?.publisher?.name ||
        ""
    ).trim();

  const autoDate = today;

  const baseTitle = edited.title
    ? String(currentMeta.title || "")
    : autoTitle || String(currentMeta.title || "");

  const baseDesc = edited.desc
    ? String(currentMeta.desc || "")
    : autoDesc || String(currentMeta.desc || "");

  const baseAuthor = edited.authorName
    ? String(currentMeta.authorName || "")
    : String(currentMeta.authorName || "").trim() || autoAuthor;

  const baseDate = edited.date
    ? String(currentMeta.date || "")
    : String(currentMeta.date || "").trim() || autoDate;

  const resolvedTopImg = String(topImageSrc || "").trim();
  const nextImage = resolvedTopImg || String(currentMeta.image || "").trim();

  const resolvedBase = resolveCanonicalBaseUrl(siteConfig);
  const cleanPath = String(pathname || "/").startsWith("/")
    ? String(pathname || "/")
    : `/${String(pathname || "")}`;
  const canonical =
    String(currentMeta.canonical || "").trim() ||
    (resolvedBase ? `${resolvedBase.replace(/\/$/, "")}${cleanPath}` : "");

  const existingType = String(currentMeta.type || "").trim();
  const type =
    !existingType || existingType === "WebPage" ? "BlogPosting" : existingType;

  const twCard =
    String(currentMeta.twCard || "").trim() ||
    (nextImage ? "summary_large_image" : "summary");

  return {
    ...currentMeta,
    title: baseTitle,
    desc: baseDesc,
    authorName: baseAuthor,
    date: baseDate,
    image: nextImage,
    ogImage: resolvedTopImg || String(currentMeta.ogImage || "").trim() || nextImage,
    canonical,
    type,
    twCard,
    _auto: {
      title: autoTitle,
      desc: autoDesc,
      authorName: autoAuthor,
      date: autoDate,
    },
  };
}
