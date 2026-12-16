/**
 * @file serializer.js
 * @module woosh/cms/lib/serializer
 * @description DOM serialization utilities for WOOSH CMS.
 * Provides clean HTML output by stripping all CMS-injected artifacts
 * from either a pristine DOM snapshot or a live-DOM clone.
 * @license AGPL-3.0-only
 */

import { syncMetadata } from "./syncMetadata.js";
import { stripTransientCmsMarkersFromHtml } from "./sourceStudioCore.js";
import { readLocalPersistedText } from "../../lib/persistStore.js";
import { fetchWithRetry } from "../../lib/net.js";

let _bodySourceOverride = null;
let _bodyOverridePathname = null;

/**
 * Stores or clears an Admin-edited full `<body>` innerHTML override for the active page.
 * Ensures subsequent `getCleanHTML({ renderOriginal: true })` serializations preserve
 * structural edits outside `<block-editor>`.
 *
 * @param {string|null} bodyHtml
 */
export function setBodySourceOverride(bodyHtml) {
  if (typeof bodyHtml === "string") {
    _bodySourceOverride = stripTransientCmsMarkersFromHtml(bodyHtml);
    _bodyOverridePathname = typeof window !== "undefined" ? window.location.pathname : "/";
  } else {
    _bodySourceOverride = null;
    _bodyOverridePathname = null;
  }
}

/**
 * Returns true if an Admin full `<body>` override is active for the current pathname.
 * @returns {boolean}
 */
export function hasBodySourceOverride() {
  if (typeof _bodySourceOverride !== "string") return false;
  if (typeof window === "undefined") return true;
  return _bodyOverridePathname === window.location.pathname;
}

/**
 * Returns the active Admin full `<body>` innerHTML override, or `null`.
 * @returns {string|null}
 */
export function getBodySourceOverride() {
  return hasBodySourceOverride() ? _bodySourceOverride : null;
}

async function getPristineDocument() {
  if (typeof window !== "undefined") {
    try {
      const persisted = await readLocalPersistedText(window.location.pathname);
      if (typeof persisted === "string" && persisted.trim()) {
        return persisted;
      }
    } catch {}
  }
  try {
    const response = await fetchWithRetry(window.location.href, {
      cache: "no-store",
      timeoutMs: 8000,
      retries: 1,
    });
    if (!response.ok) {
      console.warn(`[WOOSH] Pristine document fetch returned HTTP ${response.status}; falling back to live DOM clone.`);
      return null;
    }
    const htmlString = await response.text();
    return htmlString && htmlString.trim() ? htmlString : null;
  } catch (err) {
    console.warn("[WOOSH] Pristine document fetch failed; falling back to live DOM clone:", err?.message || err);
    return null;
  }
}

/**
 * Strips all CMS-injected elements and attributes from a cloned root element.
 * Removes WOOSH UI overlays, editing classes, and runtime helper attributes.
 * @param {HTMLElement} root - The cloned documentElement to clean.
 */
export function cleanCmsArtifacts(root) {
  const findAll = (sel) => Array.from(root.querySelectorAll(sel));
  const find = (sel) => root.querySelector(sel);

  // 1. Remove the WOOSH UI component, CMS plugin hosts, and all data-woosh-artifact elements
  root.removeAttribute("data-woosh-orig");
  findAll(
    "woosh-top-dock, woosh-ui, woosh-plugin-manager, woosh-sri-generator, woosh-meta-plugin, woosh-head-editor, woosh-source-studio, woosh-page-actions, woosh-cf-publisher, woosh-git-persister, woosh-asset-uploader, woosh-ai-panel, sitemap-editor, base-url-editor"
  ).forEach((el) => el.remove());
  findAll("[data-woosh-artifact]").forEach((el) => el.remove());
  findAll("[data-woosh-theme]").forEach((el) => el.removeAttribute("data-woosh-theme"));
  find("#woosh-init-scripts")?.remove();
  find("#pagemesh-search-structural-style")?.remove();
  findAll("page-mesh-search").forEach((el) => {
    el.innerHTML = "";
  });

  // Remove transient fragment markers inserted during Edit Mode
  if (typeof NodeFilter !== "undefined" && root.ownerDocument?.createTreeWalker) {
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    const toRemove = [];
    let node;
    while ((node = walker.nextNode())) {
      if (/^\s*woosh-fragment-(?:start|end):/i.test(node.nodeValue || "")) {
        toRemove.push(node);
      }
    }
    toRemove.forEach((n) => n.remove());
  }

  // 2. Remove editing classes from body
  const body = find("body");
  if (body) {
    body.classList.remove("woosh-editing");
    if (!body.classList.length) body.removeAttribute("class");
  }

  // 3. Clean block-editor and form-editor elements
  findAll("block-editor").forEach((block) => {
    block.removeAttribute("editable");
    block.removeAttribute("data-woosh-theme");
    ["has-entered-element", "woosh-has-entered-child", "hydrated"].forEach(
      (c) => block.classList.remove(c),
    );
    if (!block.classList.length) block.removeAttribute("class");
  });

  findAll("form-editor").forEach((fe) => {
    fe.removeAttribute("open");
    fe.removeAttribute("editable");
    fe.removeAttribute("data-woosh-theme");
  });

  findAll("[data-woosh-form-target]").forEach((el) => {
    el.removeAttribute("data-woosh-form-target");
  });

  // 4. Remove woosh-specific classes and icon runtime attributes
  findAll('[class*="hydrated"], [class*="woosh-"], ion-icon, svg-icon').forEach((el) => {
    const classesToRemove = Array.from(el.classList).filter(
      (c) =>
        c.startsWith("woosh-") ||
        c === "hydrated" ||
        c === "md" ||
        c.startsWith("flip-"),
    );
    classesToRemove.forEach((c) => el.classList.remove(c));
    if (!el.classList.length) el.removeAttribute("class");

    if (el.tagName.toLowerCase() === "ion-icon") {
      ["role", "aria-label", "tabindex"].forEach((attr) =>
        el.removeAttribute(attr),
      );
    }
  });

  // 5. Remove CMS-injected meta tags
  findAll('meta[name="theme-color"], meta[name="color-scheme"]').forEach((m) =>
    m.remove(),
  );

  // 6. Reset contentEditable
  const editable = find("#woosh-editable-content") || find("block-editor");
  if (editable) {
    editable.removeAttribute("contenteditable");
    editable.removeAttribute("editable");
  }
}

function syncFormElement(tForm, liveForm) {
  const clone = liveForm.cloneNode(true);
  clone.removeAttribute("data-woosh-form-target");
  clone.classList.remove("woosh-form-active", "woosh-form-managed", "woosh-form-entered");
  clone
    .querySelectorAll(".woosh-form-field-target, .woosh-form-entered, .woosh-editing-target")
    .forEach((el) => {
      el.classList.remove("woosh-form-field-target", "woosh-form-entered", "woosh-editing-target");
      if (el.classList.length === 0) el.removeAttribute("class");
    });
  if (clone.classList.length === 0) clone.removeAttribute("class");

  if (liveForm.hasAttribute("data-woosh-form")) {
    tForm.setAttribute("data-woosh-form", liveForm.getAttribute("data-woosh-form") || "");
  }
  tForm.innerHTML = clone.innerHTML;
}

/**
 * Serializes the current page to a clean HTML string, stripping all CMS artifacts.
 * Prefers a freshly fetched raw HTML document for idempotent output, falling back to a live-DOM clone.
 *
 * @param {Object} [opts={}]
 * @param {boolean} opts.isEditing       - Whether edit mode is currently active.
 * @param {boolean} opts.renderOriginal  - Whether to prefer the pristine DOM (default: true).
 * @param {Object}  opts.$ui             - Cached UI element refs (needs editBtn).
 * @returns {Promise<string>} The clean HTML string including the DOCTYPE declaration.
 */
export async function getCleanHTML(opts = {}) {
  const { renderOriginal = true } = opts;

  if (renderOriginal) {
    // Fetch the current page's raw HTML and parse it directly
    const htmlString = await getPristineDocument();

    if (htmlString) {
      const parser = new DOMParser();
      const tDoc = parser.parseFromString(htmlString, "text/html");

      // 1. Sync metadata from live document to template
      syncMetadata(tDoc);

      // 1.5 Apply Admin full-body override if present before syncing block-editor / forms
      const bodyOverride = getBodySourceOverride();
      if (typeof bodyOverride === "string" && tDoc.body) {
        tDoc.body.innerHTML = bodyOverride;
        cleanCmsArtifacts(tDoc.documentElement);
      }

      // 2. Sync block-editor content
      tDoc.querySelectorAll("block-editor").forEach((tBlock) => {
        const id = tBlock.id;
        if (id) {
          const liveBlock = document.getElementById(id);
          if (liveBlock && liveBlock.tagName === "BLOCK-EDITOR") {
            tBlock.innerHTML = liveBlock.value;
          }
        }
      });

      // 3. Sync standalone forms located outside block-editor
      const liveStandaloneForms = Array.from(document.querySelectorAll("form")).filter(
        (f) => !f.closest("block-editor")
      );
      const tStandaloneForms = Array.from(tDoc.querySelectorAll("form")).filter(
        (f) => !f.closest("block-editor")
      );
      tStandaloneForms.forEach((tForm, idx) => {
        let liveMatch = null;
        if (tForm.id) {
          const byId = document.getElementById(tForm.id);
          if (byId && byId.tagName === "FORM") {
            liveMatch = byId;
          }
        }
        if (!liveMatch && liveStandaloneForms[idx]) {
          liveMatch = liveStandaloneForms[idx];
        }
        if (liveMatch && (liveMatch.hasAttribute("data-woosh-form") || tForm.hasAttribute("data-woosh-form"))) {
          syncFormElement(tForm, liveMatch);
        }
      });

      // Ensure authored form-editor anchors and forms carry no transient runtime attributes
      tDoc.querySelectorAll("form-editor").forEach((fe) => {
        fe.removeAttribute("open");
        fe.removeAttribute("editable");
      });
      tDoc.querySelectorAll("[data-woosh-form-target]").forEach((el) => {
        el.removeAttribute("data-woosh-form-target");
      });

      return "<!DOCTYPE html>\n" + tDoc.documentElement.outerHTML;
    }
  }

  // ── Fallback: clone the live DOM and strip CMS artifacts ──
  const content =
    document.getElementById("woosh-editable-content") ||
    document.querySelector("block-editor");
  const wasEditing = opts.isEditing;

  // Temporarily disable editing so block-editor serializes cleanly
  if (wasEditing && content) {
    content.editable = false;
    document.body.classList.remove("woosh-editing");
    opts.$ui?.editBtn?.classList.remove("active");
  }

  const rootClone = document.documentElement.cloneNode(true);
  cleanCmsArtifacts(rootClone);

  // Restore editing state
  if (wasEditing && content) {
    content.editable = true;
    document.body.classList.add("woosh-editing");
    opts.$ui?.editBtn?.classList.add("active");
  }

  return "<!DOCTYPE html>\n" + rootClone.outerHTML;
}

/**
 * Returns clean, editable `<body>` innerHTML combining any active Admin body override
 * with live `<block-editor>` content and standalone form edits for Source Studio.
 *
 * @returns {Promise<string>}
 */
export async function getCleanBodyHtmlForEditor() {
  const fullHtml = await getCleanHTML({ renderOriginal: true });
  const parser = new DOMParser();
  const doc = parser.parseFromString(fullHtml, "text/html");
  cleanCmsArtifacts(doc.documentElement);
  return (doc.body?.innerHTML || "").replace(/^\n+|\n+$/g, "");
}

