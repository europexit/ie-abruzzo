/**
 * @file headEditorCore.js
 * @module woosh/cms/lib/headEditorCore
 * @description Pure logic, DOM serialization, and autofill similarity scanner for the
 * generic `<head>` editor (`<woosh-head-editor>`). Zero external dependencies.
 * @license AGPL-3.0-only
 */

import { buildUnifiedSchemaGraph, resolveCanonicalBaseUrl } from "./syncMetadata.js";
import { isLocalOrPrivateOrigin } from "../../lib/utils.js";
import { extractBreadcrumbItems } from "./breadcrumbJsonLd.js";

export const VOID_HEAD_TAGS = new Set([
  "meta",
  "link",
  "base",
  "img",
  "br",
  "hr",
  "input",
  "wbr",
  "area",
  "col",
  "embed",
  "param",
  "source",
  "track",
]);

export const RAW_TEXT_HEAD_TAGS = new Set(["title", "script", "style", "textarea"]);

const RUNTIME_ARTIFACT_IDS = new Set([
  "woosh-structural-fallback-css",
  "pagemesh-search-structural-style",
  "woosh-block-editor-global-styles",
  "woosh-form-editor-global-styles",
]);

let _nextBlockSeq = 1;

/**
 * Generates a unique in-memory ID for a head block.
 * @returns {string}
 */
export function createHeadBlockId() {
  return `hb-${_nextBlockSeq++}`;
}

/**
 * Resets block ID counter (mainly for deterministic tests).
 * @param {number} [start=1]
 */
export function resetHeadBlockSeq(start = 1) {
  _nextBlockSeq = start;
}

/**
 * Checks whether a `<head>` child element is a transient CMS/runtime artifact
 * that should NOT be edited or persisted as page source.
 * @param {Element} el
 * @returns {boolean}
 */
export function isRuntimeHeadArtifact(el) {
  if (!el || el.nodeType !== 1) return false;
  if (typeof el.hasAttribute === "function" && el.hasAttribute("data-woosh-artifact")) {
    return true;
  }
  const id = el.id || (typeof el.getAttribute === "function" ? el.getAttribute("id") : "") || "";
  if (RUNTIME_ARTIFACT_IDS.has(id)) return true;
  return false;
}

/**
 * Checks whether a tag is a void HTML element.
 * @param {string} tag
 * @returns {boolean}
 */
export function isVoidHeadTag(tag) {
  return VOID_HEAD_TAGS.has(String(tag || "").trim().toLowerCase());
}

/**
 * Checks whether a tag stores raw text rather than parsed child HTML elements.
 * @param {string} tag
 * @returns {boolean}
 */
export function isRawTextHeadTag(tag) {
  return RAW_TEXT_HEAD_TAGS.has(String(tag || "").trim().toLowerCase());
}

/**
 * Normalizes an attribute array, removing empty keys and preserving order.
 * @param {Array<{ name: string, value: string }>} attrs
 * @returns {Array<{ name: string, value: string }>}
 */
export function normalizeAttrs(attrs = []) {
  const seen = new Set();
  const result = [];
  for (const item of attrs) {
    const name = String(item?.name || "").trim();
    if (!name || name.startsWith("data-woosh-artifact")) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push({ name, value: String(item?.value ?? "") });
  }
  return result;
}

/**
 * Creates a cloned HeadBlock object.
 * @param {Partial<HeadBlock>} data
 * @returns {HeadBlock}
 */
export function createHeadBlock(data = {}) {
  const tag = String(data.tag || "meta").trim().toLowerCase() || "meta";
  return {
    id: data.id || createHeadBlockId(),
    tag,
    attrs: normalizeAttrs(data.attrs || []),
    innerHTML: isVoidHeadTag(tag) ? "" : String(data.innerHTML ?? ""),
  };
}

/**
 * Deep-clones an array of HeadBlocks (preserving IDs).
 * @param {Array<HeadBlock>} blocks
 * @returns {Array<HeadBlock>}
 */
export function cloneHeadBlocks(blocks = []) {
  return blocks.map((b) => ({
    id: b.id,
    tag: b.tag,
    attrs: (b.attrs || []).map((a) => ({ name: a.name, value: a.value })),
    innerHTML: b.innerHTML || "",
  }));
}

/**
 * Gets an attribute value from a HeadBlock (case-insensitive).
 * @param {HeadBlock} block
 * @param {string} attrName
 * @returns {string}
 */
export function getBlockAttribute(block, attrName) {
  if (!block || !Array.isArray(block.attrs)) return "";
  const target = String(attrName || "").trim().toLowerCase();
  const found = block.attrs.find((a) => a.name.toLowerCase() === target);
  return found ? found.value : "";
}

/**
 * Returns a new HeadBlock with the specified attribute set/updated (or removed if `remove=true`).
 * @param {HeadBlock} block
 * @param {string} attrName
 * @param {string} value
 * @param {{ remove?: boolean }} [opts]
 * @returns {HeadBlock}
 */
export function setBlockAttribute(block, attrName, value, opts = {}) {
  const name = String(attrName || "").trim();
  if (!name) return block;
  const lower = name.toLowerCase();
  const nextAttrs = (block.attrs || []).map((a) => ({ ...a }));
  const idx = nextAttrs.findIndex((a) => a.name.toLowerCase() === lower);

  if (opts.remove) {
    if (idx !== -1) nextAttrs.splice(idx, 1);
  } else if (idx !== -1) {
    nextAttrs[idx].value = String(value ?? "");
  } else {
    nextAttrs.push({ name, value: String(value ?? "") });
  }

  return {
    ...block,
    attrs: nextAttrs,
  };
}

/**
 * Checks whether a HeadBlock represents a JSON-LD `<script type="application/ld+json">` tag.
 * @param {HeadBlock} block
 * @returns {boolean}
 */
export function isJsonLdBlock(block) {
  if (!block || block.tag !== "script") return false;
  return getBlockAttribute(block, "type").trim().toLowerCase() === "application/ld+json";
}

/**
 * Validates a JSON-LD text string.
 * @param {string} text
 * @returns {{ valid: boolean, parsed: any, error: string|null }}
 */
export function validateJsonLdText(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return { valid: false, parsed: null, error: "JSON-LD block is empty." };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") {
      return { valid: false, parsed: null, error: "JSON-LD root must be a JSON object or array." };
    }
    return { valid: true, parsed, error: null };
  } catch (err) {
    return { valid: false, parsed: null, error: err?.message || "Invalid JSON syntax." };
  }
}

/**
 * Extracts HeadBlock array and `html[lang]` from a DOM Document.
 * @param {Document} doc
 * @returns {{ htmlLang: string, blocks: Array<HeadBlock> }}
 */
export function extractHeadBlocksFromDocument(doc) {
  if (!doc || !doc.head) {
    return { htmlLang: "", blocks: [] };
  }
  const htmlLang = doc.documentElement?.getAttribute("lang") || "";
  const blocks = [];

  Array.from(doc.head.children).forEach((el) => {
    if (isRuntimeHeadArtifact(el)) return;
    const tag = el.tagName.toLowerCase();
    const attrs = Array.from(el.attributes || []).map((a) => ({
      name: a.name,
      value: a.value,
    }));
    const innerHTML = isVoidHeadTag(tag)
      ? ""
      : isRawTextHeadTag(tag)
        ? el.textContent || ""
        : el.innerHTML || "";

    blocks.push(
      createHeadBlock({
        tag,
        attrs,
        innerHTML,
      })
    );
  });

  return { htmlLang, blocks };
}

/**
 * Escapes HTML attribute value for serialization.
 * @param {string} val
 * @returns {string}
 */
function escapeAttrValue(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Escapes text content for `<title>`.
 * @param {string} val
 * @returns {string}
 */
function escapeTitleText(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Serializes a single HeadBlock into an HTML tag string.
 * @param {HeadBlock} block
 * @returns {string}
 */
export function serializeBlockToHtml(block) {
  if (!block || !block.tag) return "";
  const tag = String(block.tag).trim().toLowerCase();
  const attrParts = (block.attrs || [])
    .filter((a) => a.name && a.name.trim())
    .map((a) => {
      const name = a.name.trim();
      if (a.value === "" && ["defer", "async", "nomodule", "disabled"].includes(name.toLowerCase())) {
        return name;
      }
      return `${name}="${escapeAttrValue(a.value)}"`;
    });

  const openTag = attrParts.length > 0 ? `<${tag} ${attrParts.join(" ")}>` : `<${tag}>`;

  if (isVoidHeadTag(tag)) {
    return openTag;
  }

  let body = String(block.innerHTML ?? "");
  if (tag === "title") {
    body = escapeTitleText(body);
  } else if (tag === "script") {
    body = body.replace(/<\/script/gi, "<\\/script");
  }
  return `${openTag}${body}</${tag}>`;
}

/**
 * Serializes an array of HeadBlocks into formatted HTML suitable for `<head>` editing.
 * @param {Array<HeadBlock>} blocks
 * @returns {string}
 */
export function serializeBlocksToHeadHtml(blocks = []) {
  return blocks.map((b) => serializeBlockToHtml(b)).filter(Boolean).join("\n");
}

/**
 * Parses a raw HTML `<head>` fragment into an array of HeadBlocks using DOMParser.
 * @param {string} htmlString
 * @param {typeof DOMParser} [ParserClass]
 * @returns {Array<HeadBlock>}
 */
export function parseHeadHtmlToBlocks(htmlString, ParserClass = typeof DOMParser !== "undefined" ? DOMParser : null) {
  if (!ParserClass) {
    throw new Error("DOMParser is required to parse raw head HTML.");
  }
  const parser = new ParserClass();
  const doc = parser.parseFromString(`<!DOCTYPE html><html><head>${htmlString || ""}</head><body></body></html>`, "text/html");
  const { blocks } = extractHeadBlocksFromDocument(doc);
  return blocks;
}

/**
 * Builds a real DOM Element from a HeadBlock in the target Document.
 * @param {Document} doc
 * @param {HeadBlock} block
 * @returns {Element}
 */
export function buildElementFromHeadBlock(doc, block) {
  const tag = String(block.tag || "meta").trim().toLowerCase() || "meta";
  const el = doc.createElement(tag);
  for (const attr of block.attrs || []) {
    const name = String(attr.name || "").trim();
    if (!name) continue;
    try {
      el.setAttribute(name, String(attr.value ?? ""));
    } catch {
      // Ignore invalid attribute names gracefully
    }
  }
  if (!isVoidHeadTag(tag)) {
    if (isRawTextHeadTag(tag)) {
      el.textContent = String(block.innerHTML ?? "");
    } else {
      el.innerHTML = String(block.innerHTML ?? "");
    }
  }
  return el;
}

/**
 * Applies an array of HeadBlocks and `htmlLang` back to a DOM Document's `<head>`,
 * preserving any runtime CMS/style artifacts (`isRuntimeHeadArtifact`).
 * @param {Document} doc
 * @param {Array<HeadBlock>} blocks
 * @param {string} [htmlLang]
 */
export function applyHeadBlocksToDocument(doc, blocks, htmlLang = undefined) {
  if (!doc || !doc.head) return;

  if (typeof htmlLang === "string" && doc.documentElement) {
    const trimmedLang = htmlLang.trim();
    if (trimmedLang) {
      doc.documentElement.setAttribute("lang", trimmedLang);
    } else {
      doc.documentElement.removeAttribute("lang");
    }
  }

  const artifacts = [];
  const children = Array.from(doc.head.childNodes);
  for (const node of children) {
    if (node.nodeType === 1 && isRuntimeHeadArtifact(node)) {
      artifacts.push(node);
    } else {
      node.remove();
    }
  }

  for (const block of blocks) {
    const el = buildElementFromHeadBlock(doc, block);
    doc.head.appendChild(doc.createTextNode("\n    "));
    doc.head.appendChild(el);
  }
  doc.head.appendChild(doc.createTextNode("\n"));

  for (const artifact of artifacts) {
    doc.head.appendChild(artifact);
  }
}

/**
 * Produces a concise human-readable descriptor for a HeadBlock in the outline list.
 * @param {HeadBlock} block
 * @returns {{ tag: string, badge: string, title: string, subtitle: string, isJsonLd: boolean, isEmpty: boolean }}
 */
export function describeHeadBlock(block) {
  const tag = (block?.tag || "meta").toLowerCase();
  const jsonLd = isJsonLdBlock(block);

  if (tag === "title") {
    const val = (block.innerHTML || "").trim();
    return {
      tag,
      badge: "TITLE",
      title: "<title>",
      subtitle: val || "(empty title)",
      isJsonLd: false,
      isEmpty: !val,
    };
  }

  if (tag === "meta") {
    const charset = getBlockAttribute(block, "charset");
    const name = getBlockAttribute(block, "name");
    const prop = getBlockAttribute(block, "property");
    const httpEquiv = getBlockAttribute(block, "http-equiv");
    const itemprop = getBlockAttribute(block, "itemprop");
    const content = getBlockAttribute(block, "content");

    if (charset) {
      return {
        tag,
        badge: "META",
        title: `meta[charset="${charset}"]`,
        subtitle: "Document character encoding",
        isJsonLd: false,
        isEmpty: false,
      };
    }

    const keyAttr = name
      ? `name="${name}"`
      : prop
        ? `property="${prop}"`
        : httpEquiv
          ? `http-equiv="${httpEquiv}"`
          : itemprop
            ? `itemprop="${itemprop}"`
            : "(no key)";

    return {
      tag,
      badge: prop ? "OG/META" : "META",
      title: `meta[${keyAttr}]`,
      subtitle: content ? content : "(empty content)",
      isJsonLd: false,
      isEmpty: !content.trim(),
    };
  }

  if (tag === "link") {
    const rel = getBlockAttribute(block, "rel");
    const href = getBlockAttribute(block, "href");
    const type = getBlockAttribute(block, "type");
    const title = rel ? `link[rel="${rel}"]` : type ? `link[type="${type}"]` : "<link>";
    return {
      tag,
      badge: "LINK",
      title,
      subtitle: href || "(empty href)",
      isJsonLd: false,
      isEmpty: !href.trim(),
    };
  }

  if (tag === "base") {
    const href = getBlockAttribute(block, "href");
    return {
      tag,
      badge: "BASE",
      title: "<base>",
      subtitle: href || "(empty href)",
      isJsonLd: false,
      isEmpty: !href.trim(),
    };
  }

  if (jsonLd) {
    const validation = validateJsonLdText(block.innerHTML);
    let summary = "(invalid or empty JSON-LD)";
    if (validation.valid && validation.parsed) {
      const p = validation.parsed;
      if (Array.isArray(p["@graph"])) {
        const types = p["@graph"].map((n) => n?.["@type"]).filter(Boolean);
        summary = types.length ? `@graph: ${types.join(", ")}` : `@graph (${p["@graph"].length} nodes)`;
      } else if (p["@type"]) {
        summary = `@type: ${p["@type"]}${p.headline || p.name ? ` · ${p.headline || p.name}` : ""}`;
      } else {
        summary = "Valid JSON-LD object";
      }
    }
    const id = getBlockAttribute(block, "id");
    return {
      tag,
      badge: "JSON-LD",
      title: id ? `script#${id}` : 'script[type="application/ld+json"]',
      subtitle: summary,
      isJsonLd: true,
      isEmpty: !block.innerHTML.trim(),
    };
  }

  if (tag === "script") {
    const src = getBlockAttribute(block, "src");
    const type = getBlockAttribute(block, "type");
    const id = getBlockAttribute(block, "id");
    const title = src
      ? `script[src]`
      : id
        ? `script#${id}`
        : type
          ? `script[type="${type}"]`
          : "<script>";
    const snippet = src || (block.innerHTML || "").replace(/\s+/g, " ").trim().slice(0, 60) || "(empty script)";
    return {
      tag,
      badge: "SCRIPT",
      title,
      subtitle: snippet,
      isJsonLd: false,
      isEmpty: !src && !(block.innerHTML || "").trim(),
    };
  }

  if (tag === "style") {
    const id = getBlockAttribute(block, "id");
    const snippet = (block.innerHTML || "").replace(/\s+/g, " ").trim().slice(0, 60) || "(empty style)";
    return {
      tag,
      badge: "STYLE",
      title: id ? `style#${id}` : "<style>",
      subtitle: snippet,
      isJsonLd: false,
      isEmpty: !(block.innerHTML || "").trim(),
    };
  }

  const id = getBlockAttribute(block, "id");
  const snippet = (block.innerHTML || "").replace(/\s+/g, " ").trim().slice(0, 60);
  return {
    tag,
    badge: tag.toUpperCase(),
    title: id ? `${tag}#${id}` : `<${tag}>`,
    subtitle: snippet || "(custom head element)",
    isJsonLd: false,
    isEmpty: false,
  };
}

/**
 * Returns preset HeadBlock templates for quick creation.
 * @param {string} presetKey
 * @param {{ defaultUrl?: string }} [ctx]
 * @returns {HeadBlock}
 */
export function createPresetHeadBlock(presetKey, ctx = {}) {
  switch (presetKey) {
    case "meta-name":
      return createHeadBlock({
        tag: "meta",
        attrs: [
          { name: "name", value: "description" },
          { name: "content", value: "" },
        ],
      });
    case "meta-property":
      return createHeadBlock({
        tag: "meta",
        attrs: [
          { name: "property", value: "og:title" },
          { name: "content", value: "" },
        ],
      });
    case "meta-robots":
      return createHeadBlock({
        tag: "meta",
        attrs: [
          { name: "name", value: "robots" },
          { name: "content", value: "index, follow" },
        ],
      });
    case "link-canonical":
      return createHeadBlock({
        tag: "link",
        attrs: [
          { name: "rel", value: "canonical" },
          { name: "href", value: ctx.defaultUrl || "" },
        ],
      });
    case "link-up":
      return createHeadBlock({
        tag: "link",
        attrs: [
          { name: "rel", value: "up" },
          { name: "href", value: "../index.html" },
          { name: "title", value: "" },
        ],
      });
    case "link-rel":
      return createHeadBlock({
        tag: "link",
        attrs: [
          { name: "rel", value: "alternate" },
          { name: "href", value: "" },
        ],
      });
    case "title":
      return createHeadBlock({
        tag: "title",
        attrs: [],
        innerHTML: "",
      });
    case "jsonld":
      return createHeadBlock({
        tag: "script",
        attrs: [
          { name: "type", value: "application/ld+json" },
          { name: "id", value: "woosh-jsonld-graph" },
        ],
        innerHTML: JSON.stringify(
          {
            "@context": "https://schema.org",
            "@type": "WebPage",
            headline: "",
            description: "",
          },
          null,
          2
        ),
      });
    case "base":
      return createHeadBlock({
        tag: "base",
        attrs: [{ name: "href", value: "/" }],
      });
    case "script-src":
      return createHeadBlock({
        tag: "script",
        attrs: [{ name: "src", value: "" }],
        innerHTML: "",
      });
    case "style":
      return createHeadBlock({
        tag: "style",
        attrs: [],
        innerHTML: "",
      });
    default:
      return createHeadBlock({
        tag: "meta",
        attrs: [
          { name: "name", value: "" },
          { name: "content", value: "" },
        ],
      });
  }
}

/**
 * Extracts lightweight page content hints (H1, first paragraph, images, dates)
 * from a live or parsed Document for Autofill suggestions.
 * @param {Document} doc
 * @param {string} [urlStr=""]
 * @returns {{ url: string, pathname: string, h1: string, firstParagraph: string, images: Array<{ src: string, alt: string }>, times: Array<string> }}
 */
export function extractPageContext(doc, urlStr = "") {
  const ctx = {
    url: urlStr || "",
    pathname: "/",
    h1: "",
    firstParagraph: "",
    images: [],
    times: [],
  };

  if (urlStr) {
    try {
      ctx.pathname = new URL(urlStr, "http://localhost").pathname || "/";
    } catch {
      ctx.pathname = "/";
    }
  }

  if (!doc || !doc.body) return ctx;

  const mainRoot = doc.querySelector("block-editor, main, article") || doc.body;
  const h1 = mainRoot.querySelector("h1") || doc.querySelector("h1");
  if (h1) ctx.h1 = (h1.textContent || "").replace(/\s+/g, " ").trim();

  const paragraphs = Array.from(mainRoot.querySelectorAll("p"));
  for (const p of paragraphs) {
    if (p.closest("nav, header, footer, aside")) continue;
    const text = (p.textContent || "").replace(/\s+/g, " ").trim();
    if (text.length >= 20) {
      ctx.firstParagraph = text.length > 160 ? text.slice(0, 157).trimEnd() + "..." : text;
      break;
    }
  }

  const seenSrc = new Set();
  doc.querySelectorAll("img[src]").forEach((img) => {
    const rawSrc = (img.getAttribute("src") || "").trim();
    if (!rawSrc || rawSrc.startsWith("data:") || seenSrc.has(rawSrc)) return;
    seenSrc.add(rawSrc);
    ctx.images.push({
      src: rawSrc,
      alt: (img.getAttribute("alt") || "").trim(),
    });
  });

  doc.querySelectorAll("time[datetime]").forEach((t) => {
    const dt = (t.getAttribute("datetime") || "").trim();
    if (dt && !ctx.times.includes(dt)) ctx.times.push(dt);
  });

  return ctx;
}

// ── Semantic Metadata Grouping & Similarity Scanner ────────────────────────

const SEMANTIC_GROUPS = {
  title: [
    "title",
    "og:title",
    "twitter:title",
    "dc.title",
    "site-title",
    "application-name",
    "headline",
    "name",
  ],
  description: [
    "description",
    "og:description",
    "twitter:description",
    "dc.description",
    "site-description",
    "summary",
  ],
  image: [
    "og:image",
    "og:image:url",
    "og:image:secure_url",
    "twitter:image",
    "twitter:image:src",
    "image",
    "thumbnail",
    "icon",
    "shortcut icon",
    "apple-touch-icon",
  ],
  url: ["canonical", "og:url", "twitter:url", "url", "mainentityofpage", "base"],
  author: ["author", "article:author", "twitter:creator", "creator", "dc.creator", "publisher"],
  date: [
    "date",
    "article:published_time",
    "article:modified_time",
    "datepublished",
    "datemodified",
    "dc.date",
    "pubdate",
  ],
  type: ["og:type", "twitter:card", "type", "@type"],
  lang: ["lang", "og:locale", "inlanguage", "content-language", "dc.language"],
  keywords: ["keywords", "article:tag", "news_keywords", "tags"],
  section: ["article:section", "category", "section"],
  up: ["up", "prev", "parent"],
  robots: ["robots", "googlebot"],
};

function getBlockSemanticKey(block, targetAttr = null) {
  if (!block) return "";
  const tag = block.tag.toLowerCase();
  if (tag === "title") return "title";
  if (tag === "base") return "base";
  if (isJsonLdBlock(block)) return "jsonld";
  if (tag === "meta") {
    const key =
      getBlockAttribute(block, "name") ||
      getBlockAttribute(block, "property") ||
      getBlockAttribute(block, "http-equiv") ||
      getBlockAttribute(block, "itemprop") ||
      "";
    return key.trim().toLowerCase();
  }
  if (tag === "link") {
    if (targetAttr === "title") return "title";
    return (getBlockAttribute(block, "rel") || "").trim().toLowerCase();
  }
  if (tag === "script") {
    return getBlockAttribute(block, "src") ? "script:src" : "script";
  }
  return tag;
}

function findSemanticGroupsForKey(key) {
  const norm = String(key || "").trim().toLowerCase();
  if (!norm) return [];
  const groups = [];
  for (const [group, keys] of Object.entries(SEMANTIC_GROUPS)) {
    if (keys.includes(norm)) {
      groups.push(group);
    }
  }
  if (groups.length === 0) {
    // Strip namespace prefix like "og:", "twitter:", "article:", "dc."
    const stripped = norm.replace(/^[a-z0-9-]+[:.]/, "");
    for (const [group, keys] of Object.entries(SEMANTIC_GROUPS)) {
      if (keys.includes(stripped) || group === stripped) {
        groups.push(group);
      }
    }
  }
  return groups;
}

function tokenizeMetaKey(key) {
  return String(key || "")
    .toLowerCase()
    .split(/[:._\-\s/]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Extracts scalar values from any JSON-LD object/graph for autofill scanning.
 * @param {string} jsonText
 * @returns {Array<{ key: string, value: string }>}
 */
function extractJsonLdScalars(jsonText) {
  const validation = validateJsonLdText(jsonText);
  if (!validation.valid || !validation.parsed) return [];
  const entries = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "@context" || k === "@id") continue;
      if (typeof v === "string" && v.trim()) {
        entries.push({ key: k.toLowerCase(), value: v.trim() });
      } else if (v && typeof v === "object") {
        if (k === "author" && typeof v.name === "string" && v.name.trim()) {
          entries.push({ key: "author", value: v.name.trim() });
        } else if (k === "publisher" && typeof v.name === "string" && v.name.trim()) {
          entries.push({ key: "publisher", value: v.name.trim() });
        } else if (k === "image" && typeof v.url === "string" && v.url.trim()) {
          entries.push({ key: "image", value: v.url.trim() });
        } else if (k === "logo" && typeof v.url === "string" && v.url.trim()) {
          entries.push({ key: "image", value: v.url.trim() });
        } else if (k === "@graph") {
          visit(v);
        }
      }
    }
  };
  visit(validation.parsed);
  return entries;
}

/**
 * Derives a metadata summary object from an array of HeadBlocks, compatible with
 * `buildUnifiedSchemaGraph`.
 * @param {Array<HeadBlock>} blocks
 * @param {string} [htmlLang=""]
 * @returns {Object}
 */
export function buildMetaSummaryFromBlocks(blocks = [], htmlLang = "") {
  const getMeta = (attr, val) => {
    const match = blocks.find(
      (b) => b.tag === "meta" && getBlockAttribute(b, attr).toLowerCase() === val.toLowerCase()
    );
    return match ? getBlockAttribute(match, "content").trim() : "";
  };
  const getLink = (rel) => {
    const match = blocks.find(
      (b) => b.tag === "link" && getBlockAttribute(b, "rel").toLowerCase() === rel.toLowerCase()
    );
    return match ? getBlockAttribute(match, "href").trim() : "";
  };

  const titleBlock = blocks.find((b) => b.tag === "title");
  const title = (titleBlock?.innerHTML || "").trim() || getMeta("property", "og:title") || getMeta("name", "twitter:title");
  const desc = getMeta("name", "description") || getMeta("property", "og:description") || getMeta("name", "twitter:description");
  const image = getMeta("property", "og:image") || getMeta("name", "twitter:image") || getMeta("property", "twitter:image");
  const authorName = getMeta("name", "author") || getMeta("property", "article:author");
  const date = getMeta("property", "article:published_time") || getMeta("name", "date");
  const canonical = getLink("canonical") || getMeta("property", "og:url") || getMeta("name", "twitter:url");
  const ogType = getMeta("property", "og:type");

  let type = ogType === "article" ? "Article" : "WebPage";
  let authorType = "Person";
  let breadcrumbList = [];
  const isType = (node, name) => {
    const t = node?.["@type"];
    return Array.isArray(t) ? t.includes(name) : t === name;
  };
  const ldBlock = blocks.find((b) => isJsonLdBlock(b));
  if (ldBlock) {
    const { valid, parsed } = validateJsonLdText(ldBlock.innerHTML);
    if (valid && parsed) {
      breadcrumbList = extractBreadcrumbItems(parsed);
      const pageNode = Array.isArray(parsed["@graph"])
        ? parsed["@graph"].find(
            (n) =>
              n &&
              !isType(n, "WebSite") &&
              !isType(n, "Organization") &&
              !isType(n, "BreadcrumbList")
          ) || parsed["@graph"].find((n) => n && isType(n, "WebPage"))
        : isType(parsed, "BreadcrumbList")
          ? null
          : parsed;
      if (pageNode?.["@type"]) type = pageNode["@type"];
      if (pageNode?.author?.["@type"]) authorType = pageNode.author["@type"];
    }
  }

  const upMatch = blocks.find(
    (b) => b.tag === "link" && getBlockAttribute(b, "rel").toLowerCase().split(/\s+/).includes("up")
  );
  const upTitle = upMatch ? getBlockAttribute(upMatch, "title").trim() : "";

  return {
    title,
    desc,
    image,
    type,
    authorName,
    authorType,
    date,
    lang: htmlLang || "en",
    canonical,
    up: getLink("up"),
    upTitle,
    breadcrumbList,
  };
}

/**
 * Merges current `<head>` metadata values into an existing JSON-LD string (or creates a new Schema.org object/graph),
 * returning pretty-printed JSON suitable for inserting into a `<script type="application/ld+json">` innerHTML block.
 * @param {string} existingJsonText
 * @param {Array<HeadBlock>} blocks
 * @param {string} [htmlLang=""]
 * @param {Object|null} [siteConfig=null]
 * @returns {string}
 */
export function mergeHeadValuesIntoJsonLd(existingJsonText, blocks = [], htmlLang = "", siteConfig = null) {
  const meta = buildMetaSummaryFromBlocks(blocks, htmlLang);
  const { valid, parsed } = validateJsonLdText(existingJsonText);
  if (!valid || !parsed) {
    return JSON.stringify(buildUnifiedSchemaGraph(meta, siteConfig), null, 2);
  }

  const isType = (node, name) => {
    const t = node?.["@type"];
    return Array.isArray(t) ? t.includes(name) : t === name;
  };
  const clone = JSON.parse(JSON.stringify(parsed));
  let targetNode = clone;
  if (Array.isArray(clone["@graph"])) {
    targetNode =
      clone["@graph"].find(
        (n) =>
          n &&
          !isType(n, "WebSite") &&
          !isType(n, "Organization") &&
          !isType(n, "BreadcrumbList")
      ) ||
      clone["@graph"].find((n) => n && isType(n, "WebPage")) ||
      clone["@graph"][0];
  }

  if (targetNode && typeof targetNode === "object") {
    if (meta.title && !targetNode.headline) targetNode.headline = meta.title;
    if (meta.title && !targetNode.name) targetNode.name = meta.title;
    if (meta.desc && !targetNode.description) targetNode.description = meta.desc;
    if (meta.image && !targetNode.image) targetNode.image = meta.image;
    if (meta.date && !targetNode.datePublished) targetNode.datePublished = meta.date;
    if (meta.lang && !targetNode.inLanguage) targetNode.inLanguage = meta.lang;
    if (meta.canonical) {
      if (Array.isArray(clone["@graph"])) {
        if (!targetNode.url) targetNode.url = meta.canonical;
      } else if (!targetNode.mainEntityOfPage && !targetNode.url) {
        targetNode.mainEntityOfPage = meta.canonical;
      }
    }
    if (meta.authorName && !targetNode.author) {
      targetNode.author = {
        "@type": meta.authorType || "Person",
        name: meta.authorName,
      };
    }
  }

  return JSON.stringify(clone, null, 2);
}

/**
 * Scans current `<head>`, page content, site config, and scanned site pages for
 * similar metadata values and returns ranked autofill candidates for the user to pick from.
 *
 * @param {Object} options
 * @param {HeadBlock} options.block - Active HeadBlock being edited.
 * @param {string|null} [options.targetAttr=null] - Specific attribute being filled (e.g. "content", "href", "name", "property", "rel"), or null for default target.
 * @param {Array<HeadBlock>} [options.blocks=[]] - All current HeadBlocks.
 * @param {string} [options.htmlLang=""] - Current `<html lang>`.
 * @param {Object} [options.pageContext=null] - Page content context from `extractPageContext`.
 * @param {Object} [options.siteConfig=null] - Site configuration object.
 * @param {Array<Object>} [options.sitePages=[]] - Scanned pages with `{ path, title, description, up, headTags }`.
 * @returns {Array<{ id: string, value: string, targetAttr: string|null, source: string, matchLabel: string, score: number }>}
 */
export function scanAutofillCandidates({
  block,
  targetAttr = null,
  blocks = [],
  htmlLang = "",
  pageContext = null,
  siteConfig = null,
  sitePages = [],
} = {}) {
  if (!block) return [];

  const tag = block.tag.toLowerCase();
  const resolvedTargetAttr =
    targetAttr !== null && targetAttr !== undefined
      ? targetAttr
      : isVoidHeadTag(tag)
        ? tag === "link" || tag === "base"
          ? "href"
          : "content"
        : null;

  const candidates = [];
  const pushCandidate = (value, source, matchLabel, score, overrideAttr = resolvedTargetAttr) => {
    const valStr = String(value ?? "").trim();
    if (!valStr) return;
    candidates.push({
      id: `${overrideAttr || "inner"}::${valStr}::${source}`,
      value: valStr,
      targetAttr: overrideAttr,
      source,
      matchLabel,
      score,
    });
  };

  // ── Special case: Filling attribute KEY (`name`, `property`, `rel`) ──
  if (
    resolvedTargetAttr &&
    ["name", "property", "rel"].includes(resolvedTargetAttr.toLowerCase())
  ) {
    const keyAttr = resolvedTargetAttr.toLowerCase();
    const commonKeys =
      keyAttr === "name"
        ? [
            "description",
            "keywords",
            "author",
            "robots",
            "twitter:card",
            "twitter:title",
            "twitter:description",
            "twitter:image",
            "date",
            "color-scheme",
          ]
        : keyAttr === "property"
          ? [
              "og:title",
              "og:description",
              "og:image",
              "og:type",
              "og:url",
              "og:site_name",
              "article:published_time",
              "article:author",
              "article:section",
            ]
          : ["canonical", "up", "icon", "alternate", "stylesheet", "prev", "next"];

    // Scan keys used on other site pages first
    for (const page of sitePages || []) {
      for (const ht of page.headTags || []) {
        if (ht.tag === tag && ht.attrs) {
          const match = ht.attrs.find((a) => a.name.toLowerCase() === keyAttr);
          if (match?.value) {
            pushCandidate(
              match.value,
              `Site Page: ${page.path}`,
              `Existing ${tag}[${keyAttr}]`,
              95,
              resolvedTargetAttr
            );
          }
        }
      }
    }

    commonKeys.forEach((k, idx) => {
      pushCandidate(k, "Standard Vocabulary", `Common ${tag}[${keyAttr}]`, 70 - idx, resolvedTargetAttr);
    });

    return deduplicateAndSortCandidates(candidates);
  }

  // ── Special case: JSON-LD `<script type="application/ld+json">` innerHTML ──
  if (isJsonLdBlock(block) && resolvedTargetAttr === null) {
    const meta = buildMetaSummaryFromBlocks(blocks, htmlLang);
    try {
      const graphObj = buildUnifiedSchemaGraph(meta, siteConfig);
      pushCandidate(
        JSON.stringify(graphObj, null, 2),
        "Schema.org Builder",
        "Unified @graph (WebSite + Organization + Page from current <head>)",
        120,
        null
      );
    } catch {}

    if (block.innerHTML && block.innerHTML.trim()) {
      const merged = mergeHeadValuesIntoJsonLd(block.innerHTML, blocks, htmlLang, siteConfig);
      if (merged !== block.innerHTML.trim()) {
        pushCandidate(
          merged,
          "Current <head> Merge",
          "Enrich existing JSON-LD with current <head> metadata",
          115,
          null
        );
      }
    }

    for (const page of sitePages || []) {
      for (const ht of page.headTags || []) {
        if (
          ht.tag === "script" &&
          (ht.attrs || []).some(
            (a) => a.name.toLowerCase() === "type" && a.value.toLowerCase() === "application/ld+json"
          ) &&
          ht.text?.trim()
        ) {
          pushCandidate(
            ht.text.trim(),
            `Site Page: ${page.path}`,
            "JSON-LD block from peer page",
            85,
            null
          );
        }
      }
    }

    return deduplicateAndSortCandidates(candidates);
  }

  // ── General Metadata Value Scanner ──
  const semanticKey = getBlockSemanticKey(block, resolvedTargetAttr);
  const semanticGroups = findSemanticGroupsForKey(semanticKey);
  const keyTokens = tokenizeMetaKey(semanticKey);
  const currentValue =
    resolvedTargetAttr !== null
      ? getBlockAttribute(block, resolvedTargetAttr).trim()
      : (block.innerHTML || "").trim();

  // 1. Scan sibling elements in current `<head>`
  for (const other of blocks) {
    if (other.id === block.id) continue;
    const otherTag = other.tag.toLowerCase();

    if (isJsonLdBlock(other)) {
      const scalars = extractJsonLdScalars(other.innerHTML);
      for (const sc of scalars) {
        const scGroups = findSemanticGroupsForKey(sc.key);
        const groupOverlap = scGroups.some((g) => semanticGroups.includes(g));
        const tokenOverlap = tokenizeMetaKey(sc.key).some((t) => keyTokens.includes(t));
        if (groupOverlap || tokenOverlap) {
          pushCandidate(
            sc.value,
            "Current <head>",
            `JSON-LD "${sc.key}"`,
            groupOverlap ? 95 : 75
          );
        }
      }
      continue;
    }

    const otherKey = getBlockSemanticKey(other);
    const otherGroups = findSemanticGroupsForKey(otherKey);
    const otherVal =
      otherTag === "title"
        ? (other.innerHTML || "").trim()
        : otherTag === "link" || otherTag === "base"
          ? getBlockAttribute(other, "href").trim()
          : otherTag === "meta"
            ? getBlockAttribute(other, "content").trim()
            : otherTag === "script"
              ? getBlockAttribute(other, "src").trim() || (other.innerHTML || "").trim()
              : (other.innerHTML || "").trim();

    if (!otherVal) continue;

    const exactKeyMatch = semanticKey && otherKey && semanticKey === otherKey;
    const groupOverlap = otherGroups.some((g) => semanticGroups.includes(g));
    const otherTokens = tokenizeMetaKey(otherKey);
    const sharedTokens = keyTokens.filter((t) => otherTokens.includes(t));

    if (exactKeyMatch) {
      pushCandidate(otherVal, "Current <head>", `Duplicate ${describeHeadBlock(other).title}`, 105);
    } else if (groupOverlap) {
      pushCandidate(
        otherVal,
        "Current <head>",
        `Similar tag: ${describeHeadBlock(other).title}`,
        100
      );
    } else if (sharedTokens.length > 0) {
      pushCandidate(
        otherVal,
        "Current <head>",
        `Related (${sharedTokens.join(", ")}): ${describeHeadBlock(other).title}`,
        78
      );
    } else if (resolvedTargetAttr === "content" && otherTag === "meta" && otherVal.length <= 200) {
      // Lower-ranked general fallback from current head
      pushCandidate(otherVal, "Current <head>", `Other meta: ${describeHeadBlock(other).title}`, 25);
    }
  }

  // Also check <html lang> when filling lang-like tags
  if (semanticGroups.includes("lang") && htmlLang) {
    pushCandidate(htmlLang, "Current <html>", 'Attribute lang="..."', 102);
  }

  // 2. Scan scanned site pages (`sitePages`)
  for (const page of sitePages || []) {
    const pagePath = page.path || "";
    const isSamePage = pageContext?.pathname && pagePath === pageContext.pathname;

    // Match headTags captured from site pages
    for (const ht of page.headTags || []) {
      const htTag = String(ht.tag || "").toLowerCase();
      if (htTag === "script" && (ht.attrs || []).some((a) => a.name.toLowerCase() === "type" && a.value.toLowerCase() === "application/ld+json")) {
        const scalars = extractJsonLdScalars(ht.text || "");
        for (const sc of scalars) {
          const scGroups = findSemanticGroupsForKey(sc.key);
          if (scGroups.some((g) => semanticGroups.includes(g))) {
            pushCandidate(
              sc.value,
              `Site Page: ${pagePath}`,
              `JSON-LD "${sc.key}"`,
              isSamePage ? 50 : 82
            );
          }
        }
        continue;
      }

      const getHtAttr = (n) => (ht.attrs || []).find((a) => a.name.toLowerCase() === n)?.value || "";
      const htKey =
        htTag === "title"
          ? "title"
          : htTag === "base"
            ? "base"
            : htTag === "meta"
              ? (getHtAttr("name") || getHtAttr("property") || getHtAttr("http-equiv") || "").toLowerCase()
              : htTag === "link"
                ? getHtAttr("rel").toLowerCase()
                : "";
      const htVal =
        htTag === "title"
          ? (ht.text || "").trim()
          : htTag === "link" || htTag === "base"
            ? getHtAttr("href").trim()
            : htTag === "meta"
              ? getHtAttr("content").trim()
              : "";

      if (!htVal) continue;

      const exactKey = semanticKey && htKey && semanticKey === htKey;
      const htGroups = findSemanticGroupsForKey(htKey);
      const groupOverlap = htGroups.some((g) => semanticGroups.includes(g));
      const sharedTokens = keyTokens.filter((t) => tokenizeMetaKey(htKey).includes(t));

      if (exactKey) {
        pushCandidate(
          htVal,
          `Site Page: ${pagePath}`,
          `Same key (${htTag}[${htKey}])`,
          isSamePage ? 60 : 92
        );
      } else if (groupOverlap) {
        pushCandidate(
          htVal,
          `Site Page: ${pagePath}`,
          `Similar (${htTag}[${htKey}])`,
          isSamePage ? 50 : 76
        );
      } else if (sharedTokens.length > 0) {
        pushCandidate(
          htVal,
          `Site Page: ${pagePath}`,
          `Related (${sharedTokens.join(", ")})`,
          62
        );
      }
    }

    // Also use summary fields from siteScanner (`title`, `description`, `up`, `path`)
    if (semanticGroups.includes("title") && page.title) {
      pushCandidate(page.title, `Site Page: ${pagePath}`, "Page title", isSamePage ? 55 : 70);
    }
    if (semanticGroups.includes("description") && page.description) {
      pushCandidate(page.description, `Site Page: ${pagePath}`, "Page description", isSamePage ? 55 : 70);
    }
    if (semanticGroups.includes("up") && page.up) {
      pushCandidate(page.up, `Site Page: ${pagePath}`, 'Peer rel="up"', 84);
    }
    if (semanticGroups.includes("up") && pagePath && pagePath !== pageContext?.pathname) {
      if (pagePath.endsWith("/index.html") || pagePath === "/index.html") {
        pushCandidate(pagePath, "Site Structure", "Index page candidate", 74);
      }
    }
  }

  // 3. Scan Page Content (`pageContext`) & Site Config (`siteConfig`)
  if (semanticGroups.includes("title")) {
    if (pageContext?.h1) {
      pushCandidate(pageContext.h1, "Page Content", "Primary <h1> heading", 90);
    }
    if (siteConfig?.name?.title) {
      pushCandidate(siteConfig.name.title, "Site Config", "Global site title", 68);
    }
  }

  if (semanticGroups.includes("description")) {
    if (pageContext?.firstParagraph) {
      pushCandidate(pageContext.firstParagraph, "Page Content", "First body paragraph excerpt", 88);
    }
    if (siteConfig?.name?.description) {
      pushCandidate(siteConfig.name.description, "Site Config", "Global site description", 66);
    }
  }

  if (semanticGroups.includes("image")) {
    for (const img of pageContext?.images || []) {
      const label = img.alt ? `Page <img> (alt: "${img.alt.slice(0, 30)}")` : "Page <img> src";
      pushCandidate(img.src, "Page Content", label, 89);
    }
    const pubLogo = siteConfig?.jsonLd?.publisher?.logo;
    const logoUrl = typeof pubLogo === "string" ? pubLogo : pubLogo?.url;
    if (logoUrl) {
      pushCandidate(logoUrl, "Site Config", "Global publisher logo", 79);
    }
  }

  if (semanticGroups.includes("url")) {
    const resolvedBase = resolveCanonicalBaseUrl(siteConfig);
    const pathname = pageContext?.pathname || "/";
    if (resolvedBase) {
      const cleanBase = resolvedBase.replace(/\/$/, "");
      const cleanPath = pathname.startsWith("/") ? pathname : "/" + pathname;
      if (semanticKey === "base") {
        pushCandidate(cleanBase + "/", "Site Config", "Configured site base URL", 98);
      } else {
        pushCandidate(cleanBase + cleanPath, "Site Config", "Base URL + current pathname", 98);
      }
    }
    if (pageContext?.url && !isLocalOrPrivateOrigin(pageContext.url)) {
      if (semanticKey === "base") {
        try {
          pushCandidate(new URL(pageContext.url).origin + "/", "Browser Location", "Window origin", 85);
        } catch {}
      } else {
        pushCandidate(pageContext.url, "Browser Location", "Current page URL", 86);
      }
    }
    if (semanticKey === "base") {
      pushCandidate("/", "Relative Root", "Site root path", 75);
    }
  }

  if (semanticGroups.includes("author")) {
    const pubName = siteConfig?.jsonLd?.publisher?.name;
    if (pubName) {
      pushCandidate(pubName, "Site Config", "Global publisher name", 86);
    }
    if (siteConfig?.name?.title) {
      pushCandidate(siteConfig.name.title, "Site Config", "Global site title", 65);
    }
  }

  if (semanticGroups.includes("date")) {
    for (const dt of pageContext?.times || []) {
      pushCandidate(dt, "Page Content", "<time datetime> element", 90);
    }
    const today = new Date().toISOString().split("T")[0];
    pushCandidate(today, "Smart Default", "Today's ISO date (YYYY-MM-DD)", 80);
  }

  if (semanticKey === "twitter:card") {
    const hasImg = blocks.some(
      (b) =>
        b.tag === "meta" &&
        ["og:image", "twitter:image"].includes(
          (getBlockAttribute(b, "property") || getBlockAttribute(b, "name")).toLowerCase()
        ) &&
        getBlockAttribute(b, "content").trim()
    );
    pushCandidate("summary_large_image", "Smart Default", "Large image card", hasImg ? 96 : 82);
    pushCandidate("summary", "Smart Default", "Standard summary card", hasImg ? 80 : 94);
  }

  if (semanticKey === "og:type") {
    pushCandidate("website", "Smart Default", "Standard website page", 90);
    pushCandidate("article", "Smart Default", "Article / blog post", 88);
  }

  if (semanticGroups.includes("robots")) {
    pushCandidate("index, follow", "Smart Default", "Allow indexing & following links", 90);
    pushCandidate("noindex, nofollow", "Smart Default", "Prevent indexing (draft/private)", 72);
  }

  if (semanticGroups.includes("lang")) {
    ["en", "it", "fr", "de", "es"].forEach((l, idx) => {
      pushCandidate(l, "Standard Locale", "ISO language code", 60 - idx);
    });
  }

  if (semanticGroups.includes("up")) {
    pushCandidate("../index.html", "Smart Default", "Parent directory index", 72);
    pushCandidate("/", "Smart Default", "Site root", 68);
  }

  if (semanticKey === "color-scheme") {
    pushCandidate("light dark", "Standard Directive", "Supports both light & dark themes", 90);
    pushCandidate("light", "Standard Directive", "Light theme only", 70);
    pushCandidate("dark", "Standard Directive", "Dark theme only", 70);
  }

  // Filter out values identical to the current value unless nothing else exists
  const filtered = deduplicateAndSortCandidates(candidates);
  const nonIdentical = currentValue
    ? filtered.filter((c) => c.value !== currentValue)
    : filtered;
  return nonIdentical.length > 0 ? nonIdentical : filtered;
}

function deduplicateAndSortCandidates(candidates) {
  const byKey = new Map();
  for (const c of candidates) {
    const dedupKey = `${c.targetAttr || "inner"}::${c.value}`;
    const existing = byKey.get(dedupKey);
    if (!existing || c.score > existing.score) {
      byKey.set(dedupKey, c);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => b.score - a.score);
}
