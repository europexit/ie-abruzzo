/**
 * @file serializer.js
 * @description DOM serialization utilities for Woosh SmartPage.
 * Provides clean HTML output by stripping all CMS-injected artifacts
 * from either a pristine DOM snapshot or a live-DOM clone.
 */

import { syncMetadata } from "./syncMetadata.js";

async function getPristineDocument() {
  // Fetch the current page again to get the raw HTML source
  const response = await fetch(window.location.href);
  const htmlString = await response.text();
  return htmlString;
}

/**
 * Strips all CMS-injected elements and attributes from a cloned root element.
 * Mirrors the "clean" action of the legacy manageSmartPageUI() function.
 * @param {HTMLElement} root - The cloned documentElement to clean.
 */
export function cleanCmsArtifacts(root) {
  const findAll = (sel) => Array.from(root.querySelectorAll(sel));
  const find = (sel) => root.querySelector(sel);

  // 1. Remove the SmartPage UI component and all data-woosh-artifact elements
  findAll("smart-page-ui").forEach((el) => el.remove());
  findAll("[data-woosh-artifact]").forEach((el) => el.remove());
  find("#woosh-init-scripts").remove();

  // 2. Remove editing classes from body
  const body = find("body");
  if (body) {
    body.classList.remove("woosh-editing");
    if (!body.classList.length) body.removeAttribute("class");
  }

  // 3. Clean block-editor elements
  findAll("block-editor").forEach((block) => {
    block.removeAttribute("editable");
    ["has-entered-element", "woosh-has-entered-child", "hydrated"].forEach(
      (c) => block.classList.remove(c),
    );
    if (!block.classList.length) block.removeAttribute("class");
  });

  // 4. Remove woosh-specific classes and ion-icon runtime attributes
  findAll('[class*="hydrated"], [class*="woosh-"], ion-icon').forEach((el) => {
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
  const editable = find("#woosh-editable-content");
  if (editable) {
    editable.removeAttribute("contenteditable");
    editable.removeAttribute("editable");
  }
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

    const parser = new DOMParser();
    const tDoc = parser.parseFromString(htmlString, "text/html");

    // 1. Sync metadata from live document to template
    syncMetadata(tDoc);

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

    return "<!DOCTYPE html>\n" + tDoc.documentElement.outerHTML;
  }

  // ── Fallback: clone the live DOM and strip CMS artifacts ──
  const content = document.getElementById("woosh-editable-content");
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
