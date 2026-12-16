/**
 * @file MetaPlugin.js
 * @module woosh/cms/plugins/MetaPlugin
 * @description CMS Web Component plugin (`<woosh-meta-plugin>`) providing role-aware
 * metadata editing:
 * - **Editor Mode**: Safe Page Metadata Form (SEO, Social/OG, Schema.org summary, Keywords,
 *   Canonical/Up links, Language, and Autofill candidate picker) without raw `<head>` scripts/styles.
 * - **Admin Mode**: Full generic `<woosh-head-editor>` for any `<head>` element, attributes,
 *   JSON-LD innerHTML block, and raw `<head>` HTML.
 * Also hosts the post-save Online Conflict warning modal.
 *
 * @customElement woosh-meta-plugin
 * @listens woosh:open-meta-editor
 * @listens woosh:edit-role-change
 * @listens woosh:online-conflict
 * @listens woosh:close-overlays
 * @fires woosh:content-dirty
 * @fires woosh:meta-updated
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import "../head-editor/HeadEditor.js";
import {
  buildMetaSummaryFromBlocks,
  extractHeadBlocksFromDocument,
  extractPageContext,
  scanAutofillCandidates,
} from "../../lib/headEditorCore.js";
import {
  readPageMeta,
  applyPageMeta,
  autofillMeta,
  resolveCanonicalBaseUrl,
} from "../../lib/syncMetadata.js";
import {
  resolveBreadcrumbListFromRelUp,
  resolvePageItemUrl,
  normalizeBreadcrumbItems,
} from "../../lib/breadcrumbJsonLd.js";
import { gatherSiteHeadSnapshots } from "../../lib/siteScanner.js";
import { loadSiteConfig, getSystemRootPrefix } from "../../../lib/siteConfigStore.js";
import { OverlayManager } from "../../../lib/OverlayManager.js";
import { escapeHtml, formatReadableDate } from "../../../lib/utils.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  isAdminMode,
} from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

/**
 * Role-aware Page Metadata / Head Editor & Online Conflict modal Web Component.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class MetaPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._metaManager = null;
    this._conflictOverlay = null;
    this._activeMode = "editor"; // "editor" | "admin"
    this._preservedCustomMeta = [];
    this._preservedJsonLdExtra = {};
    this._breadcrumbList = [];
    this._siteConfig = null;
    this._sitePagesCache = null;
    this._themeUnsub = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    this._themeUnsub?.();
    this._themeUnsub = null;
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        .wsm-role-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
          padding: 6px 10px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          font-size: 0.78rem;
          color: var(--text-alt);
          margin-bottom: 8px;
        }
        .wsm-role-pill {
          font-size: 0.7rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          padding: 2px 7px;
          border-radius: 5px;
          border: 1px solid var(--border);
          background: var(--background-alt);
          color: var(--text-main);
        }
        .wsm-role-pill.admin {
          border-color: var(--warning);
          color: var(--warning);
        }
        .wsm-role-pill.editor {
          border-color: var(--success);
          color: var(--success);
        }
        .wsm-editor-scroll {
          max-height: 68vh;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding-right: 4px;
        }
        .wsm-grid-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 8px;
        }
        .wsm-input-with-btn {
          display: flex;
          gap: 5px;
          align-items: stretch;
        }
        .wsm-input-with-btn input {
          flex: 1 1 auto;
          min-width: 0;
        }
        .wsm-autofill-btn {
          min-height: 26px;
          padding: 3px 8px;
          font-size: 0.74rem;
          flex-shrink: 0;
        }
        .wsm-autofill-drawer {
          border: 1px solid var(--accent);
          border-radius: 8px;
          background: var(--background-main);
          padding: 8px 10px;
          margin-bottom: 10px;
        }
        .wsm-autofill-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          margin-bottom: 6px;
          font-size: 0.8rem;
          font-weight: 700;
        }
        .wsm-autofill-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
          max-height: 160px;
          overflow-y: auto;
          overscroll-behavior: contain;
        }
        .wsm-autofill-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 5px 8px;
          border: 1px solid var(--border);
          border-radius: 6px;
          background: var(--background-alt);
          color: var(--text-main);
          cursor: pointer;
          text-align: left;
          font-family: inherit;
          font-size: 0.78rem;
        }
        .wsm-autofill-item:hover {
          border-color: var(--accent);
        }
        .wsm-autofill-val {
          font-weight: 600;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wsm-autofill-src {
          font-size: 0.7rem;
          color: var(--text-alt);
          flex-shrink: 0;
        }
        .wsm-breadcrumb-box {
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          padding: 8px 10px;
          margin-bottom: 10px;
        }
        .wsm-breadcrumb-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          flex-wrap: wrap;
          margin-bottom: 6px;
        }
        .wsm-breadcrumb-warning {
          padding: 8px 10px;
          border-radius: 8px;
          border: 1px solid var(--warning, #b45309);
          background: rgba(245, 158, 11, 0.12);
          color: var(--text-main);
          font-size: 0.78rem;
          line-height: 1.45;
          margin-bottom: 8px;
        }
        .wsm-breadcrumb-rows {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .wsm-breadcrumb-row {
          display: grid;
          grid-template-columns: minmax(100px, 1fr) minmax(130px, 1.4fr) auto auto;
          gap: 6px;
          align-items: center;
        }
        .wsm-breadcrumb-row input {
          padding: 6px 8px;
          font-size: 0.8rem;
        }
        @media (max-width: 680px) {
          .wsm-grid-2 {
            grid-template-columns: 1fr;
          }
          .wsm-breadcrumb-row {
            grid-template-columns: 1fr;
          }
        }
      </style>

      <!-- ROLE-AWARE META / HEAD EDITOR MODAL -->
      <div id="woosh-meta-overlay" hidden>
        <div id="woosh-meta-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.5rem; gap: 10px;">
            <div style="min-width: 0;">
              <h2 style="margin: 0;" id="woosh-meta-heading">
                <svg-icon src="${getSystemRootPrefix(null, import.meta.url)}/ionicons/svg/pricetag.svg" class="icon"></svg-icon>
                <span id="woosh-meta-title-text">Page Metadata Editor</span>
              </h2>
              <p id="woosh-meta-subtitle" style="margin: 2px 0 0 0; font-size: 0.78rem; color: var(--text-alt);">
                Edit page title, description, social preview, and SEO fields.
              </p>
            </div>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-meta-close-btn" title="Close" aria-label="Close" style="min-height: 26px; min-width: 26px; padding: 2px 7px; font-size: 12px; border-radius: 6px; flex-shrink: 0;">✕</button>
          </div>

          <div class="wsm-role-banner" id="woosh-meta-role-banner">
            <span id="woosh-meta-role-desc">Safe metadata form active. Raw <code>&lt;head&gt;</code> source editing is restricted to Admin Mode in Config.</span>
            <span class="wsm-role-pill editor" id="woosh-meta-role-pill">Editor Mode</span>
          </div>

          <!-- SAFE EDITOR MODE METADATA FORM -->
          <div id="woosh-safe-meta-panel" class="wsm-editor-scroll">
            <div id="wsm-autofill-drawer" class="wsm-autofill-drawer" hidden>
              <div class="wsm-autofill-header">
                <span id="wsm-autofill-title">Autofill Suggestions</span>
                <button type="button" class="woosh-btn" id="wsm-autofill-close" style="min-height: 22px; padding: 1px 7px; font-size: 0.72rem;">Close</button>
              </div>
              <div id="wsm-autofill-list" class="wsm-autofill-list"></div>
            </div>

            <div class="woosh-form-group">
              <label for="wsm-title">Page Title (<code>&lt;title&gt;</code>)</label>
              <div class="wsm-input-with-btn">
                <input type="text" id="wsm-title" placeholder="Page Title" />
                <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="title" title="Scan similar titles">Autofill</button>
              </div>
            </div>

            <div class="woosh-form-group">
              <label for="wsm-desc">Meta Description</label>
              <div class="wsm-input-with-btn">
                <textarea id="wsm-desc" rows="2" placeholder="Concise summary for search engines and social shares"></textarea>
                <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="description" title="Scan similar descriptions">Autofill</button>
              </div>
            </div>

            <div class="wsm-grid-2">
              <div class="woosh-form-group">
                <label for="wsm-keywords">Keywords (comma-separated)</label>
                <div class="wsm-input-with-btn">
                  <input type="text" id="wsm-keywords" placeholder="keyword one, keyword two" />
                  <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="keywords" title="Scan similar keywords">Autofill</button>
                </div>
              </div>

              <div class="woosh-form-group">
                <label for="wsm-lang">Language (<code>&lt;html lang&gt;</code>)</label>
                <input type="text" id="wsm-lang" placeholder="en" />
              </div>
            </div>

            <div class="wsm-grid-2">
              <div class="woosh-form-group">
                <label for="wsm-author">Author Name</label>
                <div class="wsm-input-with-btn">
                  <input type="text" id="wsm-author" placeholder="Author or Organization" />
                  <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="author" title="Scan similar authors">Autofill</button>
                </div>
              </div>

              <div class="woosh-form-group">
                <label for="wsm-author-type">Author Entity Type</label>
                <select id="wsm-author-type">
                  <option value="Person">Person</option>
                  <option value="Organization">Organization</option>
                </select>
              </div>
            </div>

            <div class="wsm-grid-2">
              <div class="woosh-form-group">
                <label for="wsm-type">Schema.org Page Type</label>
                <select id="wsm-type">
                  <option value="WebPage">WebPage</option>
                  <option value="Article">Article</option>
                  <option value="BlogPosting">BlogPosting</option>
                  <option value="NewsArticle">NewsArticle</option>
                  <option value="CollectionPage">CollectionPage</option>
                  <option value="AboutPage">AboutPage</option>
                  <option value="ContactPage">ContactPage</option>
                </select>
              </div>

              <div class="woosh-form-group">
                <label for="wsm-date">Publication Date (YYYY-MM-DD)</label>
                <input type="text" id="wsm-date" placeholder="2026-12-01" />
              </div>
            </div>

            <div class="wsm-grid-2">
              <div class="woosh-form-group">
                <label for="wsm-canonical">Canonical URL</label>
                <div class="wsm-input-with-btn">
                  <input type="text" id="wsm-canonical" placeholder="https://example.com/page.html" />
                  <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="canonical" title="Suggest canonical URL">Autofill</button>
                </div>
              </div>

              <div class="woosh-form-group">
                <label for="wsm-up">Parent Breadcrumb Link (<code>rel="up"</code>)</label>
                <div class="wsm-input-with-btn">
                  <input type="text" id="wsm-up" placeholder="/ or ../index.html" />
                  <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="up" title="Suggest parent page link">Autofill</button>
                </div>
              </div>
            </div>

            <div class="wsm-grid-2">
              <div class="woosh-form-group">
                <label for="wsm-up-title">Parent Title (<code>rel="up" title</code>, for cross-site)</label>
                <input type="text" id="wsm-up-title" placeholder="Optional parent label for external rel=&quot;up&quot;" />
              </div>

              <div class="woosh-form-group">
                <label for="wsm-image">Featured / Social Image URL</label>
                <div class="wsm-input-with-btn">
                  <input type="text" id="wsm-image" placeholder="${getSystemRootPrefix(null, import.meta.url)}/site/blank/logo.svg" />
                  <button type="button" class="woosh-btn wsm-autofill-btn" data-autofill-field="image" title="Scan page images">Autofill</button>
                </div>
              </div>
            </div>

            <div class="wsm-breadcrumb-box">
              <div class="wsm-breadcrumb-head">
                <span style="font-size: 0.84rem; font-weight: 700;">BreadcrumbList (JSON-LD <code>@graph</code>)</span>
                <div style="display: flex; gap: 5px; flex-wrap: wrap;">
                  <button type="button" class="woosh-btn" id="wsm-breadcrumb-autofill-btn" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">Auto-populate from rel="up"</button>
                  <button type="button" class="woosh-btn" id="wsm-breadcrumb-add-btn" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">+ Add Crumb</button>
                </div>
              </div>
              <div id="wsm-breadcrumb-warning" class="wsm-breadcrumb-warning" hidden></div>
              <div id="wsm-breadcrumb-list" class="wsm-breadcrumb-rows"></div>
            </div>

            <details class="woosh-meta-section">
              <summary>Open Graph &amp; Twitter Card Overrides (Optional)</summary>
              <div class="woosh-meta-section-body">
                <div class="wsm-grid-2">
                  <div class="woosh-form-group">
                    <label for="wsm-og-title">Open Graph Title (<code>og:title</code>)</label>
                    <input type="text" id="wsm-og-title" placeholder="Defaults to Page Title" />
                  </div>
                  <div class="woosh-form-group">
                    <label for="wsm-og-image">Open Graph Image (<code>og:image</code>)</label>
                    <input type="text" id="wsm-og-image" placeholder="Defaults to Featured Image" />
                  </div>
                </div>
                <div class="woosh-form-group">
                  <label for="wsm-og-desc">Open Graph Description (<code>og:description</code>)</label>
                  <textarea id="wsm-og-desc" rows="2" placeholder="Defaults to Meta Description"></textarea>
                </div>
                <div class="wsm-grid-2">
                  <div class="woosh-form-group">
                    <label for="wsm-tw-card">Twitter Card Type</label>
                    <select id="wsm-tw-card">
                      <option value="">Auto</option>
                      <option value="summary_large_image">summary_large_image</option>
                      <option value="summary">summary</option>
                    </select>
                  </div>
                  <div class="woosh-form-group">
                    <label for="wsm-tw-title">Twitter Title</label>
                    <input type="text" id="wsm-tw-title" placeholder="Defaults to Page Title" />
                  </div>
                </div>
                <div class="woosh-form-group" style="margin-bottom: 0;">
                  <label for="wsm-tw-desc">Twitter Description</label>
                  <textarea id="wsm-tw-desc" rows="2" placeholder="Defaults to Meta Description"></textarea>
                </div>
              </div>
            </details>

            <div style="display: flex; justify-content: flex-start;">
              <button type="button" class="woosh-btn" id="wsm-fill-defaults-btn" style="min-height: 26px; padding: 3px 9px; font-size: 0.76rem;">
                <svg-icon src="${getSystemRootPrefix(null, import.meta.url)}/ionicons/svg/sparkles.svg" class="icon"></svg-icon>
                <span>Auto-Fill Empty SEO Fields</span>
              </button>
            </div>
          </div>

          <!-- ADMIN MODE FULL HEAD EDITOR -->
          <woosh-head-editor id="woosh-head-editor" hidden></woosh-head-editor>

          <div id="woosh-meta-actions" style="margin-top: 10px; display: flex; gap: 8px; justify-content: flex-end;">
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-meta-cancel">Cancel</button>
            <button type="button" class="woosh-btn active woosh-overlay-apply" id="woosh-meta-apply">Apply &amp; Sync</button>
          </div>
        </div>
      </div>

      <!-- ONLINE CONFLICT WARNING MODAL (Post-Save) -->
      <div id="woosh-conflict-overlay" hidden>
        <div id="woosh-conflict-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.75rem;">
            <h2 style="margin: 0; color: var(--warning); font-size: 1.05rem; display: flex; align-items: center; gap: 7px;">
              <svg-icon src="${getSystemRootPrefix(null, import.meta.url)}/ionicons/svg/alert-circle.svg" class="icon" style="color: var(--warning);"></svg-icon>
              Online Site Changed
            </h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-conflict-close-btn" title="Close" aria-label="Close" style="min-height: 26px; min-width: 26px; padding: 2px 7px; font-size: 12px; border-radius: 6px;">✕</button>
          </div>
          <div style="font-size: 0.85rem; line-height: 1.5; margin-bottom: 12px;">
            <p style="margin: 0 0 8px 0;"><strong>Notice:</strong> Your page was saved locally, but the live site has changed online since your last edit.</p>
            <div style="background: var(--background-main); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; font-size: 0.8rem; margin-bottom: 10px; color: var(--text-main);">
              <p style="margin: 0 0 6px 0;"><strong>Online version:</strong> <span id="woosh-conflict-online-time">Unknown</span> (<a id="woosh-conflict-online-link" href="#" target="_blank" rel="noopener noreferrer" style="color: var(--text-link); text-decoration: underline;">view sitemap</a>)</p>
              <p style="margin: 0;"><strong>Local baseline:</strong> <span id="woosh-conflict-local-time">Unknown</span></p>
            </div>
            <p style="margin: 0; color: var(--text-alt);">Please check whether the online version now clashes with your edits.</p>
          </div>
          <div style="display: flex; gap: 8px; justify-content: flex-end;">
            <a id="woosh-conflict-review-btn" href="#" target="_blank" rel="noopener noreferrer" class="woosh-btn" style="text-decoration: none; display: inline-flex; align-items: center; gap: 6px;">
              <svg-icon src="${getSystemRootPrefix(null, import.meta.url)}/ionicons/svg/globe.svg" class="icon"></svg-icon> Open Online Site
            </a>
            <button type="button" class="woosh-btn active woosh-overlay-apply" id="woosh-conflict-dismiss-btn">Understood, Dismiss</button>
          </div>
        </div>
      </div>
    `;
    syncCmsThemeNow(this);
  }

  _syncRoleHeader() {
    const admin = isAdminMode();
    this._activeMode = admin ? "admin" : "editor";

    const titleText = this._id("woosh-meta-title-text");
    const subtitle = this._id("woosh-meta-subtitle");
    const roleDesc = this._id("woosh-meta-role-desc");
    const rolePill = this._id("woosh-meta-role-pill");
    const safePanel = this._id("woosh-safe-meta-panel");
    const headEditor = this._id("woosh-head-editor");

    if (admin) {
      if (titleText) titleText.textContent = "Head & Metadata Editor";
      if (subtitle) {
        subtitle.innerHTML =
          'Edit any <code>&lt;head&gt;</code> tag, attributes, JSON-LD innerHTML block, or click <strong>Autofill</strong> to pick from scanned similar values.';
      }
      if (roleDesc) {
        roleDesc.innerHTML =
          'Admin Mode active: Full control over all <code>&lt;head&gt;</code> tags, raw HTML, scripts, and styles.';
      }
      if (rolePill) {
        rolePill.textContent = "Admin Mode";
        rolePill.className = "wsm-role-pill admin";
      }
      safePanel?.setAttribute("hidden", "");
      headEditor?.removeAttribute("hidden");
    } else {
      if (titleText) titleText.textContent = "Page Metadata Editor";
      if (subtitle) {
        subtitle.textContent =
          "Safely edit page title, description, keywords, social previews, canonical/parent links, and structured data.";
      }
      if (roleDesc) {
        roleDesc.innerHTML =
          'Editor Mode: Safe metadata form active. Raw <code>&lt;head&gt;</code> editing requires Admin Mode in Config.';
      }
      if (rolePill) {
        rolePill.textContent = "Editor Mode";
        rolePill.className = "wsm-role-pill editor";
      }
      headEditor?.setAttribute("hidden", "");
      safePanel?.removeAttribute("hidden");
    }
  }

  _loadSafeMetaForm() {
    const v = readPageMeta();
    const keywordsEntry = (v.customMeta || []).find(
      (cm) => String(cm.name || "").toLowerCase() === "keywords"
    );
    this._preservedCustomMeta = (v.customMeta || []).filter(
      (cm) => String(cm.name || "").toLowerCase() !== "keywords"
    );
    this._preservedJsonLdExtra = v.jsonLd?._extra || {};

    const setVal = (id, val) => {
      const el = this._id(id);
      if (el) el.value = val ?? "";
    };

    setVal("wsm-title", v.title || "");
    setVal("wsm-desc", v.desc || "");
    setVal("wsm-keywords", keywordsEntry?.content || "");
    setVal("wsm-lang", v.lang || document.documentElement.lang || "en");
    setVal("wsm-author", v.authorName || "");
    setVal("wsm-author-type", v.authorType || "Person");
    setVal("wsm-type", v.type || "WebPage");
    setVal("wsm-date", v.date || "");
    setVal("wsm-canonical", v.canonical || "");
    setVal("wsm-up", v.up || "");
    setVal("wsm-up-title", v.upTitle || "");
    setVal("wsm-image", v.image || "");
    setVal("wsm-og-title", v.ogTitle || "");
    setVal("wsm-og-desc", v.ogDesc || "");
    setVal("wsm-og-image", v.ogImage || "");
    setVal("wsm-tw-card", v.twCard || "");
    setVal("wsm-tw-title", v.twTitle || "");
    setVal("wsm-tw-desc", v.twDesc || "");

    this._breadcrumbList = normalizeBreadcrumbItems(v.breadcrumbList || []);
    this._setBreadcrumbWarning("");
    this._renderBreadcrumbRows();

    const drawer = this._id("wsm-autofill-drawer");
    if (drawer) drawer.setAttribute("hidden", "");
  }

  _setBreadcrumbWarning(msg) {
    const warnEl = this._id("wsm-breadcrumb-warning");
    if (!warnEl) return;
    if (msg) {
      warnEl.textContent = `⚠️ ${msg}`;
      warnEl.removeAttribute("hidden");
    } else {
      warnEl.textContent = "";
      warnEl.setAttribute("hidden", "");
    }
  }

  _renderBreadcrumbRows() {
    const listEl = this._id("wsm-breadcrumb-list");
    if (!listEl) return;
    listEl.innerHTML = "";

    if (!this._breadcrumbList || this._breadcrumbList.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "font-size:0.78rem;color:var(--text-alt);font-style:italic;";
      empty.textContent = 'No BreadcrumbList items yet. Click Auto-populate from rel="up" or add manually.';
      listEl.appendChild(empty);
      return;
    }

    this._breadcrumbList.forEach((crumb, idx) => {
      const row = document.createElement("div");
      row.className = "wsm-breadcrumb-row";

      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.value = crumb.name || "";
      nameInput.placeholder = `Label #${idx + 1}`;
      nameInput.setAttribute("aria-label", `Breadcrumb ${idx + 1} label`);
      nameInput.addEventListener("input", () => {
        this._breadcrumbList[idx].name = nameInput.value;
      });

      const urlInput = document.createElement("input");
      urlInput.type = "text";
      urlInput.value = crumb.item || "";
      urlInput.placeholder = "/path/ or https://...";
      urlInput.setAttribute("aria-label", `Breadcrumb ${idx + 1} URL`);
      urlInput.addEventListener("input", () => {
        this._breadcrumbList[idx].item = urlInput.value;
      });

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "woosh-btn";
      upBtn.style.cssText = "min-height:24px;min-width:24px;padding:1px 6px;font-size:0.74rem;";
      upBtn.textContent = "↑";
      upBtn.title = "Move crumb up";
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", () => {
        if (idx <= 0) return;
        const [item] = this._breadcrumbList.splice(idx, 1);
        this._breadcrumbList.splice(idx - 1, 0, item);
        this._renderBreadcrumbRows();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "woosh-btn woosh-delete-btn";
      delBtn.style.cssText = "min-height:24px;min-width:24px;padding:1px 6px;font-size:0.74rem;";
      delBtn.textContent = "✕";
      delBtn.title = "Remove breadcrumb item";
      delBtn.addEventListener("click", () => {
        this._breadcrumbList.splice(idx, 1);
        this._renderBreadcrumbRows();
      });

      row.append(nameInput, urlInput, upBtn, delBtn);
      listEl.appendChild(row);
    });
  }

  async _autoPopulateBreadcrumbsFromRelUp() {
    const val = (id) => (this._id(id)?.value ?? "").trim();
    const currentUrl = resolvePageItemUrl({
      canonical: val("wsm-canonical"),
      siteConfig: this._siteConfig,
      pathname: typeof window !== "undefined" ? window.location.pathname : "/",
    });

    const res = await resolveBreadcrumbListFromRelUp({
      upHref: val("wsm-up"),
      upTitle: val("wsm-up-title"),
      currentTitle: val("wsm-title") || (typeof document !== "undefined" ? document.title : ""),
      currentUrl,
      currentPathname: typeof window !== "undefined" ? window.location.pathname : "/",
      currentOrigin: typeof window !== "undefined" ? window.location.origin : "",
    });

    if (!res.ok) {
      this._setBreadcrumbWarning(res.warning || 'Could not auto-populate BreadcrumbList from rel="up".');
      return false;
    }

    this._breadcrumbList = normalizeBreadcrumbItems(res.items);
    this._renderBreadcrumbRows();
    this._setBreadcrumbWarning(res.warning || "");
    return true;
  }

  _collectSafeMetaValues() {
    const val = (id) => (this._id(id)?.value ?? "").trim();
    const keywordsVal = val("wsm-keywords");
    const customMeta = [...this._preservedCustomMeta];
    if (keywordsVal) {
      customMeta.push({ name: "keywords", property: "", content: keywordsVal });
    }

    return {
      title: val("wsm-title"),
      desc: val("wsm-desc"),
      lang: val("wsm-lang") || "en",
      authorName: val("wsm-author"),
      authorType: val("wsm-author-type") || "Person",
      type: val("wsm-type") || "WebPage",
      date: val("wsm-date"),
      canonical: val("wsm-canonical"),
      up: val("wsm-up"),
      upTitle: val("wsm-up-title"),
      image: val("wsm-image"),
      ogTitle: val("wsm-og-title"),
      ogDesc: val("wsm-og-desc"),
      ogImage: val("wsm-og-image"),
      twCard: val("wsm-tw-card"),
      twTitle: val("wsm-tw-title"),
      twDesc: val("wsm-tw-desc"),
      breadcrumbList: normalizeBreadcrumbItems(this._breadcrumbList),
      customMeta,
      jsonLd: { _extra: this._preservedJsonLdExtra },
    };
  }

  async _openSafeAutofill(fieldKey) {
    const drawer = this._id("wsm-autofill-drawer");
    const listEl = this._id("wsm-autofill-list");
    const titleEl = this._id("wsm-autofill-title");
    if (!drawer || !listEl) return;

    drawer.removeAttribute("hidden");
    if (titleEl) titleEl.textContent = `Autofill Suggestions — ${fieldKey}`;
    listEl.innerHTML = '<div style="font-size:0.8rem;color:var(--text-alt);">Scanning page &amp; site metadata...</div>';

    if (!this._sitePagesCache) {
      try {
        this._sitePagesCache = await gatherSiteHeadSnapshots();
      } catch {
        this._sitePagesCache = [];
      }
    }

    const extracted = extractHeadBlocksFromDocument(document);
    const pageContext = extractPageContext(document);
    let syntheticBlock;
    let targetAttr = "content";
    let inputId = "wsm-title";

    if (fieldKey === "title") {
      syntheticBlock = { id: "safe-title", tag: "title", attrs: [], innerHTML: this._id("wsm-title")?.value || "" };
      targetAttr = null;
      inputId = "wsm-title";
    } else if (fieldKey === "canonical") {
      syntheticBlock = { id: "safe-canonical", tag: "link", attrs: [{ name: "rel", value: "canonical" }, { name: "href", value: this._id("wsm-canonical")?.value || "" }], innerHTML: "" };
      targetAttr = "href";
      inputId = "wsm-canonical";
    } else if (fieldKey === "up") {
      syntheticBlock = { id: "safe-up", tag: "link", attrs: [{ name: "rel", value: "up" }, { name: "href", value: this._id("wsm-up")?.value || "" }], innerHTML: "" };
      targetAttr = "href";
      inputId = "wsm-up";
    } else if (fieldKey === "image") {
      syntheticBlock = { id: "safe-img", tag: "meta", attrs: [{ name: "property", value: "og:image" }, { name: "content", value: this._id("wsm-image")?.value || "" }], innerHTML: "" };
      targetAttr = "content";
      inputId = "wsm-image";
    } else {
      syntheticBlock = { id: `safe-${fieldKey}`, tag: "meta", attrs: [{ name: "name", value: fieldKey }, { name: "content", value: this._id(`wsm-${fieldKey === "description" ? "desc" : fieldKey}`)?.value || "" }], innerHTML: "" };
      targetAttr = "content";
      inputId = fieldKey === "description" ? "wsm-desc" : `wsm-${fieldKey}`;
    }

    const candidates = scanAutofillCandidates({
      block: syntheticBlock,
      targetAttr,
      blocks: extracted.blocks,
      htmlLang: extracted.htmlLang,
      pageContext,
      siteConfig: this._siteConfig,
      sitePages: this._sitePagesCache || [],
    });

    if (candidates.length === 0) {
      listEl.innerHTML = '<div style="font-size:0.8rem;color:var(--text-alt);">No similar metadata values found on this page or site yet.</div>';
      return;
    }

    listEl.innerHTML = candidates
      .slice(0, 12)
      .map(
        (c, idx) => `
          <button type="button" class="wsm-autofill-item" data-candidate-idx="${idx}">
            <span class="wsm-autofill-val">${escapeHtml(c.value)}</span>
            <span class="wsm-autofill-src">${escapeHtml(c.source)} &middot; ${escapeHtml(c.matchLabel)}</span>
          </button>
        `
      )
      .join("");

    listEl.querySelectorAll("[data-candidate-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-candidate-idx"));
        const chosen = candidates[idx];
        const input = this._id(inputId);
        if (chosen && input) {
          input.value = chosen.value;
          drawer.setAttribute("hidden", "");
        }
      });
    });
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const metaOverlay = id("woosh-meta-overlay");
    const metaModal = id("woosh-meta-modal");
    const headEditor = id("woosh-head-editor");

    if (metaModal) {
      metaModal.addEventListener("mousedown", (e) => e.stopPropagation());
      metaModal.addEventListener("click", (e) => e.stopPropagation());
    }

    id("wsm-autofill-close")?.addEventListener("click", () => {
      id("wsm-autofill-drawer")?.setAttribute("hidden", "");
    });

    this.shadowRoot.querySelectorAll("[data-autofill-field]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-autofill-field");
        if (key) this._openSafeAutofill(key);
      });
    });

    id("wsm-breadcrumb-autofill-btn")?.addEventListener("click", () => {
      this._autoPopulateBreadcrumbsFromRelUp();
    });

    id("wsm-breadcrumb-add-btn")?.addEventListener("click", () => {
      this._breadcrumbList = [
        ...(this._breadcrumbList || []),
        { position: (this._breadcrumbList?.length || 0) + 1, name: "", item: "/" },
      ];
      this._renderBreadcrumbRows();
    });

    id("wsm-fill-defaults-btn")?.addEventListener("click", async () => {
      const vals = this._collectSafeMetaValues();
      const baseUrl = resolveCanonicalBaseUrl(this._siteConfig);
      autofillMeta(vals, baseUrl);
      if (id("wsm-canonical")) id("wsm-canonical").value = vals.canonical || "";
      if (id("wsm-date")) id("wsm-date").value = vals.date || "";
      if (id("wsm-type")) id("wsm-type").value = vals.type || "WebPage";
      if (id("wsm-tw-card")) id("wsm-tw-card").value = vals.twCard || "";
      if (!this._breadcrumbList || this._breadcrumbList.length === 0) {
        await this._autoPopulateBreadcrumbsFromRelUp();
      }
    });

    this._metaManager = new OverlayManager(metaOverlay, {
      dockId: "meta-editor",
      closeOnBackdrop: false,
      onOpen: async () => {
        this._siteConfig = await loadSiteConfig();
        this._syncRoleHeader();
        if (this._activeMode === "admin") {
          await headEditor?.loadFromDocument(document, this._siteConfig);
        } else {
          this._loadSafeMetaForm();
        }
      },
      onApply: () => {
        if (this._activeMode === "admin") {
          if (!headEditor) return;
          const state = headEditor.applyToDocument(document);
          const fields = buildMetaSummaryFromBlocks(state.blocks, state.htmlLang);
          const jsonLdErrors = headEditor.getJsonLdErrors();

          emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "meta-plugin" });
          emitWooshEvent("woosh:meta-updated", {
            fields,
            headBlocks: state.blocks,
            htmlLang: state.htmlLang,
            siteConfig: this._siteConfig,
          });

          if (jsonLdErrors.length > 0) {
            emitWooshEvent(WOOSH_EVENTS.FLASH, {
              message: `⚠️ Head updated, but ${jsonLdErrors[0].title} has invalid JSON (${jsonLdErrors[0].error}).`,
              isError: true,
            });
          } else {
            emitWooshEvent(WOOSH_EVENTS.FLASH, {
              message: "✅ <head> elements & metadata updated",
            });
          }
          return;
        }

        // Editor Mode: apply safe metadata fields without touching raw scripts/styles
        const values = this._collectSafeMetaValues();
        applyPageMeta(values, this._siteConfig);

        emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "meta-plugin-safe" });
        emitWooshEvent("woosh:meta-updated", {
          fields: values,
          htmlLang: values.lang,
          siteConfig: this._siteConfig,
        });
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "✅ Page metadata updated (Editor Mode)",
        });
      },
      onCancel: () => {
        headEditor?.closeAutofillPanel();
        id("wsm-autofill-drawer")?.setAttribute("hidden", "");
      },
    });

    this._conflictOverlay = id("woosh-conflict-overlay");
    this._conflictOpen = false;
    const closeConflict = (opts = {}) => {
      if (!this._conflictOpen) return;
      this._conflictOpen = false;
      const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
      const finalizeHide = () => {
        this._conflictOverlay?.setAttribute("hidden", "");
        this._conflictOverlay?.classList.remove("visible");
      };
      if (!_fromDock) {
        closeTopPanel("conflict-warning", {
          immediate,
          restoreScroll: !skipScrollRestore,
          onFinalizeHide: finalizeHide,
        });
      } else {
        finalizeHide();
      }
    };
    this._closeConflict = closeConflict;
    id("woosh-conflict-close-btn")?.addEventListener("click", () => closeConflict());
    id("woosh-conflict-dismiss-btn")?.addEventListener("click", () => closeConflict());

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_META_EDITOR, () => {
        this._metaManager?.open();
      }),
      onWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, () => {
        this._syncRoleHeader();
      }),
      onWooshEvent(WOOSH_EVENTS.ONLINE_CONFLICT, (e) => {
        if (e.detail?.conflictInfo) {
          this.showConflictWarning(e.detail.conflictInfo);
        }
      }),
      onWooshEvent("woosh:close-overlays", () => {
        this._metaManager?.close();
        closeConflict();
      })
    );
  }

  /**
   * Displays the post-save online conflict modal and triggers a flash banner action.
   * @param {Object} conflictInfo
   */
  showConflictWarning(conflictInfo) {
    const overlay = this._conflictOverlay;
    if (!overlay) return;

    const onlineTimeEl = this._id("woosh-conflict-online-time");
    const onlineLinkEl = this._id("woosh-conflict-online-link");
    const localTimeEl = this._id("woosh-conflict-local-time");
    const reviewBtn = this._id("woosh-conflict-review-btn");

    const formattedOnline = formatReadableDate(conflictInfo.onlineDate, "Recently updated");
    const formattedLocal = formatReadableDate(conflictInfo.localDate, "Previous baseline");

    if (onlineTimeEl) onlineTimeEl.textContent = formattedOnline;
    if (localTimeEl) localTimeEl.textContent = formattedLocal;
    if (onlineLinkEl && conflictInfo.onlineUrl) {
      onlineLinkEl.href = conflictInfo.onlineUrl;
      onlineLinkEl.textContent = conflictInfo.onlineUrl;
    }
    if (reviewBtn && (conflictInfo.baseUrl || conflictInfo.onlineUrl)) {
      reviewBtn.href = conflictInfo.baseUrl || conflictInfo.onlineUrl;
    }

    const openConflictPanel = () => {
      this._conflictOpen = true;
      overlay.removeAttribute("hidden");
      overlay.classList.add("visible");
      requestTopPanelOpen({
        id: "conflict-warning",
        onClose: (opts) => this._closeConflict?.({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: () => {
          overlay.setAttribute("hidden", "");
          overlay.classList.remove("visible");
        },
      });
    };

    openConflictPanel();

    emitWooshEvent(WOOSH_EVENTS.FLASH, {
      message: "⚠️ Notice: The site changed online since last edit! Please check for clashes.",
      isError: true,
      action: {
        label: "View Details",
        callback: () => {
          openConflictPanel();
        },
      },
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-meta-plugin")) {
  customElements.define("woosh-meta-plugin", MetaPlugin);
}

registerWooshPlugin({
  id: "cms-meta-plugin",
  category: "cms",
  tagName: "woosh-meta-plugin",
  description: "Role-aware Metadata Editor (safe form in Editor Mode, full Head Editor in Admin Mode) and online conflict warning.",
});
