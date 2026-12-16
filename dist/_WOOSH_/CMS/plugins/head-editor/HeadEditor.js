/**
 * @file HeadEditor.js
 * @module woosh/cms/plugins/HeadEditor
 * @description Generic `<head>` block editor Web Component (`<woosh-head-editor>`) modeled after
 * `<block-editor>`, scoped to the HTML `<head>` section. Allows inspecting, adding, reordering,
 * copying/pasting, and editing any `<head>` element, attributes, raw `<head>` HTML, `<html lang>`,
 * JSON-LD `<script type="application/ld+json">` innerHTML blocks, and provides a semantic
 * Autofill scanner that discovers similar metadata values across the current page and site.
 *
 * @customElement woosh-head-editor
 * @license AGPL-3.0-only
 */

import {
  cloneHeadBlocks,
  createHeadBlock,
  createHeadBlockId,
  createPresetHeadBlock,
  describeHeadBlock,
  extractHeadBlocksFromDocument,
  applyHeadBlocksToDocument,
  parseHeadHtmlToBlocks,
  serializeBlocksToHeadHtml,
  getBlockAttribute,
  setBlockAttribute,
  isVoidHeadTag,
  isJsonLdBlock,
  validateJsonLdText,
  mergeHeadValuesIntoJsonLd,
  extractPageContext,
  buildMetaSummaryFromBlocks,
  scanAutofillCandidates,
} from "../../lib/headEditorCore.js";
import { buildUnifiedSchemaGraph } from "../../lib/syncMetadata.js";
import {
  mergeBreadcrumbListIntoJsonLd,
  resolveBreadcrumbListFromRelUp,
  resolvePageItemUrl,
} from "../../lib/breadcrumbJsonLd.js";
import { gatherSiteHeadSnapshots } from "../../lib/siteScanner.js";
import { loadSiteConfig, getSystemRootPrefix } from "../../../lib/siteConfigStore.js";

const SYS_ROOT = getSystemRootPrefix(null, import.meta.url);
import { escapeHtml } from "../../../lib/utils.js";
import { registerWooshPlugin } from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";

const COMMON_HEAD_TAGS = [
  "meta",
  "title",
  "link",
  "script",
  "style",
  "base",
  "noscript",
  "template",
];

/**
 * Generic HTML `<head>` editor Web Component.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class HeadEditor extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._blocks = [];
    this._htmlLang = "en";
    this._selectedId = null;
    this._viewMode = "block"; // "block" | "root"
    this._filterQuery = "";
    this._clipboard = null;
    this._siteConfig = null;
    this._sitePages = null;

    // Session undo / redo stacks storing { htmlLang, blocks }
    this._undoStack = [];
    this._redoStack = [];
    this._maxHistory = 50;

    // Active autofill target { blockId, targetAttr, isHtmlLang }
    this._autofillTarget = null;
    this._autofillCandidates = [];
    this._autofillSearch = "";
    this._autofillLoading = false;

    this._rendered = false;
    this._themeUnsub = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    if (!this._rendered) {
      this.render();
      this._bindEvents();
      this._rendered = true;
    }
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
  }

  disconnectedCallback() {
    this._themeUnsub?.();
    this._themeUnsub = null;
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  /**
   * Loads `<head>` blocks and `<html lang>` from a Document (defaults to live `document`).
   * @param {Document} [doc=document]
   * @param {Object|null} [siteConfig=null]
   */
  async loadFromDocument(doc = document, siteConfig = null) {
    if (!this._rendered) {
      this.render();
      this._bindEvents();
      this._rendered = true;
    }

    this._siteConfig = siteConfig || (await loadSiteConfig());
    const extracted = extractHeadBlocksFromDocument(doc);
    this._htmlLang = extracted.htmlLang || "";
    this._blocks = extracted.blocks;
    this._filterQuery = "";
    this._viewMode = this._blocks.length > 0 ? "block" : "root";

    // Pick a sensible initial selection: <title> or meta[name="description"] or first block
    const preferred =
      this._blocks.find((b) => b.tag === "title") ||
      this._blocks.find(
        (b) => b.tag === "meta" && getBlockAttribute(b, "name").toLowerCase() === "description"
      ) ||
      this._blocks[0];
    this._selectedId = preferred ? preferred.id : null;

    this._undoStack = [
      { htmlLang: this._htmlLang, blocks: cloneHeadBlocks(this._blocks) },
    ];
    this._redoStack = [];

    const filterInput = this._id("he-filter-input");
    if (filterInput) filterInput.value = "";
    this.closeAutofillPanel();
    this._syncAllViews();
  }

  /**
   * Flushes any active edits and applies the working `<head>` blocks and `<html lang>`
   * back onto the target Document.
   * @param {Document} [doc=document]
   * @returns {{ htmlLang: string, blocks: Array<Object> }}
   */
  applyToDocument(doc = document) {
    this._flushActiveFieldEdits();
    applyHeadBlocksToDocument(doc, this._blocks, this._htmlLang);
    return this.getState();
  }

  /**
   * Returns a cloned snapshot of current working state.
   */
  getState() {
    return {
      htmlLang: this._htmlLang,
      blocks: cloneHeadBlocks(this._blocks),
    };
  }

  /**
   * Returns any JSON-LD blocks that currently fail JSON.parse validation.
   * @returns {Array<{ id: string, title: string, error: string }>}
   */
  getJsonLdErrors() {
    const errors = [];
    for (const b of this._blocks) {
      if (isJsonLdBlock(b)) {
        const res = validateJsonLdText(b.innerHTML);
        if (!res.valid) {
          errors.push({
            id: b.id,
            title: describeHeadBlock(b).title,
            error: res.error || "Invalid JSON-LD",
          });
        }
      }
    }
    return errors;
  }

  _getSelectedIndex() {
    if (!this._selectedId) return -1;
    return this._blocks.findIndex((b) => b.id === this._selectedId);
  }

  _getSelectedBlock() {
    const idx = this._getSelectedIndex();
    return idx >= 0 ? this._blocks[idx] : null;
  }

  _snapshotsEqual(a, b) {
    if (!a || !b) return false;
    if (a.htmlLang !== b.htmlLang) return false;
    if (a.blocks.length !== b.blocks.length) return false;
    for (let i = 0; i < a.blocks.length; i++) {
      const ba = a.blocks[i];
      const bb = b.blocks[i];
      if (ba.id !== bb.id || ba.tag !== bb.tag || ba.innerHTML !== bb.innerHTML) return false;
      if (ba.attrs.length !== bb.attrs.length) return false;
      for (let j = 0; j < ba.attrs.length; j++) {
        if (ba.attrs[j].name !== bb.attrs[j].name || ba.attrs[j].value !== bb.attrs[j].value) {
          return false;
        }
      }
    }
    return true;
  }

  _pushSnapshot() {
    const snap = {
      htmlLang: this._htmlLang,
      blocks: cloneHeadBlocks(this._blocks),
    };
    const last = this._undoStack[this._undoStack.length - 1];
    if (this._snapshotsEqual(last, snap)) return;

    this._undoStack.push(snap);
    if (this._undoStack.length > this._maxHistory) {
      this._undoStack.shift();
    }
    this._redoStack = [];
    this._updateUndoRedoButtons();
  }

  undo() {
    if (this._undoStack.length <= 1) return false;
    const current = this._undoStack.pop();
    this._redoStack.push(current);
    const prev = this._undoStack[this._undoStack.length - 1];
    this._htmlLang = prev.htmlLang;
    this._blocks = cloneHeadBlocks(prev.blocks);
    if (!this._getSelectedBlock()) {
      this._selectedId = this._blocks[0]?.id || null;
      if (!this._selectedId) this._viewMode = "root";
    }
    this._syncAllViews();
    this._announce("Undid change");
    return true;
  }

  redo() {
    if (this._redoStack.length === 0) return false;
    const next = this._redoStack.pop();
    this._undoStack.push(next);
    this._htmlLang = next.htmlLang;
    this._blocks = cloneHeadBlocks(next.blocks);
    if (!this._getSelectedBlock()) {
      this._selectedId = this._blocks[0]?.id || null;
      if (!this._selectedId) this._viewMode = "root";
    }
    this._syncAllViews();
    this._announce("Redid change");
    return true;
  }

  _flushActiveFieldEdits() {
    if (this._viewMode === "root") {
      const langInput = this._id("he-html-lang-input");
      if (langInput) this._htmlLang = langInput.value.trim();
    } else {
      const block = this._getSelectedBlock();
      if (block) {
        const tagInput = this._id("he-tag-input");
        if (tagInput) {
          const t = tagInput.value.trim().toLowerCase();
          if (t) block.tag = t;
        }
        const innerArea = this._id("he-inner-textarea");
        if (innerArea && !isVoidHeadTag(block.tag)) {
          block.innerHTML = innerArea.value;
        }
      }
    }
    this._pushSnapshot();
  }

  _announce(msg, isError = false) {
    const status = this._id("he-status-line");
    if (!status) return;
    status.textContent = msg;
    status.classList.toggle("is-error", Boolean(isError));
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        :host {
          all: initial;
          display: block;
          position: relative;
          z-index: auto;
          font-family: var(--font-ui, 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--text-main, #23382b);
          box-sizing: border-box;
          -webkit-font-smoothing: antialiased;
        }

        :host([hidden]),
        [hidden] {
          display: none !important;
        }

        .he-shell *,
        .he-shell *::before,
        .he-shell *::after {
          box-sizing: border-box;
        }

        .ionicon-fill-none {
          fill: none;
        }

        .ionicon-stroke-width {
          stroke-width: 40px;
        }

        .he-shell {
          all: initial;
          box-sizing: border-box;
          font-family: var(--font-ui, 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--text-main, #23382b);
          display: flex;
          flex-direction: column;
          gap: 8px;
          position: relative;
          -webkit-font-smoothing: antialiased;
        }

        button, input, select, textarea {
          font-family: inherit;
          font-size: inherit;
          line-height: inherit;
          letter-spacing: normal;
          text-transform: none;
          color: inherit;
        }

        /* Top Action Bar */
        .he-topbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 6px 10px;
          background: var(--background-main, #f4f8f5);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 8px;
        }

        .he-topbar-left,
        .he-topbar-right {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
        }

        .he-topbar-left {
          flex: 1 1 240px;
          min-width: 0;
        }

        .he-topbar-right {
          flex: 0 1 auto;
          justify-content: flex-end;
        }

        .he-preset-group {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 5px;
          width: 100%;
          max-width: 100%;
        }

        .he-preset-group select {
          flex: 1 1 180px;
          width: auto;
          min-width: 0;
          max-width: 100%;
          min-height: 26px;
          padding: 4px 26px 4px 8px;
          font-size: 12px;
          font-weight: 600;
        }

        .he-btn-sm {
          min-height: 26px;
          min-width: 26px;
          padding: 3px 8px;
          font-size: 12px;
          border-radius: 6px;
          gap: 5px;
        }

        .he-btn-xs {
          min-height: 22px;
          min-width: 22px;
          padding: 2px 6px;
          font-size: 11px;
          border-radius: 5px;
          gap: 4px;
        }

        .he-btn-autofill {
          border-color: var(--accent, #1b7a43);
          color: var(--accent, #1b7a43);
          background: var(--accent-glow, rgba(27, 122, 67, 0.14));
        }

        .he-btn-autofill:hover {
          background: var(--accent, #1b7a43);
          color: var(--accent-contrast, #ffffff);
        }

        .woosh-btn:disabled {
          opacity: 0.42;
          cursor: not-allowed;
          transform: none;
          box-shadow: none;
        }

        .woosh-btn:focus-visible,
        input:focus-visible,
        textarea:focus-visible,
        select:focus-visible,
        .he-outline-item:focus-visible {
          outline: 2px solid var(--accent, #1b7a43);
          outline-offset: 2px;
        }

        /* Two-Pane Workspace */
        .he-workspace {
          display: grid;
          grid-template-columns: minmax(230px, 290px) minmax(0, 1fr);
          gap: 10px;
          min-height: 320px;
          height: min(52vh, 480px);
          max-height: min(52vh, 480px);
          overflow: hidden;
        }

        /* Left Outline Pane */
        .he-outline-pane {
          display: flex;
          flex-direction: column;
          background: var(--background-main, #f4f8f5);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 8px;
          overflow: hidden;
          min-height: 0;
        }

        .he-outline-head {
          padding: 7px 9px;
          border-bottom: 1px solid var(--border, #cde2d3);
          display: flex;
          flex-direction: column;
          gap: 6px;
          background: var(--background-alt, #ffffff);
        }

        .he-outline-title-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--text-alt, #3b5946);
        }

        .he-outline-count {
          font-size: 11px;
          padding: 1px 5px;
          border: 1px solid var(--border, #cde2d3);
          border-radius: 4px;
          background: var(--background-main, #f4f8f5);
        }

        .he-filter-input {
          padding: 4px 8px;
          font-size: 12px;
        }

        .he-outline-list {
          flex: 1;
          overflow-y: auto;
          padding: 5px;
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-height: 0;
        }

        .he-outline-item {
          width: 100%;
          text-align: left;
          background: var(--background-alt, #ffffff);
          color: var(--text-main, #23382b);
          border: 1px solid transparent;
          border-radius: 6px;
          padding: 5px 8px;
          cursor: pointer;
          font-family: var(--font-ui, 'Iosevka Custom', monospace);
          display: flex;
          flex-direction: column;
          gap: 2px;
          transition: border-color 150ms ease, background 150ms ease;
        }

        .he-outline-item:hover {
          border-color: var(--border, #cde2d3);
        }

        .he-outline-item.active {
          border-color: var(--accent, #1b7a43);
          box-shadow: 0 0 0 2px var(--accent-glow, rgba(27, 122, 67, 0.2));
          background: var(--background-alt, #ffffff);
        }

        .he-outline-item-top {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }

        .he-badge {
          font-size: 10px;
          font-weight: 700;
          padding: 2px 5px;
          border-radius: 4px;
          background: var(--background-main, #f4f8f5);
          border: 1px solid var(--border, #cde2d3);
          color: var(--text-alt, #3b5946);
          flex-shrink: 0;
          letter-spacing: 0.03em;
        }

        .he-badge.jsonld {
          border-color: var(--accent, #1b7a43);
          color: var(--accent, #1b7a43);
        }

        .he-item-title {
          font-size: 12px;
          font-weight: 700;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .he-item-sub {
          font-size: 11px;
          color: var(--text-alt, #3b5946);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .he-item-sub.empty {
          font-style: italic;
          opacity: 0.72;
        }

        /* Right Editor Pane */
        .he-editor-pane {
          display: flex;
          flex-direction: column;
          background: var(--background-main, #f4f8f5);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 8px;
          padding: 10px;
          overflow-y: auto;
          gap: 8px;
          min-height: 0;
        }

        .he-breadcrumbs {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 5px;
          padding-bottom: 6px;
          border-bottom: 1px solid var(--border, #cde2d3);
          font-size: 12px;
        }

        .he-crumb-label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--text-alt, #3b5946);
        }

        .he-crumb-btn {
          background: var(--background-alt, #ffffff);
          color: var(--text-main, #23382b);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 5px;
          padding: 2px 8px;
          min-height: 24px;
          font-family: inherit;
          font-size: 11.5px;
          font-weight: 700;
          cursor: pointer;
        }

        .he-crumb-btn:hover {
          border-color: var(--accent, #1b7a43);
          color: var(--accent, #1b7a43);
        }

        .he-crumb-current {
          background: var(--accent, #1b7a43);
          color: var(--accent-contrast, #ffffff);
          border: 1px solid var(--accent, #1b7a43);
          border-radius: 5px;
          padding: 2px 8px;
          min-height: 24px;
          font-size: 11.5px;
          font-weight: 700;
          display: inline-flex;
          align-items: center;
        }

        /* Block Toolbar */
        .he-block-toolbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 5px;
          padding: 6px 8px;
          background: var(--background-alt, #ffffff);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 7px;
        }

        .he-tag-group {
          display: flex;
          align-items: center;
          gap: 5px;
        }

        .he-tag-group label {
          margin: 0;
          font-size: 11.5px;
        }

        #he-tag-input {
          width: 100px;
          padding: 4px 8px;
          font-size: 12px;
          font-weight: 700;
        }

        .he-toolbar-sep {
          width: 1px;
          height: 16px;
          background: var(--border, #cde2d3);
          opacity: 0.45;
        }

        /* Attributes Editor */
        .he-section-card {
          background: var(--background-alt, #ffffff);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 7px;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 7px;
        }

        .he-section-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          flex-wrap: wrap;
        }

        .he-section-title {
          font-size: 11.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--text-alt, #3b5946);
          margin: 0;
        }

        .he-attrs-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }

        .he-attr-row {
          display: grid;
          grid-template-columns: minmax(105px, 150px) minmax(0, 1fr) auto auto;
          gap: 5px;
          align-items: center;
        }

        .he-attr-row input {
          padding: 4px 8px;
          font-size: 12px;
        }

        .he-empty-note {
          margin: 0;
          font-size: 11.5px;
          color: var(--text-alt, #3b5946);
          font-style: italic;
        }

        /* Inner HTML & JSON-LD Block */
        .he-jsonld-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 6px 8px;
          background: var(--background-main, #f4f8f5);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 6px;
        }

        .he-jsonld-status {
          font-size: 11.5px;
          font-weight: 700;
        }

        .he-jsonld-status.valid {
          color: var(--success, #1b7a43);
        }

        .he-jsonld-status.invalid {
          color: var(--danger, #b91c1c);
        }

        .he-jsonld-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
        }
        .he-jsonld-warning {
          padding: 6px 8px;
          border-radius: 6px;
          border: 1px solid var(--warning, #b45309);
          background: rgba(245, 158, 11, 0.12);
          color: var(--text-main, #23382b);
          font-size: 11.5px;
          line-height: 1.4;
        }

        .he-textarea {
          min-height: 130px;
          font-size: 12.5px;
          line-height: 1.45;
          resize: vertical;
          font-family: var(--font-ui, 'Iosevka Custom', monospace);
        }

        .he-raw-textarea {
          min-height: 200px;
          font-size: 12px;
          line-height: 1.45;
          resize: vertical;
          font-family: var(--font-ui, 'Iosevka Custom', monospace);
        }

        .he-void-notice {
          padding: 10px 12px;
          border-radius: 6px;
          background: var(--background-main, #f4f8f5);
          border: 1px dashed var(--border, #cde2d3);
          font-size: 12.5px;
          color: var(--text-alt, #3b5946);
        }

        /* Root <head> Pane */
        .he-lang-row {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr) auto;
          gap: 8px;
          align-items: center;
        }

        .he-lang-row label {
          margin: 0;
          font-size: 13px;
        }

        .he-status-line {
          font-size: 12px;
          color: var(--text-alt, #3b5946);
          min-height: 18px;
        }

        .he-status-line.is-error {
          color: var(--danger, #b91c1c);
          font-weight: 600;
        }

        /* Autofill Candidate Drawer / Modal Overlay */
        .he-autofill-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(11, 20, 16, 0.72);
          backdrop-filter: blur(4px);
          z-index: 10050;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 20px;
        }

        .he-autofill-backdrop.open {
          display: flex;
        }

        .he-autofill-dialog {
          background: var(--background-alt, #ffffff);
          color: var(--text-main, #23382b);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 14px;
          box-shadow: 0 24px 48px rgba(0, 0, 0, 0.35);
          width: 100%;
          max-width: 680px;
          max-height: 80vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        .he-autofill-header {
          padding: 14px 16px;
          border-bottom: 1px solid var(--border, #cde2d3);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }

        .he-autofill-header h3 {
          margin: 0;
          font-size: 15px;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .he-autofill-meta {
          padding: 10px 16px;
          background: var(--background-main, #f4f8f5);
          border-bottom: 1px solid var(--border, #cde2d3);
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 12px;
        }

        .he-autofill-search-row {
          padding: 10px 16px;
          border-bottom: 1px solid var(--border, #cde2d3);
          display: flex;
          gap: 8px;
          align-items: center;
        }

        .he-autofill-list {
          flex: 1;
          overflow-y: auto;
          padding: 12px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          min-height: 180px;
        }

        .he-candidate-card {
          border: 1px solid var(--border, #cde2d3);
          border-radius: 8px;
          padding: 10px 12px;
          background: var(--background-main, #f4f8f5);
          display: flex;
          flex-direction: column;
          gap: 6px;
        }

        .he-candidate-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }

        .he-candidate-tags {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
        }

        .he-source-chip {
          font-size: 11px;
          font-weight: 700;
          padding: 2px 7px;
          border-radius: 4px;
          background: var(--background-alt, #ffffff);
          border: 1px solid var(--border, #cde2d3);
          color: var(--accent, #1b7a43);
        }

        .he-match-label {
          font-size: 12px;
          color: var(--text-alt, #3b5946);
          font-weight: 600;
        }

        .he-candidate-preview {
          margin: 0;
          padding: 8px 10px;
          background: var(--background-alt, #ffffff);
          border: 1px solid var(--border, #cde2d3);
          border-radius: 6px;
          font-size: 12px;
          white-space: pre-wrap;
          word-break: break-word;
          max-height: 130px;
          overflow-y: auto;
        }

        @media (max-width: 768px) {
          .he-workspace {
            grid-template-columns: 1fr;
            height: auto;
            max-height: none;
            min-height: 0;
            overflow: visible;
          }
          .he-outline-pane {
            max-height: 210px;
          }
          .he-editor-pane {
            max-height: none;
            overflow: visible;
          }
          .he-attr-row {
            grid-template-columns: 1fr;
          }
          .he-lang-row {
            grid-template-columns: 1fr;
          }
          .he-topbar-right {
            width: 100%;
            justify-content: flex-start;
          }
        }
      </style>

      <div class="he-shell">
        <!-- TOP GLOBAL BAR -->
        <div class="he-topbar">
          <div class="he-topbar-left">
            <div class="he-preset-group">
              <label for="he-preset-select" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);">New head element template</label>
              <select id="he-preset-select" aria-label="New head element preset">
                <option value="meta-name">&lt;meta name="..."&gt;</option>
                <option value="meta-property">&lt;meta property="og:..."&gt;</option>
                <option value="meta-robots">&lt;meta name="robots"&gt;</option>
                <option value="title">&lt;title&gt;</option>
                <option value="link-canonical">&lt;link rel="canonical"&gt;</option>
                <option value="link-up">&lt;link rel="up"&gt;</option>
                <option value="link-rel">&lt;link rel="..."&gt;</option>
                <option value="jsonld">JSON-LD &lt;script type="application/ld+json"&gt;</option>
                <option value="base">&lt;base href="..."&gt;</option>
                <option value="script-src">&lt;script src="..."&gt;</option>
                <option value="style">&lt;style&gt;</option>
                <option value="custom">Custom &lt;meta&gt; / Tag</option>
              </select>
              <button type="button" class="woosh-btn he-btn-sm" id="he-add-block-btn">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/add.svg" class="icon"></svg-icon> Add Element
              </button>
            </div>
          </div>

          <div class="he-topbar-right">
            <button type="button" class="woosh-btn he-btn-sm" id="he-paste-btn" title="Paste copied head block">
              <svg-icon src="${SYS_ROOT}/ionicons/svg/clipboard.svg" class="icon"></svg-icon> Paste
            </button>
            <button type="button" class="woosh-btn he-btn-sm" id="he-undo-btn" title="Undo head edit">
              <svg-icon src="${SYS_ROOT}/ionicons/svg/arrow-undo.svg" class="icon"></svg-icon> Undo
            </button>
            <button type="button" class="woosh-btn he-btn-sm" id="he-redo-btn" title="Redo head edit">
              <svg-icon src="${SYS_ROOT}/ionicons/svg/arrow-redo.svg" class="icon"></svg-icon> Redo
            </button>
          </div>
        </div>

        <!-- WORKSPACE SPLIT -->
        <div class="he-workspace">
          <!-- LEFT: HEAD OUTLINE -->
          <div class="he-outline-pane" aria-label="Head elements outline">
            <div class="he-outline-head">
              <div class="he-outline-title-row">
                <span>&lt;head&gt; Elements</span>
                <span class="he-outline-count" id="he-outline-count">0</span>
              </div>
              <input type="text" id="he-filter-input" class="he-filter-input" placeholder="Filter tags, attrs, values..." aria-label="Filter head elements">
            </div>
            <div class="he-outline-list" id="he-outline-list" role="listbox" aria-label="Head element list"></div>
          </div>

          <!-- RIGHT: ACTIVE BLOCK OR ROOT HEAD EDITOR -->
          <div class="he-editor-pane">
            <div class="he-breadcrumbs" aria-label="Head path breadcrumbs">
              <span class="he-crumb-label">Path:</span>
              <button type="button" class="he-crumb-btn" id="he-crumb-head">head</button>
              <span id="he-crumb-sep" aria-hidden="true">›</span>
              <span id="he-crumb-active" class="he-crumb-current">element</span>
            </div>

            <!-- BLOCK EDITING VIEW -->
            <div id="he-block-pane" style="display:flex; flex-direction:column; gap:12px;">
              <div class="he-block-toolbar">
                <div class="he-tag-group">
                  <label for="he-tag-input">Tag:</label>
                  <input type="text" id="he-tag-input" list="he-common-tags" placeholder="meta" aria-label="Element tag name">
                  <datalist id="he-common-tags">
                    ${COMMON_HEAD_TAGS.map((t) => `<option value="${t}"></option>`).join("")}
                  </datalist>
                </div>

                <button type="button" class="woosh-btn he-btn-sm he-btn-autofill" id="he-autofill-btn" title="Scan for similar metadata values and choose one to insert">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/sparkles.svg" class="icon"></svg-icon> Autofill
                </button>

                <span class="he-toolbar-sep" aria-hidden="true"></span>

                <button type="button" class="woosh-btn he-btn-sm" id="he-prev-btn" title="Select previous head element" aria-label="Previous head element">◀</button>
                <button type="button" class="woosh-btn he-btn-sm" id="he-next-btn" title="Select next head element" aria-label="Next head element">▶</button>
                <button type="button" class="woosh-btn he-btn-sm" id="he-up-btn" title="Move element up" aria-label="Move element up">↑</button>
                <button type="button" class="woosh-btn he-btn-sm" id="he-down-btn" title="Move element down" aria-label="Move element down">↓</button>

                <span class="he-toolbar-sep" aria-hidden="true"></span>

                <button type="button" class="woosh-btn he-btn-sm" id="he-copy-btn" title="Copy this head element">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/copy.svg" class="icon"></svg-icon> Copy
                </button>
                <button type="button" class="woosh-btn he-btn-sm woosh-delete-btn" id="he-delete-btn" title="Delete this head element">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/trash.svg" class="icon"></svg-icon> Delete
                </button>
              </div>

              <!-- ATTRIBUTES SECTION -->
              <div class="he-section-card">
                <div class="he-section-header">
                  <h3 class="he-section-title">Attributes</h3>
                  <button type="button" class="woosh-btn he-btn-xs" id="he-add-attr-btn">
                    <svg-icon src="${SYS_ROOT}/ionicons/svg/add.svg" class="icon"></svg-icon> Add Attribute
                  </button>
                </div>
                <div class="he-attrs-list" id="he-attrs-list"></div>
              </div>

              <!-- INNER HTML / CONTENT SECTION -->
              <div class="he-section-card" id="he-inner-section">
                <div class="he-section-header">
                  <label for="he-inner-textarea" class="he-section-title" id="he-inner-label" style="cursor:pointer;">Inner HTML / Content</label>
                </div>

                <div class="he-void-notice" id="he-void-notice" hidden>
                  Void HTML elements (<code>&lt;meta&gt;</code>, <code>&lt;link&gt;</code>, <code>&lt;base&gt;</code>) do not have innerHTML. Configure their attributes above.
                </div>

                <div id="he-inner-editor-wrap" style="display:flex; flex-direction:column; gap:8px;">
                  <div class="he-jsonld-bar" id="he-jsonld-bar" hidden>
                    <span class="he-jsonld-status" id="he-jsonld-status">JSON-LD</span>
                    <div class="he-jsonld-actions">
                      <button type="button" class="woosh-btn he-btn-xs" id="he-jsonld-format-btn">Format JSON</button>
                      <button type="button" class="woosh-btn he-btn-xs" id="he-jsonld-graph-btn">Build @graph</button>
                      <button type="button" class="woosh-btn he-btn-xs" id="he-jsonld-breadcrumb-btn" title="Auto-populate BreadcrumbList from link[rel=up]">Populate Breadcrumbs</button>
                      <button type="button" class="woosh-btn he-btn-xs he-btn-autofill" id="he-jsonld-autofill-btn">Autofill JSON-LD</button>
                    </div>
                  </div>
                  <div class="he-jsonld-warning" id="he-jsonld-warning" hidden></div>
                  <textarea id="he-inner-textarea" class="he-textarea" spellcheck="false" placeholder="Element innerHTML or raw text..."></textarea>
                </div>
              </div>
            </div>

            <!-- ROOT <head> RAW HTML & <html lang> VIEW -->
            <div id="he-root-pane" style="display:none; flex-direction:column; gap:12px;">
              <div class="he-section-card">
                <h3 class="he-section-title">Document Language (&lt;html lang&gt;)</h3>
                <div class="he-lang-row">
                  <label for="he-html-lang-input">lang=</label>
                  <input type="text" id="he-html-lang-input" placeholder="en, it, fr...">
                  <button type="button" class="woosh-btn he-btn-sm he-btn-autofill" id="he-lang-autofill-btn">Autofill</button>
                </div>
              </div>

              <div class="he-section-card">
                <div class="he-section-header">
                  <label for="he-raw-head-textarea" class="he-section-title">Raw &lt;head&gt; Inner HTML</label>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button type="button" class="woosh-btn he-btn-xs" id="he-raw-revert-btn">Refresh from Blocks</button>
                    <button type="button" class="woosh-btn active he-btn-xs" id="he-raw-apply-btn">Parse &amp; Apply Raw HTML</button>
                  </div>
                </div>
                <textarea id="he-raw-head-textarea" class="he-raw-textarea" spellcheck="false"></textarea>
              </div>
            </div>
          </div>
        </div>

        <div class="he-status-line" id="he-status-line" aria-live="polite"></div>

        <!-- AUTOFILL CANDIDATE PICKER MODAL -->
        <div class="he-autofill-backdrop" id="he-autofill-panel" hidden>
          <div class="he-autofill-dialog" role="dialog" aria-modal="true" aria-labelledby="he-autofill-heading">
            <div class="he-autofill-header">
              <h3 id="he-autofill-heading">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/sparkles.svg" class="icon"></svg-icon>
                Autofill Similar Metadata Values
              </h3>
              <button type="button" class="woosh-btn he-btn-xs" id="he-autofill-close-btn" aria-label="Close autofill picker">✕</button>
            </div>
            <div class="he-autofill-meta">
              <span>Target: <strong id="he-autofill-target-desc">—</strong></span>
              <button type="button" class="woosh-btn he-btn-xs" id="he-autofill-rescan-btn">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/refresh.svg" class="icon"></svg-icon> Rescan Site Pages
              </button>
            </div>
            <div class="he-autofill-search-row">
              <input type="text" id="he-autofill-filter-input" placeholder="Filter scanned suggestions..." aria-label="Filter autofill suggestions">
            </div>
            <div class="he-autofill-list" id="he-autofill-list"></div>
          </div>
        </div>
      </div>
    `;
    syncCmsThemeNow(this);
  }

  _bindEvents() {
    const id = (x) => this._id(x);

    // Filter outline
    id("he-filter-input")?.addEventListener("input", (e) => {
      this._filterQuery = e.target.value || "";
      this._renderOutline();
    });

    // Add head block preset
    id("he-add-block-btn")?.addEventListener("click", () => {
      this._flushActiveFieldEdits();
      const preset = id("he-preset-select")?.value || "meta-name";
      const newBlock = createPresetHeadBlock(preset, {
        defaultUrl: typeof window !== "undefined" ? window.location.href : "",
      });
      const idx = this._getSelectedIndex();
      if (idx >= 0) {
        this._blocks.splice(idx + 1, 0, newBlock);
      } else {
        this._blocks.push(newBlock);
      }
      this._selectedId = newBlock.id;
      this._viewMode = "block";
      this._pushSnapshot();
      this._syncAllViews();
      this._announce(`Added ${describeHeadBlock(newBlock).title}`);
    });

    // Undo / Redo / Paste
    id("he-undo-btn")?.addEventListener("click", () => this.undo());
    id("he-redo-btn")?.addEventListener("click", () => this.redo());
    id("he-paste-btn")?.addEventListener("click", () => this._pasteBlock());

    // Breadcrumb head switch
    id("he-crumb-head")?.addEventListener("click", () => {
      this._flushActiveFieldEdits();
      this._viewMode = "root";
      this._syncAllViews();
    });

    // Block Toolbar
    id("he-tag-input")?.addEventListener("input", (e) => {
      const block = this._getSelectedBlock();
      if (!block) return;
      const nextTag = e.target.value.trim().toLowerCase();
      if (!nextTag) return;
      block.tag = nextTag;
      this._syncInnerSection(block);
      this._syncActiveOutlineRow();
      this._syncBreadcrumbs();
    });
    id("he-tag-input")?.addEventListener("change", () => this._pushSnapshot());

    id("he-autofill-btn")?.addEventListener("click", () => {
      const block = this._getSelectedBlock();
      if (block) this.openAutofillForBlock(block, null);
    });

    id("he-prev-btn")?.addEventListener("click", () => this._selectRelative(-1));
    id("he-next-btn")?.addEventListener("click", () => this._selectRelative(1));
    id("he-up-btn")?.addEventListener("click", () => this._moveSelected(-1));
    id("he-down-btn")?.addEventListener("click", () => this._moveSelected(1));
    id("he-copy-btn")?.addEventListener("click", () => this._copySelected());
    id("he-delete-btn")?.addEventListener("click", () => this._deleteSelected());

    // Attributes
    id("he-add-attr-btn")?.addEventListener("click", () => {
      const block = this._getSelectedBlock();
      if (!block) return;
      block.attrs.push({ name: "", value: "" });
      this._renderAttributes(block);
      this._pushSnapshot();
      const rows = this._id("he-attrs-list")?.querySelectorAll(".he-attr-name-input");
      const lastInput = rows?.[rows.length - 1];
      lastInput?.focus();
    });

    // InnerHTML / JSON-LD textarea
    const innerArea = id("he-inner-textarea");
    innerArea?.addEventListener("input", () => {
      const block = this._getSelectedBlock();
      if (!block || isVoidHeadTag(block.tag)) return;
      block.innerHTML = innerArea.value;
      this._updateJsonLdStatus(block);
      this._syncActiveOutlineRow();
    });
    innerArea?.addEventListener("change", () => this._pushSnapshot());

    id("he-jsonld-format-btn")?.addEventListener("click", () => {
      const block = this._getSelectedBlock();
      if (!block || !isJsonLdBlock(block)) return;
      const res = validateJsonLdText(block.innerHTML);
      if (!res.valid) {
        this._announce(`Cannot format invalid JSON-LD: ${res.error}`, true);
        return;
      }
      block.innerHTML = JSON.stringify(res.parsed, null, 2);
      if (innerArea) innerArea.value = block.innerHTML;
      this._updateJsonLdStatus(block);
      this._syncActiveOutlineRow();
      this._pushSnapshot();
      this._announce("Formatted JSON-LD");
    });

    id("he-jsonld-graph-btn")?.addEventListener("click", () => {
      const block = this._getSelectedBlock();
      if (!block || !isJsonLdBlock(block)) return;
      const summary = buildMetaSummaryFromBlocks(this._blocks, this._htmlLang);
      const graphObj = buildUnifiedSchemaGraph(summary, this._siteConfig);
      block.innerHTML = JSON.stringify(graphObj, null, 2);
      if (innerArea) innerArea.value = block.innerHTML;
      this._setJsonLdWarning("");
      this._updateJsonLdStatus(block);
      this._syncActiveOutlineRow();
      this._pushSnapshot();
      this._announce("Generated Schema.org @graph from current <head> metadata");
    });

    id("he-jsonld-breadcrumb-btn")?.addEventListener("click", async () => {
      const block = this._getSelectedBlock();
      if (!block || !isJsonLdBlock(block)) return;
      this._flushActiveFieldEdits();

      const summary = buildMetaSummaryFromBlocks(this._blocks, this._htmlLang);
      const currentUrl = resolvePageItemUrl({
        canonical: summary.canonical,
        siteConfig: this._siteConfig,
        pathname: typeof window !== "undefined" ? window.location.pathname : "/",
      });

      const res = await resolveBreadcrumbListFromRelUp({
        upHref: summary.up,
        upTitle: summary.upTitle,
        currentTitle: summary.title,
        currentUrl,
        currentPathname: typeof window !== "undefined" ? window.location.pathname : "/",
        currentOrigin: typeof window !== "undefined" ? window.location.origin : "",
      });

      if (!res.ok) {
        const msg = res.warning || 'Could not auto-populate BreadcrumbList from <link rel="up">.';
        this._setJsonLdWarning(msg);
        this._announce(msg, true);
        return;
      }

      const existingRes = validateJsonLdText(block.innerHTML);
      const baseJsonLd =
        existingRes.valid && existingRes.parsed
          ? existingRes.parsed
          : buildUnifiedSchemaGraph(summary, this._siteConfig);

      const updated = mergeBreadcrumbListIntoJsonLd(baseJsonLd, res.items, currentUrl);
      block.innerHTML = JSON.stringify(updated, null, 2);
      if (innerArea) innerArea.value = block.innerHTML;
      this._setJsonLdWarning(res.warning || "");
      this._updateJsonLdStatus(block);
      this._syncActiveOutlineRow();
      this._pushSnapshot();
      if (res.warning) {
        this._announce(res.warning, true);
      } else {
        this._announce('Populated BreadcrumbList in JSON-LD @graph from rel="up"');
      }
    });

    id("he-jsonld-autofill-btn")?.addEventListener("click", () => {
      const block = this._getSelectedBlock();
      if (block) this.openAutofillForBlock(block, null);
    });

    // Root <head> actions
    id("he-html-lang-input")?.addEventListener("input", (e) => {
      this._htmlLang = e.target.value.trim();
    });
    id("he-html-lang-input")?.addEventListener("change", () => this._pushSnapshot());

    id("he-lang-autofill-btn")?.addEventListener("click", () => {
      this._openAutofillForHtmlLang();
    });

    id("he-raw-revert-btn")?.addEventListener("click", () => {
      const rawArea = id("he-raw-head-textarea");
      if (rawArea) rawArea.value = serializeBlocksToHeadHtml(this._blocks);
      this._announce("Refreshed raw <head> HTML from current blocks");
    });

    id("he-raw-apply-btn")?.addEventListener("click", () => {
      const rawArea = id("he-raw-head-textarea");
      if (!rawArea) return;
      try {
        const parsed = parseHeadHtmlToBlocks(rawArea.value);
        this._blocks = parsed;
        if (!this._getSelectedBlock()) {
          this._selectedId = this._blocks[0]?.id || null;
        }
        this._pushSnapshot();
        this._syncAllViews();
        this._announce(`Parsed ${parsed.length} head element(s) from raw HTML`);
      } catch (err) {
        this._announce(`Failed to parse raw head HTML: ${err.message}`, true);
      }
    });

    // Autofill panel controls
    const afPanel = id("he-autofill-panel");
    id("he-autofill-close-btn")?.addEventListener("click", () => this.closeAutofillPanel());
    afPanel?.addEventListener("click", (e) => {
      if (e.target === afPanel) this.closeAutofillPanel();
    });
    id("he-autofill-filter-input")?.addEventListener("input", (e) => {
      this._autofillSearch = e.target.value || "";
      this._renderAutofillCandidates();
    });
    id("he-autofill-rescan-btn")?.addEventListener("click", () => {
      this._refreshAutofillScan(true);
    });

    // Escape closes autofill sub-modal without dismissing outer Meta modal
    this.shadowRoot.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && afPanel && !afPanel.hasAttribute("hidden")) {
        e.preventDefault();
        e.stopPropagation();
        this.closeAutofillPanel();
      }
    });
  }

  _selectRelative(delta) {
    if (this._blocks.length === 0) return;
    this._flushActiveFieldEdits();
    const idx = this._getSelectedIndex();
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(this._blocks.length - 1, idx + delta));
    this._selectedId = this._blocks[nextIdx].id;
    this._viewMode = "block";
    this._syncAllViews();
  }

  _moveSelected(delta) {
    const idx = this._getSelectedIndex();
    if (idx < 0) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= this._blocks.length) return;
    this._flushActiveFieldEdits();
    const [moved] = this._blocks.splice(idx, 1);
    this._blocks.splice(targetIdx, 0, moved);
    this._pushSnapshot();
    this._syncAllViews();
    this._announce(`Moved ${describeHeadBlock(moved).title} ${delta < 0 ? "up" : "down"}`);
  }

  _copySelected() {
    const block = this._getSelectedBlock();
    if (!block) return;
    this._flushActiveFieldEdits();
    this._clipboard = createHeadBlock({
      id: createHeadBlockId(),
      tag: block.tag,
      attrs: block.attrs.map((a) => ({ ...a })),
      innerHTML: block.innerHTML,
    });
    this._updatePasteButton();
    this._announce(`Copied ${describeHeadBlock(block).title}`);
  }

  _pasteBlock() {
    if (!this._clipboard) return;
    this._flushActiveFieldEdits();
    const cloned = createHeadBlock({
      id: createHeadBlockId(),
      tag: this._clipboard.tag,
      attrs: this._clipboard.attrs.map((a) => ({ ...a })),
      innerHTML: this._clipboard.innerHTML,
    });
    const idx = this._getSelectedIndex();
    if (idx >= 0) {
      this._blocks.splice(idx + 1, 0, cloned);
    } else {
      this._blocks.push(cloned);
    }
    this._selectedId = cloned.id;
    this._viewMode = "block";
    this._pushSnapshot();
    this._syncAllViews();
    this._announce(`Pasted ${describeHeadBlock(cloned).title}`);
  }

  _deleteSelected() {
    const idx = this._getSelectedIndex();
    if (idx < 0) return;
    const removed = this._blocks[idx];
    this._blocks.splice(idx, 1);
    if (this._blocks.length > 0) {
      const nextIdx = Math.min(idx, this._blocks.length - 1);
      this._selectedId = this._blocks[nextIdx].id;
      this._viewMode = "block";
    } else {
      this._selectedId = null;
      this._viewMode = "root";
    }
    this._pushSnapshot();
    this._syncAllViews();
    this._announce(`Deleted ${describeHeadBlock(removed).title}`);
  }

  _syncAllViews() {
    this._renderOutline();
    this._syncBreadcrumbs();
    this._updateUndoRedoButtons();
    this._updatePasteButton();

    const blockPane = this._id("he-block-pane");
    const rootPane = this._id("he-root-pane");
    const block = this._getSelectedBlock();

    if (this._viewMode === "root" || !block) {
      if (blockPane) blockPane.style.display = "none";
      if (rootPane) rootPane.style.display = "flex";
      const langInput = this._id("he-html-lang-input");
      if (langInput) langInput.value = this._htmlLang || "";
      const rawArea = this._id("he-raw-head-textarea");
      if (rawArea) rawArea.value = serializeBlocksToHeadHtml(this._blocks);
    } else {
      if (blockPane) blockPane.style.display = "flex";
      if (rootPane) rootPane.style.display = "none";
      this._renderBlockPane(block);
    }
  }

  _updateUndoRedoButtons() {
    const undoBtn = this._id("he-undo-btn");
    const redoBtn = this._id("he-redo-btn");
    if (undoBtn) undoBtn.disabled = this._undoStack.length <= 1;
    if (redoBtn) redoBtn.disabled = this._redoStack.length === 0;
  }

  _updatePasteButton() {
    const pasteBtn = this._id("he-paste-btn");
    if (pasteBtn) pasteBtn.disabled = !this._clipboard;
  }

  _syncBreadcrumbs() {
    const sep = this._id("he-crumb-sep");
    const activeCrumb = this._id("he-crumb-active");
    const headCrumb = this._id("he-crumb-head");
    const block = this._getSelectedBlock();

    if (this._viewMode === "root" || !block) {
      if (headCrumb) headCrumb.className = "he-crumb-current";
      if (sep) sep.hidden = true;
      if (activeCrumb) activeCrumb.hidden = true;
    } else {
      if (headCrumb) headCrumb.className = "he-crumb-btn";
      if (sep) sep.hidden = false;
      if (activeCrumb) {
        activeCrumb.hidden = false;
        activeCrumb.textContent = describeHeadBlock(block).title;
      }
    }
  }

  _renderOutline() {
    const list = this._id("he-outline-list");
    const countEl = this._id("he-outline-count");
    if (!list) return;

    const q = this._filterQuery.trim().toLowerCase();
    const filtered = this._blocks.filter((b) => {
      if (!q) return true;
      const desc = describeHeadBlock(b);
      const haystack = [
        b.tag,
        desc.title,
        desc.subtitle,
        b.innerHTML,
        ...b.attrs.map((a) => `${a.name}=${a.value}`),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    if (countEl) {
      countEl.textContent =
        q && filtered.length !== this._blocks.length
          ? `${filtered.length}/${this._blocks.length}`
          : String(this._blocks.length);
    }

    list.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "he-empty-note";
      empty.style.padding = "12px";
      empty.textContent = q ? "No matching head elements." : "Head is empty. Add an element above.";
      list.appendChild(empty);
      return;
    }

    for (const block of filtered) {
      const desc = describeHeadBlock(block);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `he-outline-item${block.id === this._selectedId && this._viewMode === "block" ? " active" : ""}`;
      btn.dataset.blockId = block.id;
      btn.setAttribute("role", "option");
      btn.setAttribute(
        "aria-selected",
        block.id === this._selectedId && this._viewMode === "block" ? "true" : "false"
      );

      btn.innerHTML = `
        <span class="he-outline-item-top">
          <span class="he-badge${desc.isJsonLd ? " jsonld" : ""}">${escapeHtml(desc.badge)}</span>
          <span class="he-item-title">${escapeHtml(desc.title)}</span>
        </span>
        <span class="he-item-sub${desc.isEmpty ? " empty" : ""}">${escapeHtml(desc.subtitle)}</span>
      `;

      btn.addEventListener("click", () => {
        this._flushActiveFieldEdits();
        this._selectedId = block.id;
        this._viewMode = "block";
        this._syncAllViews();
      });

      list.appendChild(btn);
    }
  }

  _syncActiveOutlineRow() {
    const block = this._getSelectedBlock();
    if (!block) return;
    const item = this._id("he-outline-list")?.querySelector(`[data-block-id="${CSS.escape(block.id)}"]`);
    if (!item) return;
    const desc = describeHeadBlock(block);
    const badge = item.querySelector(".he-badge");
    const title = item.querySelector(".he-item-title");
    const sub = item.querySelector(".he-item-sub");
    if (badge) {
      badge.textContent = desc.badge;
      badge.className = `he-badge${desc.isJsonLd ? " jsonld" : ""}`;
    }
    if (title) title.textContent = desc.title;
    if (sub) {
      sub.textContent = desc.subtitle;
      sub.className = `he-item-sub${desc.isEmpty ? " empty" : ""}`;
    }
  }

  _renderBlockPane(block) {
    const idx = this._getSelectedIndex();
    const tagInput = this._id("he-tag-input");
    if (tagInput) tagInput.value = block.tag;

    const prevBtn = this._id("he-prev-btn");
    const nextBtn = this._id("he-next-btn");
    const upBtn = this._id("he-up-btn");
    const downBtn = this._id("he-down-btn");
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx < 0 || idx >= this._blocks.length - 1;
    if (upBtn) upBtn.disabled = idx <= 0;
    if (downBtn) downBtn.disabled = idx < 0 || idx >= this._blocks.length - 1;

    this._renderAttributes(block);
    this._syncInnerSection(block);
  }

  _renderAttributes(block) {
    const container = this._id("he-attrs-list");
    if (!container) return;
    container.innerHTML = "";

    if (!block.attrs || block.attrs.length === 0) {
      const p = document.createElement("p");
      p.className = "he-empty-note";
      p.textContent = "No attributes on this element. Click \"Add Attribute\" to attach one.";
      container.appendChild(p);
      return;
    }

    block.attrs.forEach((attr, attrIdx) => {
      const row = document.createElement("div");
      row.className = "he-attr-row";

      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "he-attr-name-input";
      nameInput.value = attr.name;
      nameInput.placeholder = "attr name";
      nameInput.setAttribute("aria-label", `Attribute ${attrIdx + 1} name`);

      const valInput = document.createElement("input");
      valInput.type = "text";
      valInput.className = "he-attr-value-input";
      valInput.value = attr.value;
      valInput.placeholder = "attribute value...";
      valInput.setAttribute(
        "aria-label",
        attr.name ? `Value for ${attr.name}` : `Attribute ${attrIdx + 1} value`
      );

      const afBtn = document.createElement("button");
      afBtn.type = "button";
      afBtn.className = "woosh-btn he-btn-xs he-btn-autofill he-attr-autofill-btn";
      afBtn.title = `Autofill ${attr.name || "attribute"}`;
      afBtn.textContent = "Autofill";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "woosh-btn he-btn-xs woosh-delete-btn";
      delBtn.title = `Remove attribute ${attr.name || attrIdx + 1}`;
      delBtn.setAttribute("aria-label", `Remove attribute ${attr.name || attrIdx + 1}`);
      delBtn.textContent = "✕";

      nameInput.addEventListener("input", () => {
        attr.name = nameInput.value.trim();
        valInput.setAttribute(
          "aria-label",
          attr.name ? `Value for ${attr.name}` : `Attribute ${attrIdx + 1} value`
        );
        afBtn.title = `Autofill ${attr.name || "attribute"}`;
        this._syncInnerSection(block);
        this._syncActiveOutlineRow();
        this._syncBreadcrumbs();
      });
      nameInput.addEventListener("change", () => this._pushSnapshot());

      valInput.addEventListener("input", () => {
        attr.value = valInput.value;
        this._syncInnerSection(block);
        this._syncActiveOutlineRow();
        this._syncBreadcrumbs();
      });
      valInput.addEventListener("change", () => this._pushSnapshot());

      afBtn.addEventListener("click", () => {
        const targetAttr = attr.name.trim() || null;
        this.openAutofillForBlock(block, targetAttr, attrIdx);
      });

      delBtn.addEventListener("click", () => {
        block.attrs.splice(attrIdx, 1);
        this._renderAttributes(block);
        this._syncInnerSection(block);
        this._syncActiveOutlineRow();
        this._syncBreadcrumbs();
        this._pushSnapshot();
      });

      row.append(nameInput, valInput, afBtn, delBtn);
      container.appendChild(row);
    });
  }

  _syncInnerSection(block) {
    const voidNotice = this._id("he-void-notice");
    const editorWrap = this._id("he-inner-editor-wrap");
    const jsonLdBar = this._id("he-jsonld-bar");
    const innerLabel = this._id("he-inner-label");
    const innerArea = this._id("he-inner-textarea");

    const isVoid = isVoidHeadTag(block.tag);
    if (voidNotice) voidNotice.hidden = !isVoid;
    if (editorWrap) editorWrap.style.display = isVoid ? "none" : "flex";

    if (isVoid) return;

    const jsonLd = isJsonLdBlock(block);
    if (jsonLdBar) jsonLdBar.hidden = !jsonLd;
    if (!jsonLd) this._setJsonLdWarning("");
    if (innerLabel) {
      innerLabel.textContent = jsonLd
        ? "JSON-LD Inner HTML Block (application/ld+json)"
        : "Inner HTML / Text Content";
    }
    if (innerArea && document.activeElement !== innerArea && this.shadowRoot.activeElement !== innerArea) {
      innerArea.value = block.innerHTML || "";
    }
    if (jsonLd) {
      this._updateJsonLdStatus(block);
    }
  }

  _setJsonLdWarning(msg) {
    const warnEl = this._id("he-jsonld-warning");
    if (!warnEl) return;
    if (msg) {
      warnEl.textContent = `⚠️ ${msg}`;
      warnEl.removeAttribute("hidden");
    } else {
      warnEl.textContent = "";
      warnEl.setAttribute("hidden", "");
    }
  }

  _updateJsonLdStatus(block) {
    const statusEl = this._id("he-jsonld-status");
    if (!statusEl) return;
    const res = validateJsonLdText(block.innerHTML);
    if (res.valid) {
      statusEl.textContent = "✓ Valid JSON-LD";
      statusEl.className = "he-jsonld-status valid";
    } else {
      statusEl.textContent = `✗ ${res.error}`;
      statusEl.className = "he-jsonld-status invalid";
    }
  }

  // ── Autofill Similarity Scanner & Candidate Picker ─────────────────────────

  async openAutofillForBlock(block, targetAttr = null, attrIdx = null) {
    this._flushActiveFieldEdits();
    const resolvedAttr =
      targetAttr !== null && targetAttr !== undefined
        ? targetAttr
        : isVoidHeadTag(block.tag)
          ? block.tag === "link" || block.tag === "base"
            ? "href"
            : "content"
          : null;

    this._autofillTarget = {
      blockId: block.id,
      targetAttr: resolvedAttr,
      attrIdx,
      isHtmlLang: false,
    };
    this._autofillSearch = "";

    const filterInput = this._id("he-autofill-filter-input");
    if (filterInput) filterInput.value = "";

    const descEl = this._id("he-autofill-target-desc");
    if (descEl) {
      const desc = describeHeadBlock(block).title;
      descEl.textContent = resolvedAttr ? `${desc} → ${resolvedAttr}` : `${desc} → innerHTML`;
    }

    const panel = this._id("he-autofill-panel");
    if (panel) {
      panel.removeAttribute("hidden");
      panel.classList.add("open");
    }

    await this._refreshAutofillScan(false);
    setTimeout(() => filterInput?.focus(), 20);
  }

  async _openAutofillForHtmlLang() {
    this._flushActiveFieldEdits();
    this._autofillTarget = {
      blockId: null,
      targetAttr: "lang",
      attrIdx: null,
      isHtmlLang: true,
    };
    this._autofillSearch = "";

    const filterInput = this._id("he-autofill-filter-input");
    if (filterInput) filterInput.value = "";

    const descEl = this._id("he-autofill-target-desc");
    if (descEl) descEl.textContent = '<html lang="...">';

    const panel = this._id("he-autofill-panel");
    if (panel) {
      panel.removeAttribute("hidden");
      panel.classList.add("open");
    }

    await this._refreshAutofillScan(false);
    setTimeout(() => filterInput?.focus(), 20);
  }

  closeAutofillPanel() {
    const panel = this._id("he-autofill-panel");
    if (!panel) return;
    panel.classList.remove("open");
    panel.setAttribute("hidden", "");
    this._autofillTarget = null;
  }

  async _refreshAutofillScan(forceRescan = false) {
    if (!this._autofillTarget) return;
    this._autofillLoading = true;
    this._renderAutofillCandidates();

    try {
      if (!this._sitePages || forceRescan) {
        this._sitePages = await gatherSiteHeadSnapshots({ forceRescan });
      }
      if (!this._siteConfig) {
        this._siteConfig = await loadSiteConfig();
      }
    } catch (err) {
      console.warn("HeadEditor autofill scan warning:", err);
      this._sitePages = this._sitePages || [];
    } finally {
      this._autofillLoading = false;
    }

    if (!this._autofillTarget) return;

    const pageContext = extractPageContext(
      document,
      typeof window !== "undefined" ? window.location.href : ""
    );

    let scanBlock;
    let scanTargetAttr = this._autofillTarget.targetAttr;
    if (this._autofillTarget.isHtmlLang) {
      scanBlock = createHeadBlock({
        tag: "meta",
        attrs: [
          { name: "http-equiv", value: "content-language" },
          { name: "content", value: this._htmlLang || "" },
        ],
      });
      scanTargetAttr = "content";
    } else {
      scanBlock = this._blocks.find((b) => b.id === this._autofillTarget.blockId);
    }

    if (!scanBlock) {
      this._autofillCandidates = [];
    } else {
      this._autofillCandidates = scanAutofillCandidates({
        block: scanBlock,
        targetAttr: scanTargetAttr,
        blocks: this._blocks,
        htmlLang: this._htmlLang,
        pageContext,
        siteConfig: this._siteConfig,
        sitePages: this._sitePages || [],
      });
    }

    this._renderAutofillCandidates();
  }

  _renderAutofillCandidates() {
    const listEl = this._id("he-autofill-list");
    if (!listEl) return;
    listEl.innerHTML = "";

    if (this._autofillLoading) {
      const loading = document.createElement("p");
      loading.className = "he-empty-note";
      loading.textContent = "Scanning current head, page content, and site pages...";
      listEl.appendChild(loading);
      return;
    }

    const q = this._autofillSearch.trim().toLowerCase();
    const visible = this._autofillCandidates.filter((c) => {
      if (!q) return true;
      return `${c.source} ${c.matchLabel} ${c.value}`.toLowerCase().includes(q);
    });

    if (visible.length === 0) {
      const empty = document.createElement("p");
      empty.className = "he-empty-note";
      empty.textContent = q
        ? "No scanned metadata candidates match your filter."
        : "No similar metadata values were discovered yet. Try adding page content or scanning site pages.";
      listEl.appendChild(empty);
      return;
    }

    for (const candidate of visible) {
      const card = document.createElement("div");
      card.className = "he-candidate-card";

      const top = document.createElement("div");
      top.className = "he-candidate-top";

      const tagsWrap = document.createElement("div");
      tagsWrap.className = "he-candidate-tags";

      const srcChip = document.createElement("span");
      srcChip.className = "he-source-chip";
      srcChip.textContent = candidate.source;

      const labelEl = document.createElement("span");
      labelEl.className = "he-match-label";
      labelEl.textContent = candidate.matchLabel;

      tagsWrap.append(srcChip, labelEl);

      const insertBtn = document.createElement("button");
      insertBtn.type = "button";
      insertBtn.className = "woosh-btn active he-btn-xs he-candidate-insert-btn";
      insertBtn.textContent = "Insert";
      insertBtn.addEventListener("click", () => this._applyAutofillCandidate(candidate));

      top.append(tagsWrap, insertBtn);

      const pre = document.createElement("pre");
      pre.className = "he-candidate-preview";
      pre.textContent =
        candidate.value.length > 600
          ? candidate.value.slice(0, 600) + "\n..."
          : candidate.value;

      card.append(top, pre);
      listEl.appendChild(card);
    }
  }

  _applyAutofillCandidate(candidate) {
    if (!this._autofillTarget) return;

    if (this._autofillTarget.isHtmlLang) {
      this._htmlLang = candidate.value;
      const langInput = this._id("he-html-lang-input");
      if (langInput) langInput.value = candidate.value;
      this._pushSnapshot();
      this.closeAutofillPanel();
      this._announce(`Inserted "${candidate.value}" into <html lang>`);
      return;
    }

    const idx = this._blocks.findIndex((b) => b.id === this._autofillTarget.blockId);
    if (idx < 0) return;

    const current = this._blocks[idx];
    const targetAttr = this._autofillTarget.targetAttr;
    const attrIdx = this._autofillTarget.attrIdx;

    if (targetAttr) {
      if (
        typeof attrIdx === "number" &&
        current.attrs[attrIdx] &&
        (!current.attrs[attrIdx].name ||
          current.attrs[attrIdx].name.toLowerCase() === targetAttr.toLowerCase())
      ) {
        current.attrs[attrIdx].name = targetAttr;
        current.attrs[attrIdx].value = candidate.value;
      } else {
        this._blocks[idx] = setBlockAttribute(current, targetAttr, candidate.value);
      }
    } else {
      current.innerHTML = candidate.value;
    }

    this._pushSnapshot();
    this.closeAutofillPanel();
    this._syncAllViews();
    this._announce(
      `Inserted autofill value from ${candidate.source} into ${describeHeadBlock(this._blocks[idx]).title}`
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-head-editor")) {
  customElements.define("woosh-head-editor", HeadEditor);
}

registerWooshPlugin({
  id: "cms-head-editor",
  category: "cms",
  tagName: "woosh-head-editor",
  description: "Generic <head> block editor with JSON-LD innerHTML editing and metadata autofill scanner.",
});
