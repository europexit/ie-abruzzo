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
} from "../../lib/sourceStudioCore.js";
import {
  getCleanHTML,
  getCleanBodyHtmlForEditor,
  setBodySourceOverride,
  getBodySourceOverride,
} from "../../lib/serializer.js";
import { listEditableSiteFiles, getSiteCache } from "../../lib/siteScanner.js";
import { parseSitemapEntries } from "../../../lib/sitemap-generator.js";
import {
  DEFAULT_SITEMAP_PATH,
  loadSiteConfig,
  getSystemRootPrefix,
  resolveConfiguredSystemFolder,
} from "../../../lib/siteConfigStore.js";
import { saveFileSmart, readFileFromDir } from "../../../lib/fileIO.js";
import {
  readLocalPersistedText,
  sanitizeArbitraryStoragePath,
  isLikelyBinaryPath,
  SW_EDITS_CACHE,
} from "../../../lib/persistStore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../../lib/dirStore.js";
import {
  STORAGE_BACKENDS,
  formatStorageBytes,
  formatStorageResourceKey,
  buildStorageFolderTree,
  discoverAllAccessibleStorage,
  readAccessibleStorageFile,
  writeAccessibleStorageFile,
} from "../../lib/storageExplorer.js";
import { getTrackedIncludes } from "../../../plugins/woosh/include-html/IncludeHtml.js";
import { createNSStore } from "../../../lib/nsstore.js";
import { escapeHtml } from "../../../lib/utils.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  isAdminMode,
} from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import {
  requestTopPanelOpen,
  closeTopPanel,
  isTopPanelOpen,
  TOP_PANEL_CHANGE_EVENT,
} from "../../lib/topPanelDock.js";

const studioPrefsStore = createNSStore({ storage: typeof localStorage !== "undefined" ? localStorage : null, namespace: "woosh" });

/**
 * Unified Admin Source Studio & Inline Trigger Overlay Web Component.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class SourceStudio extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._isOpen = false;
    this._triggersVisible = studioPrefsStore.getItem("adminTriggers") !== false;

    this._activeTab = "body"; // "body" | "css" | "fragments" | "files" | "storage"
    this._selectedResource = null; // { kind, key, path, label, inlineIndex?, backend?, scope? }
    this._buffers = new Map(); // resourceKey -> { initial, current, kind, path, label, dirty, inlineIndex?, backend?, scope?, isBinary?, readOnly? }

    this._discoveredCss = [];
    this._discoveredInlineStyles = [];
    this._discoveredFragments = [];
    this._discoveredSiteFiles = [];
    this._discoveredFolderFiles = [];
    this._currentRelUpParent = null;
    this._discoveredChildPages = [];
    this._activeSitemapPath = DEFAULT_SITEMAP_PATH;
    this._rootSitemapExists = false;
    this._relUpLookupCache = new Map();
    this._pendingVisitUrl = null;
    this._filesFromDir = false;
    this._fileSearchQuery = "";
    this._wordWrap = false;
    this._findQuery = "";
    this._findIdx = 0;

    this._storageSnapshot = null;
    this._storageLoading = false;
    this._storageDirectBackend = STORAGE_BACKENDS.OPFS;
    this._storageDirectScope = SW_EDITS_CACHE;
    this._storageExpandedNodes = new Set([
      "root:fs",
      "root:opfs",
      "root:swcache",
      "root:idb",
    ]);

    this._triggerRepositionRaf = null;
    this._onWindowLayoutChange = null;
    this._themeUnsub = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this._bindEvents();
    this._syncAdminVisibility();
  }

  disconnectedCallback() {
    this._themeUnsub?.();
    this._themeUnsub = null;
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
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    const sysRoot = getSystemRootPrefix(null, import.meta.url);
    this._sysRoot = sysRoot;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        #wss-trigger-layer,
        #wss-overlay {
          all: initial;
          box-sizing: border-box;
          font-family: var(--font-ui);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--text-main);
          -webkit-font-smoothing: antialiased;
        }

        [hidden] {
          display: none !important;
        }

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
          min-height: 22px;
          padding: 2px 7px;
          border-radius: 5px;
          border: 1px solid var(--warning, #b45309);
          background: var(--background-alt, #fff);
          color: var(--text-main, #23382b);
          font-family: var(--font-ui);
          font-size: 11px;
          line-height: 1.2;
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
          width: 12px;
          height: 12px;
        }
        .wss-quick-corner {
          position: fixed;
          top: 10px;
          right: 10px;
          pointer-events: auto;
          display: flex;
          gap: 5px;
          flex-wrap: wrap;
          justify-content: flex-end;
          max-width: 70vw;
        }
        .wss-corner-pill {
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          min-height: 24px;
          padding: 3px 8px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--background-alt);
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 11px;
          line-height: 1.2;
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

        /* ── Source Studio Top-Docked Panel ── */
        #wss-overlay {
          position: relative;
          z-index: auto;
          width: 100%;
          background: var(--surface-soft);
          display: none;
          align-items: flex-start;
          justify-content: center;
          padding: 12px 16px;
        }
        #wss-overlay.visible {
          display: flex;
        }
        #wss-modal {
          background: var(--background-alt);
          color: var(--text-main);
          border: 1px solid var(--border);
          border-radius: 12px;
          width: min(1240px, 100%);
          height: clamp(460px, 74vh, 780px);
          display: flex;
          flex-direction: column;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
          overflow: hidden;
          font-family: var(--font-ui);
        }
        .wss-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 8px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-header-title {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .wss-header-title h2 {
          margin: 0;
          font-size: 1rem;
          color: var(--text-h);
          display: flex;
          align-items: center;
          gap: 7px;
        }
        .wss-admin-tag {
          font-size: 0.68rem;
          font-weight: 800;
          text-transform: uppercase;
          padding: 2px 6px;
          border-radius: 5px;
          border: 1px solid var(--warning);
          color: var(--warning);
          background: rgba(245, 158, 11, 0.12);
        }
        .wss-tabs {
          display: flex;
          gap: 5px;
          padding: 5px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          overflow-x: auto;
          flex-shrink: 0;
        }
        .wss-tab-btn {
          padding: 3px 9px;
          min-height: 26px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 0.78rem;
          line-height: 1.2;
          font-weight: 700;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          white-space: nowrap;
        }
        .wss-tab-btn.active {
          background: var(--accent);
          border-color: var(--accent);
          color: var(--accent-contrast, #ffffff);
        }
        .wss-workspace {
          flex: 1 1 auto;
          min-height: 0;
          display: grid;
          grid-template-columns: 270px minmax(0, 1fr);
        }
        .wss-sidebar {
          border-right: 1px solid var(--border);
          background: var(--background-main);
          display: flex;
          flex-direction: column;
          min-height: 0;
        }
        .wss-sidebar-top {
          padding: 7px 8px;
          border-bottom: 1px solid var(--border);
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .wss-sidebar-top input {
          padding: 4px 8px;
          font-size: 0.78rem;
        }
        .wss-new-file-box {
          padding: 6px 8px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .wss-new-file-box[hidden] {
          display: none;
        }
        .wss-resource-list {
          flex: 1 1 auto;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 6px;
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .wss-group-label {
          font-size: 0.68rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--text-alt);
          padding: 7px 6px 3px;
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
          min-height: 26px;
          padding: 3px 7px;
          border-radius: 6px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 0.76rem;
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
          min-height: 26px;
          padding: 0 7px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: transparent;
          color: var(--text-alt);
          font-family: var(--font-ui);
          font-size: 0.7rem;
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
          padding: 4px 8px 6px;
          font-size: 0.74rem;
          color: var(--text-alt);
          opacity: 0.85;
        }
        .wss-direct-box {
          padding: 6px 8px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .wss-direct-box[hidden] {
          display: none;
        }
        .wss-direct-box label {
          font-size: 0.68rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--text-alt);
        }
        .wss-direct-row {
          display: flex;
          gap: 5px;
          align-items: center;
        }
        .wss-direct-box select,
        .wss-direct-box input {
          padding: 4px 7px;
          font-size: 0.76rem;
          min-width: 0;
          flex: 1;
          border-radius: 5px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          font-family: var(--font-ui);
        }
        .wss-tree-folder-btn {
          display: flex;
          align-items: center;
          gap: 5px;
          width: 100%;
          min-height: 26px;
          padding: 3px 6px;
          border-radius: 5px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--text-h, var(--text-main));
          font-family: var(--font-ui);
          font-size: 0.75rem;
          font-weight: 700;
          text-align: left;
          cursor: pointer;
          box-sizing: border-box;
        }
        .wss-tree-folder-btn:hover {
          background: var(--background-alt);
          border-color: var(--border);
        }
        .wss-tree-chevron {
          width: 12px;
          display: inline-block;
          text-align: center;
          font-size: 0.7rem;
          color: var(--text-alt);
          flex-shrink: 0;
        }
        .wss-visit-confirm {
          padding: 6px 8px;
          border-bottom: 1px solid var(--border);
          background: rgba(245, 158, 11, 0.12);
          color: var(--text-main);
          display: flex;
          flex-direction: column;
          gap: 5px;
          font-size: 0.74rem;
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
          gap: 6px;
          flex-wrap: wrap;
          padding: 5px 10px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-active-path {
          font-size: 0.8rem;
          font-weight: 700;
          color: var(--text-h);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wss-tool-btn {
          min-height: 24px;
          padding: 2px 8px;
          font-size: 0.75rem;
          line-height: 1.2;
          border-radius: 5px;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .wss-find-bar {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 10px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-find-bar[hidden] {
          display: none;
        }
        .wss-find-bar input {
          padding: 4px 8px;
          font-size: 0.76rem;
          max-width: 240px;
        }
        .wss-diag-bar {
          padding: 5px 10px;
          font-size: 0.76rem;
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
          padding: 8px 10px;
        }
        #wss-code-textarea {
          flex: 1 1 auto;
          width: 100%;
          height: 100%;
          min-height: 200px;
          resize: none;
          font-family: var(--font-ui);
          font-size: 0.82rem;
          line-height: 1.45;
          padding: 9px 10px;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          tab-size: 2;
          white-space: pre;
          overflow: auto;
          overscroll-behavior: contain;
        }
        #wss-code-textarea.wrap {
          white-space: pre-wrap;
          overflow-wrap: anywhere;
        }
        .wss-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
          padding: 6px 14px;
          border-top: 1px solid var(--border);
          background: var(--background-main);
        }
        .wss-stats {
          font-size: 0.74rem;
          color: var(--text-alt);
          font-variant-numeric: tabular-nums;
        }
        .wss-footer-actions {
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
        }
        @media (max-width: 820px) {
          .wss-workspace {
            grid-template-columns: 1fr;
            grid-template-rows: 200px minmax(0, 1fr);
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
                <svg-icon src="${sysRoot}/ionicons/svg/code-slash.svg" class="icon"></svg-icon>
                <span>Source Studio</span>
              </h2>
              <span class="wss-admin-tag">Admin Mode</span>
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-toggle-triggers-btn" title="Show/hide page inline triggers">Inline Triggers: ON</button>
              <button type="button" class="woosh-btn wss-tool-btn" id="wss-close-btn" aria-label="Close Source Studio">✕</button>
            </div>
          </div>

          <div class="wss-tabs" role="tablist">
            <button type="button" class="wss-tab-btn active" data-tab="body">Full &lt;body&gt;</button>
            <button type="button" class="wss-tab-btn" data-tab="css">Stylesheets (CSS)</button>
            <button type="button" class="wss-tab-btn" data-tab="fragments">Fragments (&lt;include-html&gt;)</button>
            <button type="button" class="wss-tab-btn" data-tab="files">Site Text Files</button>
            <button type="button" class="wss-tab-btn" data-tab="storage">Storage Explorer</button>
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

              <div class="wss-direct-box" id="wss-direct-path-box" hidden>
                <label for="wss-direct-path-input">Direct Path Opener</label>
                <div class="wss-direct-row">
                  <select id="wss-direct-backend" aria-label="Accessible storage backend">
                    <option value="opfs">OPFS Root</option>
                    <option value="fs">Master Directory</option>
                    <option value="swcache">SW Cache Bucket</option>
                    <option value="idb">IndexedDB Payloads</option>
                  </select>
                  <select id="wss-direct-bucket" hidden aria-label="Service Worker Cache bucket"></select>
                </div>
                <div class="wss-direct-row">
                  <input type="text" id="wss-direct-path-input" placeholder="/woosh-site/index.html or /.htaccess" aria-label="Open file at arbitrary accessible path" />
                  <button type="button" class="woosh-btn active wss-tool-btn" id="wss-direct-open-btn">Open Path</button>
                </div>
              </div>

              <div class="wss-new-file-box" id="wss-new-file-box" hidden>
                <input type="text" id="wss-new-file-path" placeholder="${sysRoot}/site/assets/custom.css" aria-label="New text file path" />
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
                <div style="display: flex; gap: 5px; flex-wrap: wrap;">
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
    syncCmsThemeNow(this);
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

    id("wss-toggle-triggers-btn")?.addEventListener("click", () => {
      this._triggersVisible = !this._triggersVisible;
      studioPrefsStore.setItem("adminTriggers", this._triggersVisible);
      this._syncAdminVisibility();
      this._updateTriggersBtnLabel();
    });

    this.shadowRoot.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextTab = btn.getAttribute("data-tab");
        if (nextTab) {
          this._activeTab = nextTab;
          this._renderTabs();
          if (nextTab === "storage" && !this._storageSnapshot) {
            await this._refreshStorageSnapshot();
          }
          this._renderSidebarList();
          await this._autoSelectFirstInTab();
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
      if (this._activeTab === "storage") {
        await this._refreshStorageSnapshot();
      }
      this._renderSidebarList();
      this._renderInlineTriggers();
      emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "Rescanned page, site & storage resources." });
    });

    id("wss-direct-backend")?.addEventListener("change", (e) => {
      this._storageDirectBackend = e.target.value || STORAGE_BACKENDS.OPFS;
      this._syncDirectStorageControls();
    });

    id("wss-direct-bucket")?.addEventListener("change", (e) => {
      this._storageDirectScope = e.target.value || SW_EDITS_CACHE;
    });

    id("wss-direct-open-btn")?.addEventListener("click", () => {
      this._openDirectStoragePath();
    });

    id("wss-direct-path-input")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._openDirectStoragePath();
      }
    });

    id("wss-new-file-toggle")?.addEventListener("click", () => {
      const box = id("wss-new-file-box");
      if (!box) return;
      const isHidden = box.hasAttribute("hidden");
      if (isHidden) {
        box.removeAttribute("hidden");
        const pathInput = id("wss-new-file-path");
        if (pathInput) {
          if (this._activeTab === "storage") {
            pathInput.placeholder = "/.htaccess or /notes.txt or /CNAME";
            if (!pathInput.value.trim()) {
              pathInput.value = this._storageDirectBackend === STORAGE_BACKENDS.OPFS ? "/woosh-site/" : "/";
            }
          } else {
            const folder = getParentFolderPath(location.pathname);
            pathInput.placeholder = `${folder}custom.html`;
            if (!pathInput.value.trim()) {
              pathInput.value = folder;
            }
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
      onWooshEvent(TOP_PANEL_CHANGE_EVENT, () => {
        this._syncAdminVisibility();
      }),
      onWooshEvent(WOOSH_EVENTS.FRAGMENT_UPDATED, () => {
        if (isAdminMode() && this._triggersVisible) {
          requestAnimationFrame(() => this._renderInlineTriggers());
        }
      }),
      onWooshEvent("woosh:close-overlays", () => {
        if (this._isOpen) this.close();
      }),
      onWooshEvent("woosh:staged-discarded", async () => {
        this._buffers.clear();
        if (this._isOpen) {
          await this._discoverResources().catch(() => {});
          if (this._activeTab === "storage") {
            await this._refreshStorageSnapshot().catch(() => {});
          }
          this._renderSidebarList();
          if (this._selectedResource) {
            await this._selectResource(this._selectedResource).catch(() => {});
          }
        }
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

    if (admin && this._triggersVisible && !this._isOpen && !isTopPanelOpen()) {
      layer.removeAttribute("hidden");
      this._renderInlineTriggers();
    } else {
      layer.setAttribute("hidden", "");
    }
  }

  async open({ tab = null, path = null, kind = null, inlineIndex = null, backend = null, scope = null } = {}) {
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
    requestTopPanelOpen({
      id: "source-studio",
      onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
      onFinalizeHide: () => {
        overlay.setAttribute("hidden", "");
        overlay.classList.remove("visible");
      },
    });
    this._syncAdminVisibility();

    await this._discoverResources();

    if (tab && ["body", "css", "fragments", "files", "storage"].includes(tab)) {
      this._activeTab = tab;
    } else if (kind === "storage") {
      this._activeTab = "storage";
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
    } else if (kind === "storage" && path) {
      const targetBackend = backend || STORAGE_BACKENDS.OPFS;
      const targetScope = scope || "default";
      const clean = sanitizeArbitraryStoragePath(path);
      const targetPath = clean.ok ? clean.path : path;
      await this._selectResource({
        kind: "storage",
        backend: targetBackend,
        scope: targetScope,
        key: formatStorageResourceKey(targetBackend, targetScope, targetPath),
        path: targetPath,
        label: targetPath.split("/").pop() || targetPath,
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

  close(opts = {}) {
    const overlay = this._id("wss-overlay");
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    this._isOpen = false;
    const finalizeHide = () => {
      overlay?.classList.remove("visible");
      overlay?.setAttribute("hidden", "");
    };
    if (!_fromDock) {
      closeTopPanel("source-studio", {
        immediate,
        restoreScroll: !skipScrollRestore,
        onFinalizeHide: finalizeHide,
      });
    } else {
      finalizeHide();
    }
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

    const sysFolder = resolveConfiguredSystemFolder(config);
    const candidates = getSitemapPathCandidates(config);
    const configuredPath = config?.sitemap?.path
      ? resolveRootSitePath(config.sitemap.path, DEFAULT_SITEMAP_PATH)
      : null;

    let firstReadablePath = null;
    this._rootSitemapExists = false;

    for (const candPath of candidates) {
      try {
        const { content } = await this._loadTextFile(candPath, "/");
        if (candPath === DEFAULT_SITEMAP_PATH) {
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
      sourcePath: firstReadablePath || candidates[0] || DEFAULT_SITEMAP_PATH,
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

    // 4. Load sitemap.html entries (configured sitemap path first, then /sitemap.html fallback)
    const { entries: sitemapEntries, sourcePath: sitemapSourcePath } = await this._loadSitemapEntries();
    this._activeSitemapPath = sitemapSourcePath || DEFAULT_SITEMAP_PATH;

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

    await this._refreshStorageSnapshot();
  }

  async _refreshStorageSnapshot() {
    this._storageLoading = true;
    try {
      this._storageSnapshot = await discoverAllAccessibleStorage({ maxEntries: 1200 });
      if (
        this._storageSnapshot?.fs?.connected &&
        this._storageDirectBackend === STORAGE_BACKENDS.OPFS &&
        this._storageSnapshot.opfs.entries.length === 0
      ) {
        this._storageDirectBackend = STORAGE_BACKENDS.FS;
      }
      this._syncDirectStorageControls();
    } catch (err) {
      console.warn("Storage snapshot scan failed:", err);
    } finally {
      this._storageLoading = false;
    }
  }

  _syncDirectStorageControls() {
    const directBox = this._id("wss-direct-path-box");
    const backendSel = this._id("wss-direct-backend");
    const bucketSel = this._id("wss-direct-bucket");
    const pathInput = this._id("wss-direct-path-input");

    if (directBox) {
      if (this._activeTab === "storage") {
        directBox.removeAttribute("hidden");
      } else {
        directBox.setAttribute("hidden", "");
      }
    }

    if (backendSel) {
      backendSel.value = this._storageDirectBackend;
    }

    if (bucketSel) {
      const buckets = (this._storageSnapshot?.swcache?.buckets || []).map((b) => b.cacheName);
      if (!buckets.includes(SW_EDITS_CACHE)) buckets.unshift(SW_EDITS_CACHE);
      bucketSel.innerHTML = buckets
        .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
        .join("");
      if (buckets.includes(this._storageDirectScope)) {
        bucketSel.value = this._storageDirectScope;
      } else if (buckets[0]) {
        this._storageDirectScope = buckets[0];
        bucketSel.value = buckets[0];
      }
      if (this._storageDirectBackend === STORAGE_BACKENDS.SW_CACHE) {
        bucketSel.removeAttribute("hidden");
      } else {
        bucketSel.setAttribute("hidden", "");
      }
    }

    if (pathInput) {
      if (this._storageDirectBackend === STORAGE_BACKENDS.FS) {
        const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);
        pathInput.placeholder = `/.htaccess or /CNAME or ${sysRoot}/site/assets/nav.html`;
      } else if (this._storageDirectBackend === STORAGE_BACKENDS.OPFS) {
        pathInput.placeholder = "/woosh-site/index.html or /notes.txt";
      } else if (this._storageDirectBackend === STORAGE_BACKENDS.SW_CACHE) {
        pathInput.placeholder = "/index.html or /static-export/sitemap.xml";
      } else {
        pathInput.placeholder = "/index.html";
      }
    }
  }

  async _openDirectStoragePath() {
    const backend = this._id("wss-direct-backend")?.value || this._storageDirectBackend;
    const pathInput = this._id("wss-direct-path-input");
    const rawPath = pathInput?.value?.trim() || "";
    const clean = sanitizeArbitraryStoragePath(rawPath);
    if (!clean.ok) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: clean.error || "Enter a valid accessible file path.",
        isError: true,
      });
      return;
    }

    let scope = "root";
    if (backend === STORAGE_BACKENDS.FS) {
      scope = this._storageSnapshot?.fs?.dirName || "master";
    } else if (backend === STORAGE_BACKENDS.SW_CACHE) {
      scope = this._id("wss-direct-bucket")?.value || this._storageDirectScope || SW_EDITS_CACHE;
    } else if (backend === STORAGE_BACKENDS.IDB) {
      scope = "files";
    }

    const probe = await readAccessibleStorageFile({ backend, scope, path: clean.path });
    if (!probe.ok) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: probe.error || `Cannot open ${clean.path} in ${backend}.`,
        isError: true,
      });
      return;
    }

    // Expand ancestor folder nodes so the item reveals in the tree
    this._storageExpandedNodes.add(`root:${backend}`);
    if (backend === STORAGE_BACKENDS.SW_CACHE) {
      this._storageExpandedNodes.add(`bucket:${scope}`);
    }
    const segs = clean.segments;
    for (let i = 0; i < segs.length - 1; i++) {
      const folderPath = "/" + segs.slice(0, i + 1).join("/");
      this._storageExpandedNodes.add(`tree:${backend}:${scope}:${folderPath}`);
    }

    const key = formatStorageResourceKey(backend, scope, clean.path);
    const label = segs[segs.length - 1] || clean.path;
    this._buffers.delete(key);
    await this._selectResource({
      kind: "storage",
      backend,
      scope,
      key,
      path: clean.path,
      label,
    });
  }

  _renderTabs() {
    this.shadowRoot.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === this._activeTab);
    });
    this._syncDirectStorageControls();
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
    } else if (this._activeTab === "storage") {
      this._renderStorageExplorerSidebar(chunks, query, matches, isDirty, isActive);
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
      const sitemapSource = this._activeSitemapPath || DEFAULT_SITEMAP_PATH;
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
    listEl.querySelectorAll("[data-folder-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nodeId = btn.getAttribute("data-folder-toggle");
        if (!nodeId) return;
        if (this._storageExpandedNodes.has(nodeId)) {
          this._storageExpandedNodes.delete(nodeId);
        } else {
          this._storageExpandedNodes.add(nodeId);
        }
        this._renderSidebarList();
      });
    });

    listEl.querySelectorAll("[data-res-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const inlineRaw = btn.getAttribute("data-inline-idx");
        await this._selectResource({
          kind: btn.getAttribute("data-res-kind"),
          key: btn.getAttribute("data-res-key"),
          path: btn.getAttribute("data-res-path"),
          label: btn.getAttribute("data-res-label"),
          backend: btn.getAttribute("data-res-backend") || undefined,
          scope: btn.getAttribute("data-res-scope") || undefined,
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

  _renderStorageExplorerSidebar(chunks, query, matches, isDirty, isActive) {
    if (this._storageLoading && !this._storageSnapshot) {
      chunks.push('<div class="wss-empty-note">Scanning accessible browser storage...</div>');
      return;
    }
    const snap = this._storageSnapshot || {
      fs: { supported: false, connected: false, entries: [] },
      opfs: { supported: false, entries: [] },
      swcache: { supported: false, buckets: [] },
      idb: { supported: true, entries: [] },
    };

    const renderStorageFileRow = ({ backend, scope, entry, depth = 0 }) => {
      const key = formatStorageResourceKey(backend, scope, entry.path);
      const dirtyDot = isDirty(key) ? '<span class="wss-res-dirty" title="Unsaved edits"></span>' : "";
      const activeCls = isActive(key) ? " active" : "";
      const padLeft = Math.min(48, depth * 12 + 8);
      const sizeText = typeof entry.size === "number" && entry.size > 0
        ? formatStorageBytes(entry.size)
        : (entry.path.split(".").pop()?.toUpperCase() || "FILE");
      const name = entry.name || entry.path.split("/").pop() || entry.path;

      return `
        <button type="button" class="wss-res-item${activeCls}" style="padding-left: ${padLeft}px;"
          data-res-kind="storage"
          data-res-backend="${escapeHtml(backend)}"
          data-res-scope="${escapeHtml(scope)}"
          data-res-key="${escapeHtml(key)}"
          data-res-path="${escapeHtml(entry.path)}"
          data-res-label="${escapeHtml(name)}">
          <span class="wss-res-name" title="${escapeHtml(entry.path)}">${escapeHtml(name)}</span>
          ${dirtyDot}
          <span class="wss-res-meta">${escapeHtml(sizeText)}</span>
        </button>
      `;
    };

    const renderFolderTreeNodes = (node, backend, scope, depth = 0) => {
      for (const folder of node.folders) {
        const folderId = `tree:${backend}:${scope}:${folder.path}`;
        const expanded = Boolean(query) || this._storageExpandedNodes.has(folderId);
        const padLeft = Math.min(44, depth * 12 + 6);
        chunks.push(`
          <button type="button" class="wss-tree-folder-btn" style="padding-left: ${padLeft}px;"
            data-folder-toggle="${escapeHtml(folderId)}"
            title="${escapeHtml(folder.path)}">
            <span class="wss-tree-chevron">${expanded ? "▾" : "▸"}</span>
            <span class="wss-res-name">${escapeHtml(folder.name)}/</span>
          </button>
        `);
        if (expanded) {
          renderFolderTreeNodes(folder, backend, scope, depth + 1);
        }
      }
      for (const file of node.files) {
        chunks.push(renderStorageFileRow({ backend, scope, entry: file, depth }));
      }
    };

    const renderRootToggle = (rootId, label, count) => {
      const expanded = Boolean(query) || this._storageExpandedNodes.has(rootId);
      chunks.push(`
        <button type="button" class="wss-tree-folder-btn" style="margin-top: 4px;"
          data-folder-toggle="${escapeHtml(rootId)}">
          <span class="wss-tree-chevron">${expanded ? "▾" : "▸"}</span>
          <span class="wss-res-name">${escapeHtml(label)}</span>
          <span class="wss-res-meta">${count}</span>
        </button>
      `);
      return expanded;
    };

    // 1. Local Master Directory
    const fsEntries = (snap.fs.entries || []).filter((e) => matches(e.path));
    if (renderRootToggle("root:fs", `Master Directory${snap.fs.dirName ? ` (${snap.fs.dirName})` : ""}`, fsEntries.length)) {
      if (!snap.fs.supported) {
        chunks.push('<div class="wss-empty-note">File System Access API is unsupported in this browser.</div>');
      } else if (snap.fs.needsPermission) {
        chunks.push('<div class="wss-empty-note">Directory saved, permission needed — grant access in Site Configuration.</div>');
      } else if (!snap.fs.connected) {
        chunks.push('<div class="wss-empty-note">No Local Master Directory connected.</div>');
      } else if (fsEntries.length === 0) {
        chunks.push('<div class="wss-empty-note">No matching files in Master Directory.</div>');
      } else {
        const fsTree = buildStorageFolderTree(fsEntries);
        renderFolderTreeNodes(fsTree, STORAGE_BACKENDS.FS, snap.fs.dirName || "master", 1);
      }
    }

    // 2. OPFS Root
    const opfsEntries = (snap.opfs.entries || []).filter((e) => matches(e.path));
    if (renderRootToggle("root:opfs", "OPFS (Origin Private FS)", opfsEntries.length)) {
      if (!snap.opfs.supported) {
        chunks.push('<div class="wss-empty-note">OPFS is unavailable in this browser.</div>');
      } else if (opfsEntries.length === 0) {
        chunks.push('<div class="wss-empty-note">No files stored in OPFS yet.</div>');
      } else {
        const opfsTree = buildStorageFolderTree(opfsEntries);
        renderFolderTreeNodes(opfsTree, STORAGE_BACKENDS.OPFS, "root", 1);
      }
    }

    // 3. Service Worker Cache Storage
    const buckets = snap.swcache.buckets || [];
    const totalCacheCount = buckets.reduce(
      (sum, b) => sum + (b.entries || []).filter((e) => matches(e.path)).length,
      0
    );
    if (renderRootToggle("root:swcache", "Service Worker Cache", totalCacheCount)) {
      if (!snap.swcache.supported) {
        chunks.push('<div class="wss-empty-note">Cache Storage API unavailable.</div>');
      } else if (buckets.length === 0) {
        chunks.push('<div class="wss-empty-note">No Service Worker cache buckets found.</div>');
      } else {
        for (const bucket of buckets) {
          const filtered = (bucket.entries || []).filter((e) => matches(e.path));
          const bucketNodeId = `bucket:${bucket.cacheName}`;
          const bExpanded = Boolean(query) || this._storageExpandedNodes.has(bucketNodeId);
          chunks.push(`
            <button type="button" class="wss-tree-folder-btn" style="padding-left: 18px;"
              data-folder-toggle="${escapeHtml(bucketNodeId)}">
              <span class="wss-tree-chevron">${bExpanded ? "▾" : "▸"}</span>
              <span class="wss-res-name">${escapeHtml(bucket.cacheName)}</span>
              <span class="wss-res-meta">${filtered.length}</span>
            </button>
          `);
          if (bExpanded) {
            if (filtered.length === 0) {
              chunks.push('<div class="wss-empty-note" style="padding-left: 30px;">Empty bucket.</div>');
            } else {
              const cacheTree = buildStorageFolderTree(filtered);
              renderFolderTreeNodes(cacheTree, STORAGE_BACKENDS.SW_CACHE, bucket.cacheName, 2);
            }
          }
        }
      }
    }

    // 4. IndexedDB Payloads
    const idbEntries = (snap.idb.entries || []).filter((e) => matches(e.path));
    if (renderRootToggle("root:idb", "IndexedDB Payloads", idbEntries.length)) {
      if (idbEntries.length === 0) {
        chunks.push('<div class="wss-empty-note">No staged payloads stored in IndexedDB.</div>');
      } else {
        const idbTree = buildStorageFolderTree(idbEntries);
        renderFolderTreeNodes(idbTree, STORAGE_BACKENDS.IDB, "files", 1);
      }
    }
  }

  async _autoSelectFirstInTab() {
    if (this._activeTab === "storage") {
      if (this._selectedResource?.kind === "storage") return;
      const snap = this._storageSnapshot;
      if (snap?.fs?.entries?.length > 0) {
        const first = snap.fs.entries[0];
        const scope = snap.fs.dirName || "master";
        await this._selectResource({
          kind: "storage",
          backend: STORAGE_BACKENDS.FS,
          scope,
          key: formatStorageResourceKey(STORAGE_BACKENDS.FS, scope, first.path),
          path: first.path,
          label: first.name,
        });
        return;
      }
      if (snap?.opfs?.entries?.length > 0) {
        const first = snap.opfs.entries[0];
        await this._selectResource({
          kind: "storage",
          backend: STORAGE_BACKENDS.OPFS,
          scope: "root",
          key: formatStorageResourceKey(STORAGE_BACKENDS.OPFS, "root", first.path),
          path: first.path,
          label: first.name,
        });
        return;
      }
      const firstBucket = snap?.swcache?.buckets?.find((b) => b.entries?.length > 0);
      if (firstBucket) {
        const first = firstBucket.entries[0];
        await this._selectResource({
          kind: "storage",
          backend: STORAGE_BACKENDS.SW_CACHE,
          scope: firstBucket.cacheName,
          key: formatStorageResourceKey(STORAGE_BACKENDS.SW_CACHE, firstBucket.cacheName, first.path),
          path: first.path,
          label: first.path.split("/").pop() || first.path,
        });
        return;
      }
      if (snap?.idb?.entries?.length > 0) {
        const first = snap.idb.entries[0];
        await this._selectResource({
          kind: "storage",
          backend: STORAGE_BACKENDS.IDB,
          scope: "files",
          key: formatStorageResourceKey(STORAGE_BACKENDS.IDB, "files", first.path),
          path: first.path,
          label: first.path.split("/").pop() || first.path,
        });
      }
      return;
    }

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
      let isBinary = false;
      let readOnly = false;
      let size = 0;

      try {
        if (res.kind === "storage") {
          const loaded = await readAccessibleStorageFile({
            backend: res.backend,
            scope: res.scope,
            path: res.path,
          });
          if (!loaded.ok) {
            readOnly = true;
            initial = `/* Unable to open ${res.path}: ${loaded.error} */`;
            emitWooshEvent(WOOSH_EVENTS.FLASH, {
              message: loaded.error || `Failed to open ${res.path}`,
              isError: true,
            });
          } else if (loaded.isBinary) {
            isBinary = true;
            readOnly = true;
            size = loaded.size || 0;
            origin = `storage:${res.backend}`;
            initial = "";
          } else {
            origin = `storage:${res.backend}`;
            size = loaded.size || 0;
            initial = loaded.text ?? "";
          }
        } else if (res.kind === "body") {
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
        readOnly = res.kind === "storage";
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
        backend: res.backend,
        scope: res.scope,
        inlineIndex: res.inlineIndex,
        initial,
        current: initial,
        dirty: false,
        origin,
        isBinary,
        readOnly,
        size,
      };
      this._buffers.set(res.key, buf);
    }

    const textarea = this._id("wss-code-textarea");
    if (textarea) {
      textarea.value = buf.current;
      textarea.readOnly = Boolean(buf.readOnly || buf.isBinary);
    }

    const pathEl = this._id("wss-active-path");
    const kindEl = this._id("wss-active-kind");
    if (pathEl) {
      if (res.kind === "body") {
        pathEl.textContent = `${location.pathname} <body>`;
      } else if (res.kind === "storage") {
        const prefix =
          res.backend === STORAGE_BACKENDS.SW_CACHE
            ? `[SW:${res.scope}]`
            : `[${String(res.backend || "storage").toUpperCase()}]`;
        pathEl.textContent = `${prefix} ${res.path}`;
      } else {
        pathEl.textContent = res.path;
      }
    }
    if (kindEl) {
      if (res.kind === "storage") {
        kindEl.textContent = String(res.backend || "STORAGE").toUpperCase();
      } else {
        kindEl.textContent = res.kind.toUpperCase();
      }
    }

    const applyLiveBtn = this._id("wss-apply-live-btn");
    if (applyLiveBtn) {
      const supportsLive =
        res.kind === "body" ||
        res.kind === "css" ||
        res.kind === "inline-style" ||
        res.kind === "fragment";
      applyLiveBtn.style.display = supportsLive ? "inline-flex" : "none";
    }

    const persistBtn = this._id("wss-persist-file-btn");
    if (persistBtn) {
      persistBtn.disabled = Boolean(buf.readOnly || buf.isBinary);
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
      if (buf?.isBinary) {
        diagEl.textContent = `Binary file (${formatStorageBytes(buf.size || 0)}) — text editing and saving are disabled to protect binary data.`;
        diagEl.removeAttribute("hidden");
      } else if (this._selectedResource?.kind === "body") {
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

    if (this._activeTab === "storage") {
      const clean = sanitizeArbitraryStoragePath(rawPath);
      if (!clean.ok) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, { message: clean.error || "Invalid storage path.", isError: true });
        return;
      }
      if (isLikelyBinaryPath(clean.path)) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "Binary file extensions cannot be created in the text editor.",
          isError: true,
        });
        return;
      }

      const backend = this._id("wss-direct-backend")?.value || this._storageDirectBackend || STORAGE_BACKENDS.OPFS;
      let scope = "root";
      if (backend === STORAGE_BACKENDS.FS) {
        scope = this._storageSnapshot?.fs?.dirName || "master";
      } else if (backend === STORAGE_BACKENDS.SW_CACHE) {
        scope = this._id("wss-direct-bucket")?.value || this._storageDirectScope || SW_EDITS_CACHE;
      } else if (backend === STORAGE_BACKENDS.IDB) {
        scope = "files";
      }

      const key = formatStorageResourceKey(backend, scope, clean.path);
      const label = clean.path.split("/").pop() || clean.path;
      this._buffers.set(key, {
        kind: "storage",
        backend,
        scope,
        key,
        path: clean.path,
        label,
        initial: "",
        current: "",
        dirty: true,
        origin: "new-storage-file",
        isBinary: false,
        readOnly: false,
      });

      this._id("wss-new-file-box")?.setAttribute("hidden", "");
      if (input) input.value = "";
      await this._selectResource({
        kind: "storage",
        backend,
        scope,
        key,
        path: clean.path,
        label,
      });
      return;
    }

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

    if (res.kind === "storage") {
      if (buf?.isBinary || buf?.readOnly) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "This resource is read-only or binary and cannot be saved as text.",
          isError: true,
        });
        return;
      }
      try {
        await writeAccessibleStorageFile({
          backend: res.backend,
          scope: res.scope,
          path: res.path,
          content: text,
        });
        if (buf) {
          buf.initial = text;
          buf.current = text;
          buf.dirty = false;
        }
        await this._refreshStorageSnapshot();
        this._updateEditorFooterAndDiag();
        this._renderSidebarList();
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: `✅ Saved ${res.path} to ${String(res.backend || "storage").toUpperCase()} (${res.scope || "default"}).`,
        });
      } catch (err) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: `Failed to save ${res.path}: ${err.message}`,
          isError: true,
        });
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

    const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);
    const pills = [
      `<button type="button" class="wss-corner-pill wss-corner-pill--warn" data-open-kind="body">
        <svg-icon src="${sysRoot}/ionicons/svg/code-slash.svg" class="icon"></svg-icon>
        <span>Edit &lt;body&gt;</span>
      </button>`,
      ...liveLinks.map(
        (lnk) => `
          <button type="button" class="wss-corner-pill" data-open-kind="css" data-open-path="${escapeHtml(lnk.path)}">
            <svg-icon src="${sysRoot}/ionicons/svg/color-palette.svg" class="icon"></svg-icon>
            <span>CSS: ${escapeHtml(lnk.path.split("/").pop())}</span>
          </button>
        `
      ),
      `<button type="button" class="wss-corner-pill" data-open-kind="site-file" data-open-tab="files">
        <svg-icon src="${sysRoot}/ionicons/svg/folder-open.svg" class="icon"></svg-icon>
        <span>Site Files</span>
      </button>`,
      `<button type="button" class="wss-corner-pill" data-open-kind="storage" data-open-tab="storage">
        <svg-icon src="${sysRoot}/ionicons/svg/server.svg" class="icon"></svg-icon>
        <span>Storage</span>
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
      badge.innerHTML = `<svg-icon src="${sysRoot}/ionicons/svg/layers.svg"></svg-icon> <span>Fragment: ${escapeHtml(shortName)}</span>`;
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
