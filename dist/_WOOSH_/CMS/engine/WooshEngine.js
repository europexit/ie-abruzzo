/**
 * @file WooshEngine.js
 * @module woosh/cms/engine/WooshEngine
 * @description Core CMS Engine Web Component (`<woosh-ui>`) providing the draggable
 * floating toolbar, flash notification bar, edit/dirty/orig state management, and
 * core Persist & Draft Promotion lifecycle orchestration.
 *
 * Strictly decoupled from CMS feature modals and persistence targets: communicates
 * exclusively with CMS, Hybrid, and Site Web Component plugins via standard DOM
 * `CustomEvent`s declared in {@link WOOSH_EVENTS}.
 *
 * @customElement woosh-ui
 * @fires woosh:cms-ready
 * @fires woosh:edit-mode-change
 * @fires woosh:dirty-change
 * @fires woosh:before-save
 * @fires woosh:serialized
 * @fires woosh:after-save
 * @fires woosh:persist-commit
 * @fires woosh:before-publish
 * @fires woosh:after-publish
 * @fires woosh:sitemap-generated
 * @fires woosh:online-conflict
 * @fires woosh:open-meta-editor
 * @fires woosh:open-sitemap-editor
 * @fires woosh:open-base-editor
 * @fires woosh:open-form-editor
 * @fires woosh:open-page-creator
 * @fires woosh:open-publish
 * @fires woosh:trigger-import
 * @fires woosh:trigger-download
 * @fires woosh:trigger-delete
 * @fires woosh:open-snapshot-modal
 * @fires woosh:close-overlays
 * @listens woosh:flash
 * @listens woosh:content-dirty
 * @listens woosh:content-clean
 * @listens woosh:pending-updated
 * @listens woosh:pending-changes-updated
 * @listens woosh:request-clean-html
 * @listens woosh:promote-draft
 * @listens woosh:delete-file
 * @listens woosh-form-change
 * @listens woosh-form-editor-open
 * @listens woosh-form-editor-close
 * @license AGPL-3.0-only
 */

import { generateSitemap } from "../../lib/sitemap-generator.js";
import {
  loadSiteConfig,
  checkOnlineSitemapChanged,
  getSystemRootPrefix,
  getCachedSiteConfig,
  resolveToolbarConfigTarget,
  probeLocalConfigPage,
  detectEditingOriginContext,
  downloadAndSyncSiteContext,
} from "../../lib/siteConfigStore.js";
import { getCleanHTML } from "../lib/serializer.js";
import {
  saveFileSmart,
  deleteFileSmart,
  readFileFromDir,
  resolvePath,
  beginGitPersistBatch,
  endGitPersistBatch,
} from "../../lib/fileIO.js";
import {
  getPendingChanges,
  readLocalPersistedText,
  normalizeSiteRelativePath,
  listStagedChangesWithMeta,
  getStagedDiffForPath,
  discardStagedFile,
  discardAllStagedFiles,
} from "../../lib/persistStore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { createNSStore } from "../../lib/nsstore.js";
import { prepareLifecycleHooks } from "../../lib/lifecycleRegistry.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  setOrigMode,
  getOrigSetting,
  getSaveAsPublishedSetting,
  isAdminMode,
  isSocialMode,
} from "../../engine/WooshBaseEngine.js";
import { isPluginEnabled } from "../../engine/pluginManager.js";
import { detectActiveAssetTargets, getDefaultAssetDir } from "../lib/assetUploaderCore.js";
import { fetchWithTimeout } from "../../lib/net.js";
import {
  getEditableContent,
  getSuggestedFilename as deriveSuggestedFilename,
} from "../../lib/utils.js";
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from "../lib/cmsI18n.js";
import { attachCmsThemeSync } from "../lib/cmsTheme.js";
import {
  PWA_STATE_EVENT,
  NETWORK_STATUS_EVENT,
  getPwaState,
  promptEditorInstall,
} from "../lib/pwaManager.js";
import { TOP_PANEL_CHANGE_EVENT } from "../lib/topPanelDock.js";

const wooshStore = createNSStore({
  storage: typeof localStorage !== "undefined" ? localStorage : null,
  namespace: "woosh",
});

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Core floating CMS toolbar and persistence lifecycle coordinator.
 * @extends HTMLElement
 */
export class WooshEngine extends BaseHTMLElement {
  constructor() {
    super();
    this.isDirty = false;
    this.fileHandle = null;
    this._isEditing = false;
    this._flashTimeout = null;
    this._resizeHandler = null;
    this._dragWindowListeners = [];
    this._activeWarnings = null;
    this._unsubs = [];
    this._themeUnsub = null;
    this._headDraftObserver = null;

    this.attachShadow({ mode: "open" });
    this.initWooshUi = this.initWooshUi.bind(this);
    this.$ui = {};
  }

  /**
   * Initializes toolbar UI, dragging behavior, and DOM event listeners when mounted.
   */
  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.initWooshUi();
    this.initDragging();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
  }

  /**
   * Cleans up global DOM/window listeners, timers, and transient document attributes.
   */
  disconnectedCallback() {
    if (this._keydownHandler) {
      document.removeEventListener("keydown", this._keydownHandler);
      this._keydownHandler = null;
    }
    if (this._beforeUnloadHandler) {
      window.removeEventListener("beforeunload", this._beforeUnloadHandler);
      this._beforeUnloadHandler = null;
    }
    if (this._storageHandler) {
      window.removeEventListener("storage", this._storageHandler);
      this._storageHandler = null;
    }
    if (this._uploadFocusHandler) {
      window.removeEventListener("focus", this._uploadFocusHandler);
      this._uploadFocusHandler = null;
    }
    if (this._uploadVisibilityHandler) {
      document.removeEventListener("visibilitychange", this._uploadVisibilityHandler);
      this._uploadVisibilityHandler = null;
    }
    if (this._popoverOutsideHandler) {
      document.removeEventListener("pointerdown", this._popoverOutsideHandler);
      this._popoverOutsideHandler = null;
    }
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    if (this._themeUnsub) {
      this._themeUnsub();
      this._themeUnsub = null;
    }
    if (this._headDraftObserver) {
      this._headDraftObserver.disconnect();
      this._headDraftObserver = null;
    }
    this._cleanupDragListeners();
    if (this._holdTimer) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
    if (this._suppressClickTimer) {
      clearTimeout(this._suppressClickTimer);
      this._suppressClickTimer = null;
    }
    if (typeof document !== "undefined") {
      document.documentElement?.removeAttribute("data-woosh-orig");
    }
    if (this._flashTimeout) {
      clearTimeout(this._flashTimeout);
      this._flashTimeout = null;
    }
  }

  /**
   * Returns the active `<block-editor>` editable container on the page.
   * @private
   * @returns {HTMLElement|null}
   */
  _getEditableContent() {
    return getEditableContent();
  }

  _cleanupDragListeners() {
    if (this._resizeHandler) {
      window.removeEventListener("resize", this._resizeHandler);
      this._resizeHandler = null;
    }
    this._dragWindowListeners.forEach(([eventName, handler, opts]) => {
      window.removeEventListener(eventName, handler, opts);
    });
    this._dragWindowListeners = [];
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  /** @returns {boolean} Current global `Orig` serialization flag from Site Configuration. */
  get renderOriginal() {
    return getOrigSetting();
  }

  _syncOrigAttribute() {
    const val = this.renderOriginal;
    if (typeof document !== "undefined") {
      document.documentElement?.setAttribute("data-woosh-orig", String(val));
    }
  }

  /**
   * Dispatches a bubbling, composed lifecycle `CustomEvent` on `document` with
   * pre-armed `lifecycleRegistry` completion barriers, optional cancelation,
   * and `detail.waitUntil(promise)` tracking.
   *
   * @param {string} eventName
   * @param {Object} [detail={}]
   * @param {Object} [options={}]
   * @param {boolean} [options.cancelable=false]
   * @returns {Promise<{ notCanceled: boolean, detail: Object, warnings: Array<Object> }>}
   */
  async _emitLifecycleEvent(eventName, detail = {}, { cancelable = false } = {}) {
    const pending = [];
    const payload = {
      renderOriginal: this.renderOriginal,
      ...detail,
      wooshUi: this,
      waitUntil: (promise) => {
        if (promise && typeof promise.then === "function") {
          pending.push(promise);
        }
      },
    };

    const barrierController = prepareLifecycleHooks(eventName, payload);
    const event = new CustomEvent(eventName, {
      bubbles: true,
      composed: true,
      cancelable,
      detail: payload,
    });
    const notCanceled = document.dispatchEvent(event);
    if (!notCanceled) {
      barrierController.abort();
      return { notCanceled: false, detail: payload, warnings: [] };
    }

    const warnings = [];
    const settlePending = async () => {
      if (pending.length === 0) return;
      const results = await Promise.allSettled(pending);
      for (const res of results) {
        if (res.status === "rejected") {
          const msg = `[Woosh Lifecycle] Async waitUntil warning during ${eventName}: ${res.reason?.message || res.reason}`;
          console.warn(msg, res.reason);
          warnings.push({ phase: eventName, type: "waitUntil-error", message: msg, error: res.reason });
        }
      }
    };

    const [, flushRes] = await Promise.all([settlePending(), barrierController.flush()]);
    if (flushRes?.warnings?.length) {
      warnings.push(...flushRes.warnings);
    }

    if (warnings.length > 0) {
      if (Array.isArray(this._activeWarnings)) {
        this._activeWarnings.push(...warnings);
      } else {
        this.showFlash(
          cmt("flash.lifecycleWarn", { count: warnings.length, phase: eventName }),
          true
        );
      }
    }

    return { notCanceled: true, detail: payload, warnings };
  }

  /**
   * Derives a sensible download/save filename from canonical URL or pathname.
   * @returns {string}
   */
  getSuggestedFilename() {
    return deriveSuggestedFilename();
  }

  /**
   * Synchronously checks whether the current document carries `meta[name="woosh-status"][content="draft"]`.
   * @private
   * @returns {boolean}
   */
  _isDocumentDraft() {
    if (typeof document === "undefined" || !document.head) return false;
    const metaStatus = document.head.querySelector('meta[name="woosh-status"]');
    return (metaStatus?.getAttribute("content") || "").trim().toLowerCase() === "draft";
  }

  /**
   * Checks whether the current document carries `meta[name="woosh-status"][content="draft"]`.
   * @returns {Promise<boolean>}
   */
  async isCurrentDraft() {
    return this._isDocumentDraft();
  }

  /**
   * Renders the streamlined Shadow DOM toolbar shell and flash notification container.
   */
  initWooshUi() {
    const cssUrl = new URL("./WooshComponent.css", import.meta.url).href;
    const sysRoot = getSystemRootPrefix(null, import.meta.url);
    this._sysRoot = sysRoot;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';
      </style>

      <div id="woosh-toolbar">
        <button class="woosh-btn" id="woosh-edit-btn" title="Toggle Edit Mode" data-cms-i18n-title="toolbar.edit.title">
          <svg-icon src="${sysRoot}/ionicons/svg/pencil.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.edit.label">Edit</span>
        </button>
        <button class="woosh-btn" id="woosh-import-btn" title="Import HTML Document" data-cms-i18n-title="toolbar.import.title">
          <svg-icon src="${sysRoot}/ionicons/svg/log-in.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.import.label">Import</span>
        </button>
        <button class="woosh-btn" id="woosh-meta-btn" title="Edit Page Metadata (Editor Mode)">
          <svg-icon src="${sysRoot}/ionicons/svg/pricetag.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Meta</span>
        </button>
        <button class="woosh-btn woosh-admin-btn" id="woosh-source-btn" title="Admin Source Studio: Edit &lt;body&gt;, CSS, Fragments &amp; Site Files" hidden>
          <svg-icon src="${sysRoot}/ionicons/svg/code-slash.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Source</span>
        </button>
        <button class="woosh-btn" id="woosh-sitemap-btn" title="Sitemap &amp; Order Re-arranger" data-cms-i18n-title="toolbar.sitemap.title">
          <svg-icon src="${sysRoot}/ionicons/svg/map.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.sitemap.label">Sitemap</span>
        </button>
        <button class="woosh-btn" id="woosh-baseurl-btn" title="Base URL Page Tester (test pages with site assets)">
          <svg-icon src="${sysRoot}/ionicons/svg/globe.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Base</span>
        </button>
        <button class="woosh-btn" id="woosh-forms-btn" title="Form Editor (manage page forms)">
          <svg-icon src="${sysRoot}/ionicons/svg/clipboard.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Forms</span>
        </button>
        <button class="woosh-btn" id="woosh-ai-btn" title="AI Page Assistant (Gemini & Anthropic)" data-cms-i18n-title="toolbar.ai.title">
          <svg-icon src="${sysRoot}/ionicons/svg/hardware-chip.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.ai.label">AI</span>
        </button>

        <div class="woosh-separator"></div>

        <button class="woosh-btn" id="woosh-undo-btn" title="Undo (Ctrl+Z)" data-cms-i18n-title="toolbar.undo.title">
          <svg-icon src="${sysRoot}/ionicons/svg/arrow-undo.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.undo.label">Undo</span>
        </button>
        <button class="woosh-btn" id="woosh-redo-btn" title="Redo (Ctrl+Y)" data-cms-i18n-title="toolbar.redo.title">
          <svg-icon src="${sysRoot}/ionicons/svg/arrow-redo.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.redo.label">Redo</span>
        </button>

        <div class="woosh-separator"></div>

        <button class="woosh-btn" id="woosh-version-save-btn" title="Save Snapshot/Version" data-cms-i18n-title="toolbar.snap.title">
          <svg-icon src="${sysRoot}/ionicons/svg/camera.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.snap.label">Snap</span>
        </button>

        <div class="woosh-separator"></div>

        <button class="woosh-btn woosh-save-btn" id="woosh-save-btn" title="Persist Page &amp; Dependent Files (Ctrl+S)" data-cms-i18n-title="toolbar.save.title">
          <svg-icon src="${sysRoot}/ionicons/svg/save.svg" class="icon"></svg-icon> <span class="woosh-dirty-dot" id="woosh-dirty-dot"></span>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.save.label">Persist</span>
        </button>

        <button
          type="button"
          class="woosh-btn woosh-draft-btn"
          id="woosh-draft-btn"
          title="Draft page: excluded from sitemaps &amp; indexers. Click to open Publish and promote."
          data-cms-i18n-title="toolbar.draft.title"
          data-cms-i18n-aria-label="toolbar.draft.title"
          hidden
        >
          <svg-icon src="${sysRoot}/ionicons/svg/document-text.svg" class="icon"></svg-icon>
          <span class="woosh-draft-label" data-cms-i18n="toolbar.draft.label">Draft</span>
        </button>

        <button class="woosh-btn woosh-publish-btn" id="woosh-publish-btn" title="Review Pending Edits &amp; Publish" data-cms-i18n-title="toolbar.publish.title">
          <svg-icon src="${sysRoot}/ionicons/svg/cloud-upload.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.publish.label">Publish</span>
          <span class="woosh-pending-badge" id="woosh-pending-badge" hidden>0</span>
        </button>

        <button class="woosh-btn" id="woosh-staged-btn" title="Inspect staged OPFS diffs or discard local edits" data-cms-i18n-title="toolbar.staged.title" hidden>
          <svg-icon src="${sysRoot}/ionicons/svg/git-compare.svg" class="icon"></svg-icon>
          <span class="woosh-pending-badge" id="woosh-staged-count">0</span>
        </button>

        <button class="woosh-btn" id="woosh-upload-btn" title="Upload Asset (checking persistence targets...)" disabled>
          <svg-icon src="${sysRoot}/ionicons/svg/push.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label">Upload</span>
        </button>

        <button class="woosh-btn woosh-save-btn" id="woosh-download-btn" title="Download HTML file" data-cms-i18n-title="toolbar.download.title">
          <svg-icon src="${sysRoot}/ionicons/svg/download.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.download.label">Download</span>
        </button>

        <div class="woosh-separator"></div>

        <button class="woosh-btn" id="woosh-clone-btn" title="Create New Page" data-cms-i18n-title="toolbar.clone.title">
          <svg-icon src="${sysRoot}/ionicons/svg/add-circle.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.clone.label">New Page</span>
        </button>

        <button class="woosh-btn woosh-delete-btn" id="woosh-delete-btn" title="Delete this page" data-cms-i18n-title="toolbar.delete.title">
          <svg-icon src="${sysRoot}/ionicons/svg/trash.svg" class="icon"></svg-icon> <span class="woosh-btn-label" data-cms-i18n="toolbar.delete.label">Delete</span>
        </button>

        <div class="woosh-spacer"></div>
        <span class="woosh-offline-badge" id="woosh-offline-badge" hidden>
          <svg-icon src="${sysRoot}/ionicons/svg/cloud-offline.svg" class="icon"></svg-icon>
          <span data-cms-i18n="toolbar.offline">Offline</span>
        </span>
        <button
          type="button"
          class="woosh-btn"
          id="woosh-install-btn"
          title="Install WOOSH CMS Editor as an offline PWA"
          data-cms-i18n-title="toolbar.install.title"
          hidden
        >
          <svg-icon src="${sysRoot}/ionicons/svg/apps.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.install.label">Install App</span>
        </button>
        <button
          type="button"
          class="woosh-btn"
          id="woosh-plugins-btn"
          title="Open Plugin Manager &amp; Catalog"
          aria-label="Open Plugin Manager"
          data-cms-i18n-title="toolbar.plugins.title"
          data-cms-i18n-aria-label="toolbar.plugins.title"
        >
          <svg-icon src="${sysRoot}/ionicons/svg/extension-puzzle.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.plugins.label">Plugins</span>
        </button>
        <button
          type="button"
          class="woosh-btn"
          id="woosh-sri-btn"
          title="SRI Integrity &amp; External URI Generator"
          aria-label="SRI Integrity &amp; External URI Generator"
          data-cms-i18n-title="toolbar.sri.title"
          data-cms-i18n-aria-label="toolbar.sri.title"
        >
          <svg-icon src="${sysRoot}/ionicons/svg/shield-checkmark.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.sri.label">SRI</span>
        </button>
        <button
          type="button"
          class="woosh-btn"
          id="woosh-config-btn"
          title="Open Site Configuration"
          aria-label="Open Site Configuration"
          data-cms-i18n-title="toolbar.config.title"
          data-cms-i18n-aria-label="toolbar.config.title"
        >
          <svg-icon src="${sysRoot}/ionicons/svg/settings.svg" class="icon"></svg-icon>
          <span class="woosh-btn-label" data-cms-i18n="toolbar.config.label">Config</span>
        </button>
        <button
          type="button"
          class="woosh-btn"
          id="woosh-toggle-btn"
          title="Click to hide toolbar · Hold to move"
          aria-label="Hide toolbar (click) or move toolbar (hold)"
        >
          <svg-icon src="${sysRoot}/ionicons/svg/eye-off.svg" class="icon" id="woosh-toggle-icon"></svg-icon>
          <span class="woosh-btn-label" id="woosh-toggle-label">Hide</span>
        </button>
      </div>

      <div id="woosh-staged-popover" class="woosh-staged-popover" hidden>
        <div class="woosh-staged-popover-header">
          <strong style="font-size: 13px;" data-cms-i18n="toolbar.staged.heading">Staged OPFS Modifications</strong>
          <div style="display: flex; gap: 6px; align-items: center;">
            <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-staged-discard-all" style="min-height: 24px; padding: 2px 8px; font-size: 11px;" data-cms-i18n="publish.discardAllBtn">Discard All</button>
            <button type="button" class="woosh-btn" id="woosh-staged-close" style="min-height: 24px; min-width: 24px; padding: 2px 7px; font-size: 11px;">✕</button>
          </div>
        </div>
        <div id="woosh-staged-popover-body" class="woosh-staged-popover-body"></div>
      </div>

      <div id="woosh-flash"></div>
    `;

    this._cacheUiRefs();
    this._syncOrigAttribute();
    this._wireListeners();
    this._applyTranslations();

    emitWooshEvent(WOOSH_EVENTS.CMS_READY, {
      wooshUi: this,
      isEditing: this._isEditing,
      renderOriginal: this.renderOriginal,
      path: location.pathname,
    });

    if (typeof window !== "undefined") {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("woosh_editor") === "1" && !this._isEditing && document.querySelector("block-editor")) {
          queueMicrotask(() => {
            if (!this._isEditing) {
              this.$ui.editBtn?.click();
            }
          });
        }
      } catch {}
    }
  }

  _cacheUiRefs() {
    const id = (i) => this._id(i);
    this.$ui.editBtn = id("woosh-edit-btn");
    this.$ui.saveBtn = id("woosh-save-btn");
    this.$ui.draftBtn = id("woosh-draft-btn");
    this.$ui.publishBtn = id("woosh-publish-btn");
    this.$ui.stagedBtn = id("woosh-staged-btn");
    this.$ui.stagedCount = id("woosh-staged-count");
    this.$ui.stagedPopover = id("woosh-staged-popover");
    this.$ui.stagedPopoverBody = id("woosh-staged-popover-body");
    this.$ui.stagedCloseBtn = id("woosh-staged-close");
    this.$ui.stagedDiscardAllBtn = id("woosh-staged-discard-all");
    this.$ui.uploadBtn = id("woosh-upload-btn");
    this.$ui.downloadBtn = id("woosh-download-btn");
    this.$ui.importBtn = id("woosh-import-btn");
    this.$ui.metaBtn = id("woosh-meta-btn");
    this.$ui.sourceBtn = id("woosh-source-btn");
    this.$ui.sitemapBtn = id("woosh-sitemap-btn");
    this.$ui.baseUrlBtn = id("woosh-baseurl-btn");
    this.$ui.formsBtn = id("woosh-forms-btn");
    this.$ui.aiBtn = id("woosh-ai-btn");
    this.$ui.undoBtn = id("woosh-undo-btn");
    this.$ui.redoBtn = id("woosh-redo-btn");
    this.$ui.snapBtn = id("woosh-version-save-btn");
    this.$ui.cloneBtn = id("woosh-clone-btn");
    this.$ui.deleteBtn = id("woosh-delete-btn");
    this.$ui.dirtyDot = id("woosh-dirty-dot");
    this.$ui.pendingBadge = id("woosh-pending-badge");
    this.$ui.offlineBadge = id("woosh-offline-badge");
    this.$ui.installBtn = id("woosh-install-btn");
    this.$ui.flash = id("woosh-flash");
    this.$ui.toolbar = id("woosh-toolbar");
    this.$ui.pluginsBtn = id("woosh-plugins-btn");
    this.$ui.sriBtn = id("woosh-sri-btn");
    this.$ui.configBtn = id("woosh-config-btn");
    this.$ui.toggleBtn = id("woosh-toggle-btn");
    this.$ui.toggleIcon = id("woosh-toggle-icon");
    this.$ui.toggleLabel = id("woosh-toggle-label");
  }

  _wireListeners() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const {
      editBtn,
      saveBtn,
      draftBtn,
      publishBtn,
      uploadBtn,
      downloadBtn,
      importBtn,
      metaBtn,
      sourceBtn,
      sitemapBtn,
      baseUrlBtn,
      formsBtn,
      aiBtn,
      undoBtn,
      redoBtn,
      snapBtn,
      cloneBtn,
      deleteBtn,
      toolbar,
      configBtn,
      toggleBtn,
    } = this.$ui;

    if (this._storageHandler) {
      window.removeEventListener("storage", this._storageHandler);
    }
    this._storageHandler = (e) => {
      if (e.key === "woosh.renderOriginal") {
        setOrigMode(getOrigSetting());
      }
      if (e.key === "woosh.pluginPrefs" || e.key === null) {
        this._syncRoleUi();
      }
      this._refreshUploadButtonState();
    };
    window.addEventListener("storage", this._storageHandler);

    if (this._uploadFocusHandler) {
      window.removeEventListener("focus", this._uploadFocusHandler);
    }
    this._uploadFocusHandler = () => this._refreshUploadButtonState();
    window.addEventListener("focus", this._uploadFocusHandler);

    if (this._uploadVisibilityHandler) {
      document.removeEventListener("visibilitychange", this._uploadVisibilityHandler);
    }
    this._uploadVisibilityHandler = () => {
      if (!document.hidden) this._refreshUploadButtonState();
    };
    document.addEventListener("visibilitychange", this._uploadVisibilityHandler);

    // ── Unified Show / Hide (Click) & Move (Hold) Toggle ──
    if (toggleBtn && toolbar) {
      toggleBtn.addEventListener("click", (e) => {
        if (this._suppressNextClick || this._hasMoved) {
          this._suppressNextClick = false;
          this._hasMoved = false;
          if (this._suppressClickTimer) {
            clearTimeout(this._suppressClickTimer);
            this._suppressClickTimer = null;
          }
          e.preventDefault();
          e.stopPropagation();
          return;
        }

        const isCurrentlyReduced = toolbar.classList.contains("reduced");
        if (!isCurrentlyReduced) {
          const rect = toolbar.getBoundingClientRect();
          toolbar.style.bottom = "auto";
          toolbar.style.left = `${Math.round(rect.left)}px`;
          toolbar.style.top = `${Math.round(rect.top)}px`;
          toolbar.style.transform = "none";
          toolbar.style.margin = "0";

          try {
            wooshStore.setItem("toolbarPos", {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
            });
            wooshStore.setItem("toolbarReduced", true);
          } catch {}

          toolbar.classList.add("reduced");
          this._syncToggleButtonUi();
        } else {
          toolbar.classList.remove("reduced");
          try {
            wooshStore.removeItem("toolbarReduced");
          } catch {}
          this._syncToggleButtonUi();

          requestAnimationFrame(() => {
            const rect = toolbar.getBoundingClientRect();
            const maxX = Math.max(10, window.innerWidth - rect.width - 10);
            const maxY = Math.max(10, window.innerHeight - rect.height - 10);
            let x = rect.left;
            let y = rect.top;
            let adjusted = false;

            if (x > maxX) { x = maxX; adjusted = true; }
            if (y > maxY) { y = maxY; adjusted = true; }
            if (x < 10) { x = 10; adjusted = true; }
            if (y < 10) { y = 10; adjusted = true; }

            if (adjusted) {
              toolbar.style.left = `${Math.round(x)}px`;
              toolbar.style.top = `${Math.round(y)}px`;
              try {
                wooshStore.setItem("toolbarPos", { x: Math.round(x), y: Math.round(y) });
              } catch {}
            }
          });
        }
      });
    }

    try {
      const isReduced = wooshStore.getItem("toolbarReduced");
      if (isReduced === true || isReduced === "true") {
        toolbar?.classList.add("reduced");
      }
    } catch {}
    this._syncToggleButtonUi();

    this._updatePendingBadge();
    this._syncDraftIndicatorUi();

    if (this._headDraftObserver) {
      this._headDraftObserver.disconnect();
      this._headDraftObserver = null;
    }
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.head) {
      this._headDraftObserver = new MutationObserver(() => {
        this._syncDraftIndicatorUi();
      });
      this._headDraftObserver.observe(document.head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["name", "content"],
      });
    }

    // ── Edit Mode Toggle ──
    editBtn?.addEventListener("click", () => {
      const blockEditors = document.querySelectorAll("block-editor");
      const count = blockEditors.length;

      if (count === 0) {
        this.showFlash(cmt("flash.noBlockEditor"), true);
        return;
      }

      if (count > 1) {
        this.showFlash(cmt("flash.multipleBlockEditors", { count }), true);
      }

      const activeContent = this._getEditableContent() || blockEditors[0];
      this._isEditing = !this._isEditing;
      if (activeContent) activeContent.editable = this._isEditing;
      editBtn.classList.toggle("active", this._isEditing);
      document.body.classList.toggle("woosh-editing", this._isEditing);

      if (this._isEditing) {
        downloadAndSyncSiteContext({ forceRefresh: false }).catch(() => {});
      }

      emitWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, {
        wooshUi: this,
        isEditing: this._isEditing,
        editableElement: activeContent,
      });

      this.showFlash(
        this._isEditing
          ? isSocialMode()
            ? cmt("flash.socialEditOn")
            : cmt("flash.editOn")
          : cmt("flash.editOff")
      );
    });

    const initialContent = this._getEditableContent();
    initialContent?.addEventListener("input", () => this.markDirty());
    this._syncUndoRedoButtons(initialContent?.getHistoryState?.());

    // ── Undo / Redo ──
    undoBtn?.addEventListener("click", () => {
      const content = this._getEditableContent();
      if (content?.undo) content.undo();
    });
    redoBtn?.addEventListener("click", () => {
      const content = this._getEditableContent();
      if (content?.redo) content.redo();
    });

    // ── Toolbar Staged OPFS Diff & Discard Popover ──
    this.$ui.stagedBtn?.addEventListener("click", () => {
      const pop = this.$ui.stagedPopover;
      if (!pop) return;
      if (pop.hasAttribute("hidden")) {
        pop.removeAttribute("hidden");
        this._renderToolbarStagedPopover();
      } else {
        pop.setAttribute("hidden", "");
      }
    });
    this.$ui.stagedCloseBtn?.addEventListener("click", () => {
      this.$ui.stagedPopover?.setAttribute("hidden", "");
    });
    this.$ui.stagedDiscardAllBtn?.addEventListener("click", async () => {
      await discardAllStagedFiles();
      this.markClean();
      this._updatePendingBadge();
      this.$ui.stagedPopover?.setAttribute("hidden", "");
      this.showFlash(cmt("publish.discardAllSuccess"));
    });

    if (this._popoverOutsideHandler) {
      document.removeEventListener("pointerdown", this._popoverOutsideHandler);
    }
    this._popoverOutsideHandler = (e) => {
      const pop = this.$ui.stagedPopover;
      if (!pop || pop.hasAttribute("hidden")) return;
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (path.includes(pop) || path.includes(this.$ui.stagedBtn)) return;
      pop.setAttribute("hidden", "");
    };
    document.addEventListener("pointerdown", this._popoverOutsideHandler);

    // ── Editor PWA Install & Offline Status ──
    this.$ui.installBtn?.addEventListener("click", () => {
      promptEditorInstall().catch(() => {});
    });
    this._syncPwaUi();

    // ── Decoupled Toolbar Actions via DOM CustomEvents ──
    snapBtn?.addEventListener("click", () => {
      emitWooshEvent("woosh:open-snapshot-modal", {
        target: this._getEditableContent(),
      });
    });

    metaBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_META_EDITOR, { wooshUi: this });
    });

    sourceBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_SOURCE_STUDIO, { wooshUi: this });
    });

    sitemapBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_SITEMAP_EDITOR, { wooshUi: this });
    });

    baseUrlBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_BASE_EDITOR, { wooshUi: this });
    });

    formsBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_FORM_EDITOR, { toggle: true });
    });

    aiBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_AI_PANEL, { toggle: true, wooshUi: this });
    });

    importBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.TRIGGER_IMPORT, { wooshUi: this });
    });

    downloadBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.TRIGGER_DOWNLOAD, {
        renderOriginal: this.renderOriginal,
        filename: this.getSuggestedFilename(),
      });
    });

    cloneBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_PAGE_CREATOR, {
        suggestedFilename: this.getSuggestedFilename(),
        renderOriginal: this.renderOriginal,
      });
    });

    deleteBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.TRIGGER_DELETE, {
        suggestedFilename: this.getSuggestedFilename(),
        renderOriginal: this.renderOriginal,
      });
    });

    draftBtn?.addEventListener("click", () => {
      if (isPluginEnabled("cms-cf-publisher")) {
        emitWooshEvent(WOOSH_EVENTS.OPEN_PUBLISH, {
          renderOriginal: this.renderOriginal,
          fromDraftNotice: true,
        });
      } else {
        this.showFlash(cmt("flash.draftPublishPluginDisabled"), true);
      }
    });

    publishBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_PUBLISH, {
        renderOriginal: this.renderOriginal,
      });
    });

    uploadBtn?.addEventListener("click", () => {
      if (uploadBtn.disabled) return;
      emitWooshEvent(WOOSH_EVENTS.OPEN_ASSET_UPLOADER, {
        wooshUi: this,
        source: "toolbar",
        defaultDir: getDefaultAssetDir("toolbar"),
        currentPath: location.pathname,
      });
    });

    // ── Plugin Manager & SRI Generator Modal Triggers ──
    this.$ui.pluginsBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_PLUGIN_MANAGER, { toggle: true, wooshUi: this });
    });

    this.$ui.sriBtn?.addEventListener("click", () => {
      emitWooshEvent(WOOSH_EVENTS.OPEN_SRI_GENERATOR, { toggle: true, wooshUi: this });
    });

    // ── Site Configuration Navigation ──
    if (configBtn) {
      const initialTarget = resolveToolbarConfigTarget({
        moduleUrl: import.meta.url,
        locationLike: window.location,
        config: getCachedSiteConfig(),
      });
      try {
        const targetPathname = new URL(initialTarget.url, window.location.href).pathname;
        const isConfigPage =
          location.pathname === targetPathname ||
          location.pathname.endsWith("/CMS/config.html");
        if (isConfigPage) {
          configBtn.classList.add("active");
          configBtn.setAttribute("aria-current", "page");
        }
      } catch {}
      configBtn.addEventListener("click", async () => {
        const target = resolveToolbarConfigTarget({
          moduleUrl: import.meta.url,
          locationLike: window.location,
          config: getCachedSiteConfig(),
        });
        if (!target.isCrossOrigin) {
          window.location.assign(target.url);
          return;
        }
        if (configBtn.dataset.checking === "1") return;
        configBtn.dataset.checking = "1";
        try {
          const available = await probeLocalConfigPage(target.url);
          if (available) {
            window.location.assign(target.url);
          } else {
            this.showFlash(
              cmt("flash.localConfigMissing", { path: target.localPath }),
              true
            );
          }
        } finally {
          delete configBtn.dataset.checking;
        }
      });
    }

    // ── Persist Action (Core Engine + Pluggable Remote Commits) ──
    saveBtn?.addEventListener("click", () => this.savePage());

    // ── Cross-Plugin DOM Event Subscriptions ──
    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.FLASH, (e) => {
        const d = e.detail || {};
        if (d.message) {
          this.showFlash(d.message, Boolean(d.isError), d.action || null);
        }
      }),
      onWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, () => this.markDirty()),
      onWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, () => this.markClean()),
      onWooshEvent("woosh-form-change", () => this.markDirty()),
      onWooshEvent("woosh-form-editor-open", () => formsBtn?.classList.add("active")),
      onWooshEvent("woosh-form-editor-close", () => formsBtn?.classList.remove("active")),
      onWooshEvent("woosh:ai-panel-open", () => aiBtn?.classList.add("active")),
      onWooshEvent("woosh:ai-panel-close", () => aiBtn?.classList.remove("active")),
      onWooshEvent(TOP_PANEL_CHANGE_EVENT, (e) => {
        const d = e?.detail || {};
        if (d.isOpen) {
          this.$ui.stagedPopover?.setAttribute("hidden", "");
        }
        const dockBtnMap = {
          "meta-editor": metaBtn,
          "source-studio": this.$ui.sourceBtn,
          "sitemap-editor": sitemapBtn,
          "base-url-editor": baseUrlBtn,
          "form-editor": formsBtn,
          "ai-panel": aiBtn,
          "page-creator": cloneBtn,
          "cf-publisher": publishBtn,
          "asset-uploader": uploadBtn,
          "plugin-manager": this.$ui.pluginsBtn,
          "sri-generator": this.$ui.sriBtn,
        };
        Object.entries(dockBtnMap).forEach(([panelId, btn]) => {
          if (!btn) return;
          btn.classList.toggle("active", Boolean(d.isOpen && d.id === panelId));
        });
      }),
      onWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, () => {
        this._updatePendingBadge();
        if (this.$ui.stagedPopover && !this.$ui.stagedPopover.hasAttribute("hidden")) {
          this._renderToolbarStagedPopover();
        }
      }),
      onWooshEvent("woosh:pending-changes-updated", () => this._updatePendingBadge()),
      onWooshEvent("woosh:staged-discarded", () => {
        this._updatePendingBadge();
        if (this.$ui.stagedPopover && !this.$ui.stagedPopover.hasAttribute("hidden")) {
          this._renderToolbarStagedPopover();
        }
      }),
      onWooshEvent("woosh:undo-state-changed", (e) => {
        this._syncUndoRedoButtons(e.detail);
      }),
      onWooshEvent(PWA_STATE_EVENT, () => this._syncPwaUi()),
      onWooshEvent(NETWORK_STATUS_EVENT, () => this._syncPwaUi()),
      onWooshEvent(WOOSH_EVENTS.REQUEST_CLEAN_HTML, (e) => {
        if (typeof e.detail?.setPromise === "function") {
          const action = e.detail.action || "serialize";
          const targetPath = e.detail.path || location.pathname;
          e.detail.setPromise(
            (async () => {
              let html = await this._getCleanHTML();
              const serialized = await this._emitLifecycleEvent(
                WOOSH_EVENTS.SERIALIZED,
                {
                  action,
                  path: targetPath,
                  html,
                  renderOriginal: this.renderOriginal,
                  setHtml: (nextHtml) => {
                    if (typeof nextHtml === "string") html = nextHtml;
                  },
                },
                { cancelable: true }
              );
              return { html, notCanceled: serialized.notCanceled };
            })()
          );
        }
      }),
      onWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, () => this._syncRoleUi()),
      onWooshEvent(WOOSH_EVENTS.PLUGINS_CHANGED, () => this._syncRoleUi()),
      onWooshEvent(WOOSH_EVENTS.KEYPAIR_STATE_CHANGED, () => this._refreshUploadButtonState()),
      onWooshEvent(WOOSH_EVENTS.PROMOTE_DRAFT, (e) => {
        const promise = this.promoteCurrentDraft();
        if (typeof e.detail?.setPromise === "function") {
          e.detail.setPromise(promise);
        }
      }),
      onWooshEvent(WOOSH_EVENTS.DELETE_FILE, (e) => {
        const d = e.detail || {};
        const targets = Array.from(
          new Set([d.path, ...(Array.isArray(d.candidatePaths) ? d.candidatePaths : [])].filter(Boolean))
        );
        if (targets.length === 0) return;
        d.handled = true;
        const task = (async () => {
          const results = [];
          for (const target of targets) {
            const res = await deleteFileSmart(target, {
              removePending: d.removePending !== false,
            });
            results.push(res);
            if (Array.isArray(d.results)) {
              d.results.push(res);
            }
          }
          this._updatePendingBadge();
          return results;
        })();
        if (typeof d.waitUntil === "function") {
          d.waitUntil(task);
        }
      }),
      onCmsLocaleChange(() => this._applyTranslations())
    );

    this._syncRoleUi();
    this._refreshUploadButtonState();

    // ── Keyboard Shortcuts & Dirty Guard ──
    this._keydownHandler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        this.savePage();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e") {
        e.preventDefault();
        editBtn?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
        const inControl = path.some(
          (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)
        );
        if (!inControl) {
          const content = this._getEditableContent();
          if (content && (this._isEditing || content.undoStack?.length > 1)) {
            e.preventDefault();
            if (e.shiftKey) content.redo?.();
            else content.undo?.();
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
        const inControl = path.some(
          (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)
        );
        if (!inControl) {
          const content = this._getEditableContent();
          if (content && (this._isEditing || content.redoStack?.length > 0)) {
            e.preventDefault();
            content.redo?.();
          }
        }
      }
      if (e.key === "Escape") {
        this.$ui.stagedPopover?.setAttribute("hidden", "");
        emitWooshEvent("woosh:close-overlays", {});
      }
    };
    document.addEventListener("keydown", this._keydownHandler);

    this._beforeUnloadHandler = (e) => {
      if (this.isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", this._beforeUnloadHandler);
  }

  /**
   * Executes the full Persist workflow: lifecycle barriers, clean HTML serialization,
   * local/FS saving, sitemap/feed generation, and pluggable remote commits via `woosh:persist-commit`.
   *
   * @returns {Promise<boolean>} True if persistence completed cleanly.
   */
  async savePage() {
    const warnings = [];
    this._activeWarnings = warnings;
    beginGitPersistBatch();

    try {
      const config = await loadSiteConfig();
      const renderOriginal = this.renderOriginal;
      const suggestedName = this.getSuggestedFilename();

      const originContext = detectEditingOriginContext(config);
      const beforeSave = await this._emitLifecycleEvent(
        WOOSH_EVENTS.BEFORE_SAVE,
        {
          path: location.pathname,
          suggestedName,
          renderOriginal,
          isEditing: this._isEditing,
          config,
          originContext,
        },
        { cancelable: true }
      );
      if (!beforeSave.notCanceled) return false;

      // Kick off online conflict check non-blockingly so unreachable/slow remote sites never stall local saves
      const onlineCheckPromise = checkOnlineSitemapChanged(config)
        .then((res) => {
          if (res?.hasChanged) {
            emitWooshEvent(WOOSH_EVENTS.ONLINE_CONFLICT, { conflictInfo: res });
          }
          return res;
        })
        .catch(() => null);

      let promotedDraftOnSave = false;
      if (getSaveAsPublishedSetting() && typeof document !== "undefined" && document.head) {
        const metaStatus = document.head.querySelector('meta[name="woosh-status"]');
        if (
          metaStatus &&
          (metaStatus.getAttribute("content") || "").trim().toLowerCase() === "draft"
        ) {
          metaStatus.setAttribute("content", "published");
          promotedDraftOnSave = true;
        }
      }

      let html = await this._getCleanHTML();
      const serialized = await this._emitLifecycleEvent(
        WOOSH_EVENTS.SERIALIZED,
        {
          action: "save",
          path: location.pathname,
          html,
          renderOriginal,
          setHtml: (nextHtml) => {
            if (typeof nextHtml === "string") html = nextHtml;
          },
        },
        { cancelable: true }
      );
      if (!serialized.notCanceled) return false;

      const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
      const res = await saveFileSmart(location.pathname, html, suggestedName, types, {
        kind: "page",
      });
      this.markClean();
      this._syncDraftIndicatorUi();

      if (promotedDraftOnSave && typeof document !== "undefined" && document.head) {
        const upHref = document.head.querySelector('link[rel~="up"]')?.getAttribute("href") || "";
        if (upHref) {
          await this._syncExistingParentIndexList({
            upHref,
            targetPath: location.pathname,
            pageTitle:
              document.title ||
              normalizeSiteRelativePath(location.pathname).split("/").pop() ||
              "index.html",
          });
        }
      }

      await generateSitemap();
      this._updatePendingBadge();
      emitWooshEvent(WOOSH_EVENTS.SITEMAP_GENERATED, { path: location.pathname });

      const batchFiles = endGitPersistBatch();

      // Dispatch decoupled remote commit event for CF Publisher & Git Persister plugins
      const commitResults = [];
      const commitEvent = await this._emitLifecycleEvent(WOOSH_EVENTS.PERSIST_COMMIT, {
        action: "save",
        path: location.pathname,
        html,
        batchFiles,
        renderOriginal,
        config,
        results: commitResults,
        reportWarning: (phase, message) => warnings.push({ phase, message }),
      });
      void commitEvent;
      await this._reconcilePersistCommitPending(commitResults, batchFiles);
      this._updatePendingBadge();

      await this._emitLifecycleEvent(WOOSH_EVENTS.AFTER_SAVE, {
        path: location.pathname,
        suggestedName,
        savedDirectly: Boolean(res?.savedDirectly),
        targets: res?.targets || [],
        handle: res?.handle || null,
        html,
        renderOriginal,
        config,
        originContext,
        onlineChangeCheck: null,
        onlineCheckPromise,
        commitResults,
      });

      const targetsLabel = (res?.targets || []).join(", ");
      const cfSavedInfo = commitResults.find((r) => r.target === "cf")?.info || null;
      const gitSavedInfo = commitResults.find((r) => r.target === "git")?.info || null;

      if (warnings.length > 0) {
        this.showFlash(
          cmt("flash.persistWarn", {
            count: warnings.length,
            details: warnings.map((w) => w.message).join("; "),
          }),
          true
        );
      } else if (cfSavedInfo && gitSavedInfo) {
        this.showFlash(
          cmt("flash.persistCfGit", { count: gitSavedInfo.filesCommitted })
        );
      } else if (gitSavedInfo) {
        this.showFlash(
          cmt("flash.persistGit", {
            count: gitSavedInfo.filesCommitted,
            branch: gitSavedInfo.branch,
          })
        );
      } else if (cfSavedInfo) {
        this.showFlash(
          cmt("flash.persistCf", {
            targets: targetsLabel,
            tier: cfSavedInfo.tier,
          })
        );
      } else if (res.savedDirectly) {
        this.showFlash(
          cmt("flash.persistDir", {
            targets: targetsLabel || cmt("flash.localStore"),
          })
        );
      } else {
        this.showFlash(
          cmt("flash.persistLocal", {
            targets: targetsLabel || cmt("flash.localStore"),
          })
        );
      }

      return true;
    } catch (err) {
      if (err?.name === "AbortError") return false;
      console.error("Persist error:", err);
      await this._emitLifecycleEvent(WOOSH_EVENTS.SAVE_ERROR, {
        path: location.pathname,
        error: err,
      });
      this.showFlash(cmt("flash.persistFailed", { error: err.message }), true);
      return false;
    } finally {
      endGitPersistBatch();
      if (this._activeWarnings === warnings) {
        this._activeWarnings = null;
      }
    }
  }

  async _syncExistingParentIndexList({ upHref, targetPath, pageTitle }) {
    if (!upHref || !targetPath) return;
    try {
      const parentPath = "/" + resolvePath(location.pathname, upHref);
      let parentHtml = await readLocalPersistedText(parentPath);

      if (!parentHtml) {
        const rootDirHandle = await getStoredDirHandle();
        if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
          parentHtml = await readFileFromDir(rootDirHandle, parentPath.substring(1));
        } else {
          const res = await fetchWithTimeout(parentPath, { timeoutMs: 6000 });
          if (res.ok) parentHtml = await res.text();
        }
      }

      if (!parentHtml) return;
      const parentDoc = new DOMParser().parseFromString(parentHtml, "text/html");
      const indexList = parentDoc.querySelector(".woosh-dynamic-indexer-list");
      if (!indexList) return;

      const normParent = normalizeSiteRelativePath(parentPath);
      const normCurrent = normalizeSiteRelativePath(targetPath);
      const parentDir = normParent.includes("/")
        ? normParent.slice(0, normParent.lastIndexOf("/") + 1)
        : "";
      let relLinkHref;
      if (!parentDir) {
        relLinkHref = `./${normCurrent}`;
      } else if (normCurrent.startsWith(parentDir)) {
        relLinkHref = `./${normCurrent.slice(parentDir.length)}`;
      } else {
        relLinkHref = `/${normCurrent}`;
      }
      const relLinkNoDot = relLinkHref.startsWith("./") ? relLinkHref.slice(2) : relLinkHref;

      const existingLink = Array.from(indexList.querySelectorAll("a")).find((a) => {
        const href = a.getAttribute("href");
        return href === relLinkHref || href === relLinkNoDot || href === `/${normCurrent}`;
      });
      if (existingLink) return;

      const li = parentDoc.createElement("li");
      const anchor = parentDoc.createElement("a");
      anchor.setAttribute("href", relLinkHref);
      anchor.textContent = pageTitle;
      li.appendChild(parentDoc.createTextNode(" "));
      li.appendChild(anchor);
      li.appendChild(parentDoc.createTextNode(" "));
      indexList.appendChild(li);

      const finalParentHtml = "<!DOCTYPE html>\n" + parentDoc.documentElement.outerHTML;
      const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
      await saveFileSmart(parentPath, finalParentHtml, parentPath.split("/").pop(), types, {
        kind: "index",
        isDependent: true,
      });
    } catch (err) {
      console.warn("Could not update parent dynamic index list on save:", err);
    }
  }

  /**
   * Promotes the active page from `draft` to `published`, injects it into its parent
   * `rel="up"` index page if needed, updates sitemap/feeds, and triggers pluggable remote commits.
   *
   * @returns {Promise<boolean>}
   */
  async promoteCurrentDraft() {
    const warnings = [];
    this._activeWarnings = warnings;
    beginGitPersistBatch();

    try {
      const config = await loadSiteConfig();
      const currentPath = location.pathname;
      const currentFileName =
        normalizeSiteRelativePath(currentPath).split("/").pop() || "index.html";
      const upLink = document.head.querySelector('link[rel~="up"]');
      const upHref = upLink ? upLink.getAttribute("href") : "";
      const renderOriginal = this.renderOriginal;

      const originContext = detectEditingOriginContext(config);
      const beforePublish = await this._emitLifecycleEvent(
        WOOSH_EVENTS.BEFORE_PUBLISH,
        {
          path: currentPath,
          upHref,
          renderOriginal,
          config,
          originContext,
        },
        { cancelable: true }
      );
      if (!beforePublish.notCanceled) return false;

      const onlineCheckPromise = checkOnlineSitemapChanged(config)
        .then((res) => {
          if (res?.hasChanged) {
            emitWooshEvent(WOOSH_EVENTS.ONLINE_CONFLICT, { conflictInfo: res });
          }
          return res;
        })
        .catch(() => null);

      // 1. Update draft status tag to published
      let metaStatus = document.head.querySelector('meta[name="woosh-status"]');
      if (metaStatus) {
        metaStatus.setAttribute("content", "published");
      } else {
        metaStatus = document.createElement("meta");
        metaStatus.setAttribute("name", "woosh-status");
        metaStatus.setAttribute("content", "published");
        document.head.appendChild(metaStatus);
      }
      this._syncDraftIndicatorUi();

      const pageTitle = document.title || currentFileName;

      // 2. Update parent index list if rel="up" exists
      if (upHref) {
        const parentPath = "/" + resolvePath(currentPath, upHref);
        let parentHtml = await readLocalPersistedText(parentPath);

        if (!parentHtml) {
          const rootDirHandle = await getStoredDirHandle();
          try {
            if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
              parentHtml = await readFileFromDir(rootDirHandle, parentPath.substring(1));
            } else {
              const res = await fetchWithTimeout(parentPath, { timeoutMs: 6000 });
              if (res.ok) parentHtml = await res.text();
            }
          } catch (e) {
            console.warn("Could not fetch parent page to update index:", e);
          }
        }

        if (parentHtml) {
          const parser = new DOMParser();
          const parentDoc = parser.parseFromString(parentHtml, "text/html");

          let indexList = parentDoc.querySelector(".woosh-dynamic-indexer-list");
          if (!indexList) {
            const editableBlock =
              parentDoc.querySelector("block-editor") || parentDoc.querySelector("main");
            if (editableBlock) {
              indexList = parentDoc.createElement("ul");
              indexList.className = "woosh-dynamic-indexer-list";
              editableBlock.appendChild(indexList);
            }
          }

          if (indexList) {
            const normParent = normalizeSiteRelativePath(parentPath);
            const normCurrent = normalizeSiteRelativePath(currentPath);
            const parentDir = normParent.includes("/")
              ? normParent.slice(0, normParent.lastIndexOf("/") + 1)
              : "";
            let relLinkHref;
            if (!parentDir) {
              relLinkHref = `./${normCurrent}`;
            } else if (normCurrent.startsWith(parentDir)) {
              relLinkHref = `./${normCurrent.slice(parentDir.length)}`;
            } else {
              relLinkHref = `/${normCurrent}`;
            }
            const relLinkNoDot = relLinkHref.startsWith("./")
              ? relLinkHref.slice(2)
              : relLinkHref;

            const existingLink = Array.from(indexList.querySelectorAll("a")).find((a) => {
              const href = a.getAttribute("href");
              return (
                href === relLinkHref ||
                href === relLinkNoDot ||
                href === `/${normCurrent}`
              );
            });

            if (!existingLink) {
              const li = parentDoc.createElement("li");
              const anchor = parentDoc.createElement("a");
              anchor.setAttribute("href", relLinkHref);
              anchor.textContent = pageTitle;
              li.appendChild(parentDoc.createTextNode(" "));
              li.appendChild(anchor);
              li.appendChild(parentDoc.createTextNode(" "));
              indexList.appendChild(li);

              const finalParentHtml = "<!DOCTYPE html>\n" + parentDoc.documentElement.outerHTML;
              const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
              await saveFileSmart(parentPath, finalParentHtml, parentPath.split("/").pop(), types, {
                kind: "index",
                isDependent: true,
              });
            }
          }
        }
      }

      // 3. Serialize and persist current page
      let html = await this._getCleanHTML();
      const serialized = await this._emitLifecycleEvent(
        WOOSH_EVENTS.SERIALIZED,
        {
          action: "publish",
          path: currentPath,
          html,
          renderOriginal,
          setHtml: (nextHtml) => {
            if (typeof nextHtml === "string") html = nextHtml;
          },
        },
        { cancelable: true }
      );
      if (!serialized.notCanceled) return false;

      const suggestedName = this.getSuggestedFilename();
      const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
      const saveRes = await saveFileSmart(currentPath, html, suggestedName, types, {
        kind: "page",
      });

      // 4. Update Sitemap & feeds
      await generateSitemap();
      this._updatePendingBadge();
      emitWooshEvent(WOOSH_EVENTS.SITEMAP_GENERATED, { path: currentPath });

      await this._emitLifecycleEvent(WOOSH_EVENTS.AFTER_PUBLISH, {
        path: currentPath,
        upHref,
        savedDirectly: Boolean(saveRes?.savedDirectly),
        handle: saveRes?.handle || null,
        html,
        renderOriginal,
        config,
        onlineChangeCheck: null,
        onlineCheckPromise,
      });

      const batchFiles = endGitPersistBatch();
      const commitResults = [];
      await this._emitLifecycleEvent(WOOSH_EVENTS.PERSIST_COMMIT, {
        action: "promote-draft",
        path: currentPath,
        html,
        batchFiles,
        renderOriginal,
        config,
        results: commitResults,
        reportWarning: (phase, message) => warnings.push({ phase, message }),
      });

      this.markClean();
      await this._reconcilePersistCommitPending(commitResults, batchFiles);
      this._updatePendingBadge();

      const gitPromotedInfo = commitResults.find((r) => r.target === "git")?.info || null;
      const cfPromotedInfo = commitResults.find((r) => r.target === "cf")?.info || null;

      if (warnings.length > 0) {
        this.showFlash(cmt("flash.draftWarn", { count: warnings.length }), true);
      } else if (cfPromotedInfo && gitPromotedInfo) {
        this.showFlash(
          cmt("flash.draftCfGit", { count: gitPromotedInfo.filesCommitted })
        );
      } else if (gitPromotedInfo) {
        this.showFlash(
          cmt("flash.draftGit", { count: gitPromotedInfo.filesCommitted })
        );
      } else if (cfPromotedInfo) {
        this.showFlash(cmt("flash.draftCf"));
      } else {
        this.showFlash(cmt("flash.draftLocal"));
      }

      return true;
    } catch (err) {
      console.error("Draft promotion failed:", err);
      this.showFlash(cmt("flash.draftFailed", { error: err.message }), true);
      return false;
    } finally {
      endGitPersistBatch();
      if (this._activeWarnings === warnings) {
        this._activeWarnings = null;
      }
    }
  }

  /**
   * Clears pending-change entries only for paths settled by ALL remote commit targets that executed.
   * @private
   */
  async _reconcilePersistCommitPending(commitResults, batchFiles) {
    if (!Array.isArray(commitResults) || commitResults.length === 0) return;
    const { removePendingChanges } = await import("../../lib/persistStore.js");
    const hasFailedTarget = commitResults.some((r) => r && r.ok === false);
    if (hasFailedTarget) {
      // Only clear paths explicitly confirmed by every active target
      const activeSets = commitResults
        .filter((r) => Array.isArray(r?.succeededPaths))
        .map((r) => new Set(r.succeededPaths.map((p) => normalizeSiteRelativePath(p))));
      if (activeSets.length === 0) return;
      const candidates = (batchFiles || []).map((f) => normalizeSiteRelativePath(f.path));
      const settled = candidates.filter((p) => activeSets.every((s) => s.has(p)));
      if (settled.length > 0) {
        await removePendingChanges(settled);
      }
      return;
    }
    const succeededSets = commitResults
      .filter((r) => Array.isArray(r?.succeededPaths) && r.succeededPaths.length > 0)
      .map((r) => new Set(r.succeededPaths.map((p) => normalizeSiteRelativePath(p))));
    if (succeededSets.length === 0) return;
    const allPaths = Array.from(succeededSets[0]);
    const settled = allPaths.filter((p) => succeededSets.every((s) => s.has(p)));
    if (settled.length > 0) {
      await removePendingChanges(settled);
    }
  }

  /**
   * Initializes pointer/touch drag movement and persisted viewport positioning for `#woosh-toolbar`.
   */
  initDragging() {
    const toolbar = this._id("woosh-toolbar");
    const toggleBtn = this._id("woosh-toggle-btn");
    if (!toolbar || !toggleBtn) return;

    const HOLD_MOVE_DELAY_MS = 180;
    const DRAG_THRESHOLD_PX = 6;

    const applySavedPosition = () => {
      try {
        const savedPos = wooshStore.getItem("toolbarPos");
        if (savedPos && typeof savedPos.x === "number" && typeof savedPos.y === "number") {
          const width = toolbar.offsetWidth || 120;
          const height = toolbar.offsetHeight || 50;
          const maxX = Math.max(10, window.innerWidth - width - 10);
          const maxY = Math.max(10, window.innerHeight - height - 10);
          const clampedX = Math.max(10, Math.min(maxX, savedPos.x));
          const clampedY = Math.max(10, Math.min(maxY, savedPos.y));
          toolbar.style.bottom = "auto";
          toolbar.style.left = `${clampedX}px`;
          toolbar.style.top = `${clampedY}px`;
          toolbar.style.transform = "none";
          toolbar.style.margin = "0";
        }
      } catch {}
    };

    this._cleanupDragListeners();
    applySavedPosition();
    this._resizeHandler = applySavedPosition;
    window.addEventListener("resize", this._resizeHandler);

    let activePointerId = null;

    const activateHoldDrag = () => {
      if (!this._isDragging || this._holdActivated) return;
      this._holdActivated = true;
      toggleBtn.classList.add("dragging");

      const rect = toolbar.getBoundingClientRect();
      this._initialX = rect.left;
      this._initialY = rect.top;

      toolbar.style.transition = "none";
      toolbar.style.bottom = "auto";
      toolbar.style.left = `${this._initialX}px`;
      toolbar.style.top = `${this._initialY}px`;
      toolbar.style.transform = "none";
      toolbar.style.margin = "0";
      document.body.style.userSelect = "none";

      if (activePointerId !== null && toggleBtn.setPointerCapture) {
        try {
          toggleBtn.setPointerCapture(activePointerId);
        } catch {}
      }
    };

    const onStart = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();

      if (this._holdTimer) {
        clearTimeout(this._holdTimer);
        this._holdTimer = null;
      }
      if (this._suppressClickTimer) {
        clearTimeout(this._suppressClickTimer);
        this._suppressClickTimer = null;
      }

      this._isDragging = true;
      this._hasMoved = false;
      this._holdActivated = false;
      this._suppressNextClick = false;
      activePointerId = e.pointerId !== undefined ? e.pointerId : null;

      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      this._startX = clientX;
      this._startY = clientY;

      this._holdTimer = setTimeout(() => {
        this._holdTimer = null;
        activateHoldDrag();
      }, HOLD_MOVE_DELAY_MS);
    };

    const onMove = (e) => {
      if (!this._isDragging) return;
      if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;

      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;

      const dist = Math.hypot(clientX - this._startX, clientY - this._startY);
      if (!this._holdActivated) {
        if (dist <= DRAG_THRESHOLD_PX) return;
        if (this._holdTimer) {
          clearTimeout(this._holdTimer);
          this._holdTimer = null;
        }
        activateHoldDrag();
      }

      if (e.cancelable && e.type === "touchmove") {
        e.preventDefault();
      }

      if (dist > 2) {
        this._hasMoved = true;
      }

      const maxX = Math.max(0, window.innerWidth - toolbar.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - toolbar.offsetHeight);
      const newX = Math.max(0, Math.min(maxX, this._initialX + (clientX - this._startX)));
      const newY = Math.max(0, Math.min(maxY, this._initialY + (clientY - this._startY)));

      toolbar.style.left = `${newX}px`;
      toolbar.style.top = `${newY}px`;
    };

    const onEnd = (e) => {
      if (this._holdTimer) {
        clearTimeout(this._holdTimer);
        this._holdTimer = null;
      }
      if (!this._isDragging) return;

      const didHoldOrMove = this._holdActivated || this._hasMoved;
      this._isDragging = false;
      this._holdActivated = false;
      toggleBtn.classList.remove("dragging");

      const pointerIdToRelease = e && e.pointerId !== undefined ? e.pointerId : activePointerId;
      if (pointerIdToRelease !== null && toggleBtn.releasePointerCapture) {
        try {
          toggleBtn.releasePointerCapture(pointerIdToRelease);
        } catch {}
      }
      activePointerId = null;

      toolbar.style.transition = "";
      document.body.style.userSelect = "";

      if (this._hasMoved) {
        try {
          const x = parseInt(toolbar.style.left, 10);
          const y = parseInt(toolbar.style.top, 10);
          if (!isNaN(x) && !isNaN(y)) {
            wooshStore.setItem("toolbarPos", { x, y });
          }
        } catch {}
      }

      if (didHoldOrMove) {
        this._suppressNextClick = true;
        this._suppressClickTimer = setTimeout(() => {
          this._suppressNextClick = false;
          this._hasMoved = false;
          this._suppressClickTimer = null;
        }, 300);
      }
    };

    if (window.PointerEvent) {
      toggleBtn.addEventListener("pointerdown", onStart);
    } else {
      toggleBtn.addEventListener("mousedown", onStart);
      toggleBtn.addEventListener("touchstart", onStart, { passive: true });
    }

    const addWindowDragListener = (eventName, handler, opts) => {
      window.addEventListener(eventName, handler, opts);
      this._dragWindowListeners.push([eventName, handler, opts]);
    };

    if (window.PointerEvent) {
      addWindowDragListener("pointermove", onMove);
      addWindowDragListener("pointerup", onEnd);
      addWindowDragListener("pointercancel", onEnd);
    } else {
      addWindowDragListener("mousemove", onMove);
      addWindowDragListener("touchmove", onMove, { passive: false });
      addWindowDragListener("mouseup", onEnd);
      addWindowDragListener("touchend", onEnd);
      addWindowDragListener("touchcancel", onEnd);
    }
  }

  /**
   * Renders a floating flash notification inside the CMS toolbar host.
   *
   * @param {string} msg
   * @param {boolean} [isError=false]
   * @param {{ label: string, callback: () => void }|null} [action=null]
   */
  showFlash(msg, isError = false, action = null) {
    const flash = this.$ui.flash;
    if (!flash) return;

    const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);
    flash.innerHTML = "";
    const icon = document.createElement("svg-icon");
    const iconName = isError ? "alert-circle" : action ? "rocket" : "checkmark-circle";
    icon.setAttribute("src", `${sysRoot}/ionicons/svg/${iconName}.svg`);
    icon.setAttribute("class", "icon");
    flash.appendChild(icon);

    const textNode = document.createElement("span");
    textNode.textContent = msg;
    flash.appendChild(textNode);

    if (action) {
      const btn = document.createElement("button");
      btn.textContent = action.label;
      btn.className = "woosh-flash-action";
      btn.onclick = (e) => {
        e.stopPropagation();
        action.callback();
        flash.classList.remove("visible");
      };
      flash.appendChild(btn);

      const closeBtn = document.createElement("button");
      closeBtn.className = "woosh-flash-close";
      closeBtn.innerHTML = `<svg-icon src="${sysRoot}/ionicons/svg/close.svg" class="icon"></svg-icon>`;
      closeBtn.onclick = () => flash.classList.remove("visible");
      flash.appendChild(closeBtn);
      flash.style.pointerEvents = "auto";
    } else {
      flash.style.pointerEvents = "none";
    }

    flash.className = "visible" + (isError ? " error" : "");
    clearTimeout(this._flashTimeout);
    if (!action) {
      this._flashTimeout = setTimeout(() => flash.classList.remove("visible"), 5000);
    }
  }

  /**
   * Marks the current page as having unsaved edits and broadcasts `woosh:dirty-change`.
   */
  markDirty() {
    if (!this.isDirty) {
      this.isDirty = true;
      this.$ui.dirtyDot?.classList.add("visible");
      emitWooshEvent("woosh:dirty-change", { wooshUi: this, isDirty: true });
    }
  }

  /**
   * Clears the dirty indicator and broadcasts `woosh:dirty-change`.
   */
  markClean() {
    if (this.isDirty) {
      this.isDirty = false;
      this.$ui.dirtyDot?.classList.remove("visible");
      emitWooshEvent("woosh:dirty-change", { wooshUi: this, isDirty: false });
    } else {
      this.isDirty = false;
      this.$ui.dirtyDot?.classList.remove("visible");
    }
  }

  async _getCleanHTML() {
    return getCleanHTML({
      isEditing: this._isEditing,
      renderOriginal: this.renderOriginal,
      $ui: this.$ui,
    });
  }

  _syncRoleUi() {
    const admin = isAdminMode();
    const social = isSocialMode();
    const role = admin ? "admin" : social ? "social" : "editor";
    const {
      toolbar,
      editBtn,
      undoBtn,
      redoBtn,
      sourceBtn,
      metaBtn,
      sitemapBtn,
      baseUrlBtn,
      formsBtn,
      aiBtn,
      uploadBtn,
      publishBtn,
      sriBtn,
      importBtn,
      downloadBtn,
      cloneBtn,
      deleteBtn,
      snapBtn,
    } = this.$ui;

    const setHidden = (el, shouldHide) => {
      if (!el) return;
      if (shouldHide) el.setAttribute("hidden", "");
      else el.removeAttribute("hidden");
    };

    if (toolbar) {
      toolbar.setAttribute("data-woosh-role", role);
    }

    const blockEnabled = isPluginEnabled("cms-block-editor");
    const pageActionsEnabled = isPluginEnabled("cms-page-actions");

    setHidden(editBtn, !blockEnabled);
    setHidden(undoBtn, !blockEnabled);
    setHidden(redoBtn, !blockEnabled);

    setHidden(sourceBtn, !admin || !isPluginEnabled("cms-source-studio"));
    setHidden(metaBtn, social || !isPluginEnabled("cms-meta-plugin"));
    setHidden(sitemapBtn, !isPluginEnabled("cms-sitemap-editor"));
    setHidden(baseUrlBtn, social || !isPluginEnabled("cms-base-url-editor"));
    setHidden(formsBtn, social || !isPluginEnabled("cms-form-editor"));
    setHidden(aiBtn, !isPluginEnabled("cms-ai-panel"));
    setHidden(uploadBtn, social || !isPluginEnabled("cms-asset-uploader"));
    setHidden(publishBtn, !isPluginEnabled("cms-cf-publisher"));
    setHidden(sriBtn, !isPluginEnabled("cms-sri-generator"));

    setHidden(importBtn, !pageActionsEnabled);
    setHidden(downloadBtn, !pageActionsEnabled);
    setHidden(cloneBtn, !pageActionsEnabled);
    setHidden(deleteBtn, !pageActionsEnabled);
    setHidden(snapBtn, !pageActionsEnabled);

    if (metaBtn && !social) {
      metaBtn.title = admin
        ? "Edit HTML <head> & Metadata (Admin Mode)"
        : "Edit Page Metadata (Editor Mode)";
    }
  }

  _syncUndoRedoButtons(state = null) {
    const resolved = state || this._getEditableContent()?.getHistoryState?.() || null;
    const { undoBtn, redoBtn } = this.$ui;
    if (!resolved) return;
    if (undoBtn) {
      undoBtn.disabled = !resolved.canUndo;
      undoBtn.title = resolved.undoCount > 1
        ? `${cmt("toolbar.undo.title")} (${resolved.undoCount - 1})`
        : cmt("toolbar.undo.title");
    }
    if (redoBtn) {
      redoBtn.disabled = !resolved.canRedo;
      redoBtn.title = resolved.redoCount > 0
        ? `${cmt("toolbar.redo.title")} (${resolved.redoCount})`
        : cmt("toolbar.redo.title");
    }
  }

  _syncPwaUi() {
    const state = getPwaState();
    const { installBtn, offlineBadge } = this.$ui;
    if (installBtn) {
      if (state.isInstalledStandalone) {
        installBtn.setAttribute("hidden", "");
      } else {
        installBtn.removeAttribute("hidden");
      }
    }
    if (offlineBadge) {
      if (state.isOnline) {
        offlineBadge.setAttribute("hidden", "");
      } else {
        offlineBadge.removeAttribute("hidden");
      }
    }
  }

  async _renderToolbarStagedPopover() {
    const body = this.$ui.stagedPopoverBody;
    if (!body) return;
    const items = await listStagedChangesWithMeta().catch(() => []);
    body.textContent = "";

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "padding: 12px; text-align: center; font-size: 12px; opacity: 0.75;";
      empty.textContent = cmt("toolbar.staged.empty");
      body.appendChild(empty);
      return;
    }

    for (const item of items) {
      const wrap = document.createElement("div");
      wrap.className = "woosh-cfw-item-wrap";

      const row = document.createElement("div");
      row.className = "woosh-cfw-checkrow";

      const pathSpan = document.createElement("span");
      pathSpan.className = "woosh-cfw-path";
      pathSpan.style.flex = "1 1 auto";
      pathSpan.textContent = item.urlPath || `/${item.path}`;
      pathSpan.title = item.path;

      const statusBadge = document.createElement("span");
      statusBadge.className = `woosh-status-pill woosh-status-pill--${item.status || "modified"}`;
      statusBadge.textContent = cmt(`publish.status.${item.status || "modified"}`);

      const bytes = Number(item.size || 0);
      const sizeSpan = document.createElement("span");
      sizeSpan.className = "woosh-cfw-size";
      sizeSpan.textContent = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;

      const diffBtn = document.createElement("button");
      diffBtn.type = "button";
      diffBtn.className = "woosh-btn";
      diffBtn.style.cssText = "min-height: 22px; padding: 2px 7px; font-size: 11px;";
      diffBtn.textContent = cmt("publish.diffBtn");

      const discardBtn = document.createElement("button");
      discardBtn.type = "button";
      discardBtn.className = "woosh-btn woosh-delete-btn";
      discardBtn.style.cssText = "min-height: 22px; padding: 2px 7px; font-size: 11px;";
      discardBtn.textContent = cmt("publish.discardBtn");

      const diffBox = document.createElement("div");
      diffBox.className = "woosh-diff-box";
      diffBox.setAttribute("hidden", "");

      diffBtn.addEventListener("click", async () => {
        const isHidden = diffBox.hasAttribute("hidden");
        if (!isHidden) {
          diffBox.setAttribute("hidden", "");
          diffBtn.textContent = cmt("publish.diffBtn");
          return;
        }
        diffBtn.textContent = cmt("publish.hideDiffBtn");
        diffBox.removeAttribute("hidden");
        diffBox.textContent = "...";
        const diffData = await getStagedDiffForPath(item.path).catch(() => null);
        diffBox.textContent = "";
        if (!diffData) return;
        if (diffData.status === "deleted") {
          const note = document.createElement("div");
          note.className = "woosh-diff-note";
          note.textContent = cmt("publish.deletedDiffNote");
          diffBox.appendChild(note);
        } else if (diffData.isBinary) {
          const note = document.createElement("div");
          note.className = "woosh-diff-note";
          note.textContent = cmt("publish.binaryDiffNote", {
            contentType: diffData.contentType || "application/octet-stream",
            size: diffData.size || 0,
          });
          diffBox.appendChild(note);
        } else if (Array.isArray(diffData.diff) && diffData.diff.length > 0) {
          for (const line of diffData.diff) {
            const el = document.createElement("span");
            el.className = `woosh-diff-line woosh-diff-line--${line.type}`;
            el.textContent = line.type === "add" ? `+ ${line.text}` : line.type === "del" ? `- ${line.text}` : line.text;
            diffBox.appendChild(el);
          }
        } else {
          const note = document.createElement("div");
          note.className = "woosh-diff-note";
          note.textContent = cmt("publish.noTextChanges");
          diffBox.appendChild(note);
        }
      });

      discardBtn.addEventListener("click", async () => {
        await discardStagedFile(item.path);
        this._updatePendingBadge();
        await this._renderToolbarStagedPopover();
        this.showFlash(cmt("publish.discardSuccess", { path: item.path }));
      });

      row.append(pathSpan, statusBadge, sizeSpan, diffBtn, discardBtn);
      wrap.append(row, diffBox);
      body.appendChild(wrap);
    }
  }

  _updatePendingBadge() {
    const count = getPendingChanges().length;
    const badge = this.$ui.pendingBadge;
    if (badge) {
      badge.textContent = String(count);
      if (count > 0) badge.removeAttribute("hidden");
      else badge.setAttribute("hidden", "");
    }
    const stagedBtn = this.$ui.stagedBtn;
    const stagedCount = this.$ui.stagedCount;
    if (stagedBtn && stagedCount) {
      stagedCount.textContent = String(count);
      if (count > 0) stagedBtn.removeAttribute("hidden");
      else {
        stagedBtn.setAttribute("hidden", "");
        this.$ui.stagedPopover?.setAttribute("hidden", "");
      }
    }
  }

  async _refreshUploadButtonState() {
    const uploadBtn = this.$ui.uploadBtn;
    if (!uploadBtn) return;
    try {
      const avail = await detectActiveAssetTargets();
      uploadBtn.disabled = !avail.hasAnyActive;
      if (avail.hasAnyActive) {
        const names = avail.activeIds.map((id) => avail.targets[id]?.label || id).join(", ");
        uploadBtn.title = cmt("toolbar.uploadTitle", {
          dir: getDefaultAssetDir("toolbar"),
          targets: names,
        });
      } else {
        uploadBtn.title = cmt("toolbar.uploadDisabled");
      }
    } catch {
      uploadBtn.disabled = true;
    }
  }

  _syncToggleButtonUi() {
    const { toolbar, toggleBtn, toggleIcon, toggleLabel } = this.$ui;
    if (!toolbar || !toggleBtn) return;
    const isReduced = toolbar.classList.contains("reduced");
    toggleBtn.classList.toggle("active", isReduced);
    if (toggleIcon) {
      const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);
      toggleIcon.setAttribute(
        "src",
        isReduced ? `${sysRoot}/ionicons/svg/eye.svg` : `${sysRoot}/ionicons/svg/eye-off.svg`
      );
    }
    if (toggleLabel) {
      toggleLabel.textContent = isReduced ? cmt("toolbar.toggle.show") : cmt("toolbar.toggle.hide");
    }
    toggleBtn.title = isReduced
      ? cmt("toolbar.toggle.showTitle")
      : cmt("toolbar.toggle.hideTitle");
    toggleBtn.setAttribute(
      "aria-label",
      isReduced ? cmt("toolbar.toggle.showAria") : cmt("toolbar.toggle.hideAria")
    );
  }

  _syncDraftIndicatorUi() {
    const isDraft = this._isDocumentDraft();
    const { draftBtn, publishBtn } = this.$ui;
    if (draftBtn) {
      if (isDraft) draftBtn.removeAttribute("hidden");
      else draftBtn.setAttribute("hidden", "");
      const draftTitle = cmt("toolbar.draft.title");
      draftBtn.title = draftTitle;
      draftBtn.setAttribute("aria-label", draftTitle);
    }
    if (publishBtn) {
      publishBtn.title = isDraft
        ? cmt("toolbar.publish.draftTitle")
        : cmt("toolbar.publish.title");
    }
  }

  _applyTranslations() {
    applyCmsTranslationsToRoot(this.shadowRoot);
    this._syncToggleButtonUi();
    this._refreshUploadButtonState();
    this._syncDraftIndicatorUi();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-ui")) {
  customElements.define("woosh-ui", WooshEngine);
}

registerWooshPlugin({
  id: "cms-woosh-engine",
  category: "engine",
  tagName: "woosh-ui",
  description: "Core CMS floating toolbar and DOM-event lifecycle coordinator.",
});
