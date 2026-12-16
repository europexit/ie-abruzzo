/**
 * @file PageActionsPlugin.js
 * @module woosh/cms/plugins/PageActionsPlugin
 * @description CMS Web Component plugin (`<woosh-page-actions>`) handling page-level
 * authoring workflows: New Page / Draft Creation (`Sister`/`Peer`/`Child`), Import HTML
 * (with LibreOffice/MS-Office cleanup), Download clean HTML, Delete marker creation,
 * and Snapshot Version naming via an inline modal (zero native `prompt`/`confirm` calls).
 *
 * @customElement woosh-page-actions
 * @listens woosh:open-page-creator
 * @listens woosh:trigger-import
 * @listens woosh:trigger-download
 * @listens woosh:trigger-delete
 * @listens woosh:open-snapshot-modal
 * @listens woosh:close-overlays
 * @fires woosh:before-create-page
 * @fires woosh:after-create-page
 * @fires woosh:before-import
 * @fires woosh:after-import
 * @fires woosh:before-download
 * @fires woosh:after-download
 * @fires woosh:before-delete
 * @fires woosh:after-delete
 * @fires woosh:request-clean-html
 * @fires woosh:content-dirty
 * @fires woosh:pending-updated
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import { saveFileSmart, downloadAsBlob, readFileFromDir, resolvePath } from "../../../lib/fileIO.js";
import {
  stageDeletionInOpfs,
  readLocalPersistedText,
  normalizeSiteRelativePath,
} from "../../../lib/persistStore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../../lib/dirStore.js";
import { generateSitemap } from "../../../lib/sitemap-generator.js";
import { cleanLibreOfficeHTML } from "../../lib/oocleanup.js";
import { OverlayManager } from "../../../lib/OverlayManager.js";
import { prepareLifecycleHooks } from "../../../lib/lifecycleRegistry.js";
import {
  computeDefaultNewPagePath,
  resolveNewPageTargetPath,
  resolveRelUpForNewPage,
  applyNewPageMetadataToDoc,
  rewriteUrlPathname,
} from "../../lib/pageCreatorCore.js";
import {
  appendCurrentPageCrumb,
  cleanBreadcrumbTitle,
  extractBreadcrumbItemsFromHtml,
  resolveBreadcrumbListFromRelUp,
  resolvePageItemUrl,
} from "../../lib/breadcrumbJsonLd.js";
import { loadSiteConfig, getSystemRootPrefix } from "../../../lib/siteConfigStore.js";
const SYS_ROOT = getSystemRootPrefix(null, import.meta.url);
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  isSocialMode,
  getSaveAsPublishedSetting,
} from "../../../engine/WooshBaseEngine.js";
import { fetchWithTimeout } from "../../../lib/net.js";
import {
  getEditableContent,
  getSuggestedFilename as deriveSuggestedFilename,
} from "../../../lib/utils.js";
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from "../../lib/cmsI18n.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

/**
 * Decoupled Page Actions Web Component (Create, Import, Download, Delete, Snapshots).
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class PageActionsPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._cloneManager = null;
    this._snapOverlay = null;
    this._deleteOverlay = null;
    this._pendingSnapTarget = null;
    this._pendingDeleteDetail = null;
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

  _getEditableContent() {
    return getEditableContent();
  }

  _getSuggestedFilename() {
    return deriveSuggestedFilename();
  }

  async _emitPhase(eventName, detail = {}, { cancelable = false } = {}) {
    const pending = [];
    const payload = {
      ...detail,
      waitUntil: (p) => {
        if (p && typeof p.then === "function") pending.push(Promise.resolve(p));
      },
    };
    const barrier = prepareLifecycleHooks(eventName, payload);
    const ev = new CustomEvent(eventName, {
      bubbles: true,
      composed: true,
      cancelable,
      detail: payload,
    });
    const notCanceled = document.dispatchEvent(ev);
    if (!notCanceled) {
      barrier.abort();
      return { notCanceled: false, warnings: [] };
    }
    const [, flushRes] = await Promise.all([Promise.allSettled(pending), barrier.flush()]);
    return { notCanceled: true, warnings: flushRes?.warnings || [] };
  }

  async _requestCleanHtml(action = "serialize", path = location.pathname) {
    let htmlPromise = null;
    emitWooshEvent(WOOSH_EVENTS.REQUEST_CLEAN_HTML, {
      action,
      path,
      setPromise: (p) => {
        htmlPromise = p;
      },
    });
    if (!htmlPromise) {
      throw new Error("WooshEngine is not active to serialize HTML.");
    }
    return htmlPromise;
  }

  _flashOfferLoad(targetUrl, message) {
    if (targetUrl === window.location.pathname) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: cmt("pageActions.currentPageSuffix", { message }),
      });
      return;
    }
    emitWooshEvent(WOOSH_EVENTS.FLASH, {
      message,
      action: {
        label: cmt("pageActions.loadPageBtn"),
        callback: () => {
          window.location.href = targetUrl;
        },
      },
    });
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';
        .woosh-clone-hint {
          margin-top: 6px;
          font-size: 0.82rem;
          line-height: 1.45;
          color: var(--text-alt, #3b5946);
          word-break: break-word;
        }
        .woosh-clone-warning {
          margin-top: 8px;
          padding: 10px 12px;
          border-radius: 8px;
          border: 1px solid var(--warning, #b45309);
          background: rgba(245, 158, 11, 0.12);
          color: var(--text-main, #23382b);
          font-size: 0.84rem;
          line-height: 1.45;
        }
        .woosh-clone-error {
          margin-top: 10px;
          padding: 10px 12px;
          border-radius: 8px;
          border: 1px solid var(--danger, #b91c1c);
          background: rgba(220, 38, 38, 0.1);
          color: var(--danger, #b91c1c);
          font-size: 0.85rem;
          line-height: 1.45;
        }
        .woosh-pa-overlay {
          position: relative;
          z-index: auto;
          width: 100%;
          background: var(--surface-soft, #eaf3ed);
          display: none;
          align-items: flex-start;
          justify-content: center;
          padding: 14px 16px;
        }
        .woosh-pa-overlay.visible {
          display: flex;
        }
        .woosh-pa-card {
          background: var(--background-alt);
          color: var(--text-main);
          border: 1px solid var(--border);
          border-radius: 12px;
          padding: 16px 18px;
          width: min(500px, 100%);
          margin: 0 auto;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
        }
        [hidden] {
          display: none !important;
        }
      </style>

      <input type="file" id="woosh-import-input" accept=".html,.htm" style="display: none;">

      <!-- CREATE NEW PAGE MODAL -->
      <div id="woosh-clone-overlay" hidden>
        <div id="woosh-clone-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.75rem;">
            <h2 style="margin: 0;"><svg-icon src="${SYS_ROOT}/ionicons/svg/add-circle.svg" class="icon"></svg-icon> <span data-cms-i18n="pageActions.clone.title">Create New Page</span></h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-clone-close-btn" title="Close" aria-label="Close" data-cms-i18n-title="common.close" data-cms-i18n-aria-label="common.close" style="min-height: 26px; min-width: 26px; padding: 2px 7px; font-size: 12px; border-radius: 6px;">✕</button>
          </div>
          <div class="woosh-form-group">
            <label for="woosh-clone-filename" data-cms-i18n="pageActions.clone.pathLabel">Path / Filename</label>
            <input type="text" id="woosh-clone-filename" placeholder="e.g. /docs/new-page or new-page.html" data-cms-i18n-placeholder="pageActions.clone.pathPlaceholder">
            <div id="woosh-clone-target-hint" class="woosh-clone-hint"></div>
          </div>
          <div class="woosh-form-group">
            <label for="woosh-clone-relup" data-cms-i18n-html="pageActions.clone.relupLabelHtml">Parent Link (<code>link rel="up"</code>)</label>
            <select id="woosh-clone-relup">
              <option value="sibling" data-cms-i18n="pageActions.clone.relupSibling">Same as current page (sibling)</option>
              <option value="child" data-cms-i18n="pageActions.clone.relupChild">Current page (child)</option>
              <option value="none" data-cms-i18n="pageActions.clone.relupNone">None (set manually later)</option>
            </select>
            <div id="woosh-clone-relup-info" class="woosh-clone-hint"></div>
          </div>
          <div id="woosh-clone-error" class="woosh-clone-error" hidden></div>
          <div id="woosh-clone-status-hint" class="woosh-clone-hint" style="margin-top: 8px;"></div>
          <div id="woosh-clone-actions" style="margin-top: 12px; display: flex; gap: 8px; justify-content: flex-end;">
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-clone-cancel" data-cms-i18n="common.cancel">Cancel</button>
            <button type="button" class="woosh-btn active woosh-overlay-apply" id="woosh-clone-confirm" data-cms-i18n="pageActions.clone.confirm">Create Draft Page</button>
          </div>
        </div>
      </div>

      <!-- SNAPSHOT LABEL MODAL -->
      <div id="woosh-snap-overlay" class="woosh-pa-overlay" hidden>
        <div id="woosh-snap-modal" class="woosh-pa-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <h2 style="margin:0;font-size:1.02rem;color:var(--text-h);"><svg-icon src="${SYS_ROOT}/ionicons/svg/camera.svg" class="icon"></svg-icon> <span data-cms-i18n="pageActions.snap.title">Save Version Snapshot</span></h2>
            <button type="button" class="woosh-btn" id="woosh-snap-close-btn" aria-label="Close" data-cms-i18n-aria-label="common.close" style="min-height:26px;min-width:26px;padding:2px 7px;font-size:12px;border-radius:6px;">✕</button>
          </div>
          <div class="woosh-form-group">
            <label for="woosh-snap-label" data-cms-i18n="pageActions.snap.label">Snapshot Label</label>
            <input type="text" id="woosh-snap-label" placeholder="Version label" data-cms-i18n-placeholder="pageActions.snap.placeholder">
          </div>
          <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
            <button type="button" class="woosh-btn" id="woosh-snap-cancel" data-cms-i18n="common.cancel">Cancel</button>
            <button type="button" class="woosh-btn active" id="woosh-snap-confirm" data-cms-i18n="pageActions.snap.confirm">Save Snapshot</button>
          </div>
        </div>
      </div>

      <!-- DELETE PAGE CONFIRMATION MODAL -->
      <div id="woosh-delete-overlay" class="woosh-pa-overlay" hidden>
        <div id="woosh-delete-modal" class="woosh-pa-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <h2 style="margin:0;font-size:1.02rem;color:var(--danger);"><svg-icon src="${SYS_ROOT}/ionicons/svg/trash.svg" class="icon"></svg-icon> <span data-cms-i18n="pageActions.delete.title">Mark Page for Deletion</span></h2>
            <button type="button" class="woosh-btn" id="woosh-delete-close-btn" aria-label="Close" data-cms-i18n-aria-label="common.close" style="min-height:26px;min-width:26px;padding:2px 7px;font-size:12px;border-radius:6px;">✕</button>
          </div>
          <p id="woosh-delete-prompt" style="margin:0 0 12px 0;font-size:0.86rem;line-height:1.45;"></p>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button type="button" class="woosh-btn" id="woosh-delete-cancel" data-cms-i18n="common.cancel">Cancel</button>
            <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-delete-confirm" data-cms-i18n="pageActions.delete.confirm">Mark for Deletion</button>
          </div>
        </div>
      </div>

      <!-- SOCIAL IMPORT WARNING CONFIRMATION MODAL -->
      <div id="woosh-social-import-overlay" class="woosh-pa-overlay" hidden>
        <div id="woosh-social-import-modal" class="woosh-pa-card" role="dialog" aria-labelledby="woosh-social-import-title">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <h2 id="woosh-social-import-title" style="margin:0;font-size:1.02rem;color:var(--warning);display:flex;align-items:center;gap:7px;"><svg-icon src="${SYS_ROOT}/ionicons/svg/warning.svg" class="icon"></svg-icon> <span data-cms-i18n="pageActions.socialImport.title">Replace Content with Import</span></h2>
            <button type="button" class="woosh-btn" id="woosh-social-import-close-btn" aria-label="Close" data-cms-i18n-aria-label="common.close" style="min-height:26px;min-width:26px;padding:2px 7px;font-size:12px;border-radius:6px;">✕</button>
          </div>
          <p style="margin:0 0 12px 0;font-size:0.86rem;line-height:1.45;" data-cms-i18n-html="pageActions.socialImport.bodyHtml">Importing an HTML file will <strong>substitute the entire content</strong> of this post (body, top image, and attachments) with the imported document. You can undo immediately afterward if needed.</p>
          <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
            <button type="button" class="woosh-btn" id="woosh-social-import-cancel" data-cms-i18n="common.cancel">Cancel</button>
            <button type="button" class="woosh-btn active" id="woosh-social-import-confirm" data-cms-i18n="pageActions.socialImport.confirm">Proceed &amp; Choose File</button>
          </div>
        </div>
      </div>
    `;
    applyCmsTranslationsToRoot(this.shadowRoot);
    syncCmsThemeNow(this);
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const importInput = id("woosh-import-input");
    const cloneOverlay = id("woosh-clone-overlay");
    const cloneModal = id("woosh-clone-modal");
    const cloneFilename = id("woosh-clone-filename");
    const cloneRelUp = id("woosh-clone-relup");
    const cloneTargetHint = id("woosh-clone-target-hint");
    const cloneRelUpInfo = id("woosh-clone-relup-info");
    const cloneError = id("woosh-clone-error");
    const cloneStatusHint = id("woosh-clone-status-hint");
    const cloneConfirm = id("woosh-clone-confirm");

    const syncCreateModeUi = () => {
      const saveAsPublished = getSaveAsPublishedSetting();
      if (cloneConfirm) {
        cloneConfirm.textContent = saveAsPublished
          ? cmt("pageActions.clone.confirmPublished")
          : cmt("pageActions.clone.confirm");
      }
      if (cloneStatusHint) {
        cloneStatusHint.textContent = saveAsPublished
          ? cmt("pageActions.clone.modeHintPublished")
          : cmt("pageActions.clone.modeHintDraft");
      }
    };

    if (cloneModal) {
      cloneModal.addEventListener("mousedown", (e) => e.stopPropagation());
      cloneModal.addEventListener("click", (e) => e.stopPropagation());
    }

    const showCloneError = (msg) => {
      if (!cloneError) return;
      if (msg) {
        cloneError.textContent = msg;
        cloneError.removeAttribute("hidden");
      } else {
        cloneError.textContent = "";
        cloneError.setAttribute("hidden", "");
      }
    };

    const getCurrentUpMeta = () => {
      const upEl = document.head.querySelector('link[rel~="up"]');
      return {
        currentUpHref: upEl?.getAttribute("href")?.trim() || "",
        currentUpTitle: upEl?.getAttribute("title")?.trim() || "",
        currentTitle: document.title?.trim() || "",
      };
    };

    const updateClonePreview = () => {
      const resolvedPath = resolveNewPageTargetPath(
        cloneFilename?.value || "",
        location.pathname
      );

      if (cloneTargetHint) {
        if (resolvedPath.ok) {
          cloneTargetHint.textContent = cmt("pageActions.clone.targetHint", {
            path: resolvedPath.targetPath,
          });
          cloneTargetHint.style.color = "";
        } else {
          cloneTargetHint.textContent = resolvedPath.error || "";
          cloneTargetHint.style.color = "var(--danger, #b91c1c)";
        }
      }

      if (cloneRelUpInfo) {
        const { currentUpHref, currentUpTitle, currentTitle } = getCurrentUpMeta();
        const relUpMode = cloneRelUp?.value || "sibling";
        const upInfo = resolveRelUpForNewPage({
          relUpMode,
          currentPathname: location.pathname,
          currentUpHref,
          currentUpTitle,
          currentTitle,
          targetPath: resolvedPath.ok ? resolvedPath.targetPath : "",
        });

        if (upInfo.warning) {
          cloneRelUpInfo.className = "woosh-clone-warning";
          const warningText =
            relUpMode === "none"
              ? cmt("pageActions.clone.relupWarnNone")
              : cmt("pageActions.clone.relupWarnMissing");
          cloneRelUpInfo.textContent = `⚠️ ${warningText}`;
        } else {
          cloneRelUpInfo.className = "woosh-clone-hint";
          cloneRelUpInfo.textContent = cmt("pageActions.clone.relupWillSet", {
            href: upInfo.href,
            titleAttr: upInfo.title ? ` title="${upInfo.title}"` : "",
          });
        }
      }
    };

    cloneFilename?.addEventListener("input", () => {
      showCloneError("");
      updateClonePreview();
    });
    cloneRelUp?.addEventListener("change", () => {
      showCloneError("");
      updateClonePreview();
    });

    const submitOnEnter = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        cloneConfirm?.click();
      }
    };
    cloneFilename?.addEventListener("keydown", submitOnEnter);
    cloneRelUp?.addEventListener("keydown", submitOnEnter);

    this._cloneManager = new OverlayManager(cloneOverlay, {
      dockId: "page-creator",
      closeOnBackdrop: false,
      onOpen: () => {
        if (cloneFilename) {
          cloneFilename.value = computeDefaultNewPagePath(location.pathname);
        }
        if (cloneRelUp) {
          cloneRelUp.value = "sibling";
        }
        showCloneError("");
        syncCreateModeUi();
        updateClonePreview();
        requestAnimationFrame(() => {
          cloneFilename?.focus();
          cloneFilename?.select();
        });
      },
      onApply: async () => {
        const resolved = resolveNewPageTargetPath(
          cloneFilename?.value || "",
          location.pathname
        );
        if (!resolved.ok) {
          showCloneError(resolved.error || cmt("pageActions.clone.invalidPath"));
          cloneFilename?.focus();
          return false;
        }
        showCloneError("");
        const ok = await this._createDraftPage({
          targetPath: resolved.targetPath,
          relUpMode: cloneRelUp?.value || "sibling",
          onError: (msg) => showCloneError(msg),
        });
        return ok;
      },
    });

    // ── Snapshot Modal ──
    const snapOverlay = id("woosh-snap-overlay");
    const snapInput = id("woosh-snap-label");
    const finalizeHideSnap = () => {
      if (snapOverlay) {
        snapOverlay.classList.remove("visible");
        snapOverlay.setAttribute("hidden", "");
      }
      this._pendingSnapTarget = null;
    };
    const closeSnap = (opts = {}) => {
      const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
      if (!_fromDock) {
        closeTopPanel("snap-modal", {
          immediate,
          restoreScroll: skipScrollRestore ? false : true,
          onFinalizeHide: finalizeHideSnap,
        });
      } else {
        finalizeHideSnap();
      }
    };
    const openSnap = (target) => {
      this._pendingSnapTarget = target || this._getEditableContent();
      if (!this._pendingSnapTarget?.saveVersion) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("pageActions.snap.noEditor"),
          isError: true,
        });
        return;
      }
      if (snapInput) snapInput.value = `${cmt("pageActions.snap.defaultPrefix")} ${new Date().toLocaleString()}`;
      if (snapOverlay) {
        snapOverlay.removeAttribute("hidden");
        snapOverlay.classList.add("visible");
        requestTopPanelOpen({
          id: "snap-modal",
          onClose: (opts) => closeSnap({ ...(opts || {}), _fromDock: true }),
          onFinalizeHide: finalizeHideSnap,
        });
        requestAnimationFrame(() => snapInput?.select());
      }
    };
    id("woosh-snap-close-btn")?.addEventListener("click", () => closeSnap());
    id("woosh-snap-cancel")?.addEventListener("click", () => closeSnap());
    id("woosh-snap-confirm")?.addEventListener("click", () => {
      const label =
        snapInput?.value?.trim() || `${cmt("pageActions.snap.defaultPrefix")} ${new Date().toLocaleString()}`;
      this._pendingSnapTarget?.saveVersion?.(label);
      closeSnap();
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: cmt("pageActions.snap.saved", { label }),
      });
    });

    // ── Delete Confirmation Modal ──
    const deleteOverlay = id("woosh-delete-overlay");
    const deletePrompt = id("woosh-delete-prompt");
    const finalizeHideDelete = () => {
      if (deleteOverlay) {
        deleteOverlay.classList.remove("visible");
        deleteOverlay.setAttribute("hidden", "");
      }
      this._pendingDeleteDetail = null;
    };
    const closeDelete = (opts = {}) => {
      const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
      if (!_fromDock) {
        closeTopPanel("delete-confirm", {
          immediate,
          restoreScroll: skipScrollRestore ? false : true,
          onFinalizeHide: finalizeHideDelete,
        });
      } else {
        finalizeHideDelete();
      }
    };
    const openDeleteConfirm = (detail) => {
      const currentName = detail?.suggestedFilename || this._getSuggestedFilename();
      this._pendingDeleteDetail = { currentName, renderOriginal: detail?.renderOriginal ?? true };
      if (deletePrompt) {
        deletePrompt.textContent = cmt("pageActions.delete.prompt", { name: currentName });
      }
      if (deleteOverlay) {
        deleteOverlay.removeAttribute("hidden");
        deleteOverlay.classList.add("visible");
        requestTopPanelOpen({
          id: "delete-confirm",
          onClose: (opts) => closeDelete({ ...(opts || {}), _fromDock: true }),
          onFinalizeHide: finalizeHideDelete,
        });
      }
    };
    id("woosh-delete-close-btn")?.addEventListener("click", () => closeDelete());
    id("woosh-delete-cancel")?.addEventListener("click", () => closeDelete());
    id("woosh-delete-confirm")?.addEventListener("click", async () => {
      const ctx = this._pendingDeleteDetail;
      closeDelete();
      if (ctx) await this._executeDeleteMarker(ctx);
    });

    // ── Social Import Warning Modal ──
    const socialImportOverlay = id("woosh-social-import-overlay");
    const finalizeHideSocialImport = () => {
      if (socialImportOverlay) {
        socialImportOverlay.classList.remove("visible");
        socialImportOverlay.setAttribute("hidden", "");
      }
    };
    const closeSocialImport = (opts = {}) => {
      const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
      if (!_fromDock) {
        closeTopPanel("social-import-confirm", {
          immediate,
          restoreScroll: skipScrollRestore ? false : true,
          onFinalizeHide: finalizeHideSocialImport,
        });
      } else {
        finalizeHideSocialImport();
      }
    };
    const openSocialImportConfirm = () => {
      if (socialImportOverlay) {
        socialImportOverlay.removeAttribute("hidden");
        socialImportOverlay.classList.add("visible");
        requestTopPanelOpen({
          id: "social-import-confirm",
          onClose: (opts) => closeSocialImport({ ...(opts || {}), _fromDock: true }),
          onFinalizeHide: finalizeHideSocialImport,
        });
        requestAnimationFrame(() => id("woosh-social-import-cancel")?.focus());
      }
    };
    id("woosh-social-import-close-btn")?.addEventListener("click", () => closeSocialImport());
    id("woosh-social-import-cancel")?.addEventListener("click", () => closeSocialImport());
    id("woosh-social-import-confirm")?.addEventListener("click", () => {
      closeSocialImport({ immediate: true });
      importInput?.click();
    });

    // ── Import HTML Handler ──
    importInput?.addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        let cleaned = cleanLibreOfficeHTML(text);
        const beforeImport = await this._emitPhase(
          WOOSH_EVENTS.BEFORE_IMPORT,
          {
            file,
            rawHtml: text,
            cleanedHtml: cleaned,
            setCleanedHtml: (nextHtml) => {
              if (typeof nextHtml === "string") cleaned = nextHtml;
            },
          },
          { cancelable: true }
        );
        if (!beforeImport.notCanceled) {
          importInput.value = "";
          return;
        }

        const content = this._getEditableContent();
        if (content) {
          content.innerHTML = cleaned;
          content.pushSnapshot?.();
        }
        emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "import" });
        await this._emitPhase("woosh:after-import", {
          file,
          html: cleaned,
          target: content,
        });
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message:
            beforeImport.warnings.length > 0
              ? cmt("pageActions.import.warn", { count: beforeImport.warnings.length })
              : cmt("pageActions.import.ok"),
          isError: beforeImport.warnings.length > 0,
        });
      } catch (err) {
        console.error("Import error:", err);
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("pageActions.import.failed", { error: err.message }),
          isError: true,
        });
      } finally {
        importInput.value = "";
      }
    });

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_PAGE_CREATOR, () => this._cloneManager?.open()),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_IMPORT, () => {
        if (isSocialMode()) {
          openSocialImportConfirm();
        } else {
          importInput?.click();
        }
      }),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_DOWNLOAD, (e) => this._downloadCleanPage(e.detail || {})),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_DELETE, (e) => openDeleteConfirm(e.detail || {})),
      onWooshEvent("woosh:open-snapshot-modal", (e) => openSnap(e.detail?.target)),
      onWooshEvent("woosh:close-overlays", () => {
        this._cloneManager?.close();
        closeSnap();
        closeDelete();
        closeSocialImport();
      }),
      onWooshEvent(WOOSH_EVENTS.SAVE_AS_PUBLISHED_CHANGE, () => {
        syncCreateModeUi();
      }),
      onCmsLocaleChange(() => {
        applyCmsTranslationsToRoot(this.shadowRoot);
        syncCreateModeUi();
        if (cloneOverlay && !cloneOverlay.hidden) {
          updateClonePreview();
        }
        if (deleteOverlay && !deleteOverlay.hidden && this._pendingDeleteDetail && deletePrompt) {
          deletePrompt.textContent = cmt("pageActions.delete.prompt", {
            name: this._pendingDeleteDetail.currentName,
          });
        }
      })
    );
  }

  async _downloadCleanPage(detail) {
    try {
      const filename = detail.filename || this._getSuggestedFilename();
      const renderOriginal = detail.renderOriginal ?? true;

      const beforeDownload = await this._emitPhase(
        WOOSH_EVENTS.BEFORE_DOWNLOAD,
        { path: location.pathname, filename, renderOriginal },
        { cancelable: true }
      );
      if (!beforeDownload.notCanceled) return;

      const { html, notCanceled } = await this._requestCleanHtml("download", location.pathname);
      if (!notCanceled) return;

      downloadAsBlob(html, filename);
      await this._emitPhase(WOOSH_EVENTS.AFTER_DOWNLOAD, {
        path: location.pathname,
        filename,
        html,
        renderOriginal,
      });

      const downloadMsg =
        beforeDownload.warnings.length > 0
          ? cmt("pageActions.download.warn", {
              filename,
              count: beforeDownload.warnings.length,
            })
          : cmt("pageActions.download.ok", { filename });
      this._flashOfferLoad(filename, downloadMsg);
    } catch (err) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: cmt("pageActions.download.failed", { error: err.message }),
        isError: true,
      });
    }
  }

  async _canLoadTargetLocally(targetPath, targets = []) {
    if (
      targets.some((t) =>
        ["opfs", "sw-cache"].includes(t)
      )
    ) {
      return true;
    }
    if (typeof fetch === "function") {
      try {
        const res = await fetchWithTimeout(targetPath, { method: "HEAD", cache: "no-store", timeoutMs: 3000 });
        if (res.ok) return true;
      } catch {
        // Ignore network check error
      }
    }
    return targets.includes("fsapi");
  }

  async _createDraftPage({ targetPath, relUpMode = "sibling", onError = null }) {
    if (!targetPath) return false;

    const upEl = document.head.querySelector('link[rel~="up"]');
    const currentUpHref = upEl?.getAttribute("href")?.trim() || "";
    const currentUpTitle = upEl?.getAttribute("title")?.trim() || "";
    const currentTitle = document.title?.trim() || "";

    const relUpInfo = resolveRelUpForNewPage({
      relUpMode,
      currentPathname: location.pathname,
      currentUpHref,
      currentUpTitle,
      currentTitle,
      targetPath,
    });

    try {
      const beforeCreate = await this._emitPhase(
        WOOSH_EVENTS.BEFORE_CREATE_PAGE,
        {
          targetPath,
          title: currentTitle,
          relUpMode,
          locationType: relUpMode,
          relUpHref: relUpInfo.href,
          relUpTitle: relUpInfo.title,
        },
        { cancelable: true }
      );
      if (!beforeCreate.notCanceled) return false;

      const { html: templateHtml, notCanceled } = await this._requestCleanHtml(
        "create-page",
        targetPath
      );
      if (!notCanceled) return false;

      const doc = new DOMParser().parseFromString(templateHtml, "text/html");
      const siteConfig = await loadSiteConfig().catch(() => null);
      const existingCanonical = doc.head.querySelector('link[rel="canonical"]')?.getAttribute("href") || "";
      const targetPageUrl = resolvePageItemUrl({
        canonical: existingCanonical ? rewriteUrlPathname(existingCanonical, targetPath) : "",
        siteConfig,
        pathname: targetPath,
      });
      const draftTitle =
        cleanBreadcrumbTitle(doc.title || currentTitle) ||
        targetPath.split("/").pop().replace(/\.[^./]+$/, "") ||
        "New Page";

      let breadcrumbItems = null;
      let breadcrumbWarning = "";
      if (relUpMode === "none") {
        breadcrumbItems = [];
      } else if (relUpMode === "child") {
        const liveItems = extractBreadcrumbItemsFromHtml(
          Array.from(document.head.querySelectorAll('script[type="application/ld+json"]:not(#woosh-global-jsonld)'))
            .map((s) => `<script type="application/ld+json">${s.textContent || ""}</script>`)
            .join("\n")
        );
        if (liveItems.length > 0) {
          breadcrumbItems = appendCurrentPageCrumb(liveItems, {
            currentTitle: draftTitle,
            currentUrl: targetPageUrl,
            currentOrigin: window.location.origin,
          });
        } else {
          breadcrumbItems = [];
          breadcrumbWarning = cmt("pageActions.clone.breadcrumbWarnCurrentMissing");
        }
      } else if (relUpInfo.href) {
        const res = await resolveBreadcrumbListFromRelUp({
          upHref: relUpInfo.href,
          upTitle: relUpInfo.title,
          currentTitle: draftTitle,
          currentUrl: targetPageUrl,
          currentPathname: targetPath,
          currentOrigin: window.location.origin,
        });
        if (res.ok) {
          breadcrumbItems = res.items;
        } else {
          breadcrumbItems = [];
        }
        if (res.warning) {
          breadcrumbWarning = res.warning;
        }
      }

      const saveAsPublished = getSaveAsPublishedSetting();
      const targetStatus = saveAsPublished ? "published" : "draft";

      applyNewPageMetadataToDoc(doc, {
        targetPath,
        relUpHref: relUpInfo.href,
        relUpTitle: relUpInfo.title,
        breadcrumbItems,
        status: targetStatus,
      });

      const finalTitle = doc.title?.trim() || currentTitle;
      const finalDesc =
        doc.head.querySelector('meta[name="description"]')?.getAttribute("content") || "";
      const finalHtml = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
      const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];

      const saveRes = await saveFileSmart(
        targetPath,
        finalHtml,
        targetPath.split("/").pop(),
        types,
        { kind: "page" }
      );

      if (saveAsPublished) {
        if (relUpInfo.href) {
          await this._syncExistingParentIndexList({
            upHref: relUpInfo.href,
            targetPath,
            pageTitle: finalTitle || targetPath.split("/").pop(),
          });
        }
        await generateSitemap({
          path: targetPath,
          title: finalTitle || targetPath.split("/").pop(),
          description: finalDesc,
          isRoot: !relUpInfo.href,
          status: "published",
        });
      }

      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, { path: targetPath });

      await this._emitPhase(WOOSH_EVENTS.AFTER_CREATE_PAGE, {
        targetPath,
        title: finalTitle,
        status: targetStatus,
        relUpMode,
        locationType: relUpMode,
        relUpHref: relUpInfo.href,
        relUpTitle: relUpInfo.title,
        savedDirectly: Boolean(saveRes?.savedDirectly),
        targets: saveRes?.targets || [],
        html: finalHtml,
      });

      const manualUpReminder = [
        relUpMode === "none"
          ? cmt("pageActions.clone.manualUpNoneReminder")
          : relUpInfo.warning
            ? cmt("pageActions.clone.manualUpMissingReminder")
            : "",
        breadcrumbWarning ? ` — ⚠️ ${breadcrumbWarning}` : "",
      ].join("");

      const canLoad = await this._canLoadTargetLocally(targetPath, saveRes?.targets || []);
      if (canLoad) {
        this._flashOfferLoad(
          targetPath,
          cmt(
            saveAsPublished
              ? "pageActions.clone.createdPublishedLoadable"
              : "pageActions.clone.createdLoadable",
            {
              path: targetPath,
              reminder: manualUpReminder,
            }
          )
        );
      } else {
        const targetsLabel = (saveRes?.targets || []).join(", ") || cmt("flash.localStore");
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt(
            saveAsPublished
              ? "pageActions.clone.createdPublishedStaged"
              : "pageActions.clone.createdStaged",
            {
              targets: targetsLabel,
              path: targetPath,
              reminder: manualUpReminder,
            }
          ),
        });
      }
      return true;
    } catch (err) {
      if (err?.name === "AbortError") {
        return false;
      }
      console.error("Create page error:", err);
      const errMsg = cmt("pageActions.clone.failed", { error: err?.message || err });
      if (typeof onError === "function") onError(errMsg);
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: errMsg,
        isError: true,
      });
      return false;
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
      console.warn("Could not update parent dynamic index list for published page:", err);
    }
  }

  async _executeDeleteMarker({ currentName, renderOriginal }) {
    try {
      const targetPath = location.pathname;

      const beforeDelete = await this._emitPhase(
        WOOSH_EVENTS.BEFORE_DELETE,
        { path: targetPath, targetPath, currentName },
        { cancelable: true }
      );
      if (!beforeDelete.notCanceled) return;

      const res = await stageDeletionInOpfs(targetPath);
      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, { path: res.path });
      await this._emitPhase(WOOSH_EVENTS.AFTER_DELETE, {
        path: targetPath,
        targetPath: res.path,
        currentName,
        stagedTombstone: true,
        renderOriginal,
      });
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: cmt("pageActions.delete.marked", { name: res.path || currentName }),
      });
    } catch (err) {
      if (err?.name !== "AbortError") {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("pageActions.delete.failed", { error: err.message }),
          isError: true,
        });
      }
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-page-actions")) {
  customElements.define("woosh-page-actions", PageActionsPlugin);
}

registerWooshPlugin({
  id: "cms-page-actions",
  category: "cms",
  tagName: "woosh-page-actions",
  description: "Draft page creator, HTML importer, downloader, snapshot modal, and delete marker.",
});
