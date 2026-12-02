/**
 * @file SourceStudio.js
 * @module woosh/cms/plugins/SourceStudio
 * @description Admin-only Unified Source Studio Web Component (`<woosh-source-studio>`)
 * enabling full-page `<body>` HTML, CSS stylesheets (linked + `@import` + inline `<style>`),
 * `<include-html>` fragment partials, and site text file editing directly in the CMS.
 *
 * Includes non-intrusive inline Admin quick-edit triggers anchored to active page
 * fragments, stylesheets, and body regions via Shadow DOM positioning.
 *
 * @customElement woosh-source-studio
 * @listens woosh:open-source-studio
 * @listens woosh:edit-role-change
 * @listens woosh:close-overlays
 * @fires woosh:content-dirty
 * @fires woosh:body-source-updated
 * @fires woosh:fragment-updated
 * @fires woosh:css-updated
 * @fires woosh:pending-updated
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import {
  sanitizeSitePath,
  isTextEditablePath,
  extractCssImportUrls,
  discoverFragmentsFromHtml,
  discoverStylesheetsFromHtml,
  extractCleanBodyFromHtml,
  stripTransientCmsMarkersFromHtml,
  validateBodyMarkup,
  computeCodeEditorStats,
  categorizeSiteFilePath,
  normalizeSitePagePath,
  getParentFolderPath,
  resolveSameSiteLink,
  discoverRelUpFromHtml,
  listFilesInSameFolder,
  resolveChildPagesFromSitemap,
  resolveRootSitePath,
  getSitemapPathCandidates,
} from "../lib/sourceStudioCore.js";
import {
  getCleanHTML,
  getCleanBodyHtmlForEditor,
  setBodySourceOverride,
  getBodySourceOverride,
} from "../lib/serializer.js";
import { listEditableSiteFiles, getSiteCache } from "../lib/siteScanner.js";
import { parseSitemapEntries } from "../../lib/sitemap-generator.js";
import { loadSiteConfig } from "../../lib/siteConfigStore.js";
import { saveFileSmart, readFileFromDir } from "../../lib/fileIO.js";
import { readLocalPersistedText } from "../../lib/persistStore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { getTrackedIncludes } from "../../plugins/woosh/IncludeHtml.js";
import { createNSStore } from "../../lib/nsstore.js";
import { escapeHtml } from "../../lib/utils.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  isAdminMode,
} from "../../lib/engine.js";

const studioPrefsStore = createNSStore({ storage: localStorage, namespace: "woosh" });

/**
 * Unified Admin Source Studio & Inline Trigger Overlay Web Component.
 * @extends HTMLElement
 */
export class SourceStudio extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._isOpen = false;
    this._triggersVisible = studioPrefsStore.getItem("adminTriggers") !== false;

    this._activeTab = "body"; // "body" | "css" | "fragments" | "files"
    this._selectedResource = null; // { kind, key, path, label, inlineIndex? }
    this._buffers = new Map(); // resourceKey -> { initial, current, kind, path, label, dirty, inlineIndex? }

    this._discoveredCss = [];
    this._discoveredInlineStyles = [];
    this._discoveredFragments = [];
    this._discoveredSiteFiles = [];
    this._discoveredFolderFiles = [];
    this._currentRelUpParent = null;
    this._discoveredChildPages = [];
    this._activeSitemapPath = "/_WOOSH_/sitemap.html";
    this._rootSitemapExists = false;
    this._relUpLookupCache = new Map();
    this._pendingVisitUrl = null;
    this._filesFromDir = false;
    this._fileSearchQuery = "";
    this._wordWrap = false;
    this._findQuery = "";
    this._findIdx = 0;

    this._triggerRepositionRaf = null;
    this._onWindowLayoutChange = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._bindEvents();
    this._syncAdminVisibility();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    this._unbindLayoutListeners();
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  _unbindLayoutListeners() {
    if (this._onWindowLayoutChange) {
      window.removeEventListener("scroll", this._onWindowLayoutChange, true);
      window.removeEventListener("resize", this._onWindowLayoutChange);
      this._onWindowLayoutChange = null;
    }
    if (this._triggerRepositionRaf) {
      cancelAnimationFrame(this._triggerRepositionRaf);
      this._triggerRepositionRaf = null;
    }
  }

  render() {
    const cssUrl = new URL("../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        /* ── Floating Inline Admin Triggers Layer ── */
        #wss-trigger-layer {
          position: fixed;
          inset: 0;
          pointer-events: none;
          z-index: 9980;
        }
        #wss-trigger-layer[hidden] {
          display: none;
        }
        .wss-inline-badge {
          position: fixed;
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 9px;
          border-radius: 6px;
          border: 1px solid var(--warning, #b45309);
          background: var(--background-alt, #fff);
          color: var(--text-main, #0f172a);
          font-family: var(--font-ui, monospace);
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
          opacity: 0.92;
          transition: transform 150ms ease, background 150ms ease, color 150ms ease;
          max-width: 240px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wss-inline-badge:hover {
          opacity: 1;
          background: var(--warning, #b45309);
          color: #fff;
          transform: translateY(-1px);
        }
        .wss-inline-badge svg-icon {
          width: 13px;
          height: 13px;
        }
        .wss-quick-corner {
          position: fixed;
          top: 12px;
          right: 12px;
          pointer-events: auto;
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
          justify-content: flex-end;
          max-width: 70vw;
        }
        .wss-corner-pill {
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 4px 10px;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--background-alt);
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          box-shadow: 0 3px 10px rgba(0, 0, 0, 0.16);
        }
        .wss-corner-pill:hover {
          border-color: var(--accent);
          color: var(--accent);
        }
        .wss-corner-pill--warn {
          border-color: var(--warning);
          color: var(--warning);
        }

        /* ── Source Studio Overlay Modal ── */
        #wss-overlay {
          position: fixed;
          inset: 0;
          background: rgba(13, 17, 23, 0.84);
          backdrop-filter: blur(10px) saturate(160%);
          z-index: 10025;
          display: none;
          align-items: center;
          justify-content: center;
          padding: 16px;
        }
        #wss-overlay.visible {
          display: flex;
        }
        #wss-modal {
          background: var(--background-alt);
          color: var(--text-main);
          border: 1px solid var(--border);
          border-radius: 16px;
          width: min(1240px, 97vw);
          height: min(88vh, 860px);
          display: flex;
          flex-direction: column;
          box-shadow: 0 28px 70px rgba(0, 0, 0, 0.45);
          overflow: hidden;
          font-family: var(--font-ui);
        }
        .wss-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 12px 18px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-header-title {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        .wss-header-title h2 {
          margin: 0;
          font-size: 1.05rem;
          color: var(--text-h);
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .wss-admin-tag {
          font-size: 0.7rem;
          font-weight: 800;
          text-transform: uppercase;
          padding: 2px 7px;
          border-radius: 5px;
          border: 1px solid var(--warning);
          color: var(--warning);
          background: rgba(245, 158, 11, 0.12);
        }
        .wss-tabs {
          display: flex;
          gap: 6px;
          padding: 8px 18px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          overflow-x: auto;
          flex-shrink: 0;
        }
        .wss-tab-btn {
          padding: 6px 12px;
          min-height: 34px;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 0.8rem;
          font-weight: 700;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          white-space: nowrap;
        }
        .wss-tab-btn.active {
          background: var(--accent);
          border-color: var(--accent);
          color: #fff;
        }
        .wss-workspace {
          flex: 1 1 auto;
          min-height: 0;
          display: grid;
          grid-template-columns: 280px minmax(0, 1fr);
        }
        .wss-sidebar {
          border-right: 1px solid var(--border);
          background: var(--background-main);
          display: flex;
          flex-direction: column;
          min-height: 0;
        }
        .wss-sidebar-top {
          padding: 10px;
          border-bottom: 1px solid var(--border);
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .wss-sidebar-top input {
          padding: 7px 10px;
          font-size: 0.8rem;
        }
        .wss-new-file-box {
          padding: 8px 10px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .wss-new-file-box[hidden] {
          display: none;
        }
        .wss-resource-list {
          flex: 1 1 auto;
          overflow-y: auto;
          padding: 8px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .wss-group-label {
          font-size: 0.68rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--text-alt);
          padding: 10px 6px 4px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wss-res-row {
          display: flex;
          align-items: stretch;
          gap: 4px;
          width: 100%;
        }
        .wss-res-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          min-height: 36px;
          padding: 6px 8px;
          border-radius: 7px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 0.78rem;
          text-align: left;
          cursor: pointer;
          flex: 1;
          min-width: 0;
          box-sizing: border-box;
          transition: background 150ms ease, border-color 150ms ease;
        }
        .wss-res-item:hover {
          background: var(--background-alt);
          border-color: var(--border);
        }
        .wss-res-item.active {
          background: var(--background-alt);
          border-color: var(--accent);
          font-weight: 700;
        }
        .wss-res-name {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          min-width: 0;
          flex: 1;
        }
        .wss-res-meta {
          font-size: 0.68rem;
          color: var(--text-alt);
          opacity: 0.85;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .wss-visit-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 36px;
          padding: 0 9px;
          border-radius: 7px;
          border: 1px solid var(--border);
          background: transparent;
          color: var(--text-alt);
          font-family: var(--font-ui);
          font-size: 0.72rem;
          font-weight: 600;
          white-space: nowrap;
          flex-shrink: 0;
          cursor: pointer;
          transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
        }
        .wss-visit-btn:hover {
          background: var(--background-alt);
          border-color: var(--accent);
          color: var(--accent);
        }
        .wss-empty-note {
          padding: 5px 8px 8px;
          font-size: 0.75rem;
          color: var(--text-alt);
          opacity: 0.85;
        }
        .wss-visit-confirm {
          padding: 8px 10px;
          border-bottom: 1px solid var(--border);
          background: rgba(245, 158, 11, 0.12);
          color: var(--text-main);
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 0.75rem;
        }
        .wss-visit-confirm[hidden] {
          display: none;
        }
        .wss-res-dirty {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: var(--warning);
          flex-shrink: 0;
        }
        .wss-editor-pane {
          display: flex;
          flex-direction: column;
          min-height: 0;
          min-width: 0;
          background: var(--background-alt);
        }
        .wss-editor-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
          padding: 8px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-active-path {
          font-size: 0.82rem;
          font-weight: 700;
          color: var(--text-h);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wss-tool-btn {
          min-height: 30px;
          padding: 4px 10px;
          font-size: 0.76rem;
          border-radius: 6px;
        }
        .wss-find-bar {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 6px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-find-bar[hidden] {
          display: none;
        }
        .wss-find-bar input {
          padding: 5px 9px;
          font-size: 0.78rem;
          max-width: 260px;
        }
        .wss-diag-bar {
          padding: 7px 14px;
          font-size: 0.77rem;
          border-bottom: 1px solid var(--border);
          background: rgba(245, 158, 11, 0.12);
          color: var(--warning);
        }
        .wss-diag-bar[hidden] {
          display: none;
        }
        .wss-code-wrap {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          flex-direction: column;
          padding: 10px 14px;
        }
        #wss-code-textarea {
          flex: 1 1 auto;
          width: 100%;
          height: 100%;
          min-height: 220px;
          resize: none;
          font-family: var(--font-ui, monospace);
          font-size: 0.84rem;
          line-height: 1.5;
          padding: 12px;
          border-radius: 10px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          tab-size: 2;
          white-space: pre;
          overflow: auto;
        }
        #wss-code-textarea.wrap {
          white-space: pre-wrap;
          overflow-wrap: anywhere;
        }
        .wss-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          padding: 10px 18px;
          border-top: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-stats {
          font-size: 0.75rem;
          color: var(--text-alt);
        }
        .wss-footer-actions {
          display: flex;
          gap: 8px;
          flex-wrap: wrap;
        }
        @media (max-width: 820px) {
          .wss-workspace {
            grid-template-columns: 1fr;
            grid-template-rows: 170px minmax(0, 1fr);
          }
          .wss-sidebar {
            border-right: none;
            border-bottom: 1px solid var(--border);
          }
        }
      </style>

      <!-- INLINE ADMIN TRIGGERS OVERLAY -->
      <div id="wss-trigger-layer" hidden>
        <div class="wss-quick-corner" id="wss-quick-corner"></div>
        <div id="wss-anchor-badges"></div>
      </div>

      <!-- UNIFIED ADMIN SOURCE STUDIO MODAL -->
      <div id="wss-overlay" hidden>
        <div id="wss-modal" role="dialog" aria-modal="true" aria-labelledby="wss-title">
          <div class="wss-header">
            <div class="wss-header-title">
              <h2 id="wss-title">
                <svg-icon src="/_WOOSH_/ionicons/svg/code-slash.svg" class="icon"></svg-icon>
                <span>Source Studio</span>
              </h2>
              <span class="wss-admin-tag">Admin Mode</span>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-toggle-triggers-btn" title="Show/hide page inline triggers">Inline Triggers: ON</button>
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-close-btn" aria-label="Close Source Studio">✕</button>
            </div>
          </div>

          <div class="wss-tabs" role="tablist">
            <button type="button" class="wss-tab-btn active" data-tab="body">Full &lt;body&gt;</button>
            <button type="button" class="wss-tab-btn" data-tab="css">Stylesheets (CSS)</button>
            <button type="button" class="wss-tab-btn" data-tab="fragments">Fragments (&lt;include-html&gt;)</button>
            <button type="button" class="wss-tab-btn" data-tab="files">Site Text Files</button>
          </div>

          <div class="wss-workspace">
            <aside class="wss-sidebar">
              <div class="wss-sidebar-top">
                <input type="text" id="wss-filter-input" placeholder="Filter or search site..." aria-label="Filter or search site files" />
                <div style="display: flex; gap: 6px;">
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-refresh-btn" style="flex: 1;">Rescan</button>
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-new-file-toggle" style="flex: 1;">+ New File</button>
                </div>
              </div>

              <div class="wss-new-file-box" id="wss-new-file-box" hidden>
                <input type="text" id="wss-new-file-path" placeholder="/_WOOSH_/site/assets/custom.css" aria-label="New text file path" />
                <div style="display: flex; gap: 6px; justify-content: flex-end;">
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-new-file-cancel">Cancel</button>
                  <button type="button" class="woosh-btn active wss-tool-btn" id="wss-new-file-create">Create</button>
                </div>
              </div>

              <div class="wss-visit-confirm" id="wss-visit-confirm" hidden>
                <span id="wss-visit-confirm-text">Unsaved edits will be lost if you navigate.</span>
                <div style="display: flex; gap: 6px; justify-content: flex-end;">
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-visit-cancel">Cancel</button>
                  <button type="button" class="woosh-btn active wss-tool-btn" id="wss-visit-proceed">Leave &amp; Visit</button>
                </div>
              </div>

              <div class="wss-resource-list" id="wss-resource-list"></div>
            </aside>

            <section class="wss-editor-pane">
              <div class="wss-editor-toolbar">
                <div style="min-width: 0; display: flex; align-items: center; gap: 8px; flex: 1;">
                  <span class="wss-active-path" id="wss-active-path">Loading...</span>
                  <span class="wss-res-meta" id="wss-active-kind">HTML</span>
                  <span class="wss-res-meta" id="wss-active-status" hidden>Modified</span>
                </div>
                <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-wrap-btn">Wrap: OFF</button>
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-find-btn">Find</button>
                  <button type="button" class="woosh-btn wss-tool-btn" id="wss-revert-btn">Revert</button>
                </div>
              </div>

              <div class="wss-find-bar" id="wss-find-bar" hidden>
                <input type="text" id="wss-find-input" placeholder="Find text in file..." aria-label="Find text in file" />
                <button type="button" class="woosh-btn wss-tool-btn" id="wss-find-next">Next</button>
                <span id="wss-find-status" style="font-size: 0.74rem; color: var(--text-alt);"></span>
                <button type="button" class="woosh-btn wss-tool-btn" id="wss-find-close" style="margin-left: auto;">Close</button>
              </div>

              <div class="wss-diag-bar" id="wss-diag-bar" hidden></div>

              <div class="wss-code-wrap">
                <textarea id="wss-code-textarea" spellcheck="false" aria-label="Source code editor"></textarea>
              </div>
            </section>
          </div>

          <div class="wss-footer">
            <div class="wss-stats" id="wss-stats">Lines: 1 &middot; 0 chars</div>
            <div class="wss-footer-actions">
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-cancel-btn">Close</button>
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-apply-live-btn">Apply to Live Page</button>
              <button type="button" class="woosh-btn woosh-save-btn wss-tool-btn" id="wss-persist-file-btn">Persist File</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const modal = id("wss-modal");
    const textarea = id("wss-code-textarea");

    if (modal) {
      modal.addEventListener("mousedown", (e) => e.stopPropagation());
      modal.addEventListener("click", (e) => e.stopPropagation());
    }

    id("wss-close-btn")?.addEventListener("click", () => this.close());
    id("wss-cancel-btn")?.addEventListener("click", () => this.close());
    id("wss-overlay")?.addEventListener("click", (e) => {
      if (e.target === id("wss-overlay")) this.close();
    });

    id("wss-toggle-triggers-btn")?.addEventListener("click", () => {
      this._triggersVisible = !this._triggersVisible;
      studioPrefsStore.setItem("adminTriggers", this._triggersVisible);
      this._syncAdminVisibility();
      this._updateTriggersBtnLabel();
    });

    this.shadowRoot.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.getAttribute("data-tab");
        if (nextTab) {
          this._activeTab = nextTab;
          this._renderTabs();
          this._renderSidebarList();
          this._autoSelectFirstInTab();
        }
      });
    });

    id("wss-filter-input")?.addEventListener("input", (e) => {
      this._fileSearchQuery = e.target.value || "";
      this._renderSidebarList();
    });

    id("wss-refresh-btn")?.addEventListener("click", async () => {
      this._relUpLookupCache.clear();
      await this._discoverResources();
      this._renderSidebarList();
      this._renderInlineTriggers();
      emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "Rescanned page & site resources." });
    });

    id("wss-new-file-toggle")?.addEventListener("click", () => {
      const box = id("wss-new-file-box");
      if (!box) return;
      const isHidden = box.hasAttribute("hidden");
      if (isHidden) {
        box.removeAttribute("hidden");
        const pathInput = id("wss-new-file-path");
        if (pathInput) {
          const folder = getParentFolderPath(location.pathname);
          pathInput.placeholder = `${folder}custom.html`;
          if (!pathInput.value.trim()) {
            pathInput.value = folder;
          }
          pathInput.focus();
        }
      } else {
        box.setAttribute("hidden", "");
      }
    });

    id("wss-new-file-cancel")?.addEventListener("click", () => {
      id("wss-new-file-box")?.setAttribute("hidden", "");
    });

    id("wss-new-file-create")?.addEventListener("click", () => {
      this._createNewTextFile();
    });

    id("wss-visit-cancel")?.addEventListener("click", () => {
      this._pendingVisitUrl = null;
      id("wss-visit-confirm")?.setAttribute("hidden", "");
    });

    id("wss-visit-proceed")?.addEventListener("click", () => {
      const targetUrl = this._pendingVisitUrl;
      this._pendingVisitUrl = null;
      id("wss-visit-confirm")?.setAttribute("hidden", "");
      if (targetUrl) {
        this.close();
        window.location.href = targetUrl;
      }
    });

    id("wss-wrap-btn")?.addEventListener("click", () => {
      this._wordWrap = !this._wordWrap;
      textarea?.classList.toggle("wrap", this._wordWrap);
      const btn = id("wss-wrap-btn");
      if (btn) btn.textContent = `Wrap: ${this._wordWrap ? "ON" : "OFF"}`;
    });

    id("wss-find-btn")?.addEventListener("click", () => {
      const bar = id("wss-find-bar");
      if (!bar) return;
      if (bar.hasAttribute("hidden")) {
        bar.removeAttribute("hidden");
        id("wss-find-input")?.focus();
      } else {
        bar.setAttribute("hidden", "");
      }
    });

    id("wss-find-close")?.addEventListener("click", () => {
      id("wss-find-bar")?.setAttribute("hidden", "");
    });

    id("wss-find-input")?.addEventListener("input", (e) => {
      this._findQuery = e.target.value || "";
      this._findIdx = 0;
      this._updateFindStatus();
    });

    id("wss-find-next")?.addEventListener("click", () => {
      this._findNextMatch();
    });

    id("wss-revert-btn")?.addEventListener("click", async () => {
      await this._revertActiveBuffer();
    });

    id("wss-apply-live-btn")?.addEventListener("click", async () => {
      await this._applyActiveBufferLive();
    });

    id("wss-persist-file-btn")?.addEventListener("click", async () => {
      await this._persistActiveBuffer();
    });

    if (textarea) {
      textarea.addEventListener("input", () => {
        if (!this._selectedResource) return;
        const buf = this._buffers.get(this._selectedResource.key);
        if (buf) {
          buf.current = textarea.value;
          buf.dirty = buf.current !== buf.initial;
        }
        this._updateEditorFooterAndDiag();
        this._renderSidebarList();
      });

      textarea.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.value =
            textarea.value.substring(0, start) + "  " + textarea.value.substring(end);
          textarea.selectionStart = textarea.selectionEnd = start + 2;
          textarea.dispatchEvent(new Event("input"));
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          id("wss-find-bar")?.removeAttribute("hidden");
          id("wss-find-input")?.focus();
        }
      });
    }

    this._onWindowLayoutChange = () => {
      if (!isAdminMode() || !this._triggersVisible || this._isOpen) return;
      if (this._triggerRepositionRaf) cancelAnimationFrame(this._triggerRepositionRaf);
      this._triggerRepositionRaf = requestAnimationFrame(() => this._positionAnchorBadges());
    };
    window.addEventListener("scroll", this._onWindowLayoutChange, true);
    window.addEventListener("resize", this._onWindowLayoutChange);

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_SOURCE_STUDIO, (e) => {
        if (!isAdminMode()) {
          emitWooshEvent(WOOSH_EVENTS.FLASH, {
            message: "Switch to Admin Mode in Site Configuration to edit full <body>, CSS, fragments & site files.",
            isError: true,
          });
          return;
        }
        this.open(e.detail || {});
      }),
      onWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, () => {
        this._syncAdminVisibility();
      }),
      onWooshEvent(WOOSH_EVENTS.FRAGMENT_UPDATED, () => {
        if (isAdminMode() && this._triggersVisible) {
          requestAnimationFrame(() => this._renderInlineTriggers());
        }
      }),
      onWooshEvent("woosh:close-overlays", () => {
        if (this._isOpen) this.close();
      })
    );
  }

  _updateTriggersBtnLabel() {
    const btn = this._id("wss-toggle-triggers-btn");
    if (btn) {
      btn.textContent = `Inline Triggers: ${this._triggersVisible ? "ON" : "OFF"}`;
    }
  }

  _syncAdminVisibility() {
    const layer = this._id("wss-trigger-layer");
    const admin = isAdminMode();
    if (!admin && this._isOpen) {
      this.close();
    }
    this._updateTriggersBtnLabel();
    if (!layer) return;

    if (admin && this._triggersVisible && !this._isOpen) {
      layer.removeAttribute("hidden");
      this._renderInlineTriggers();
    } else {
      layer.setAttribute("hidden", "");
    }
  }

  async open({ tab = null, path = null, kind = null, inlineIndex = null } = {}) {
    if (!isAdminMode()) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: "Admin Mode required to open Source Studio.",
        isError: true,
      });
      return;
    }

    const overlay = this._id("wss-overlay");
    if (!overlay) return;

    this._isOpen = true;
    overlay.removeAttribute("hidden");
    overlay.classList.add("visible");
    this._syncAdminVisibility();

    await this._discoverResources();

    if (tab && ["body", "css", "fragments", "files"].includes(tab)) {
      this._activeTab = tab;
    } else if (kind === "fragment") {
      this._activeTab = "fragments";
    } else if (kind === "css" || kind === "inline-style") {
      this._activeTab = "css";
    } else if (kind === "site-file") {
      this._activeTab = "files";
    } else if (kind === "body") {
      this._activeTab = "body";
    }

    this._renderTabs();
    this._renderSidebarList();

    if (kind === "inline-style" && typeof inlineIndex === "number") {
      await this._selectResource({
        kind: "inline-style",
        key: `inline-style:${inlineIndex}`,
        path: location.pathname,
        label: `Inline <style> #${inlineIndex + 1}`,
        inlineIndex,
      });
    } else if (path) {
      const clean = sanitizeSitePath(path, location.pathname);
      const targetPath = clean.ok ? clean.path : path;
      const resolvedKind =
        kind ||
        (this._activeTab === "fragments"
          ? "fragment"
          : this._activeTab === "css"
            ? "css"
            : "site-file");
      await this._selectResource({
        kind: resolvedKind,
        key: `${resolvedKind}:${targetPath}`,
        path: targetPath,
        label: targetPath,
      });
    } else {
      await this._autoSelectFirstInTab();
    }
  }

  close() {
    const overlay = this._id("wss-overlay");
    this._isOpen = false;
    overlay?.classList.remove("visible");
    overlay?.setAttribute("hidden", "");
    this._syncAdminVisibility();
  }

  async _fetchPageBaselineHtml() {
    try {
      const local = await readLocalPersistedText(location.pathname);
      if (typeof local === "string" && local.trim()) return local;
    } catch {}
    try {
      const res = await fetch(window.location.href, { cache: "no-store" });
      if (res.ok) return await res.text();
    } catch {}
    return "<!DOCTYPE html>\n" + document.documentElement.outerHTML;
  }

  async _loadTextFile(sitePath, basePath = location.pathname) {
    const clean = sanitizeSitePath(sitePath, basePath);
    if (!clean.ok) throw new Error(clean.error || "Invalid path");

    // 1. Check existing persisted override (OPFS -> SW Cache -> IDB)
    const persisted = await readLocalPersistedText(clean.path).catch(() => null);
    if (typeof persisted === "string") {
      return { content: persisted, origin: "local-override" };
    }

    // 2. Check connected Master Directory
    try {
      const dirHandle = await getStoredDirHandle();
      if (dirHandle && (await verifyDirPermission(dirHandle, false))) {
        const text = await readFileFromDir(dirHandle, clean.siteRelPath);
        if (typeof text === "string") {
          return { content: text, origin: "disk" };
        }
      }
    } catch {}

    // 3. Fallback to HTTP fetch from server
    const res = await fetch(clean.path, { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading ${clean.path}`);
    }
    const text = await res.text();
    return { content: text, origin: "network" };
  }

  async _loadSitemapEntries() {
    let config = null;
    try {
      config = await loadSiteConfig();
    } catch {}

    const sysFolder = config?.systemFolder || "_WOOSH_";
    const candidates = getSitemapPathCandidates(config);
    const configuredPath = config?.sitemap?.path
      ? resolveRootSitePath(config.sitemap.path, `/${sysFolder}/sitemap.html`)
      : null;

    let firstReadablePath = null;
    this._rootSitemapExists = false;

    for (const candPath of candidates) {
      try {
        const { content } = await this._loadTextFile(candPath, "/");
        if (candPath === "/sitemap.html") {
          this._rootSitemapExists = true;
        }
        if (!firstReadablePath) {
          firstReadablePath = candPath;
        }
        const parsed = parseSitemapEntries(content, sysFolder);
        const active = Array.isArray(parsed?.active) ? parsed.active : [];
        if (active.length > 0 || (configuredPath && configuredPath === candPath)) {
          return { entries: active, sourcePath: candPath };
        }
      } catch {}
    }

    return {
      entries: [],
      sourcePath: firstReadablePath || candidates[candidates.length - 1] || "/_WOOSH_/sitemap.html",
    };
  }

  async _resolvePageRelUp(pagePath) {
    const norm = normalizeSitePagePath(pagePath);
    if (this._relUpLookupCache.has(norm)) {
      return this._relUpLookupCache.get(norm);
    }
    try {
      const { content } = await this._loadTextFile(norm);
      const found = discoverRelUpFromHtml(content, norm);
      const upPath = found?.resolvedPath || null;
      this._relUpLookupCache.set(norm, upPath);
      return upPath;
    } catch {
      this._relUpLookupCache.set(norm, null);
      return null;
    }
  }

  async _discoverResources() {
    const baselineHtml = await this._fetchPageBaselineHtml();
    const pagePath = location.pathname;
    const currentNorm = normalizeSitePagePath(pagePath);

    // 1. Discover <link rel="stylesheet"> & inline <style>
    const styles = discoverStylesheetsFromHtml(baselineHtml, pagePath);
    const cssQueue = [...styles.links.map((l) => l.resolvedPath)];
    const visitedCss = new Set();
    const cssList = [];

    // Also include live DOM stylesheet links not in baseline
    document.querySelectorAll('link[rel="stylesheet"][href]').forEach((el) => {
      if (el.hasAttribute("data-woosh-artifact")) return;
      const clean = sanitizeSitePath(el.getAttribute("href"), pagePath);
      if (clean.ok && !cssQueue.includes(clean.path)) cssQueue.push(clean.path);
    });

    while (cssQueue.length > 0) {
      const cssPath = cssQueue.shift();
      if (visitedCss.has(cssPath)) continue;
      visitedCss.add(cssPath);
      cssList.push({
        path: cssPath,
        label: cssPath,
      });
      try {
        const { content } = await this._loadTextFile(cssPath);
        const imports = extractCssImportUrls(content, cssPath);
        for (const imp of imports) {
          if (!visitedCss.has(imp.resolvedPath)) {
            cssQueue.push(imp.resolvedPath);
          }
        }
      } catch {}
    }

    this._discoveredCss = cssList;
    this._discoveredInlineStyles = styles.inlineStyles;

    // 2. Discover <include-html> fragments (pristine HTML + live registry)
    const fragsFromHtml = discoverFragmentsFromHtml(baselineHtml, pagePath);
    const fragMap = new Map();
    fragsFromHtml.forEach((f) => fragMap.set(f.resolvedPath, f));
    for (const live of getTrackedIncludes()) {
      if (live.resolvedPath && !fragMap.has(live.resolvedPath)) {
        fragMap.set(live.resolvedPath, {
          src: live.src,
          resolvedPath: live.resolvedPath,
          shadow: live.shadow || "",
        });
      }
    }
    this._discoveredFragments = Array.from(fragMap.values());

    // 3. Resolve current page's rel="up" parent
    let relUpInfo = null;
    const liveUpEl = Array.from(document.head?.querySelectorAll('link[rel~="up"][href]') || []).find(
      (el) => !el.hasAttribute("data-woosh-artifact")
    );
    if (liveUpEl) {
      const rawHref = liveUpEl.getAttribute("href") || "";
      const resolved = resolveSameSiteLink(rawHref, currentNorm);
      if (resolved.ok && resolved.path !== currentNorm) {
        relUpInfo = {
          href: rawHref,
          resolvedPath: resolved.path,
          title: (liveUpEl.getAttribute("title") || "").trim(),
        };
      }
    } else {
      relUpInfo = discoverRelUpFromHtml(baselineHtml, currentNorm);
    }

    // 4. Load sitemap.html entries (website root /sitemap.html first, then /_WOOSH_/sitemap.html)
    const { entries: sitemapEntries, sourcePath: sitemapSourcePath } = await this._loadSitemapEntries();
    this._activeSitemapPath = sitemapSourcePath || "/_WOOSH_/sitemap.html";

    const titleByPath = new Map();
    for (const entry of sitemapEntries) {
      const resolved = resolveSameSiteLink(entry.loc, "/");
      if (resolved.ok) {
        titleByPath.set(
          normalizeSitePagePath(resolved.path),
          String(entry.title || "").trim()
        );
      }
    }

    if (relUpInfo) {
      const parentTitle =
        relUpInfo.title ||
        titleByPath.get(relUpInfo.resolvedPath) ||
        relUpInfo.resolvedPath.split("/").pop() ||
        relUpInfo.resolvedPath;
      this._currentRelUpParent = {
        path: relUpInfo.resolvedPath,
        label: parentTitle,
        rawHref: relUpInfo.href,
      };
    } else {
      this._currentRelUpParent = null;
    }

    const pageRelUpMap = new Map();
    pageRelUpMap.set(currentNorm, this._currentRelUpParent?.path || null);

    try {
      const siteCache = await getSiteCache();
      if (siteCache?.pages) {
        for (const [rawPagePath, info] of Object.entries(siteCache.pages)) {
          if (!info) continue;
          const normPage = normalizeSitePagePath(rawPagePath);
          if (normPage === currentNorm) continue;
          if (info.up) {
            const upRes = resolveSameSiteLink(info.up, normPage);
            if (upRes.ok) pageRelUpMap.set(normPage, upRes.path);
          }
        }
      }
    } catch {}

    const toInspect = [];
    for (const entry of sitemapEntries) {
      const resolved = resolveSameSiteLink(entry.loc, "/");
      if (!resolved.ok) continue;
      const candNorm = normalizeSitePagePath(resolved.path);
      if (candNorm === currentNorm || pageRelUpMap.has(candNorm)) continue;
      toInspect.push(candNorm);
      if (toInspect.length >= 24) break;
    }

    if (toInspect.length > 0) {
      await Promise.allSettled(
        toInspect.map(async (candNorm) => {
          const upPath = await this._resolvePageRelUp(candNorm);
          pageRelUpMap.set(candNorm, upPath);
        })
      );
    }

    this._discoveredChildPages = resolveChildPagesFromSitemap({
      currentPath: currentNorm,
      sitemapEntries,
      pageRelUpMap,
    });

    // 5. Discover all editable site text files & scope current folder files
    const additional = [
      ...cssList.map((c) => c.path),
      ...this._discoveredFragments.map((f) => f.resolvedPath),
      ...(this._currentRelUpParent ? [this._currentRelUpParent.path] : []),
      ...this._discoveredChildPages.map((c) => c.path),
      ...(this._rootSitemapExists ? ["/sitemap.html"] : []),
      ...(this._activeSitemapPath ? [this._activeSitemapPath] : []),
    ];
    const siteScan = await listEditableSiteFiles({
      additionalPaths: additional,
      knownFragments: this._discoveredFragments.map((f) => f.resolvedPath),
    });
    this._discoveredSiteFiles = siteScan.files;
    this._filesFromDir = siteScan.fromDirectory;
    this._discoveredFolderFiles = listFilesInSameFolder(this._discoveredSiteFiles, currentNorm);
  }

  _renderTabs() {
    this.shadowRoot.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === this._activeTab);
    });
  }

  _navigateToPage(targetPath) {
    const clean = resolveSameSiteLink(targetPath, location.pathname);
    const dest = clean.ok ? clean.path : targetPath;
    if (!dest) return;

    const hasDirty = Array.from(this._buffers.values()).some((b) => b.dirty);
    if (hasDirty) {
      this._pendingVisitUrl = dest;
      const confirmBox = this._id("wss-visit-confirm");
      const textEl = this._id("wss-visit-confirm-text");
      if (textEl) {
        textEl.textContent = `Unsaved edits exist. Leave current page and visit ${dest}?`;
      }
      confirmBox?.removeAttribute("hidden");
      return;
    }

    this.close();
    window.location.href = dest;
  }

  _renderSidebarList() {
    const listEl = this._id("wss-resource-list");
    if (!listEl) return;

    const query = this._fileSearchQuery.trim().toLowerCase();
    const matches = (txt) => !query || String(txt || "").toLowerCase().includes(query);
    const isDirty = (key) => Boolean(this._buffers.get(key)?.dirty);
    const isActive = (key) => this._selectedResource?.key === key;

    const renderItem = ({ kind, key, path, label, badge, inlineIndex, visitPath = null }) => {
      const dirtyDot = isDirty(key) ? '<span class="wss-res-dirty" title="Unsaved edits"></span>' : "";
      const activeCls = isActive(key) ? " active" : "";
      const extraAttr = typeof inlineIndex === "number" ? `data-inline-idx="${inlineIndex}"` : "";
      const btnHtml = `
        <button type="button" class="wss-res-item${activeCls}"
          data-res-kind="${escapeHtml(kind)}"
          data-res-key="${escapeHtml(key)}"
          data-res-path="${escapeHtml(path)}"
          data-res-label="${escapeHtml(label)}"
          ${extraAttr}>
          <span class="wss-res-name" title="${escapeHtml(path)}">${escapeHtml(label)}</span>
          ${dirtyDot}
          <span class="wss-res-meta">${escapeHtml(badge)}</span>
        </button>
      `;
      if (!visitPath) return btnHtml;
      return `
        <div class="wss-res-row">
          ${btnHtml}
          <button type="button" class="wss-visit-btn" data-visit-path="${escapeHtml(visitPath)}" title="Navigate browser to ${escapeHtml(visitPath)}">Visit</button>
        </div>
      `;
    };

    const chunks = [];

    if (this._activeTab === "body") {
      chunks.push('<div class="wss-group-label">Active Page Document</div>');
      chunks.push(
        renderItem({
          kind: "body",
          key: `body:${location.pathname}`,
          path: location.pathname,
          label: "Full <body> HTML",
          badge: "BODY",
        })
      );
      if (this._discoveredInlineStyles.length > 0) {
        chunks.push('<div class="wss-group-label">Inline &lt;style&gt; Blocks</div>');
        this._discoveredInlineStyles.forEach((st) => {
          if (!matches(st.id)) return;
          chunks.push(
            renderItem({
              kind: "inline-style",
              key: `inline-style:${st.index}`,
              path: location.pathname,
              label: st.id,
              badge: "STYLE",
              inlineIndex: st.index,
            })
          );
        });
      }
    } else if (this._activeTab === "css") {
      chunks.push('<div class="wss-group-label">Linked &amp; @import Stylesheets</div>');
      const cssItems = this._discoveredCss.filter((c) => matches(c.path));
      if (cssItems.length === 0) {
        chunks.push('<div class="wss-empty-note">No stylesheets found on this page.</div>');
      } else {
        cssItems.forEach((c) => {
          chunks.push(
            renderItem({
              kind: "css",
              key: `css:${c.path}`,
              path: c.path,
              label: c.path.split("/").pop() || c.path,
              badge: "CSS",
            })
          );
        });
      }

      if (this._discoveredInlineStyles.length > 0) {
        chunks.push('<div class="wss-group-label">Inline &lt;style&gt; Elements</div>');
        this._discoveredInlineStyles.forEach((st) => {
          if (!matches(st.id)) return;
          chunks.push(
            renderItem({
              kind: "inline-style",
              key: `inline-style:${st.index}`,
              path: location.pathname,
              label: st.id,
              badge: "STYLE",
              inlineIndex: st.index,
            })
          );
        });
      }
    } else if (this._activeTab === "fragments") {
      chunks.push('<div class="wss-group-label">Page &lt;include-html&gt; Partials</div>');
      const frags = this._discoveredFragments.filter((f) => matches(f.resolvedPath));
      if (frags.length === 0) {
        chunks.push('<div class="wss-empty-note">No &lt;include-html&gt; fragments on this page.</div>');
      } else {
        frags.forEach((f) => {
          chunks.push(
            renderItem({
              kind: "fragment",
              key: `fragment:${f.resolvedPath}`,
              path: f.resolvedPath,
              label: f.resolvedPath.split("/").pop() || f.resolvedPath,
              badge: f.shadow ? `FRAG · ${f.shadow}` : "FRAG",
            })
          );
        });
      }

      const otherAssets = this._discoveredSiteFiles.filter(
        (sf) =>
          sf.category === "fragment" &&
          !frags.some((f) => f.resolvedPath === sf.path) &&
          matches(sf.path)
      );
      if (otherAssets.length > 0) {
        chunks.push('<div class="wss-group-label">Other Site Partials</div>');
        otherAssets.forEach((sf) => {
          chunks.push(
            renderItem({
              kind: "fragment",
              key: `fragment:${sf.path}`,
              path: sf.path,
              label: sf.path,
              badge: "PARTIAL",
            })
          );
        });
      }
    } else if (query) {
      const filtered = this._discoveredSiteFiles.filter((f) => matches(f.path));
      chunks.push(`<div class="wss-group-label">Site-Wide Search Results (${filtered.length})</div>`);
      if (filtered.length === 0) {
        chunks.push('<div class="wss-empty-note">No matching site files. Use + New File to create one.</div>');
      } else {
        filtered.forEach((f) => {
          const kind =
            f.category === "stylesheet"
              ? "css"
              : f.category === "fragment"
                ? "fragment"
                : "site-file";
          chunks.push(
            renderItem({
              kind,
              key: `file:${f.path}`,
              path: f.path,
              label: f.path,
              badge: f.path.split(".").pop()?.toUpperCase() || "TXT",
            })
          );
        });
      }
    } else {
      const currentNorm = normalizeSitePagePath(location.pathname);
      const currentFolder = getParentFolderPath(currentNorm);

      // 1. Parent Page (rel="up")
      chunks.push('<div class="wss-group-label">Parent Page (rel="up")</div>');
      if (this._currentRelUpParent) {
        const up = this._currentRelUpParent;
        chunks.push(
          renderItem({
            kind: "site-file",
            key: `file:${up.path}`,
            path: up.path,
            label: up.label,
            badge: "UP",
            visitPath: up.path,
          })
        );
      } else {
        chunks.push('<div class="wss-empty-note">No parent link (rel="up") on this page.</div>');
      }

      // 2. Files in Current Folder
      chunks.push(`<div class="wss-group-label" title="${escapeHtml(currentFolder)}">Folder: ${escapeHtml(currentFolder)}</div>`);
      if (this._discoveredFolderFiles.length === 0) {
        chunks.push('<div class="wss-empty-note">No editable files discovered in this folder.</div>');
      } else {
        this._discoveredFolderFiles.forEach((f) => {
          const kind =
            f.category === "stylesheet"
              ? "css"
              : f.category === "fragment"
                ? "fragment"
                : "site-file";
          const displayLabel = f.path === currentNorm ? `${f.name} (current)` : f.name;
          chunks.push(
            renderItem({
              kind,
              key: `file:${f.path}`,
              path: f.path,
              label: displayLabel,
              badge: f.path.split(".").pop()?.toUpperCase() || "TXT",
            })
          );
        });
      }

      // 3. Child Pages (sitemap.html)
      const sitemapSource = this._activeSitemapPath || "/_WOOSH_/sitemap.html";
      chunks.push(
        `<div class="wss-group-label" title="Resolved from website root path ${escapeHtml(sitemapSource)}">Child Pages (${escapeHtml(sitemapSource)})</div>`
      );
      if (this._discoveredChildPages.length === 0) {
        chunks.push(
          `<div class="wss-empty-note">No child pages found in ${escapeHtml(sitemapSource)}.</div>`
        );
      } else {
        this._discoveredChildPages.forEach((child) => {
          chunks.push(
            renderItem({
              kind: "site-file",
              key: `file:${child.path}`,
              path: child.path,
              label: child.title,
              badge: child.matchReason === "rel-up" ? "UP" : "SUB",
              visitPath: child.path,
            })
          );
        });
      }
    }

    listEl.innerHTML = chunks.join("");
    listEl.querySelectorAll("[data-res-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const inlineRaw = btn.getAttribute("data-inline-idx");
        await this._selectResource({
          kind: btn.getAttribute("data-res-kind"),
          key: btn.getAttribute("data-res-key"),
          path: btn.getAttribute("data-res-path"),
          label: btn.getAttribute("data-res-label"),
          inlineIndex: inlineRaw !== null ? Number(inlineRaw) : undefined,
        });
      });
    });

    listEl.querySelectorAll("[data-visit-path]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._navigateToPage(btn.getAttribute("data-visit-path"));
      });
    });
  }

  async _autoSelectFirstInTab() {
    if (this._activeTab === "body") {
      await this._selectResource({
        kind: "body",
        key: `body:${location.pathname}`,
        path: location.pathname,
        label: "Full <body> HTML",
      });
      return;
    }
    if (this._activeTab === "css") {
      if (this._discoveredCss.length > 0) {
        const first = this._discoveredCss[0];
        await this._selectResource({
          kind: "css",
          key: `css:${first.path}`,
          path: first.path,
          label: first.path,
        });
        return;
      }
      if (this._discoveredInlineStyles.length > 0) {
        const firstSt = this._discoveredInlineStyles[0];
        await this._selectResource({
          kind: "inline-style",
          key: `inline-style:${firstSt.index}`,
          path: location.pathname,
          label: firstSt.id,
          inlineIndex: firstSt.index,
        });
        return;
      }
    }
    if (this._activeTab === "fragments" && this._discoveredFragments.length > 0) {
      const first = this._discoveredFragments[0];
      await this._selectResource({
        kind: "fragment",
        key: `fragment:${first.resolvedPath}`,
        path: first.resolvedPath,
        label: first.resolvedPath,
      });
      return;
    }

    const currentNorm = normalizeSitePagePath(location.pathname);
    const currentInFolder = this._discoveredFolderFiles.find((f) => f.path === currentNorm);
    const preferredFolderFile = currentInFolder || this._discoveredFolderFiles[0];
    if (preferredFolderFile) {
      const kind =
        preferredFolderFile.category === "stylesheet"
          ? "css"
          : preferredFolderFile.category === "fragment"
            ? "fragment"
            : "site-file";
      await this._selectResource({
        kind,
        key: `file:${preferredFolderFile.path}`,
        path: preferredFolderFile.path,
        label: preferredFolderFile.name,
      });
      return;
    }

    if (this._currentRelUpParent) {
      await this._selectResource({
        kind: "site-file",
        key: `file:${this._currentRelUpParent.path}`,
        path: this._currentRelUpParent.path,
        label: this._currentRelUpParent.label,
      });
      return;
    }

    if (this._discoveredChildPages.length > 0) {
      const firstChild = this._discoveredChildPages[0];
      await this._selectResource({
        kind: "site-file",
        key: `file:${firstChild.path}`,
        path: firstChild.path,
        label: firstChild.title,
      });
      return;
    }

    if (this._discoveredSiteFiles.length > 0) {
      const first = this._discoveredSiteFiles[0];
      const kind =
        first.category === "stylesheet"
          ? "css"
          : first.category === "fragment"
            ? "fragment"
            : "site-file";
      await this._selectResource({
        kind,
        key: `file:${first.path}`,
        path: first.path,
        label: first.path,
      });
    }
  }

  async _selectResource(res) {
    if (!res) return;
    this._selectedResource = res;

    let buf = this._buffers.get(res.key);
    if (!buf) {
      let initial = "";
      let origin = "live";
      try {
        if (res.kind === "body") {
          initial = await getCleanBodyHtmlForEditor();
        } else if (res.kind === "inline-style") {
          const st = this._discoveredInlineStyles.find((s) => s.index === res.inlineIndex);
          initial = st?.content || "";
        } else {
          const loaded = await this._loadTextFile(res.path);
          initial = loaded.content;
          origin = loaded.origin;
        }
      } catch (err) {
        initial = `/* Failed to load ${res.path}: ${err.message} */`;
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: `Failed to load ${res.path}: ${err.message}`,
          isError: true,
        });
      }

      buf = {
        kind: res.kind,
        key: res.key,
        path: res.path,
        label: res.label,
        inlineIndex: res.inlineIndex,
        initial,
        current: initial,
        dirty: false,
        origin,
      };
      this._buffers.set(res.key, buf);
    }

    const textarea = this._id("wss-code-textarea");
    if (textarea) {
      textarea.value = buf.current;
    }

    const pathEl = this._id("wss-active-path");
    const kindEl = this._id("wss-active-kind");
    if (pathEl) pathEl.textContent = res.kind === "body" ? `${location.pathname} <body>` : res.path;
    if (kindEl) kindEl.textContent = res.kind.toUpperCase();

    const applyLiveBtn = this._id("wss-apply-live-btn");
    if (applyLiveBtn) {
      const supportsLive =
        res.kind === "body" ||
        res.kind === "css" ||
        res.kind === "inline-style" ||
        res.kind === "fragment";
      applyLiveBtn.style.display = supportsLive ? "inline-flex" : "none";
    }

    this._updateEditorFooterAndDiag();
    this._renderSidebarList();
  }

  _updateFindStatus() {
    const textarea = this._id("wss-code-textarea");
    const statusEl = this._id("wss-find-status");
    if (!statusEl) return;

    const query = String(this._findQuery || "");
    if (!query || !textarea) {
      statusEl.textContent = "";
      return;
    }

    const haystack = textarea.value.toLowerCase();
    const needle = query.toLowerCase();
    let count = 0;
    let pos = 0;
    while ((pos = haystack.indexOf(needle, pos)) !== -1) {
      count += 1;
      pos += Math.max(1, needle.length);
    }

    if (count === 0) {
      statusEl.textContent = "0 matches";
      return;
    }

    const active = ((this._findIdx % count) + count) % count;
    statusEl.textContent = `${active + 1} / ${count}`;
  }

  _findNextMatch() {
    const textarea = this._id("wss-code-textarea");
    const query = String(this._findQuery || "");
    if (!textarea || !query) {
      this._updateFindStatus();
      return;
    }

    const haystack = textarea.value.toLowerCase();
    const needle = query.toLowerCase();
    const matches = [];
    let pos = 0;
    while ((pos = haystack.indexOf(needle, pos)) !== -1) {
      matches.push(pos);
      pos += Math.max(1, needle.length);
    }

    if (matches.length === 0) {
      this._updateFindStatus();
      return;
    }

    const idx = ((this._findIdx % matches.length) + matches.length) % matches.length;
    const matchPos = matches[idx];
    this._findIdx = (idx + 1) % matches.length;

    textarea.focus();
    textarea.setSelectionRange(matchPos, matchPos + query.length);
    this._updateFindStatus();
  }

  _updateEditorFooterAndDiag() {
    const textarea = this._id("wss-code-textarea");
    const statsEl = this._id("wss-stats");
    const statusEl = this._id("wss-active-status");
    const diagEl = this._id("wss-diag-bar");
    const text = textarea ? textarea.value : "";

    const stats = computeCodeEditorStats(text);
    if (statsEl) {
      statsEl.textContent = `Lines: ${stats.lines} · ${stats.chars} chars · ${stats.bytes} bytes`;
    }

    const buf = this._selectedResource ? this._buffers.get(this._selectedResource.key) : null;
    if (statusEl) {
      if (buf?.dirty) {
        statusEl.textContent = "Unsaved edits";
        statusEl.removeAttribute("hidden");
      } else if (buf?.origin === "local-override") {
        statusEl.textContent = "Local preview override";
        statusEl.removeAttribute("hidden");
      } else {
        statusEl.setAttribute("hidden", "");
      }
    }

    if (diagEl) {
      if (this._selectedResource?.kind === "body") {
        const diag = validateBodyMarkup(text);
        if (diag.warnings.length > 0) {
          diagEl.textContent = diag.warnings.join(" ");
          diagEl.removeAttribute("hidden");
        } else {
          diagEl.setAttribute("hidden", "");
        }
      } else {
        diagEl.setAttribute("hidden", "");
      }
    }
  }

  async _revertActiveBuffer() {
    if (!this._selectedResource) return;
    this._buffers.delete(this._selectedResource.key);
    await this._selectResource(this._selectedResource);
    emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "Reverted editor buffer." });
  }

  async _createNewTextFile() {
    const input = this._id("wss-new-file-path");
    const rawPath = input?.value?.trim() || "";
    const clean = sanitizeSitePath(rawPath, location.pathname);
    if (!clean.ok) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, { message: clean.error || "Invalid path.", isError: true });
      return;
    }
    if (!isTextEditablePath(clean.path)) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: "Only editable text file extensions (.html, .css, .js, .json, .xml, .md, .txt, .svg) are supported.",
        isError: true,
      });
      return;
    }

    const cat = categorizeSiteFilePath(clean.path);
    const kind = cat === "stylesheet" ? "css" : cat === "fragment" ? "fragment" : "site-file";
    const key = `${kind}:${clean.path}`;
    const starter = clean.path.endsWith(".css")
      ? `/* ${clean.path} */\n`
      : clean.path.endsWith(".json")
        ? "{\n  \n}\n"
        : "";

    this._buffers.set(key, {
      kind,
      key,
      path: clean.path,
      label: clean.path,
      initial: "",
      current: starter,
      dirty: true,
      origin: "new-file",
    });

    if (!this._discoveredSiteFiles.some((f) => f.path === clean.path)) {
      this._discoveredSiteFiles.unshift({ path: clean.path, category: cat });
    }
    this._discoveredFolderFiles = listFilesInSameFolder(
      this._discoveredSiteFiles,
      normalizeSitePagePath(location.pathname)
    );

    this._id("wss-new-file-box")?.setAttribute("hidden", "");
    if (input) input.value = "";
    await this._selectResource({ kind, key, path: clean.path, label: clean.path });
  }

  _applyBodyToLiveDocument(rawBodyHtml) {
    const cleanBody = stripTransientCmsMarkersFromHtml(rawBodyHtml);

    // Detach mounted CMS artifact elements before replacing document.body
    const artifacts = Array.from(document.body.children).filter(
      (el) => el.hasAttribute("data-woosh-artifact") || el.tagName.startsWith("WOOSH-")
    );
    artifacts.forEach((el) => el.remove());

    document.body.innerHTML = cleanBody;

    // Re-attach CMS plugin host elements cleanly at end of body
    artifacts.forEach((el) => document.body.appendChild(el));

    // Re-hydrate <block-editor> editing state if WooshEngine edit mode was active
    const wooshUi = document.querySelector("woosh-ui");
    const blockEditor =
      document.getElementById("woosh-editable-content") || document.querySelector("block-editor");
    if (blockEditor && wooshUi) {
      blockEditor.editable = Boolean(wooshUi._isEditing);
      blockEditor.addEventListener("input", () => wooshUi.markDirty());
    }

    setBodySourceOverride(cleanBody);
    emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "source-studio-body" });
    emitWooshEvent(WOOSH_EVENTS.BODY_SOURCE_UPDATED, { path: location.pathname });
  }

  _applyLiveCssOverride(cssPath, cssText) {
    let styleEl = document.head.querySelector(`style[data-woosh-live-css="${cssPath}"]`);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.setAttribute("data-woosh-artifact", "true");
      styleEl.setAttribute("data-woosh-live-css", cssPath);
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = cssText;
    emitWooshEvent(WOOSH_EVENTS.CSS_UPDATED, { path: cssPath, content: cssText });
  }

  async _applyActiveBufferLive() {
    if (!this._selectedResource) return;
    const text = this._id("wss-code-textarea")?.value ?? "";
    const res = this._selectedResource;

    if (res.kind === "body") {
      this._applyBodyToLiveDocument(text);
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: "✅ Live <body> updated (click Persist File or toolbar Persist to save page).",
      });
    } else if (res.kind === "css") {
      this._applyLiveCssOverride(res.path, text);
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: `✅ Live CSS preview applied for ${res.path}`,
      });
    } else if (res.kind === "inline-style") {
      const nonArtifacts = Array.from(document.querySelectorAll("style")).filter(
        (s) => !s.hasAttribute("data-woosh-artifact")
      );
      const targetStyle = nonArtifacts[res.inlineIndex];
      if (targetStyle) {
        targetStyle.textContent = text;
        if (targetStyle.closest("body")) {
          setBodySourceOverride(stripTransientCmsMarkersFromHtml(document.body.innerHTML));
        }
        emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "source-studio-inline-css" });
        emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "✅ Inline <style> updated on page." });
      }
    } else if (res.kind === "fragment") {
      emitWooshEvent(WOOSH_EVENTS.FRAGMENT_UPDATED, { path: res.path, content: text });
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: `✅ Live fragment updated: ${res.path}`,
      });
    }
  }

  async _persistActiveBuffer() {
    if (!this._selectedResource) return;
    const res = this._selectedResource;
    const text = this._id("wss-code-textarea")?.value ?? "";
    const buf = this._buffers.get(res.key);

    if (res.kind === "body" || res.kind === "inline-style") {
      await this._applyActiveBufferLive();
      const wooshUi = document.querySelector("woosh-ui");
      if (wooshUi && typeof wooshUi.savePage === "function") {
        const ok = await wooshUi.savePage();
        if (ok && buf) {
          buf.initial = text;
          buf.dirty = false;
          this._updateEditorFooterAndDiag();
          this._renderSidebarList();
        }
      } else {
        const cleanHtml = await getCleanHTML({ renderOriginal: true });
        await saveFileSmart(location.pathname, cleanHtml, "index.html", [
          { description: "HTML Files", accept: { "text/html": [".html", ".htm"] } },
        ]);
        if (buf) {
          buf.initial = text;
          buf.dirty = false;
          this._updateEditorFooterAndDiag();
          this._renderSidebarList();
        }
      }
      return;
    }

    // Persist CSS, fragment partial, or arbitrary site text file via saveFileSmart
    try {
      const clean = sanitizeSitePath(res.path, location.pathname);
      if (!clean.ok) throw new Error(clean.error || "Invalid path");
      const filename = clean.path.split("/").pop() || "file.txt";
      const ext = filename.includes(".") ? filename.split(".").pop().toLowerCase() : "txt";
      const types = [
        {
          description: `${ext.toUpperCase()} Files`,
          accept: { "text/plain": [`.${ext}`] },
        },
      ];

      const saveRes = await saveFileSmart(clean.path, text, filename, types, {
        kind: res.kind === "fragment" ? "fragment" : "asset",
      });

      if (res.kind === "css") {
        this._applyLiveCssOverride(clean.path, text);
      } else if (res.kind === "fragment") {
        emitWooshEvent(WOOSH_EVENTS.FRAGMENT_UPDATED, { path: clean.path, content: text });
      }

      if (buf) {
        buf.initial = text;
        buf.current = text;
        buf.dirty = false;
        buf.origin = "local-override";
      }

      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, { path: clean.path });
      this._updateEditorFooterAndDiag();
      this._renderSidebarList();

      const targetsStr = (saveRes?.targets || []).join(", ") || "local store";
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: saveRes?.savedDirectly
          ? `✅ Saved ${clean.path} directly to disk & ${targetsStr}!`
          : `✅ Saved ${clean.path} (${targetsStr}) & queued for publish.`,
      });
    } catch (err) {
      if (err?.name === "AbortError") return;
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: `Failed to save ${res.path}: ${err.message}`,
        isError: true,
      });
    }
  }

  _renderInlineTriggers() {
    const corner = this._id("wss-quick-corner");
    const badgesWrap = this._id("wss-anchor-badges");
    if (!corner || !badgesWrap || !isAdminMode() || !this._triggersVisible || this._isOpen) return;

    // 1. Top-right Admin Quick Pills (Full Body + Main CSS)
    const liveLinks = Array.from(document.head.querySelectorAll('link[rel="stylesheet"][href]'))
      .filter((el) => !el.hasAttribute("data-woosh-artifact"))
      .map((el) => sanitizeSitePath(el.getAttribute("href"), location.pathname))
      .filter((r) => r.ok)
      .slice(0, 2);

    const pills = [
      `<button type="button" class="wss-corner-pill wss-corner-pill--warn" data-open-kind="body">
        <svg-icon src="/_WOOSH_/ionicons/svg/code-slash.svg" class="icon"></svg-icon>
        <span>Edit &lt;body&gt;</span>
      </button>`,
      ...liveLinks.map(
        (lnk) => `
          <button type="button" class="wss-corner-pill" data-open-kind="css" data-open-path="${escapeHtml(lnk.path)}">
            <svg-icon src="/_WOOSH_/ionicons/svg/color-palette.svg" class="icon"></svg-icon>
            <span>CSS: ${escapeHtml(lnk.path.split("/").pop())}</span>
          </button>
        `
      ),
      `<button type="button" class="wss-corner-pill" data-open-kind="site-file" data-open-tab="files">
        <svg-icon src="/_WOOSH_/ionicons/svg/folder-open.svg" class="icon"></svg-icon>
        <span>Site Files</span>
      </button>`,
    ];
    corner.innerHTML = pills.join("");
    corner.querySelectorAll("[data-open-kind]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.open({
          tab: btn.getAttribute("data-open-tab") || undefined,
          kind: btn.getAttribute("data-open-kind"),
          path: btn.getAttribute("data-open-path") || undefined,
        });
      });
    });

    // 2. Positioned badges anchored near each active <include-html> fragment container
    const tracked = getTrackedIncludes();
    this._anchorTargets = [];
    badgesWrap.innerHTML = "";

    const seenParents = new Set();
    tracked.forEach((entry, idx) => {
      const host = entry.element || entry.parentElement;
      if (!host || !host.isConnected || !entry.resolvedPath) return;
      if (seenParents.has(host)) return;
      seenParents.add(host);

      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "wss-inline-badge";
      badge.title = `Admin: Edit fragment ${entry.resolvedPath}`;
      const shortName = entry.resolvedPath.split("/").pop() || entry.resolvedPath;
      badge.innerHTML = `<svg-icon src="/_WOOSH_/ionicons/svg/layers.svg"></svg-icon> <span>Fragment: ${escapeHtml(shortName)}</span>`;
      badge.addEventListener("click", () => {
        this.open({
          tab: "fragments",
          kind: "fragment",
          path: entry.resolvedPath,
        });
      });
      badgesWrap.appendChild(badge);
      this._anchorTargets.push({ host, badge, idx });
    });

    this._positionAnchorBadges();
  }

  _positionAnchorBadges() {
    if (!Array.isArray(this._anchorTargets)) return;
    for (const item of this._anchorTargets) {
      if (!item.host?.isConnected) {
        item.badge.style.display = "none";
        continue;
      }
      const rect = item.host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.top > window.innerHeight) {
        item.badge.style.display = "none";
        continue;
      }
      item.badge.style.display = "inline-flex";
      const top = Math.max(8, Math.min(window.innerHeight - 36, rect.top + 4));
      const left = Math.max(8, Math.min(window.innerWidth - 190, rect.left + 6));
      item.badge.style.top = `${Math.round(top)}px`;
      item.badge.style.left = `${Math.round(left)}px`;
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-source-studio")) {
  customElements.define("woosh-source-studio", SourceStudio);
}

registerWooshPlugin({
  id: "cms-source-studio",
  category: "cms",
  tagName: "woosh-source-studio",
  description: "Admin-only Unified Source Studio for full <body>, CSS, fragments, and site files.",
});
