/**
 * @file PageMeshSearch.js
 * @module woosh/plugins/woosh/PageMeshSearch
 * @description WOOSH Hybrid Web Component (`<page-mesh-search>`) wrapping the
 * client-side search engine in `/_WOOSH_/lib/pageMesh.js`.
 * Operates standalone on production sites (even when `/_WOOSH_/CMS` is deleted)
 * while reacting to CMS lifecycle and Edit Mode events when authoring is active.
 *
 * @customElement page-mesh-search
 * @listens woosh:edit-mode-change - Toggles admin index generation bar.
 * @listens woosh:sitemap-generated - Refreshes search index after sitemap changes.
 * @listens woosh:after-save - Regenerates current page JSON index via lifecycleRegistry.
 * @listens woosh:after-publish - Regenerates current page JSON index via lifecycleRegistry.
 * @listens woosh:after-delete - Deletes current page JSON index via lifecycleRegistry.
 * @fires pms:synced - Emitted when sitemap index synchronization completes.
 * @fires pms:select - Emitted when a user selects a search result.
 * @fires pms:index-generated - Emitted when a page JSON index is built/saved.
 * @fires pms:index-deleted - Emitted when a page JSON index is deleted after page deletion.
 * @license AGPL-3.0-only
 */

import { escapeHtml } from "../../lib/utils.js";
import { createNSStore } from "../../lib/nsstore.js";
import {
  DEFAULT_SITEMAP_PATH,
  loadSiteConfig,
  resolveConfiguredSitemapUrlPath,
  resolveConfiguredSystemFolder,
} from "../../lib/siteConfigStore.js";
import { getSitemapXmlSequence, resolveSitemapXmlFilePath } from "../../lib/sitemap-generator.js";
import { registerLifecycleHook } from "../../lib/lifecycleRegistry.js";
import {
  isEditMode,
  onWooshEvent,
  registerWooshPlugin,
  WOOSH_EVENTS,
} from "../../lib/engine.js";
import {
  DEFAULT_INDEX_SUFFIX,
  PM_INDEX_FOLDER_KEY,
  PM_INDEX_SUFFIX_KEY,
  resolveIndexFolder,
  resolveIndexSuffix,
  PageMeshDB,
  canonicalizeUrlKey,
  checkBrowserSupport,
  sanitizeHref,
  parseTimeInterval,
  formatRelativeAge,
  buildCurrentPageIndex,
  buildPageIndex,
  getIndexUrlForPage,
  getCandidateIndexUrls,
  getNormalizedPageView,
  savePageIndexFile,
  deletePageIndex,
  syncSitemapIndexes,
  searchIndex,
  highlightMatches,
} from "../../lib/pageMesh.js";

const wooshStore = createNSStore({ storage: localStorage, namespace: "woosh" });
const PMS_STYLE_ID = "pagemesh-search-structural-style";

function injectStructuralStyles() {
  if (typeof document === "undefined" || document.getElementById(PMS_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PMS_STYLE_ID;
  style.textContent = `
    page-mesh-search {
      display: block;
      position: relative;
      box-sizing: border-box;
    }
    .pms-container {
      position: relative;
      width: 100%;
      box-sizing: border-box;
    }
    .pms-input-wrapper {
      position: relative;
      display: flex;
      align-items: center;
      width: 100%;
      box-sizing: border-box;
    }
    .pms-input {
      width: 100%;
      box-sizing: border-box;
      font-family: inherit;
      font-size: inherit;
      background: inherit;
      color: inherit;
    }
    .pms-kbd {
      position: absolute;
      right: 0.6rem;
      pointer-events: none;
      user-select: none;
      font-family: inherit;
    }
    .pms-status-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      margin-top: 0.25rem;
      box-sizing: border-box;
    }
    .pms-warning-banner {
      margin-top: 0.375rem;
      padding: 0.375rem 0.625rem;
      border-radius: 0.375rem;
      font-size: 0.75rem;
      line-height: 1.35;
      background: #fef3c7;
      color: #78350f;
      border: 1px solid #fcd34d;
      box-sizing: border-box;
    }
    .pms-reindex-btn {
      background: transparent;
      border: none;
      cursor: pointer;
      padding: 0;
      font-family: inherit;
      font-size: inherit;
      color: inherit;
    }
    .pms-results {
      position: absolute;
      top: 100%;
      left: 0;
      right: 0;
      z-index: 9999;
      margin: 0;
      padding: 0;
      list-style: none;
      overflow-y: auto;
      max-height: 420px;
      box-sizing: border-box;
    }
    .pms-results[aria-hidden="true"],
    .pms-hidden {
      display: none !important;
    }
    .pms-result-item {
      box-sizing: border-box;
      cursor: pointer;
    }
    .pms-result-link {
      display: block;
      text-decoration: none;
      color: inherit;
      box-sizing: border-box;
    }
    .pms-mark {
      background-color: transparent;
      text-decoration: underline;
      font-weight: 600;
      color: inherit;
    }
    .pms-admin-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      margin-top: 0.4rem;
      padding: 0.25rem 0;
      box-sizing: border-box;
    }
  `;
  document.head.appendChild(style);
}

export class PageMeshSearch extends HTMLElement {
  constructor() {
    super();
    this.db = new PageMeshDB();
    this.pagesMap = new Map();
    this.syncInProgress = false;
    this.debounceTimer = null;
    this.ageTimer = null;
    this.lastSyncTimestamp = 0;
    this.selectedResultIndex = -1;
    this.currentResults = [];
    this.sitemapXmlOverride = null;
    this._searchSeq = 0;
    this._searchAbortController = null;
    this._listenersBound = false;
    this._initialized = false;
    this._uid = "pms-" + Math.random().toString(36).slice(2, 8);

    this._onWindowKeydown = null;
    this._onDocumentClick = null;
    this._onWindowStorage = null;
  }

  static get observedAttributes() {
    return [
      "sitemap",
      "index-class",
      "min-chars",
      "debounce",
      "reindex-interval",
      "lang",
      "admin-key",
      "placeholder",
      "results-limit",
    ];
  }

  connectedCallback() {
    injectStructuralStyles();
    if (!this._initialized) {
      this.render();
      this._initialized = true;
    }
    this.setupEventListeners();
    this.reportBrowserCapabilities();
    this.initCacheAndSchedule();
    this.checkAdminStatus();
  }

  disconnectedCallback() {
    if (this.ageTimer) {
      clearInterval(this.ageTimer);
      this.ageTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this._searchAbortController) {
      this._searchAbortController.abort();
      this._searchAbortController = null;
    }
    if (this._onWindowKeydown) {
      window.removeEventListener("keydown", this._onWindowKeydown);
      this._onWindowKeydown = null;
    }
    if (this._onDocumentClick) {
      document.removeEventListener("click", this._onDocumentClick);
      this._onDocumentClick = null;
    }
    if (this._onWindowStorage) {
      window.removeEventListener("storage", this._onWindowStorage);
      this._onWindowStorage = null;
    }
    this._unsubEditMode?.();
    this._unsubEditMode = null;
    this._unsubSitemap?.();
    this._unsubSitemap = null;
    this._listenersBound = false;
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue || !this._initialized) return;

    if (name === "placeholder") {
      const input = this.querySelector(".pms-input");
      if (input) input.placeholder = newValue || "Search site...";
    } else if (name === "admin-key") {
      this.checkAdminStatus();
    } else if (name === "min-chars") {
      const input = this.querySelector(".pms-input");
      if (input && input.value.trim().length < this.minChars) {
        this.hideResults();
      }
    }
  }

  // ── Attribute & Property Accessors ────────────────────────────────────────
  get sitemap() {
    return this.getAttribute("sitemap") || this._resolvedSitemapUrl || DEFAULT_SITEMAP_PATH;
  }
  set sitemap(val) {
    if (val !== undefined && val !== null) this.setAttribute("sitemap", String(val));
    else this.removeAttribute("sitemap");
  }

  get sitemapUrl() {
    return this.sitemap;
  }
  set sitemapUrl(val) {
    this.sitemap = val;
  }

  get sitemapXml() {
    return this.sitemapXmlOverride;
  }
  set sitemapXml(val) {
    this.sitemapXmlOverride = val || null;
  }

  get indexClass() {
    return this.getAttribute("index-class") || "search-indexable";
  }
  set indexClass(val) {
    if (val) this.setAttribute("index-class", String(val));
    else this.removeAttribute("index-class");
  }

  get minChars() {
    const parsed = parseInt(this.getAttribute("min-chars") || "2", 10);
    return Number.isNaN(parsed) ? 2 : Math.max(1, parsed);
  }
  set minChars(val) {
    if (val !== undefined && val !== null) this.setAttribute("min-chars", String(val));
    else this.removeAttribute("min-chars");
  }

  get debounceMs() {
    const parsed = parseInt(this.getAttribute("debounce") || "120", 10);
    return Number.isNaN(parsed) ? 120 : Math.max(0, parsed);
  }
  set debounceMs(val) {
    if (val !== undefined && val !== null) this.setAttribute("debounce", String(val));
    else this.removeAttribute("debounce");
  }

  get debounce() {
    return this.debounceMs;
  }
  set debounce(val) {
    this.debounceMs = val;
  }

  get reindexIntervalMs() {
    return parseTimeInterval(this.getAttribute("reindex-interval") || "15m");
  }

  get reindexInterval() {
    return this.getAttribute("reindex-interval") || "15m";
  }
  set reindexInterval(val) {
    if (val) this.setAttribute("reindex-interval", String(val));
    else this.removeAttribute("reindex-interval");
  }

  get lang() {
    return this.getAttribute("lang") || document.documentElement.lang || "en";
  }
  set lang(val) {
    if (val) this.setAttribute("lang", String(val));
    else this.removeAttribute("lang");
  }

  get adminKey() {
    return this.getAttribute("admin-key") || "page_mesh_admin";
  }
  set adminKey(val) {
    if (val) this.setAttribute("admin-key", String(val));
    else this.removeAttribute("admin-key");
  }

  get placeholder() {
    return this.getAttribute("placeholder") || "Search site...";
  }
  set placeholder(val) {
    if (val) this.setAttribute("placeholder", String(val));
    else this.removeAttribute("placeholder");
  }

  get resultsLimit() {
    const parsed = parseInt(this.getAttribute("results-limit") || "8", 10);
    return Number.isNaN(parsed) ? 8 : Math.max(1, parsed);
  }
  set resultsLimit(val) {
    if (val !== undefined && val !== null) this.setAttribute("results-limit", String(val));
    else this.removeAttribute("results-limit");
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  render() {
    const listId = `${this._uid}-results`;
    this.innerHTML = `
      <div class="pms-container">
        <div class="pms-form" role="search">
          <div class="pms-input-wrapper">
            <input
              type="search"
              class="pms-input"
              placeholder="${escapeHtml(this.placeholder)}"
              aria-label="Search site"
              aria-autocomplete="list"
              aria-expanded="false"
              aria-controls="${listId}"
              autocomplete="off"
              spellcheck="false"
            />
            <span class="pms-kbd" aria-hidden="true">⌘K</span>
          </div>
          <div class="pms-status-bar">
            <span class="pms-age" title="Index freshness">Checking index...</span>
            <button type="button" class="pms-reindex-btn" title="Check sitemap for page updates">↻ Reindex</button>
          </div>
        </div>
        <div class="pms-warning-banner pms-hidden" role="status" aria-live="polite"></div>
        <ul id="${listId}" class="pms-results" aria-hidden="true" role="listbox"></ul>
        <div class="pms-admin-bar pms-hidden">
          <span class="pms-admin-label">Edit Mode: Page Indexer</span>
          <button type="button" class="pms-admin-download-btn">Save Page Index JSON</button>
        </div>
      </div>
    `;
  }

  reportBrowserCapabilities() {
    const support = checkBrowserSupport();
    const criticalOrWarning = support.warnings.filter((w) => w.severity !== "info");
    if (criticalOrWarning.length > 0) {
      this.showWarning(criticalOrWarning.map((w) => w.message).join(" "));
    }
    if (support.warnings.length > 0 && typeof CustomEvent === "function") {
      this.dispatchEvent(
        new CustomEvent("pms:unsupported", {
          bubbles: true,
          detail: support,
        })
      );
    }
  }

  showWarning(message) {
    const banner = this.querySelector(".pms-warning-banner");
    if (!banner) return;
    if (message) {
      banner.textContent = message;
      banner.classList.remove("pms-hidden");
    } else {
      banner.textContent = "";
      banner.classList.add("pms-hidden");
    }
  }

  // ── Event Wiring & Edit Mode Integration ──────────────────────────────────
  setupEventListeners() {
    if (this._listenersBound) return;
    this._listenersBound = true;

    const input = this.querySelector(".pms-input");
    const reindexBtn = this.querySelector(".pms-reindex-btn");
    const adminBtn = this.querySelector(".pms-admin-download-btn");

    input?.addEventListener("input", (e) => {
      clearTimeout(this.debounceTimer);
      const query = e.target.value.trim();
      if (query.length < this.minChars) {
        this.hideResults();
        return;
      }
      this.debounceTimer = setTimeout(() => {
        this.executeSearch(query);
      }, this.debounceMs);
    });

    input?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.hideResults();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        this.navigateResults(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.navigateResults(-1);
      } else if (e.key === "Enter") {
        if (this.selectedResultIndex >= 0 && this.currentResults[this.selectedResultIndex]) {
          e.preventDefault();
          const chosen = this.currentResults[this.selectedResultIndex];
          const notCanceled = this.selectResult(chosen);
          if (notCanceled && chosen.url) {
            window.location.href = sanitizeHref(chosen.url + (chosen.snippet?.anchor || ""));
          }
        }
      }
    });

    this._onWindowKeydown = (e) => {
      if (!this.isConnected) return;
      if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === "k") {
        if (input && input.offsetParent !== null) {
          e.preventDefault();
          input.focus();
          input.select();
        }
      }
    };
    window.addEventListener("keydown", this._onWindowKeydown);

    this._onDocumentClick = (e) => {
      if (!this.contains(e.target)) {
        this.hideResults();
      }
    };
    document.addEventListener("click", this._onDocumentClick);

    reindexBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      this.syncWithSitemap(true);
    });

    adminBtn?.addEventListener("click", async (e) => {
      e.preventDefault();
      await this.saveCurrentPageIndex();
    });

    this._onWindowStorage = (e) => {
      if (!e || !e.key || e.key === "woosh" || e.key === this.adminKey) {
        this.checkAdminStatus();
      }
      if (
        e?.key &&
        ((PM_INDEX_FOLDER_KEY && e.key === PM_INDEX_FOLDER_KEY) ||
          (PM_INDEX_SUFFIX_KEY && e.key === PM_INDEX_SUFFIX_KEY))
      ) {
        this.syncWithSitemap(true);
      }
    };
    window.addEventListener("storage", this._onWindowStorage);

    this._unsubEditMode = onWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, () => {
      this.checkAdminStatus();
    });
    this._unsubSitemap = onWooshEvent(WOOSH_EVENTS.SITEMAP_GENERATED, () => {
      this.syncWithSitemap(true);
    });
  }

  /**
   * Integrates admin indexer visibility with Woosh Edit Mode (`woosh:editMode`)
   * while still supporting an explicit `admin-key` localStorage flag.
   */
  checkAdminStatus() {
    const adminBar = this.querySelector(".pms-admin-bar");
    const editActive =
      isEditMode() ||
      String(wooshStore.getItem("editMode") || "").toLowerCase() === "true";
    let hasAdminKey = false;
    try {
      hasAdminKey = window.localStorage.getItem(this.adminKey) === "true";
    } catch {
      hasAdminKey = false;
    }

    const isAdmin = editActive || hasAdminKey;
    if (adminBar) {
      adminBar.classList.toggle("pms-hidden", !isAdmin);
    }
    return isAdmin;
  }

  // ── Cache Initialization & Sitemap Sync ───────────────────────────────────
  async initCacheAndSchedule() {
    try {
      await this.db.open();
      if (this.db.usingMemoryFallback) {
        this.showWarning(
          `IndexedDB is blocked or unavailable (${this.db.fallbackReason || "private/restricted mode"}). Using temporary in-memory search index.`
        );
      }

      const meta = await this.db.getMeta();
      if (meta && meta.lastSync) {
        this.lastSyncTimestamp = meta.lastSync;
        this.updateAgeDisplay();
      }

      const cachedPages = await this.db.getAllPages();
      cachedPages.forEach((p) => {
        if (p && p.url) {
          this.pagesMap.set(p.url, p);
          getNormalizedPageView(p);
        }
      });

      if (this.ageTimer) clearInterval(this.ageTimer);
      this.ageTimer = setInterval(() => {
        this.updateAgeDisplay();
      }, 30000);

      const now = Date.now();
      const normalizedFolder = resolveIndexFolder();
      const normalizedSuffix = resolveIndexSuffix();
      const scopeChanged = Boolean(
        meta &&
          ((meta.sitemapUrl && meta.sitemapUrl !== this.sitemapUrl) ||
            (meta.indexFolder !== undefined && meta.indexFolder !== normalizedFolder) ||
            (meta.indexSuffix !== undefined && meta.indexSuffix !== normalizedSuffix))
      );
      if (!this.lastSyncTimestamp || scopeChanged || now - this.lastSyncTimestamp > this.reindexIntervalMs) {
        await this.syncWithSitemap(scopeChanged);
      } else {
        this.updateAgeDisplay();
      }
    } catch (err) {
      console.warn("PageMesh: Cache initialization error:", err);
    }
  }

  updateAgeDisplay() {
    const ageEl = this.querySelector(".pms-age");
    if (ageEl) {
      const text = formatRelativeAge(this.lastSyncTimestamp);
      const suffix = this.db.usingMemoryFallback ? " (In-Memory)" : "";
      ageEl.textContent = `Indexed ${text}${suffix}`;
      ageEl.setAttribute("data-timestamp", String(this.lastSyncTimestamp));
    }
  }

  async syncWithSitemap(force = false, customXml = null) {
    if (this.syncInProgress) return null;
    this.syncInProgress = true;
    const reindexBtn = this.querySelector(".pms-reindex-btn");
    const ageEl = this.querySelector(".pms-age");
    if (reindexBtn) {
      reindexBtn.textContent = "↻ Syncing...";
      reindexBtn.disabled = true;
    }

    try {
      let cfg = null;
      try {
        cfg = await loadSiteConfig();
      } catch {}

      const systemFolder = resolveConfiguredSystemFolder(cfg);
      const configuredSitemapUrl = resolveConfiguredSitemapUrlPath(cfg);
      const configuredXmlUrl = `/${resolveSitemapXmlFilePath(cfg)}`;
      this._resolvedSitemapUrl = configuredSitemapUrl;

      const explicitAttr = this.getAttribute("sitemap");
      const hasExplicitCustomXml = Boolean(
        explicitAttr &&
        !explicitAttr.toLowerCase().endsWith(".html") &&
        explicitAttr !== "/sitemap.xml" &&
        explicitAttr !== configuredXmlUrl
      );

      let syncSitemapUrl = configuredSitemapUrl;
      let derivedEntries = null;

      if (customXml || this.sitemapXmlOverride) {
        syncSitemapUrl = explicitAttr || configuredSitemapUrl;
      } else if (hasExplicitCustomXml) {
        syncSitemapUrl = explicitAttr;
      } else {
        try {
          const seq = await getSitemapXmlSequence();
          if (Array.isArray(seq) && seq.length > 0) {
            derivedEntries = seq;
          } else {
            syncSitemapUrl = configuredXmlUrl;
          }
        } catch {
          syncSitemapUrl = configuredXmlUrl;
        }
      }

      const detail = await syncSitemapIndexes({
        db: this.db,
        pagesMap: this.pagesMap,
        sitemapUrl: syncSitemapUrl,
        sitemapXml: customXml || this.sitemapXmlOverride,
        sitemapEntries: derivedEntries,
        indexFolder: resolveIndexFolder(),
        indexSuffix: resolveIndexSuffix(),
        systemFolder,
        force,
      });

      if (detail.empty) {
        if (ageEl) ageEl.textContent = "Sitemap has 0 URLs";
        return null;
      }

      this.lastSyncTimestamp = detail.timestamp;
      this.updateAgeDisplay();

      this.dispatchEvent(
        new CustomEvent("pms:synced", {
          bubbles: true,
          detail,
        })
      );

      return detail;
    } catch (err) {
      console.warn("PageMesh: Sitemap synchronization error:", err);
      if (ageEl) ageEl.textContent = "Sync failed";
      return null;
    } finally {
      this.syncInProgress = false;
      if (reindexBtn) {
        reindexBtn.textContent = "↻ Reindex";
        reindexBtn.disabled = false;
      }
    }
  }

  async reindex(force = false, customXml = null) {
    return this.syncWithSitemap(force, customXml);
  }

  // ── Search & Results Rendering ────────────────────────────────────────────
  async executeSearch(query) {
    if (!query || query.trim().length < this.minChars) {
      this.hideResults();
      return [];
    }

    if (this._searchAbortController) {
      this._searchAbortController.abort();
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    this._searchAbortController = controller;
    const seq = ++this._searchSeq;

    try {
      const { results, queryWords, queryTokens } = await searchIndex({
        db: this.db,
        pagesMap: this.pagesMap,
        query,
        lang: this.lang,
        limit: this.resultsLimit,
        signal: controller?.signal || null,
      });

      if (seq !== this._searchSeq || controller?.signal?.aborted) return [];

      this.currentResults = results;
      this.selectedResultIndex = -1;
      this.renderResults(results, queryWords, queryTokens);
      return results;
    } catch (err) {
      if (err?.name === "AbortError") {
        return [];
      }
      throw err;
    } finally {
      if (this._searchAbortController === controller) {
        this._searchAbortController = null;
      }
    }
  }

  renderResults(results, queryWords, queryTokens = []) {
    const resultsList = this.querySelector(".pms-results");
    const input = this.querySelector(".pms-input");
    if (!resultsList) return;

    if (results.length === 0) {
      resultsList.innerHTML = `
        <li class="pms-result-item pms-empty">
          <span class="pms-empty-text">No results found</span>
        </li>
      `;
      resultsList.removeAttribute("aria-hidden");
      input?.setAttribute("aria-expanded", "true");
      input?.removeAttribute("aria-activedescendant");
      return;
    }

    resultsList.innerHTML = results
      .map((r, i) => {
        const resultLang = r.lang || this.lang;
        const highlightedTitle = highlightMatches(r.title, queryWords, queryTokens, resultLang);
        const highlightedSnippet = highlightMatches(r.snippet.text, queryWords, queryTokens, resultLang);
        const safeHref = escapeHtml(sanitizeHref(r.url + (r.snippet.anchor || "")));
        const optionId = `${this._uid}-opt-${i}`;

        return `
          <li id="${optionId}" class="pms-result-item" role="option" aria-selected="false" data-index="${i}" lang="${escapeHtml(resultLang)}">
            <a class="pms-result-link" href="${safeHref}">
              <div class="pms-result-title">${highlightedTitle}</div>
              <div class="pms-result-url">${escapeHtml(r.url)}</div>
              ${highlightedSnippet ? `<div class="pms-result-snippet">${highlightedSnippet}</div>` : ""}
            </a>
          </li>
        `;
      })
      .join("");

    resultsList.removeAttribute("aria-hidden");
    input?.setAttribute("aria-expanded", "true");

    resultsList.querySelectorAll(".pms-result-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        const index = parseInt(item.getAttribute("data-index") || "-1", 10);
        if (index >= 0 && results[index]) {
          const notCanceled = this.selectResult(results[index]);
          if (!notCanceled) {
            e.preventDefault();
          }
        }
      });
    });
  }

  hideResults() {
    if (this._searchAbortController) {
      this._searchAbortController.abort();
      this._searchAbortController = null;
    }
    this._searchSeq++;
    const resultsList = this.querySelector(".pms-results");
    const input = this.querySelector(".pms-input");
    if (resultsList) {
      resultsList.setAttribute("aria-hidden", "true");
      resultsList.innerHTML = "";
    }
    if (input) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    this.currentResults = [];
    this.selectedResultIndex = -1;
  }

  navigateResults(direction) {
    const items = Array.from(this.querySelectorAll(".pms-result-item:not(.pms-empty)"));
    const input = this.querySelector(".pms-input");
    if (items.length === 0) return;

    if (this.selectedResultIndex >= 0 && items[this.selectedResultIndex]) {
      items[this.selectedResultIndex].classList.remove("pms-active");
      items[this.selectedResultIndex].setAttribute("aria-selected", "false");
    }

    this.selectedResultIndex += direction;
    if (this.selectedResultIndex >= items.length) this.selectedResultIndex = 0;
    if (this.selectedResultIndex < 0) this.selectedResultIndex = items.length - 1;

    const activeItem = items[this.selectedResultIndex];
    if (activeItem) {
      activeItem.classList.add("pms-active");
      activeItem.setAttribute("aria-selected", "true");
      if (activeItem.id) {
        input?.setAttribute("aria-activedescendant", activeItem.id);
      }
      activeItem.scrollIntoView({ block: "nearest" });
    }
  }

  selectResult(result) {
    this.hideResults();
    return this.dispatchEvent(
      new CustomEvent("pms:select", {
        bubbles: true,
        cancelable: true,
        detail: result,
      })
    );
  }

  // ── Page Index Generation & Woosh Save Integration ────────────────────────
  reindexCurrentPage(options = {}) {
    return buildCurrentPageIndex(this.indexClass, this.lang, options);
  }

  /**
   * Builds and saves the current page's JSON index via Woosh fileIO
   * (co-located beside the page by default, or under `PM_INDEX_FOLDER_KEY` when set in `localStorage`).
   */
  async saveCurrentPageIndex(options = {}) {
    const data = this.reindexCurrentPage(options);
    try {
      const saveResult = await savePageIndexFile({
        pageIndex: data,
        indexFolder: resolveIndexFolder(),
        indexSuffix: resolveIndexSuffix(),
        pageUrl: options.url || window.location.pathname || "/",
        downloadOnly: Boolean(options.downloadOnly),
      });
      this.dispatchEvent(
        new CustomEvent("pms:index-generated", {
          bubbles: true,
          detail: { ...data, savedPath: saveResult.path, savedDirectly: saveResult.savedDirectly },
        })
      );
      return { data, ...saveResult };
    } catch (err) {
      if (err?.name !== "AbortError") {
        console.warn("PageMesh: Failed to save page index JSON:", err);
      }
      return { data, savedDirectly: false };
    }
  }

  downloadCurrentPageIndex(options = {}) {
    const data = this.reindexCurrentPage(options);
    savePageIndexFile({
      pageIndex: data,
      indexFolder: resolveIndexFolder(),
      indexSuffix: resolveIndexSuffix(),
      pageUrl: options.url || window.location.pathname || "/",
      downloadOnly: true,
    });
    this.dispatchEvent(
      new CustomEvent("pms:index-generated", {
        bubbles: true,
        detail: data,
      })
    );
    return data;
  }

  async deletePageIndexForUrl(pageUrl = window.location.pathname || "/") {
    const result = await deletePageIndex({
      pageUrl,
      db: this.db,
      pagesMap: this.pagesMap,
      indexFolder: resolveIndexFolder(),
      indexSuffix: resolveIndexSuffix(),
    });
    this.updateAgeDisplay();
    this.dispatchEvent(
      new CustomEvent("pms:index-deleted", {
        bubbles: true,
        composed: true,
        detail: result,
      })
    );
    return result;
  }

  async clearCache() {
    await this.db.clearAll();
    this.pagesMap.clear();
    this.lastSyncTimestamp = 0;
    this.updateAgeDisplay();
  }
}

if (typeof window !== "undefined" && "customElements" in window && typeof window.customElements?.define === "function") {
  if (!window.customElements.get("page-mesh-search")) {
    window.customElements.define("page-mesh-search", PageMeshSearch);
  }
}

registerWooshPlugin({
  id: "woosh-page-mesh-search",
  category: "woosh",
  tagName: "page-mesh-search",
  description: "Full client-side indexed search with CMS post-save and delete index sync.",
});

/**
 * Register PageMeshSearch with Woosh's Lifecycle Registry so per-page
 * search index regeneration and cleanup complete cleanly after save, publish, or delete.
 */
if (typeof document !== "undefined") {
  registerLifecycleHook({
    id: "woosh-page-mesh-sync",
    phase: [WOOSH_EVENTS.AFTER_SAVE, WOOSH_EVENTS.AFTER_PUBLISH],
    always: true,
    timeoutMs: 8000,
    when: ({ detail }) => Boolean(detail?.savedDirectly),
    handler: async ({ detail }) => {
      const searchEl = document.querySelector("page-mesh-search");
      const pageUrl = detail.path || window.location.pathname || "/";
      if (searchEl && typeof searchEl.saveCurrentPageIndex === "function") {
        await searchEl.saveCurrentPageIndex({ url: pageUrl });
        if (typeof searchEl.reindex === "function") {
          await searchEl.reindex(true);
        }
        return;
      }

      const lang = document.documentElement.lang || "en";
      const pageIndex = buildCurrentPageIndex("search-indexable", lang, { url: pageUrl });
      await savePageIndexFile({
        pageIndex,
        indexFolder: resolveIndexFolder(),
        indexSuffix: resolveIndexSuffix(),
        pageUrl,
      });
    },
  });

  registerLifecycleHook({
    id: "woosh-page-mesh-delete",
    phase: [WOOSH_EVENTS.AFTER_DELETE],
    always: true,
    timeoutMs: 8000,
    handler: async ({ detail }) => {
      const pageUrl = detail?.path || window.location.pathname || "/";
      const searchEl = document.querySelector("page-mesh-search");
      if (searchEl && typeof searchEl.deletePageIndexForUrl === "function") {
        await searchEl.deletePageIndexForUrl(pageUrl);
        return;
      }
      const res = await deletePageIndex({
        pageUrl,
        indexFolder: resolveIndexFolder(),
        indexSuffix: resolveIndexSuffix(),
      });
      document.dispatchEvent(
        new CustomEvent("pms:index-deleted", {
          bubbles: true,
          composed: true,
          detail: res,
        })
      );
    },
  });
}

export {
  DEFAULT_INDEX_SUFFIX,
  PM_INDEX_FOLDER_KEY,
  PM_INDEX_SUFFIX_KEY,
  resolveIndexFolder,
  resolveIndexSuffix,
  PageMeshDB,
  canonicalizeUrlKey,
  buildCurrentPageIndex,
  buildPageIndex,
  getIndexUrlForPage,
  getCandidateIndexUrls,
  getNormalizedPageView,
  savePageIndexFile,
  deletePageIndex,
  checkBrowserSupport,
};
