/**
 * @file SitemapEditor.js
 * @module woosh/cms/plugins/SitemapEditor
 * @description CMS Web Component (`<sitemap-editor>`) for re-arranging sitemap order,
 * reordering pages and folders, removing pages to drafts, and resuscitating entries.
 *
 * @license AGPL-3.0-only
 * @customElement sitemap-editor
 * @listens woosh:open-sitemap-editor - Opens or creates the modal Sitemap Editor.
 * @listens woosh:close-overlays - Closes modal on Escape/close broadcast.
 * @fires sitemap-updated - Local event dispatched on element after saving sitemap.
 * @fires woosh:sitemap-generated - Base Engine event emitted so built-site indexers refresh.
 */

import {
  parseSitemapEntries,
  buildSitemapHtmlFromMap,
  generateSitemapXml,
  normalizeSitemapPath,
  isSystemFolderPath,
  reindexSitemapFromXml,
  resolveSitemapFilePath,
} from "../../../lib/sitemap-generator.js";
import {
  DEFAULT_SITEMAP_REL_PATH,
  loadSiteConfig,
  resolveConfiguredSystemFolder,
} from "../../../lib/siteConfigStore.js";
import { saveFileSmart } from "../../../lib/fileIO.js";
import { readLocalPersistedText } from "../../../lib/persistStore.js";
import { escapeHtml } from "../../../lib/utils.js";
import { fetchWithTimeout, fetchWithRetry } from "../../../lib/net.js";
import { emitWooshEvent, onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../../engine/WooshBaseEngine.js";
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from "../../lib/cmsI18n.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class SitemapEditor extends BaseHTMLElement {
  static get observedAttributes() {
    return ["mode"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._activeEntries = []; // Ordered array of active pages
    this._draftEntries = [];  // Array of commented draft pages
    this._unlistedPages = []; // Discovered HTML pages not yet in sitemap
    this._siteConfig = null;
    this._sitemapFile = DEFAULT_SITEMAP_REL_PATH;
    this._rawSitemapHtml = "";
    this._currentTab = "folders"; // 'folders' | 'sequence' | 'drafts' | 'unlisted'
    this._isOpen = false;
    this._infoExpandedMobile = false;
    this._scrollLocked = false;
    this._prevHtmlOverflow = "";
    this._prevBodyOverflow = "";
    this._themeUnsub = null;
    this._pendingRemoveIndex = null;
    this._onKeyDown = (e) => {
      if (e.key === "Escape" && this._isOpen && this.mode === "modal") {
        if (this._pendingRemoveIndex !== null) {
          this.cancelRemovePage();
          return;
        }
        this.close();
      }
    };
  }

  connectedCallback() {
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this.loadData();
    this._unsubClose = onWooshEvent("woosh:close-overlays", () => {
      if (this._isOpen && this.mode === "modal") this.close();
    });
    this._unsubLocale = onCmsLocaleChange(() => {
      applyCmsTranslationsToRoot(this.shadowRoot);
      this.renderTabs();
    });
  }

  disconnectedCallback() {
    this._unlockPageScroll();
    this._themeUnsub?.();
    this._themeUnsub = null;
    this._unsubClose?.();
    this._unsubClose = null;
    this._unsubLocale?.();
    this._unsubLocale = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (name === "mode" && oldVal !== newVal) {
      if (newVal !== "modal") {
        this._unlockPageScroll();
      } else if (this._isOpen) {
        this._lockPageScroll();
      }
      this.render();
    }
  }

  get mode() {
    return this.getAttribute("mode") || "modal";
  }

  _lockPageScroll() {
    if (this.mode !== "modal" || this._scrollLocked || typeof document === "undefined") return;
    this._scrollLocked = true;
    const docEl = document.documentElement;
    const body = document.body;
    this._prevHtmlOverflow = docEl ? docEl.style.overflow : "";
    this._prevBodyOverflow = body ? body.style.overflow : "";
    if (docEl) docEl.style.overflow = "hidden";
    if (body) body.style.overflow = "hidden";
  }

  _unlockPageScroll() {
    if (!this._scrollLocked || typeof document === "undefined") return;
    this._scrollLocked = false;
    const docEl = document.documentElement;
    const body = document.body;
    if (docEl) docEl.style.overflow = this._prevHtmlOverflow || "";
    if (body) body.style.overflow = this._prevBodyOverflow || "";
    this._prevHtmlOverflow = "";
    this._prevBodyOverflow = "";
  }

  open() {
    this._isOpen = true;
    this._pendingRemoveIndex = null;
    this._setStatusMessage("");
    this._setSaveError("");
    this._renderPendingRemoveConfirm();
    const modal = this.shadowRoot.querySelector(".sitemap-modal-backdrop");
    if (modal) {
      modal.classList.add("visible");
      modal.removeAttribute("hidden");
    }
    this._lockPageScroll();
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._onKeyDown);
    }
    this.loadData();
  }

  close() {
    this._isOpen = false;
    this._pendingRemoveIndex = null;
    this._renderPendingRemoveConfirm();
    const modal = this.shadowRoot.querySelector(".sitemap-modal-backdrop");
    if (modal) {
      modal.classList.remove("visible");
      modal.setAttribute("hidden", "");
    }
    this._unlockPageScroll();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
  }

  show() {
    this.open();
  }

  toggle() {
    if (this._isOpen) this.close();
    else this.open();
  }

  async loadData() {
    try {
      this.setLoading(true);
      this._siteConfig = await loadSiteConfig();
      if (!this.isConnected) return;
      const sysFolder = resolveConfiguredSystemFolder(this._siteConfig);
      const configuredFile = resolveSitemapFilePath(this._siteConfig);
      const candidates = [];
      const addCand = (f) => {
        if (f && !candidates.includes(f)) candidates.push(f);
      };
      addCand(configuredFile);
      addCand(DEFAULT_SITEMAP_REL_PATH);

      // 1. Load configured/website-root sitemap.html (prefer locally persisted copy)
      let loadedHtml = null;
      let loadNetworkError = null;
      for (const cand of candidates) {
        let html = await readLocalPersistedText(`/${cand}`).catch(() => null);
        if (!html) {
          try {
            const res = await fetchWithRetry(`/${cand}`, { cache: "no-cache", timeoutMs: 6000, retries: 1 });
            if (!this.isConnected) return;
            if (res.ok) html = await res.text();
            else if (res.status >= 500) loadNetworkError = `HTTP ${res.status} loading /${cand}`;
          } catch (err) {
            loadNetworkError = err?.message || `Failed to load /${cand}`;
          }
        }
        if (html) {
          const parsed = parseSitemapEntries(html, sysFolder);
          const hasEntries = (parsed.active?.length || 0) > 0 || (parsed.drafts?.length || 0) > 0;
          if (!loadedHtml || hasEntries || cand === configuredFile) {
            loadedHtml = html;
          }
          if (hasEntries || cand === configuredFile) break;
        }
      }

      this._sitemapFile = configuredFile;
      const sourceEl = this.shadowRoot?.querySelector("#sitemap-source-code");
      if (sourceEl) sourceEl.textContent = `/${configuredFile}`;

      if (!this.isConnected) return;
      if (loadedHtml) {
        this._rawSitemapHtml = loadedHtml;
        const parsed = parseSitemapEntries(this._rawSitemapHtml, sysFolder);
        const draftSet = new Set(
          (parsed.drafts || []).filter((d) => d?.loc).map((d) => normalizeSitemapPath(d.loc))
        );
        this._draftEntries = (parsed.drafts || []).filter((e) => !isSystemFolderPath(e.loc, sysFolder));
        this._activeEntries = (parsed.active || []).filter(
          (e) =>
            !e.isDraft &&
            !isSystemFolderPath(e.loc, sysFolder) &&
            !draftSet.has(normalizeSitemapPath(e.loc))
        );
      } else {
        this._activeEntries = [];
        this._draftEntries = [];
        if (loadNetworkError) {
          this._setSaveError(cmt("sitemap.loadNetworkErr", { error: loadNetworkError }));
        }
      }

      // 2. Discover unlisted HTML files from site files
      const discoveryWarn = await this._discoverUnlistedPages();
      if (!this.isConnected) return;
      if (discoveryWarn && !loadNetworkError) {
        this._setStatusMessage(`⚠️ ${discoveryWarn}`);
      }

      this.setLoading(false);
      this.renderTabs();
    } catch (err) {
      console.error("Failed to load sitemap editor data:", err);
      if (this.isConnected) {
        this._setSaveError(cmt("sitemap.loadFailed", { error: err?.message || err }));
        this.setLoading(false);
      }
    }
  }

  async _discoverUnlistedPages() {
    const sysFolder = resolveConfiguredSystemFolder(this._siteConfig);
    const knownLocs = new Set([
      ...this._activeEntries.map((e) => normalizeSitemapPath(e.loc)),
      ...this._draftEntries.map((e) => normalizeSitemapPath(e.loc)),
    ]);

    const candidates = [
      "/index.html",
    ];

    const unlisted = [];
    const checked = new Set();
    let networkWarning = null;

    for (const path of candidates) {
      const norm = normalizeSitemapPath(path);
      if (isSystemFolderPath(norm, sysFolder)) continue;
      if (knownLocs.has(norm) || checked.has(norm)) continue;
      checked.add(norm);

      // Verify file exists via quick bounded HEAD check
      try {
        const res = await fetchWithTimeout(norm, { method: "HEAD", timeoutMs: 4000 });
        if (res.ok) {
          unlisted.push({
            loc: norm,
            title: norm.replace(/^\//, "").replace(/\.html$/, "") || "Page",
            priority: 0.8,
            changefreq: "weekly",
            lastmod: new Date().toISOString(),
          });
        } else if (res.status >= 500 || res.status === 429) {
          networkWarning = `Could not verify ${norm} (HTTP ${res.status})`;
        }
      } catch (e) {
        networkWarning = `Could not check unlisted pages while offline/unreachable (${e?.message || "network error"}).`;
      }
    }

    this._unlistedPages = unlisted;
    return networkWarning;
  }

  setLoading(isLoading) {
    const loader = this.shadowRoot.querySelector("#loading-indicator");
    if (loader) loader.style.display = isLoading ? "block" : "none";
  }

  // ── Hierarchy & Folder Grouping Logic ─────────────────────────────────────────

  /**
   * Builds a structured tree representation of the active linear sitemap array.
   * Tree nodes are either:
   * - { type: 'file', entry: Object, index: number }
   * - { type: 'folder', folderPath: string, folderName: string, children: Array, entries: Array }
   */
  _buildFolderTree(entries) {
    // Root container
    const root = {
      type: "folder",
      folderPath: "/",
      folderName: cmt("sitemap.rootFolder"),
      children: [],
      allEntries: [],
    };

    // Helper to find or create folder node at target path
    const getFolderNode = (dirPath) => {
      if (dirPath === "/" || dirPath === "") return root;
      const parts = dirPath.split("/").filter(Boolean);
      let current = root;
      let curPath = "";
      for (const part of parts) {
        curPath += `/${part}`;
        let found = current.children.find(
          (c) => c.type === "folder" && c.folderPath === `${curPath}/`
        );
        if (!found) {
          found = {
            type: "folder",
            folderPath: `${curPath}/`,
            folderName: `${part}/`,
            children: [],
            allEntries: [],
          };
          current.children.push(found);
        }
        current = found;
      }
      return current;
    };

    // Distribute entries preserving their relative appearance
    entries.forEach((entry, idx) => {
      const loc = entry.loc.startsWith("/") ? entry.loc : `/${entry.loc}`;
      const lastSlash = loc.lastIndexOf("/");
      const dir = lastSlash > 0 ? loc.substring(0, lastSlash + 1) : "/";
      const folderNode = getFolderNode(dir);
      const fileNode = { type: "file", entry, globalIndex: idx };
      folderNode.children.push(fileNode);

      // Track into all ancestor folders for block moving
      let cur = folderNode;
      while (cur) {
        cur.allEntries.push(entry);
        if (cur === root) break;
        const parentDir = cur.folderPath.replace(/[^/]+\/$/, "");
        cur = parentDir ? getFolderNode(parentDir) : null;
      }
    });

    return root;
  }

  // ── Reordering Actions ────────────────────────────────────────────────────────

  /**
   * Moves an individual entry up or down in the active sequence.
   */
  moveItem(index, direction) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= this._activeEntries.length) return;

    const item = this._activeEntries[index];
    this._activeEntries.splice(index, 1);
    this._activeEntries.splice(targetIdx, 0, item);

    this.renderTabs();
  }

  /**
   * Moves an entire folder (all files with that path prefix) up or down relative to its siblings.
   * e.g., move all news/a/* after news/b/* or put news/* before contact.html.
   */
  moveFolder(folderPath, direction) {
    if (!folderPath || folderPath === "/") return;

    // 1. Identify all entries belonging to this folder
    const folderEntries = this._activeEntries.filter((e) =>
      normalizeSitemapPath(e.loc).startsWith(folderPath)
    );
    if (folderEntries.length === 0) return;

    const firstIdx = this._activeEntries.indexOf(folderEntries[0]);
    const lastIdx = this._activeEntries.indexOf(
      folderEntries[folderEntries.length - 1]
    );

    if (direction < 0) {
      // Moving UP: find the preceding sibling item or folder block
      if (firstIdx === 0) return; // Already at the top
      const prevEntry = this._activeEntries[firstIdx - 1];
      const prevPath = normalizeSitemapPath(prevEntry.loc);

      // Find if prevEntry belongs to a sibling folder on the same depth
      const parentDir = folderPath.replace(/[^/]+\/$/, "");
      const relToParent = prevPath.substring(parentDir.length);
      const siblingFolderMatch = relToParent.match(/^([^/]+\/)/);

      let insertBeforeIndex = firstIdx - 1;
      if (siblingFolderMatch) {
        const siblingFolder = `${parentDir}${siblingFolderMatch[1]}`;
        const siblingFirstIdx = this._activeEntries.findIndex((e) =>
          normalizeSitemapPath(e.loc).startsWith(siblingFolder)
        );
        if (siblingFirstIdx !== -1) {
          insertBeforeIndex = siblingFirstIdx;
        }
      }

      // Remove folder entries
      const count = lastIdx - firstIdx + 1;
      const extracted = this._activeEntries.splice(firstIdx, count);
      this._activeEntries.splice(insertBeforeIndex, 0, ...extracted);
    } else {
      // Moving DOWN: find the succeeding sibling item or folder block
      if (lastIdx >= this._activeEntries.length - 1) return; // Already at the bottom
      const nextEntry = this._activeEntries[lastIdx + 1];
      const nextPath = normalizeSitemapPath(nextEntry.loc);

      const parentDir = folderPath.replace(/[^/]+\/$/, "");
      const relToParent = nextPath.substring(parentDir.length);
      const siblingFolderMatch = relToParent.match(/^([^/]+\/)/);

      let insertAfterIndex = lastIdx + 1;
      if (siblingFolderMatch) {
        const siblingFolder = `${parentDir}${siblingFolderMatch[1]}`;
        // Find last index of sibling folder
        for (let i = this._activeEntries.length - 1; i >= 0; i--) {
          if (normalizeSitemapPath(this._activeEntries[i].loc).startsWith(siblingFolder)) {
            insertAfterIndex = i;
            break;
          }
        }
      }

      // Remove folder entries
      const count = lastIdx - firstIdx + 1;
      const extracted = this._activeEntries.splice(firstIdx, count);
      // Recalculate target insertion index
      const newTarget = insertAfterIndex - count + 1;
      this._activeEntries.splice(newTarget, 0, ...extracted);
    }

    this.renderTabs();
  }

  /**
   * Dismisses the inline removal confirmation bar.
   */
  cancelRemovePage() {
    if (this._pendingRemoveIndex === null) return;
    this._pendingRemoveIndex = null;
    this._renderPendingRemoveConfirm();
    this.renderTabs();
  }

  _renderPendingRemoveConfirm() {
    const bar = this.shadowRoot?.querySelector("#sitemap-remove-confirm");
    const msgEl = this.shadowRoot?.querySelector("#sitemap-remove-confirm-msg");
    if (!bar || !msgEl) return;

    const idx = this._pendingRemoveIndex;
    const entry = idx !== null ? this._activeEntries[idx] : null;
    if (!entry) {
      bar.hidden = true;
      msgEl.textContent = "";
      return;
    }

    msgEl.textContent = cmt("sitemap.confirmRemove", {
      title: entry.title || entry.loc,
    });
    bar.hidden = false;
  }

  /**
   * Shows an inline alertdialog notice before removing a page from the active sitemap,
   * or completes removal when confirmed === true, preserving it in commented drafts.
   */
  removePage(index, { confirmed = false } = {}) {
    const entry = this._activeEntries[index];
    if (!entry) return;

    if (!confirmed) {
      this._pendingRemoveIndex = index;
      this._renderPendingRemoveConfirm();
      this.renderTabs();
      this.shadowRoot?.querySelector("#btn-confirm-remove-cancel")?.focus();
      return;
    }

    this._pendingRemoveIndex = null;
    this._renderPendingRemoveConfirm();

    // Move to drafts
    this._activeEntries.splice(index, 1);
    this._draftEntries.push({ ...entry, isDraft: true });

    this.renderTabs();
  }

  /**
   * Restores a draft/commented entry back into active sitemap entries.
   */
  resuscitatePage(draftIndex) {
    const entry = this._draftEntries[draftIndex];
    if (!entry) return;

    this._draftEntries.splice(draftIndex, 1);
    this._activeEntries.push({ ...entry, isDraft: false });

    this.renderTabs();
  }

  /**
   * Adds an unlisted page discovered on the site into the active sitemap.
   */
  addUnlistedPage(unlistedIndex) {
    const entry = this._unlistedPages[unlistedIndex];
    if (!entry) return;

    this._unlistedPages.splice(unlistedIndex, 1);
    this._activeEntries.push({ ...entry, isDraft: false });

    this.renderTabs();
  }

  // ── Save & Reindex Sitemap ───────────────────────────────────────────────────

  _setSaveError(message = "") {
    const banner = this.shadowRoot.querySelector("#sitemap-error-banner");
    if (!banner) return;
    if (message) {
      banner.textContent = message;
      banner.style.display = "block";
    } else {
      banner.textContent = "";
      banner.style.display = "none";
    }
  }

  _setStatusMessage(message = "") {
    const banner = this.shadowRoot.querySelector("#sitemap-status-banner");
    if (!banner) return;
    if (message) {
      banner.textContent = message;
      banner.style.display = "block";
    } else {
      banner.textContent = "";
      banner.style.display = "none";
    }
  }

  async reindexFromXml() {
    this._setSaveError("");
    this._setStatusMessage("");
    const btn = this.shadowRoot.querySelector("#btn-reindex-xml");
    if (btn) {
      btn.disabled = true;
      btn.dataset.busy = "true";
    }
    this.setLoading(true);

    try {
      const result = await reindexSitemapFromXml({
        existingEntries: this._activeEntries,
        existingDrafts: this._draftEntries,
        config: this._siteConfig,
        fetchPageMeta: true,
        save: false,
      });

      if (!this.isConnected) return;

      this._activeEntries = result.entries;
      this._draftEntries = result.drafts;
      if (result.config) this._siteConfig = result.config;

      await this._discoverUnlistedPages();
      if (!this.isConnected) return;

      this.renderTabs({ resetScroll: true });
      const sitemapTarget = this._sitemapFile || resolveSitemapFilePath(this._siteConfig);
      this._setStatusMessage(
        cmt("sitemap.reindexed", {
          count: result.count,
          xmlPath: result.xmlPath,
          target: sitemapTarget,
        })
      );
    } catch (err) {
      console.error("Failed to reindex sitemap from XML:", err);
      this._setSaveError(cmt("sitemap.reindexFailed", { error: err.message }));
    } finally {
      if (this.isConnected) {
        this.setLoading(false);
        if (btn) {
          btn.disabled = false;
          delete btn.dataset.busy;
        }
      }
    }
  }

  async saveSitemap() {
    this._setSaveError("");
    this._setStatusMessage("");
    const saveBtn = this.shadowRoot.querySelector("#btn-save-sitemap");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = cmt("sitemap.saving");
    }

    const resetSaveBtnLabel = () => {
      if (!saveBtn) return;
      saveBtn.disabled = false;
      saveBtn.innerHTML =
        '💾 <span class="label-desktop" data-cms-i18n="sitemap.saveDesktop">Save Sitemap Order</span><span class="label-mobile" data-cms-i18n="sitemap.saveMobile">Save</span>';
      applyCmsTranslationsToRoot(saveBtn);
    };

    try {
      const config = this._siteConfig || {};
      const sysFolder = resolveConfiguredSystemFolder(config);

      // Strictly exclude draft pages (commented out in sitemap.html),
      // unlisted/unlinked pages, and system folder entries while preserving exact sequence.
      const draftLocSet = new Set(
        this._draftEntries.filter((d) => d?.loc).map((d) => normalizeSitemapPath(d.loc))
      );
      const unlistedLocSet = new Set(
        this._unlistedPages.filter((u) => u?.loc).map((u) => normalizeSitemapPath(u.loc))
      );
      const activeEntries = this._activeEntries.filter((e) => {
        if (!e?.loc || e.isDraft || e.isUnlisted || e.isUnlinked) return false;
        if (isSystemFolderPath(e.loc, sysFolder)) return false;
        const norm = normalizeSitemapPath(e.loc);
        return !draftLocSet.has(norm) && !unlistedLocSet.has(norm);
      });

      // 1. Build updated configured sitemap.html preserving exact user-defined sequence
      const nowIso = new Date().toISOString();
      config.lastUpdated = nowIso;
      const sitemapHtml = buildSitemapHtmlFromMap(
        activeEntries,
        config,
        this._draftEntries,
        nowIso
      );

      // 2. Save sitemap.html
      const sitemapFile = this._sitemapFile || resolveSitemapFilePath(config);
      const types = [
        {
          description: "HTML Sitemap",
          accept: { "text/html": [".html"] },
        },
      ];
      await saveFileSmart(sitemapFile, sitemapHtml, DEFAULT_SITEMAP_REL_PATH, types, {
        kind: "sitemap",
        isDependent: true,
      });

      // 3. Save standard sitemap.xml with active pages in the exact same sequence
      let xmlUpdated = false;
      try {
        await generateSitemapXml(activeEntries, config, this._draftEntries);
        xmlUpdated = true;
      } catch (e) {
        console.warn("Could not regenerate sitemap.xml:", e);
        this._setSaveError(
          cmt("sitemap.saveXmlFailed", { file: sitemapFile, error: e.message })
        );
        resetSaveBtnLabel();
        this.dispatchEvent(
          new CustomEvent("sitemap-updated", {
            bubbles: true,
            composed: true,
            detail: {
              activeCount: activeEntries.length,
              draftCount: this._draftEntries.length,
              xmlUpdated: false,
            },
          })
        );
        return;
      }

      this.dispatchEvent(
        new CustomEvent("sitemap-updated", {
          bubbles: true,
          composed: true,
          detail: {
            activeCount: activeEntries.length,
            draftCount: this._draftEntries.length,
            xmlUpdated,
          },
        })
      );
      emitWooshEvent(WOOSH_EVENTS.SITEMAP_GENERATED, {
        activeCount: activeEntries.length,
        draftCount: this._draftEntries.length,
        xmlUpdated,
      });

      if (saveBtn) {
        saveBtn.textContent = cmt("sitemap.saved");
        setTimeout(() => {
          resetSaveBtnLabel();
          if (this.mode === "modal") {
            this.close();
          }
        }, 800);
      }
    } catch (err) {
      console.error("Failed to save sitemap order:", err);
      this._setSaveError(cmt("sitemap.saveFailed", { error: err.message }));
      resetSaveBtnLabel();
    }
  }

  // ── Rendering ────────────────────────────────────────────────────────────────

  render() {
    const isModal = this.mode === "modal";

    this.shadowRoot.innerHTML = `
      <style>
        :host,
        [data-woosh-theme="light"] {
          --se-bg: #f4f8f5;
          --se-surface: #ffffff;
          --se-surface-alt: #eaf3ed;
          --se-text: #23382b;
          --se-heading: #122218;
          --se-muted: #3b5946;
          --se-border: #cde2d3;
          --se-accent: #1b7a43;
          --se-accent-hover: #156235;
          --se-accent-contrast: #ffffff;
          --se-accent-soft: rgba(27, 122, 67, 0.1);
          --se-accent-glow: rgba(27, 122, 67, 0.2);
          --se-danger: #b91c1c;
          --se-danger-bg: #fef2f2;
          --se-danger-border: #fca5a5;
          --se-success: #1b7a43;
          --se-success-bg: #eaf3ed;
          --se-success-border: #a7d5b8;
          --se-warning: #b45309;
          --se-warning-bg: #fef3c7;
          --se-warning-border: #f59e0b;
          --se-backdrop: rgba(11, 20, 16, 0.68);
          --se-font: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          --folder-indent: 14px;
          color-scheme: light;
        }

        :host([data-woosh-theme="dark"]),
        [data-woosh-theme="dark"] {
          --se-bg: #0b1410;
          --se-surface: #122019;
          --se-surface-alt: #16291f;
          --se-text: #c8ebd0;
          --se-heading: #e2f8e8;
          --se-muted: #8fb89b;
          --se-border: #1e3629;
          --se-accent: #5fe082;
          --se-accent-hover: #7ae898;
          --se-accent-contrast: #0b1410;
          --se-accent-soft: rgba(95, 224, 130, 0.14);
          --se-accent-glow: rgba(95, 224, 130, 0.22);
          --se-danger: #f87171;
          --se-danger-bg: rgba(185, 28, 28, 0.16);
          --se-danger-border: rgba(248, 113, 113, 0.45);
          --se-success: #5fe082;
          --se-success-bg: rgba(95, 224, 130, 0.12);
          --se-success-border: rgba(95, 224, 130, 0.38);
          --se-warning: #fbbf24;
          --se-warning-bg: rgba(180, 83, 9, 0.18);
          --se-warning-border: rgba(251, 191, 36, 0.45);
          --se-backdrop: rgba(5, 10, 8, 0.8);
          color-scheme: dark;
        }

        @media (prefers-color-scheme: dark) {
          :host(:not([data-woosh-theme="light"])) {
            --se-bg: #0b1410;
            --se-surface: #122019;
            --se-surface-alt: #16291f;
            --se-text: #c8ebd0;
            --se-heading: #e2f8e8;
            --se-muted: #8fb89b;
            --se-border: #1e3629;
            --se-accent: #5fe082;
            --se-accent-hover: #7ae898;
            --se-accent-contrast: #0b1410;
            --se-accent-soft: rgba(95, 224, 130, 0.14);
            --se-accent-glow: rgba(95, 224, 130, 0.22);
            --se-danger: #f87171;
            --se-danger-bg: rgba(185, 28, 28, 0.16);
            --se-danger-border: rgba(248, 113, 113, 0.45);
            --se-success: #5fe082;
            --se-success-bg: rgba(95, 224, 130, 0.12);
            --se-success-border: rgba(95, 224, 130, 0.38);
            --se-warning: #fbbf24;
            --se-warning-bg: rgba(180, 83, 9, 0.18);
            --se-warning-border: rgba(251, 191, 36, 0.45);
            --se-backdrop: rgba(5, 10, 8, 0.8);
            color-scheme: dark;
          }
        }

        :host {
          all: initial;
          display: block;
          font-family: var(--se-font);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--se-text);
          box-sizing: border-box;
          -webkit-font-smoothing: antialiased;
        }

        *, *::before, *::after {
          box-sizing: border-box;
        }

        .sitemap-modal-backdrop,
        .editor-container {
          all: initial;
          box-sizing: border-box;
          font-family: var(--se-font);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--se-text);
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

        .label-mobile {
          display: none;
        }
        .label-desktop {
          display: inline;
        }

        button:focus-visible {
          outline: 2px solid var(--se-accent);
          outline-offset: 2px;
        }

        /* Modal Overlay Wrapper */
        .sitemap-modal-backdrop {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: var(--se-backdrop);
          backdrop-filter: blur(4px);
          z-index: 10010;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 14px;
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          overscroll-behavior: contain;
          transition: opacity 0.18s ease-in-out, visibility 0.18s ease-in-out;
        }
        .sitemap-modal-backdrop.visible {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
        }

        /* Container Card */
        .editor-container {
          background: var(--se-surface);
          border: 1px solid var(--se-border);
          border-radius: 10px;
          box-shadow: 0 20px 30px -8px rgba(0, 0, 0, 0.22);
          width: 100%;
          max-width: 880px;
          max-height: 86vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        :host([mode="inline"]) .editor-container {
          max-width: 100%;
          box-shadow: none;
          max-height: none;
        }

        /* Header */
        .header {
          padding: 9px 14px;
          border-bottom: 1px solid var(--se-border);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          background: var(--se-bg);
          flex-shrink: 0;
        }
        .header-title {
          margin: 0;
          font-size: 1rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
          color: var(--se-heading);
          min-width: 0;
        }
        .header-title-text {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .header-actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .info-toggle-btn,
        .close-btn {
          background: transparent;
          border: 1px solid transparent;
          font-size: 0.95rem;
          cursor: pointer;
          color: var(--se-muted);
          padding: 2px 7px;
          border-radius: 6px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 26px;
          min-height: 26px;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .info-toggle-btn {
          display: none;
          font-size: 0.9rem;
        }
        .info-toggle-btn.active {
          background: var(--se-accent-soft);
          color: var(--se-accent);
        }
        .info-toggle-btn:hover,
        .close-btn:hover {
          background: var(--se-surface-alt);
          color: var(--se-heading);
        }

        /* Info Alert Banner */
        .info-banner {
          background: var(--se-accent-soft);
          border-bottom: 1px solid var(--se-border);
          color: var(--se-text);
          padding: 6px 14px;
          font-size: 0.78rem;
          line-height: 1.35;
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        .info-banner.warning-banner {
          background: var(--se-warning-bg);
          border: 1px solid var(--se-warning-border);
          border-radius: 7px;
          color: var(--se-warning);
        }

        .banner-error {
          display: none;
          flex-shrink: 0;
          background: var(--se-danger-bg);
          border-bottom: 1px solid var(--se-danger-border);
          color: var(--se-danger);
          padding: 6px 14px;
          font-size: 0.78rem;
          font-weight: 600;
        }
        .banner-status {
          display: none;
          flex-shrink: 0;
          background: var(--se-success-bg);
          border-bottom: 1px solid var(--se-success-border);
          color: var(--se-success);
          padding: 6px 14px;
          font-size: 0.78rem;
          font-weight: 600;
        }
        .inline-confirm-banner {
          display: flex;
          flex-shrink: 0;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          background: var(--se-warning-bg);
          border-bottom: 1px solid var(--se-warning-border);
          color: var(--se-warning);
          padding: 8px 14px;
          font-size: 0.78rem;
          line-height: 1.4;
        }
        .inline-confirm-banner[hidden] {
          display: none;
        }
        .inline-confirm-msg {
          flex: 1 1 260px;
          white-space: pre-line;
        }
        .inline-confirm-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
        }
        .item-row--pending,
        .sequence-row--pending {
          background: var(--se-warning-bg) !important;
        }
        .loading-indicator {
          display: none;
          flex-shrink: 0;
          padding: 10px;
          text-align: center;
          color: var(--se-muted);
          font-size: 0.8rem;
        }

        /* Tabs Navigation */
        .tabs-bar {
          display: flex;
          flex-wrap: wrap;
          border-bottom: 1px solid var(--se-border);
          background: var(--se-surface);
          padding: 0 12px;
          gap: 6px;
          flex-shrink: 0;
        }
        .tab-btn {
          background: transparent;
          border: none;
          border-bottom: 2px solid transparent;
          padding: 6px 11px;
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
          color: var(--se-muted);
          display: flex;
          align-items: center;
          gap: 5px;
          font-family: inherit;
          white-space: nowrap;
          transition: color 0.15s ease, border-color 0.15s ease;
        }
        .tab-btn:hover {
          color: var(--se-heading);
        }
        .tab-btn.active {
          color: var(--se-accent);
          border-bottom-color: var(--se-accent);
        }
        .badge {
          background: var(--se-surface-alt);
          color: var(--se-muted);
          border: 1px solid var(--se-border);
          font-size: 0.68rem;
          padding: 1px 5px;
          border-radius: 9px;
          font-weight: 700;
        }

        /* Scrollable Content Body */
        .content-body {
          padding: 10px 14px;
          overflow-y: auto;
          overflow-x: hidden;
          flex: 1 1 auto;
          min-height: 0;
          overscroll-behavior: contain;
          -webkit-overflow-scrolling: touch;
          display: flex;
          flex-direction: column;
          gap: 10px;
          background: var(--se-bg);
        }
        .content-body > * {
          flex-shrink: 0;
        }
        .empty-state {
          text-align: center;
          padding: 20px;
          color: var(--se-muted);
        }

        /* Folder Group Cards */
        .folder-card {
          background: var(--se-surface);
          border: 1px solid var(--se-border);
          border-radius: 7px;
          overflow: hidden;
          box-shadow: 0 1px 3px rgba(0,0,0,0.06);
          margin-left: calc(var(--depth, 0) * var(--folder-indent, 14px));
        }
        .folder-header {
          background: var(--se-surface-alt);
          padding: 5px 10px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          border-bottom: 1px solid var(--se-border);
        }
        .folder-title {
          font-size: 0.8rem;
          font-weight: 700;
          color: var(--se-heading);
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          overflow: hidden;
        }
        .folder-name {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .folder-actions {
          display: flex;
          gap: 4px;
          flex-shrink: 0;
        }

        /* List Items */
        .item-list {
          list-style: none;
          padding: 0;
          margin: 0;
        }
        .item-list--card {
          background: var(--se-surface);
          border-radius: 7px;
          border: 1px solid var(--se-border);
          overflow: hidden;
        }
        .item-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 5px 10px;
          border-bottom: 1px solid var(--se-border);
          gap: 8px;
          transition: background 0.15s ease;
        }
        .item-row:last-child {
          border-bottom: none;
        }
        .item-row:hover {
          background: var(--se-surface-alt);
        }
        .item-meta {
          display: flex;
          flex-direction: column;
          overflow: hidden;
          min-width: 0;
          flex: 1;
        }
        .item-title {
          font-size: 0.82rem;
          font-weight: 600;
          color: var(--se-heading);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .item-title--draft {
          color: var(--se-muted);
          text-decoration: line-through;
        }
        .item-url {
          font-size: 0.72rem;
          color: var(--se-muted);
          font-family: inherit;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .item-actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }

        /* Buttons */
        .btn-action {
          background: var(--se-surface);
          border: 1px solid var(--se-border);
          color: var(--se-text);
          border-radius: 5px;
          min-height: 24px;
          padding: 2px 7px;
          font-size: 0.74rem;
          line-height: 1.2;
          font-weight: 600;
          cursor: pointer;
          font-family: inherit;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 4px;
          white-space: nowrap;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }
        .btn-action:hover:not(:disabled) {
          background: var(--se-surface-alt);
          border-color: var(--se-accent);
          color: var(--se-heading);
        }
        .btn-action:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }
        .btn-danger {
          color: var(--se-danger);
          border-color: var(--se-danger-border);
        }
        .btn-danger:hover:not(:disabled) {
          background: var(--se-danger-bg);
          color: var(--se-danger);
          border-color: var(--se-danger);
        }
        .btn-resuscitate,
        .btn-add-unlisted {
          color: var(--se-success);
          border-color: var(--se-success-border);
          background: var(--se-success-bg);
        }
        .btn-resuscitate:hover,
        .btn-add-unlisted:hover {
          background: var(--se-accent-soft);
          border-color: var(--se-accent);
          color: var(--se-accent);
        }

        /* Sequential Flow Item */
        .sequence-note {
          font-size: 0.78rem;
          color: var(--se-muted);
          margin-bottom: 2px;
        }
        .sequence-row {
          background: var(--se-surface);
          border: 1px solid var(--se-border);
          border-radius: 6px;
          padding: 7px 11px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-shrink: 0;
        }
        .seq-index-badge {
          background: var(--se-accent);
          color: var(--se-accent-contrast);
          font-size: 0.72rem;
          font-weight: 700;
          padding: 2px 7px;
          border-radius: 4px;
          flex-shrink: 0;
        }
        .seq-info {
          flex: 1;
          min-width: 0;
        }
        .seq-title {
          font-weight: 700;
          font-size: 0.84rem;
          color: var(--se-heading);
        }
        .seq-url {
          font-family: inherit;
          font-size: 0.72rem;
          color: var(--se-muted);
        }
        .seq-rel-preview {
          font-size: 0.68rem;
          color: var(--se-muted);
          margin-top: 2px;
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
        }

        /* Footer */
        .footer {
          padding: 8px 14px;
          border-top: 1px solid var(--se-border);
          background: var(--se-bg);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-shrink: 0;
        }
        .footer-source {
          font-size: 0.72rem;
          color: var(--se-muted);
          white-space: nowrap;
        }
        .footer-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
          justify-content: flex-end;
        }
        .btn-save {
          background: var(--se-accent);
          color: var(--se-accent-contrast);
          border: 1px solid var(--se-accent);
          border-radius: 6px;
          min-height: 28px;
          padding: 4px 11px;
          font-size: 0.8rem;
          line-height: 1.2;
          font-weight: 600;
          cursor: pointer;
          font-family: inherit;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          white-space: nowrap;
          transition: background 0.15s ease;
        }
        .btn-save:hover:not(:disabled) {
          background: var(--se-accent-hover);
        }
        .btn-secondary {
          background: var(--se-surface);
          border: 1px solid var(--se-border);
          color: var(--se-text);
          border-radius: 6px;
          min-height: 28px;
          padding: 4px 10px;
          font-size: 0.78rem;
          line-height: 1.2;
          font-weight: 600;
          cursor: pointer;
          font-family: inherit;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          white-space: nowrap;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .btn-secondary:hover:not(:disabled) {
          background: var(--se-surface-alt);
          border-color: var(--se-accent);
        }
        .btn-save:disabled,
        .btn-secondary:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }

        /* Mobile & Compact Viewport Optimization */
        @media (max-width: 640px), (max-height: 540px) {
          :host {
            --folder-indent: 8px;
          }
          .label-desktop {
            display: none;
          }
          .label-mobile {
            display: inline;
          }
          .sitemap-modal-backdrop {
            padding: 0;
          }
          .editor-container {
            max-width: 100%;
            height: 100vh;
            height: 100dvh;
            max-height: 100vh;
            max-height: 100dvh;
            border-radius: 0;
            border: none;
          }
          .header {
            padding: 6px 10px;
          }
          .header-title {
            font-size: 0.9rem;
            gap: 6px;
          }
          .info-toggle-btn,
          .close-btn {
            min-width: 34px;
            min-height: 34px;
          }
          .info-toggle-btn {
            display: inline-flex;
          }
          .info-banner {
            display: none;
            padding: 6px 10px;
            font-size: 0.74rem;
          }
          .info-banner.mobile-open {
            display: flex;
          }
          .tabs-bar {
            flex-wrap: nowrap;
            overflow-x: auto;
            padding: 0 8px;
            gap: 2px;
            scrollbar-width: none;
            -webkit-overflow-scrolling: touch;
          }
          .tabs-bar::-webkit-scrollbar {
            display: none;
          }
          .tab-btn {
            padding: 6px 8px;
            min-height: 34px;
            font-size: 0.76rem;
            gap: 4px;
            flex-shrink: 0;
          }
          .content-body {
            padding: 8px;
            gap: 8px;
          }
          .folder-header {
            padding: 6px 8px;
          }
          .folder-title {
            font-size: 0.78rem;
          }
          .item-row {
            flex-direction: column;
            align-items: stretch;
            padding: 7px 8px;
            gap: 6px;
          }
          .item-actions {
            width: 100%;
            justify-content: flex-end;
            gap: 5px;
          }
          .priority-badge {
            display: none;
          }
          .btn-action {
            min-height: 32px;
            min-width: 34px;
            padding: 4px 8px;
            font-size: 0.76rem;
          }
          .sequence-row {
            flex-wrap: wrap;
            padding: 7px 8px;
            gap: 6px;
          }
          .sequence-row .item-actions {
            width: 100%;
            justify-content: flex-end;
          }
          .footer {
            padding: 6px 10px;
          }
          .footer-source {
            display: none;
          }
          .footer-actions {
            width: 100%;
            gap: 6px;
            flex-wrap: nowrap;
          }
          .footer-actions .btn-secondary,
          .footer-actions .btn-save {
            padding: 5px 9px;
            font-size: 0.78rem;
            min-height: 34px;
            white-space: nowrap;
          }
          .footer-actions .btn-save {
            flex: 1;
          }
        }
      </style>

      ${
        isModal
          ? `<div class="sitemap-modal-backdrop${this._isOpen ? " visible" : ""}" ${this._isOpen ? "" : "hidden"}>`
          : ""
      }
        <div class="editor-container">
          <div class="header">
            <h2 class="header-title">
              <span>🗺️</span>
              <span class="header-title-text">
                <span class="label-desktop" data-cms-i18n="sitemap.titleDesktop">Sitemap Re-arranger &amp; Page Order Editor</span>
                <span class="label-mobile" data-cms-i18n="sitemap.titleMobile">Sitemap Re-arranger</span>
              </span>
            </h2>
            <div class="header-actions">
              <button type="button" class="info-toggle-btn${this._infoExpandedMobile ? " active" : ""}" id="btn-toggle-info" data-cms-i18n-aria-label="sitemap.infoBtnAria" data-cms-i18n-title="sitemap.infoBtnTitle" aria-label="Toggle info" title="Show help info">ℹ️</button>
              ${
                isModal
                  ? `<button type="button" class="close-btn" id="btn-close" data-cms-i18n-aria-label="common.close" aria-label="Close">✕</button>`
                  : ""
              }
            </div>
          </div>

          <div class="info-banner${this._infoExpandedMobile ? " mobile-open" : ""}" id="sitemap-info-banner">
            <span>ℹ️</span>
            <div data-cms-i18n-html="sitemap.infoBannerHtml">
              <strong>Page Order Source of Truth:</strong> Page progression and Previous/Next sequence are inferred directly from their position in the sitemap. Removing a page marks it as a commented draft.
            </div>
          </div>

          <div class="tabs-bar">
            <button type="button" class="tab-btn active" data-tab="folders" id="tab-folders">
              📁 <span class="label-desktop" data-cms-i18n="sitemap.tab.foldersDesktop">Folders &amp; Hierarchy</span><span class="label-mobile" data-cms-i18n="sitemap.tab.foldersMobile">Folders</span>
              <span class="badge" id="badge-folders">0</span>
            </button>
            <button type="button" class="tab-btn" data-tab="sequence" id="tab-sequence">
              🔢 <span class="label-desktop" data-cms-i18n="sitemap.tab.sequenceDesktop">Linear Sequence (Prev/Next)</span><span class="label-mobile" data-cms-i18n="sitemap.tab.sequenceMobile">Sequence</span>
            </button>
            <button type="button" class="tab-btn" data-tab="drafts" id="tab-drafts">
              📝 <span class="label-desktop" data-cms-i18n="sitemap.tab.draftsDesktop">Drafts (Commented)</span><span class="label-mobile" data-cms-i18n="sitemap.tab.draftsMobile">Drafts</span>
              <span class="badge" id="badge-drafts">0</span>
            </button>
            <button type="button" class="tab-btn" data-tab="unlisted" id="tab-unlisted">
              🔍 <span class="label-desktop" data-cms-i18n="sitemap.tab.unlistedDesktop">Unlisted Pages</span><span class="label-mobile" data-cms-i18n="sitemap.tab.unlistedMobile">Unlisted</span>
              <span class="badge" id="badge-unlisted">0</span>
            </button>
          </div>

          <div id="sitemap-error-banner" class="banner-error" role="alert"></div>
          <div id="sitemap-status-banner" class="banner-status" role="status"></div>
          <div id="sitemap-remove-confirm" class="inline-confirm-banner" role="alertdialog" aria-labelledby="sitemap-remove-confirm-msg" hidden>
            <div id="sitemap-remove-confirm-msg" class="inline-confirm-msg"></div>
            <div class="inline-confirm-actions">
              <button type="button" class="btn-action" id="btn-confirm-remove-cancel" data-cms-i18n="common.cancel">Cancel</button>
              <button type="button" class="btn-action btn-danger" id="btn-confirm-remove-accept" data-cms-i18n="sitemap.removeBtn">🗑️ Remove</button>
            </div>
          </div>

          <div id="loading-indicator" class="loading-indicator" data-cms-i18n="sitemap.loading">
            ⏳ Loading site map structure...
          </div>

          <div class="content-body" id="tab-content">
            <!-- Dynamically populated by renderTabs() -->
          </div>

          <div class="footer">
            <span class="footer-source">
              <span data-cms-i18n="sitemap.sourcePrefix">Source:</span> <code id="sitemap-source-code">/${escapeHtml(this._sitemapFile || DEFAULT_SITEMAP_REL_PATH)}</code>
            </span>
            <div class="footer-actions">
              <button type="button" class="btn-secondary" id="btn-reindex-xml" data-cms-i18n-title="sitemap.reindexTitle" title="Rebuild sitemap.html order and metadata from sitemap.xml">
                🔄 <span class="label-desktop" data-cms-i18n="sitemap.reindexDesktop">Reindex from XML</span><span class="label-mobile" data-cms-i18n="sitemap.reindexMobile">Reindex</span>
              </button>
              ${
                isModal
                  ? `<button type="button" class="btn-secondary" id="btn-cancel" data-cms-i18n="common.cancel">Cancel</button>`
                  : ""
              }
              <button type="button" class="btn-save" id="btn-save-sitemap">
                💾 <span class="label-desktop" data-cms-i18n="sitemap.saveDesktop">Save Sitemap Order</span><span class="label-mobile" data-cms-i18n="sitemap.saveMobile">Save</span>
              </button>
            </div>
          </div>
        </div>
      ${isModal ? `</div>` : ""}
    `;

    applyCmsTranslationsToRoot(this.shadowRoot);
    syncCmsThemeNow(this);
    this._bindEvents();
  }

  _bindEvents() {
    const root = this.shadowRoot;

    // Close buttons
    root.querySelector("#btn-close")?.addEventListener("click", () => this.close());
    root.querySelector("#btn-cancel")?.addEventListener("click", () => this.close());

    // Mobile info banner toggle
    root.querySelector("#btn-toggle-info")?.addEventListener("click", (e) => {
      this._infoExpandedMobile = !this._infoExpandedMobile;
      e.currentTarget.classList.toggle("active", this._infoExpandedMobile);
      root.querySelector("#sitemap-info-banner")?.classList.toggle("mobile-open", this._infoExpandedMobile);
    });

    // Reindex from sitemap.xml button
    root.querySelector("#btn-reindex-xml")?.addEventListener("click", () =>
      this.reindexFromXml()
    );

    // Save button
    root.querySelector("#btn-save-sitemap")?.addEventListener("click", () =>
      this.saveSitemap()
    );

    // Inline remove confirmation buttons
    root.querySelector("#btn-confirm-remove-cancel")?.addEventListener("click", () =>
      this.cancelRemovePage()
    );
    root.querySelector("#btn-confirm-remove-accept")?.addEventListener("click", () => {
      if (this._pendingRemoveIndex !== null) {
        this.removePage(this._pendingRemoveIndex, { confirmed: true });
      }
    });

    // Tab buttons
    root.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        root.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        this._currentTab = btn.dataset.tab;
        this._pendingRemoveIndex = null;
        this._renderPendingRemoveConfirm();
        this.renderTabs({ resetScroll: true });
      });
    });
  }

  renderTabs({ resetScroll = false } = {}) {
    const container = this.shadowRoot.querySelector("#tab-content");
    if (!container) return;

    const prevScrollTop = resetScroll ? 0 : container.scrollTop;

    // Update Badges
    const badgeFolders = this.shadowRoot.querySelector("#badge-folders");
    const badgeDrafts = this.shadowRoot.querySelector("#badge-drafts");
    const badgeUnlisted = this.shadowRoot.querySelector("#badge-unlisted");

    if (badgeFolders) badgeFolders.textContent = this._activeEntries.length;
    if (badgeDrafts) badgeDrafts.textContent = this._draftEntries.length;
    if (badgeUnlisted) badgeUnlisted.textContent = this._unlistedPages.length;

    container.innerHTML = "";

    if (this._currentTab === "folders") {
      this._renderFolderHierarchyView(container);
    } else if (this._currentTab === "sequence") {
      this._renderSequenceView(container);
    } else if (this._currentTab === "drafts") {
      this._renderDraftsView(container);
    } else if (this._currentTab === "unlisted") {
      this._renderUnlistedView(container);
    }

    container.scrollTop = prevScrollTop;
  }

  // ── Tab 1: Folder Hierarchy Re-arranger ──────────────────────────────────────

  _renderFolderHierarchyView(container) {
    if (this._activeEntries.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin: 0 0 12px 0;">${cmt("sitemap.emptyFoldersHtml")}</p>
          <button type="button" class="btn-secondary" id="btn-empty-reindex-xml">${escapeHtml(cmt("sitemap.emptyReindexBtn"))}</button>
        </div>
      `;
      container
        .querySelector("#btn-empty-reindex-xml")
        ?.addEventListener("click", () => this.reindexFromXml());
      return;
    }

    const tree = this._buildFolderTree(this._activeEntries);

    // Helper to render a folder node
    const renderFolder = (folderNode, depth = 0) => {
      const folderEl = document.createElement("div");
      folderEl.className = "folder-card";
      folderEl.style.setProperty("--depth", String(depth));

      const isRoot = folderNode.folderPath === "/";

      // Folder Header
      const header = document.createElement("div");
      header.className = "folder-header";
      header.innerHTML = `
        <div class="folder-title">
          <span>📁</span>
          <span class="folder-name">${escapeHtml(folderNode.folderName)}</span>
          <span class="badge">${escapeHtml(cmt("sitemap.pageCount", { count: folderNode.allEntries.length }))}</span>
        </div>
        <div class="folder-actions">
          ${
            !isRoot
              ? `
            <button type="button" class="btn-action btn-move-folder-up" title="${escapeHtml(cmt("sitemap.moveFolderUpTitle"))}" aria-label="${escapeHtml(cmt("sitemap.moveFolderUpDesktop"))}">▲ <span class="label-desktop">${escapeHtml(cmt("sitemap.moveFolderUpDesktop"))}</span><span class="label-mobile">${escapeHtml(cmt("sitemap.moveFolderMobile"))}</span></button>
            <button type="button" class="btn-action btn-move-folder-down" title="${escapeHtml(cmt("sitemap.moveFolderDownTitle"))}" aria-label="${escapeHtml(cmt("sitemap.moveFolderDownDesktop"))}">▼ <span class="label-desktop">${escapeHtml(cmt("sitemap.moveFolderDownDesktop"))}</span><span class="label-mobile">${escapeHtml(cmt("sitemap.moveFolderMobile"))}</span></button>
          `
              : ""
          }
        </div>
      `;

      if (!isRoot) {
        header
          .querySelector(".btn-move-folder-up")
          ?.addEventListener("click", () => this.moveFolder(folderNode.folderPath, -1));
        header
          .querySelector(".btn-move-folder-down")
          ?.addEventListener("click", () => this.moveFolder(folderNode.folderPath, 1));
      }

      folderEl.appendChild(header);

      // Folder Children List
      const ul = document.createElement("ul");
      ul.className = "item-list";

      folderNode.children.forEach((child) => {
        if (child.type === "file") {
          const entry = child.entry;
          const idx = child.globalIndex;

          const li = document.createElement("li");
          li.className = `item-row${this._pendingRemoveIndex === idx ? " item-row--pending" : ""}`;
          li.innerHTML = `
            <div class="item-meta">
              <span class="item-title">${escapeHtml(entry.title || entry.loc)}</span>
              <span class="item-url">${escapeHtml(entry.loc)}</span>
            </div>
            <div class="item-actions">
              <span class="badge priority-badge" style="font-size:0.65rem;">${escapeHtml(
                cmt("sitemap.priorityBadge", {
                  val: entry.priority !== undefined ? entry.priority : "0.8",
                })
              )}</span>
              <button type="button" class="btn-action btn-up" ${
                idx === 0 ? "disabled" : ""
              } title="${escapeHtml(cmt("sitemap.moveUpTitle"))}">▲</button>
              <button type="button" class="btn-action btn-down" ${
                idx === this._activeEntries.length - 1 ? "disabled" : ""
              } title="${escapeHtml(cmt("sitemap.moveDownTitle"))}">▼</button>
              <button type="button" class="btn-action btn-danger btn-remove" title="${escapeHtml(cmt("sitemap.removeTitle"))}">${escapeHtml(cmt("sitemap.removeBtn"))}</button>
            </div>
          `;

          li.querySelector(".btn-up")?.addEventListener("click", () =>
            this.moveItem(idx, -1)
          );
          li.querySelector(".btn-down")?.addEventListener("click", () =>
            this.moveItem(idx, 1)
          );
          li.querySelector(".btn-remove")?.addEventListener("click", () =>
            this.removePage(idx)
          );

          ul.appendChild(li);
        } else if (child.type === "folder") {
          // Subfolder
          const subfolderEl = renderFolder(child, depth + 1);
          ul.appendChild(subfolderEl);
        }
      });

      folderEl.appendChild(ul);
      return folderEl;
    };

    container.appendChild(renderFolder(tree, 0));
  }

  // ── Tab 2: Linear Sequence View (Shows Prev/Next inference) ───────────────────

  _renderSequenceView(container) {
    if (this._activeEntries.length === 0) {
      container.innerHTML = `<div class="empty-state">${escapeHtml(cmt("sitemap.emptySeq"))}</div>`;
      return;
    }

    const note = document.createElement("div");
    note.className = "sequence-note";
    note.textContent = cmt("sitemap.seqNote");
    container.appendChild(note);

    const listContainer = document.createElement("div");
    listContainer.style.display = "flex";
    listContainer.style.flexDirection = "column";
    listContainer.style.gap = "8px";

    this._activeEntries.forEach((entry, idx) => {
      const prevEntry = idx > 0 ? this._activeEntries[idx - 1] : null;
      const nextEntry =
        idx < this._activeEntries.length - 1
          ? this._activeEntries[idx + 1]
          : null;

      const row = document.createElement("div");
      row.className = `sequence-row${this._pendingRemoveIndex === idx ? " sequence-row--pending" : ""}`;
      row.innerHTML = `
        <div class="seq-index-badge">#${idx + 1}</div>
        <div class="seq-info">
          <div class="seq-title">
            ${escapeHtml(entry.title || entry.loc)}
          </div>
          <div class="seq-url">
            ${escapeHtml(entry.loc)}
          </div>
          <div class="seq-rel-preview">
            <span>↰ <strong>${escapeHtml(cmt("sitemap.prevLabel"))}</strong> ${
              prevEntry ? escapeHtml(prevEntry.title || prevEntry.loc) : `<em>${escapeHtml(cmt("sitemap.noneFirst"))}</em>`
            }</span>
            <span>↳ <strong>${escapeHtml(cmt("sitemap.nextLabel"))}</strong> ${
              nextEntry ? escapeHtml(nextEntry.title || nextEntry.loc) : `<em>${escapeHtml(cmt("sitemap.noneLast"))}</em>`
            }</span>
          </div>
        </div>
        <div class="item-actions">
          <button type="button" class="btn-action btn-up" ${
            idx === 0 ? "disabled" : ""
          } title="${escapeHtml(cmt("sitemap.moveSeqUpTitle"))}">▲</button>
          <button type="button" class="btn-action btn-down" ${
            idx === this._activeEntries.length - 1 ? "disabled" : ""
          } title="${escapeHtml(cmt("sitemap.moveSeqDownTitle"))}">▼</button>
          <button type="button" class="btn-action btn-danger btn-remove" title="${escapeHtml(cmt("sitemap.removeTitle"))}">${escapeHtml(cmt("sitemap.removeBtn"))}</button>
        </div>
      `;

      row.querySelector(".btn-up")?.addEventListener("click", () =>
        this.moveItem(idx, -1)
      );
      row.querySelector(".btn-down")?.addEventListener("click", () =>
        this.moveItem(idx, 1)
      );
      row.querySelector(".btn-remove")?.addEventListener("click", () =>
        this.removePage(idx)
      );

      listContainer.appendChild(row);
    });

    container.appendChild(listContainer);
  }

  // ── Tab 3: Drafts / Resuscitate View ──────────────────────────────────────────

  _renderDraftsView(container) {
    if (this._draftEntries.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="font-size: 1.1rem; margin: 0 0 8px 0;">${escapeHtml(cmt("sitemap.draftsEmptyTitle"))}</p>
          <p style="font-size: 0.8rem; margin: 0;">${escapeHtml(cmt("sitemap.draftsEmptyDesc"))}</p>
        </div>
      `;
      return;
    }

    const banner = document.createElement("div");
    banner.className = "info-banner warning-banner";
    banner.innerHTML = `
      <span>⚠️</span>
      <div>${cmt("sitemap.draftsBannerHtml")}</div>
    `;
    container.appendChild(banner);

    const ul = document.createElement("ul");
    ul.className = "item-list item-list--card";

    this._draftEntries.forEach((draft, idx) => {
      const li = document.createElement("li");
      li.className = "item-row";
      li.innerHTML = `
        <div class="item-meta">
          <span class="item-title item-title--draft">
            ${escapeHtml(draft.title || draft.loc)}
          </span>
          <span class="item-url">${escapeHtml(draft.loc)}</span>
        </div>
        <div class="item-actions">
          <button type="button" class="btn-action btn-resuscitate" title="${escapeHtml(cmt("sitemap.resuscitateTitle"))}">
            ${escapeHtml(cmt("sitemap.resuscitateBtn"))}
          </button>
        </div>
      `;

      li.querySelector(".btn-resuscitate")?.addEventListener("click", () =>
        this.resuscitatePage(idx)
      );

      ul.appendChild(li);
    });

    container.appendChild(ul);
  }

  // ── Tab 4: Unlisted Discovered Pages ──────────────────────────────────────────

  _renderUnlistedView(container) {
    if (this._unlistedPages.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="font-size: 1.1rem; margin: 0 0 8px 0;">${escapeHtml(cmt("sitemap.unlistedEmptyTitle"))}</p>
          <p style="font-size: 0.8rem; margin: 0;">${escapeHtml(cmt("sitemap.unlistedEmptyDesc"))}</p>
        </div>
      `;
      return;
    }

    const banner = document.createElement("div");
    banner.className = "info-banner";
    banner.innerHTML = `
      <span>💡</span>
      <div>${cmt("sitemap.unlistedBannerHtml")}</div>
    `;
    container.appendChild(banner);

    const ul = document.createElement("ul");
    ul.className = "item-list item-list--card";

    this._unlistedPages.forEach((item, idx) => {
      const li = document.createElement("li");
      li.className = "item-row";
      li.innerHTML = `
        <div class="item-meta">
          <span class="item-title">${escapeHtml(item.title || item.loc)}</span>
          <span class="item-url">${escapeHtml(item.loc)}</span>
        </div>
        <div class="item-actions">
          <button type="button" class="btn-action btn-add-unlisted" title="${escapeHtml(cmt("sitemap.addUnlistedTitle"))}">
            ${escapeHtml(cmt("sitemap.addUnlistedBtn"))}
          </button>
        </div>
      `;

      li.querySelector("button")?.addEventListener("click", () =>
        this.addUnlistedPage(idx)
      );

      ul.appendChild(li);
    });

    container.appendChild(ul);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("sitemap-editor")) {
  customElements.define("sitemap-editor", SitemapEditor);
}

if (typeof document !== "undefined") {
  onWooshEvent(WOOSH_EVENTS.OPEN_SITEMAP_EDITOR, () => {
    let editor = document.querySelector("sitemap-editor");
    if (!editor) {
      editor = document.createElement("sitemap-editor");
      editor.setAttribute("mode", "modal");
      editor.setAttribute("data-woosh-artifact", "true");
      document.body.appendChild(editor);
    }
    if (typeof editor.open === "function") editor.open();
    else if (typeof editor.show === "function") editor.show();
  });
}

registerWooshPlugin({
  id: "cms-sitemap-editor",
  category: "cms",
  tagName: "sitemap-editor",
  description: "Visual sitemap ordering, draft management, and XML generator.",
});
