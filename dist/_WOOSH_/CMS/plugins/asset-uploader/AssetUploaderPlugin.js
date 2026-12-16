/**
 * @file AssetUploaderPlugin.js
 * @module woosh/cms/plugins/AssetUploaderPlugin
 * @description Decoupled CMS Web Component plugin (`<woosh-asset-uploader>`) providing
 * site-relative binary/text asset uploads to File System Access API, Git Worker API,
 * and Cloudflare Worker API (OPFS explicitly disabled/excluded).
 *
 * Features:
 * - Default destination `/assets/<current-year>/` when launched from the main WOOSH toolbar.
 * - Default destination matching the edited file's folder when launched from `<block-editor>`.
 * - Pre-upload warnings for non-traditional MIME extensions, images > 5 MiB, and
 *   non-images exceeding Cloudflare KV's 25 MiB ceiling.
 * - Post-upload modal displaying the uploaded URI with a Copy button.
 *
 * @customElement woosh-asset-uploader
 * @listens woosh:open-asset-uploader
 * @listens woosh:close-overlays
 * @listens woosh:keypair-state-changed
 * @fires woosh:asset-uploaded
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, verifyDirPermission } from "../../../lib/dirStore.js";
import { writeRawAssetToDir } from "../../../lib/fileIO.js";
import {
  captureStagingBaseline,
  isLikelyBinaryData,
  probeOpfsSupport,
  recordPendingChange,
  removePendingChanges,
  syncServiceWorkerWithPrefs,
  writeBinaryToOpfs,
} from "../../../lib/persistStore.js";
import { putStagingMeta } from "../../../lib/idbStore.js";
import { escapeHtml } from "../../../lib/utils.js";
import { ensureUnlockedKeypair } from "../../lib/cfWorkerAuth.js";
import { publishToCfWorker } from "../../lib/cfWorkerClient.js";
import { commitToGitWorker } from "../../lib/gitWorkerClient.js";
import {
  CF_KV_LIMIT_BYTES,
  IMAGE_WARNING_BYTES,
  buildAssetTargetPath,
  detectActiveAssetTargets,
  evaluateAssetWarnings,
  formatBytes,
  getDefaultAssetDir,
  getEnabledAssetTargets,
  inferAssetContentType,
  isImageAsset,
} from "../../lib/assetUploaderCore.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  isSocialMode,
  onWooshEvent,
  registerWooshPlugin,
} from "../../../engine/WooshBaseEngine.js";
import {
  cmt,
  getEffectiveCmsLocale,
  onCmsLocaleChange,
  applyCmsTranslationsToRoot,
} from "../../lib/cmsI18n.js";
import { getSystemRootPrefix } from "../../../lib/siteConfigStore.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

const SYS_ROOT = getSystemRootPrefix(null, import.meta.url);

/**
 * Copies text to clipboard with fallback selection for sandboxed iframes.
 * @param {string} text
 * @param {HTMLInputElement|null} [inputEl=null]
 * @returns {Promise<boolean>}
 */
async function copyTextSafe(text, inputEl = null) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}

  if (inputEl && typeof document !== "undefined") {
    try {
      inputEl.focus();
      inputEl.select();
      inputEl.setSelectionRange(0, text.length);
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
  return false;
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class AssetUploaderPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._windowHandlers = [];
    this._isOpen = false;
    this._source = "toolbar";
    this._defaultDir = getDefaultAssetDir("toolbar");
    this._selectedFile = null;
    this._availability = null;
    this._selectedTargets = { opfs: true, fsapi: false, git: false, cf: false };
    this._phase = "form"; // "form" | "uploading" | "complete"
    this._copyResetTimer = null;
    this._backdropDownTarget = null;
    this._lastUploadResult = null;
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
    this._windowHandlers.forEach(([target, evt, fn]) => target.removeEventListener(evt, fn));
    this._windowHandlers = [];
    if (this._copyResetTimer) {
      clearTimeout(this._copyResetTimer);
      this._copyResetTimer = null;
    }
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        #woosh-asset-overlay {
          position: relative;
          z-index: auto;
          width: 100%;
          background: var(--surface-soft);
          display: none;
          padding: 14px 16px;
          font-family: var(--font-ui);
        }

        #woosh-asset-overlay.visible {
          display: flex;
          justify-content: center;
        }

        #woosh-asset-modal {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          padding: 16px 20px;
          max-width: 680px;
          width: 100%;
          margin: 0 auto;
          color: var(--text-main);
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
        }

        .wau-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 8px;
        }

        .wau-header h2 {
          margin: 0;
          color: var(--text-h);
          font-size: 1.05rem;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .wau-close-btn {
          min-height: 26px;
          min-width: 26px;
          padding: 2px 7px;
          border-radius: 6px;
          font-size: 12px;
        }

        .wau-context-line {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
          font-size: 0.76rem;
          color: var(--text-alt);
          padding-bottom: 8px;
          margin-bottom: 10px;
          border-bottom: 1px solid var(--border);
          font-variant-numeric: tabular-nums;
        }

        .wau-dropzone {
          border: 1px dashed var(--border);
          border-radius: 8px;
          background: var(--background-main);
          padding: 10px 12px;
          margin-bottom: 10px;
          transition: border-color 160ms cubic-bezier(0.16, 1, 0.3, 1), background-color 160ms cubic-bezier(0.16, 1, 0.3, 1);
        }

        .wau-dropzone.drag-over {
          border-color: var(--accent);
          background: var(--accent-glow, rgba(27, 122, 67, 0.14));
        }

        .wau-file-meta {
          margin-top: 10px;
          font-size: 0.8rem;
          color: var(--text-alt);
          font-variant-numeric: tabular-nums;
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          align-items: center;
        }

        .wau-file-meta[hidden] {
          display: none;
        }

        .wau-path-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 12px;
          margin-bottom: 10px;
        }

        .wau-uri-preview {
          font-size: 0.78rem;
          color: var(--text-alt);
          padding: 6px 10px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          margin-bottom: 10px;
          word-break: break-all;
        }

        .wau-uri-preview strong {
          color: var(--text-main);
        }

        .wau-warning-list {
          display: flex;
          flex-direction: column;
          gap: 6px;
          margin-bottom: 10px;
        }

        .wau-warning-list[hidden] {
          display: none;
        }

        .wau-warning-item {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          padding: 8px 10px;
          border: 1px solid var(--warning);
          border-radius: 8px;
          background: rgba(180, 83, 9, 0.09);
          font-size: 0.78rem;
          line-height: 1.4;
          color: var(--text-main);
        }

        :host([data-woosh-theme="dark"]) .wau-warning-item,
        [data-woosh-theme="dark"] .wau-warning-item {
          background: rgba(250, 177, 160, 0.09);
        }

        @media (prefers-color-scheme: dark) {
          :host(:not([data-woosh-theme="light"])) .wau-warning-item {
            background: rgba(250, 177, 160, 0.09);
          }
        }

        .wau-warning-item svg-icon {
          color: var(--warning);
          margin-top: 2px;
          flex-shrink: 0;
        }

        .wau-warning-title {
          font-weight: 700;
          margin-bottom: 2px;
          font-variant-numeric: tabular-nums;
        }

        .wau-warning-detail {
          color: var(--text-alt);
          font-size: 0.75rem;
        }

        .wau-targets-box {
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          margin-bottom: 10px;
          overflow: hidden;
        }

        .wau-target-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px;
          border-bottom: 1px solid var(--border);
          font-size: 0.78rem;
        }

        .wau-target-row:last-child {
          border-bottom: none;
        }

        .wau-target-row.is-unavailable {
          opacity: 0.6;
        }

        .wau-target-check {
          display: flex;
          align-items: center;
          gap: 8px;
          margin: 0;
          font-weight: 600;
          cursor: pointer;
          flex-shrink: 0;
        }

        .wau-target-row.is-unavailable .wau-target-check {
          cursor: not-allowed;
        }

        .wau-target-check input[type="checkbox"] {
          width: 15px;
          height: 15px;
          accent-color: var(--accent);
        }

        .wau-target-detail {
          color: var(--text-alt);
          font-size: 0.77rem;
          text-align: right;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .wau-error-banner {
          padding: 10px 12px;
          border: 1px solid var(--danger);
          border-radius: 8px;
          background: rgba(185, 28, 28, 0.08);
          color: var(--danger);
          font-size: 0.83rem;
          margin-bottom: 14px;
          display: flex;
          align-items: flex-start;
          gap: 8px;
        }

        .wau-error-banner[hidden] {
          display: none;
        }

        .wau-actions {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 10px;
          flex-wrap: wrap;
        }

        .wau-uri-copy-row {
          display: flex;
          gap: 8px;
          align-items: stretch;
          margin-bottom: 14px;
        }

        .wau-uri-copy-row input[type="text"] {
          flex: 1 1 auto;
          font-weight: 600;
          font-size: 0.9rem;
        }

        .wau-result-status {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 12px 14px;
          border: 1px solid var(--success);
          border-radius: 10px;
          background: rgba(6, 95, 70, 0.09);
          margin-bottom: 14px;
          font-size: 0.88rem;
          color: var(--text-main);
        }

        .wau-result-status.is-partial {
          border-color: var(--warning);
          background: rgba(180, 83, 9, 0.09);
        }

        .wau-result-targets {
          border: 1px solid var(--border);
          border-radius: 10px;
          background: var(--background-main);
          margin-bottom: 16px;
          overflow: hidden;
        }

        .wau-result-target-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 8px 12px;
          border-bottom: 1px solid var(--border);
          font-size: 0.8rem;
        }

        .wau-result-target-row:last-child {
          border-bottom: none;
        }

        .wau-status-ok {
          color: var(--success);
          font-weight: 700;
        }

        .wau-status-err {
          color: var(--danger);
          font-weight: 700;
        }

        .woosh-btn:disabled {
          opacity: 0.48;
          cursor: not-allowed;
          transform: none;
          box-shadow: none;
        }

        .woosh-btn:disabled:hover {
          background: var(--background-alt);
          color: var(--text-main);
          border-color: var(--border);
          transform: none;
          box-shadow: none;
        }

        @media (max-width: 600px) {
          .wau-path-grid {
            grid-template-columns: 1fr;
          }
          .wau-target-row {
            flex-direction: column;
            align-items: flex-start;
          }
          .wau-target-detail {
            text-align: left;
            white-space: normal;
          }
          .wau-uri-copy-row {
            flex-direction: column;
          }
        }
      </style>

      <div id="woosh-asset-overlay" role="dialog" aria-modal="true" aria-labelledby="wau-modal-title" hidden>
        <div id="woosh-asset-modal">
          <div class="wau-header">
            <h2 id="wau-modal-title">
              <svg-icon src="${SYS_ROOT}/ionicons/svg/push.svg" class="icon"></svg-icon>
              <span id="wau-title-text" data-cms-i18n="uploader.titleUpload">Upload Asset</span>
            </h2>
            <button type="button" class="woosh-btn wau-close-btn" id="wau-close-btn" data-cms-i18n-title="common.close" data-cms-i18n-aria-label="common.close" title="Close" aria-label="Close">✕</button>
          </div>

          <div class="wau-context-line" id="wau-context-line"></div>

          <!-- PHASE 1: FORM VIEW -->
          <div id="wau-form-view">
            <div class="wau-dropzone" id="wau-dropzone">
              <label for="wau-file-input" data-cms-i18n="uploader.dropzoneLabel">Select File (or drag &amp; drop here)</label>
              <input type="file" id="wau-file-input">
              <div class="wau-file-meta" id="wau-file-meta" hidden></div>
            </div>

            <div class="wau-path-grid">
              <div class="woosh-form-group" style="margin-bottom: 0;">
                <label for="wau-dir-input" data-cms-i18n="uploader.dirLabel">Destination Folder</label>
                <input type="text" id="wau-dir-input" placeholder="/assets/2026/">
              </div>
              <div class="woosh-form-group" style="margin-bottom: 0;">
                <label for="wau-name-input" data-cms-i18n="uploader.nameLabel">Filename</label>
                <input type="text" id="wau-name-input" placeholder="asset-file.webp">
              </div>
            </div>

            <div class="wau-uri-preview" id="wau-uri-preview"></div>

            <div class="wau-warning-list" id="wau-warning-list" hidden role="status" aria-live="polite"></div>

            <div class="woosh-form-group">
              <label id="wau-targets-label" data-cms-i18n="uploader.targetsLabel">Enabled Persistence Targets</label>
              <div class="wau-targets-box" id="wau-targets-box"></div>
            </div>

            <div class="wau-error-banner" id="wau-error-banner" role="alert" hidden></div>

            <div class="wau-actions">
              <button type="button" class="woosh-btn" id="wau-cancel-btn" data-cms-i18n="common.cancel">Cancel</button>
              <button type="button" class="woosh-btn woosh-publish-btn" id="wau-submit-btn" disabled>
                <svg-icon src="${SYS_ROOT}/ionicons/svg/push.svg" class="icon"></svg-icon>
                <span id="wau-submit-label" data-cms-i18n="uploader.submit">Upload Asset</span>
              </button>
            </div>
          </div>

          <!-- PHASE 2: POST-UPLOAD COMPLETION MODAL VIEW -->
          <div id="wau-result-view" hidden>
            <div class="wau-result-status" id="wau-result-status"></div>

            <div class="woosh-form-group">
              <label for="wau-result-uri" data-cms-i18n="uploader.resultUriLabel">Uploaded Asset URI</label>
              <div class="wau-uri-copy-row">
                <input type="text" id="wau-result-uri" readonly data-cms-i18n-aria-label="uploader.resultUriLabel" aria-label="Uploaded Asset URI">
                <button type="button" class="woosh-btn woosh-publish-btn" id="wau-copy-uri-btn">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/copy.svg" class="icon" id="wau-copy-icon"></svg-icon>
                  <span id="wau-copy-label" data-cms-i18n="uploader.copyUri">Copy URI</span>
                </button>
              </div>
            </div>

            <div class="wau-result-targets" id="wau-result-targets"></div>

            <div class="wau-actions">
              <button type="button" class="woosh-btn" id="wau-another-btn" data-cms-i18n="uploader.uploadAnother">Upload Another</button>
              <button type="button" class="woosh-btn woosh-save-btn" id="wau-done-btn" data-cms-i18n="uploader.done">Done</button>
            </div>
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
    this._windowHandlers.forEach(([target, evt, fn]) => target.removeEventListener(evt, fn));
    this._windowHandlers = [];

    const overlay = this._id("woosh-asset-overlay");
    const closeBtn = this._id("wau-close-btn");
    const cancelBtn = this._id("wau-cancel-btn");
    const doneBtn = this._id("wau-done-btn");
    const anotherBtn = this._id("wau-another-btn");
    const submitBtn = this._id("wau-submit-btn");
    const copyBtn = this._id("wau-copy-uri-btn");
    const fileInput = this._id("wau-file-input");
    const dropzone = this._id("wau-dropzone");
    const dirInput = this._id("wau-dir-input");
    const nameInput = this._id("wau-name-input");

    closeBtn?.addEventListener("click", () => this.close());
    cancelBtn?.addEventListener("click", () => this.close());
    doneBtn?.addEventListener("click", () => this.close());
    anotherBtn?.addEventListener("click", () => this._resetForAnotherUpload());
    submitBtn?.addEventListener("click", () => this._performUpload());

    copyBtn?.addEventListener("click", async () => {
      const uriInput = this._id("wau-result-uri");
      const copyLabel = this._id("wau-copy-label");
      const copyIcon = this._id("wau-copy-icon");
      const uri = uriInput?.value || "";
      if (!uri) return;

      const ok = await copyTextSafe(uri, uriInput);
      if (ok && copyLabel) {
        copyLabel.textContent = cmt("uploader.copied");
        copyIcon?.setAttribute("src", `${SYS_ROOT}/ionicons/svg/checkmark.svg`);
        if (this._copyResetTimer) clearTimeout(this._copyResetTimer);
        this._copyResetTimer = setTimeout(() => {
          copyLabel.textContent = cmt("uploader.copyUri");
          copyIcon?.setAttribute("src", `${SYS_ROOT}/ionicons/svg/copy.svg`);
        }, 2000);
      } else {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("uploader.copyFallbackFlash"),
          isError: false,
        });
      }
    });

    fileInput?.addEventListener("change", () => {
      const file = fileInput.files?.[0] || null;
      this._handleFileChosen(file);
    });

    if (dropzone) {
      dropzone.addEventListener("dragover", (e) => {
        e.preventDefault();
        dropzone.classList.add("drag-over");
      });
      dropzone.addEventListener("dragleave", () => {
        dropzone.classList.remove("drag-over");
      });
      dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropzone.classList.remove("drag-over");
        const droppedFile = e.dataTransfer?.files?.[0] || null;
        if (droppedFile) {
          this._handleFileChosen(droppedFile);
        }
      });
    }

    dirInput?.addEventListener("input", () => this._refreshFormState());
    nameInput?.addEventListener("input", () => this._refreshFormState());

    const onFocusOrStorage = () => {
      if (this._isOpen && this._phase === "form") {
        this._refreshAvailability();
      }
    };
    window.addEventListener("focus", onFocusOrStorage);
    window.addEventListener("storage", onFocusOrStorage);
    this._windowHandlers.push([window, "focus", onFocusOrStorage]);
    this._windowHandlers.push([window, "storage", onFocusOrStorage]);

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_ASSET_UPLOADER, (e) => {
        this.open(e.detail || {});
      }),
      onWooshEvent("woosh:close-overlays", () => {
        if (this._isOpen && this._phase !== "uploading") {
          this.close();
        }
      }),
      onWooshEvent(WOOSH_EVENTS.KEYPAIR_STATE_CHANGED, () => {
        if (this._isOpen && this._phase === "form") {
          this._refreshAvailability();
        }
      }),
      onCmsLocaleChange(() => {
        applyCmsTranslationsToRoot(this.shadowRoot);
        if (this._phase === "complete" && this._lastUploadResult) {
          this._setPhaseView("complete");
          this._renderCompletionView(
            this._lastUploadResult.uri,
            this._lastUploadResult.results
          );
        } else {
          this._setPhaseView(this._phase === "uploading" ? "uploading" : "form");
          this._renderTargetsBox();
          this._refreshFormState();
        }
      })
    );
  }

  async open(options = {}) {
    const source = options.source === "block-editor" ? "block-editor" : "toolbar";
    const fallbackDir = getDefaultAssetDir(source, options.currentPath || location.pathname);
    const defaultDir =
      typeof options.defaultDir === "string" && options.defaultDir.trim()
        ? options.defaultDir.trim()
        : fallbackDir;

    this._source = source;
    this._defaultDir = defaultDir;
    this._selectedFile = options.initialFile || null;
    this._requestId = typeof options.requestId === "string" && options.requestId.trim()
      ? options.requestId.trim()
      : null;
    this._autoCloseOnUpload = Boolean(options.autoCloseOnUpload);
    this._phase = "form";

    const dirInput = this._id("wau-dir-input");
    const nameInput = this._id("wau-name-input");
    const fileInput = this._id("wau-file-input");

    if (dirInput) dirInput.value = defaultDir;
    if (nameInput) nameInput.value = this._selectedFile?.name || "";
    if (fileInput) {
      if (typeof options.accept === "string" && options.accept.trim()) {
        fileInput.setAttribute("accept", options.accept.trim());
      } else {
        fileInput.removeAttribute("accept");
      }
      if (!options.initialFile) fileInput.value = "";
    }

    this._setPhaseView("form");
    this._clearError();

    const overlay = this._id("woosh-asset-overlay");
    if (overlay) {
      overlay.removeAttribute("hidden");
      overlay.classList.add("visible");
      this._isOpen = true;
      requestTopPanelOpen({
        id: "asset-uploader",
        onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: () => {
          overlay.setAttribute("hidden", "");
          overlay.classList.remove("visible");
        },
      });
    }

    await this._refreshAvailability(true);
    this._refreshFormState();
    requestAnimationFrame(() => fileInput?.focus());
  }

  close(opts = {}) {
    const overlay = this._id("woosh-asset-overlay");
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    this._isOpen = false;
    const finalizeHide = () => {
      if (overlay) {
        overlay.setAttribute("hidden", "");
        overlay.classList.remove("visible");
      }
    };
    if (!_fromDock) {
      closeTopPanel("asset-uploader", {
        immediate,
        restoreScroll: !skipScrollRestore,
        onFinalizeHide: finalizeHide,
      });
    } else {
      finalizeHide();
    }
  }

  _resetForAnotherUpload() {
    this._selectedFile = null;
    this._lastUploadResult = null;
    this._phase = "form";
    const fileInput = this._id("wau-file-input");
    const nameInput = this._id("wau-name-input");
    const dirInput = this._id("wau-dir-input");
    if (fileInput) fileInput.value = "";
    if (nameInput) nameInput.value = "";
    if (dirInput && !dirInput.value.trim()) dirInput.value = this._defaultDir;
    this._clearError();
    this._setPhaseView("form");
    this._refreshAvailability(false).then(() => this._refreshFormState());
  }

  _setPhaseView(phase) {
    this._phase = phase;
    const formView = this._id("wau-form-view");
    const resultView = this._id("wau-result-view");
    const titleText = this._id("wau-title-text");

    if (phase === "complete") {
      formView?.setAttribute("hidden", "");
      resultView?.removeAttribute("hidden");
      if (titleText) titleText.textContent = cmt("uploader.titleDone");
    } else {
      resultView?.setAttribute("hidden", "");
      formView?.removeAttribute("hidden");
      if (titleText) titleText.textContent = cmt("uploader.titleUpload");
    }
  }

  _handleFileChosen(file) {
    this._selectedFile = file || null;
    const nameInput = this._id("wau-name-input");
    if (nameInput) {
      nameInput.value = file?.name || "";
    }
    this._clearError();
    this._refreshFormState();
  }

  async _refreshAvailability(resetSelection = false) {
    const avail = await detectActiveAssetTargets();
    this._availability = avail;

    if (resetSelection) {
      this._selectedTargets = {
        opfs: avail.targets.opfs.available,
        fsapi: false,
        git: false,
        cf: false,
      };
    } else {
      for (const id of ["opfs", "fsapi", "git", "cf"]) {
        if (!avail.targets[id]?.available) {
          this._selectedTargets[id] = false;
        }
      }
      if (!Object.values(this._selectedTargets).some(Boolean) && avail.targets.opfs?.available) {
        this._selectedTargets.opfs = true;
      }
    }

    this._renderTargetsBox();
    this._refreshFormState();
  }

  _renderTargetsBox() {
    const box = this._id("wau-targets-box");
    if (!box || !this._availability) return;

    const enabledTargets = getEnabledAssetTargets(this._availability);

    if (enabledTargets.length === 0) {
      box.innerHTML = `
        <div class="wau-target-row is-unavailable">
          <span>${cmt("uploader.noTargetsBoxHtml")}</span>
        </div>
      `;
      return;
    }

    box.innerHTML = enabledTargets
      .map((t) => {
        const isChecked = t.available && Boolean(this._selectedTargets[t.id]);
        return `
          <div class="wau-target-row ${t.available ? "" : "is-unavailable"}">
            <label class="wau-target-check">
              <input
                type="checkbox"
                data-target-id="${escapeHtml(t.id)}"
                ${isChecked ? "checked" : ""}
                ${t.available ? "" : "disabled"}
              >
              <span>${escapeHtml(t.label)}</span>
            </label>
            <span class="wau-target-detail" title="${escapeHtml(t.detail)}">${escapeHtml(t.detail)}</span>
          </div>
        `;
      })
      .join("");

    box.querySelectorAll('input[type="checkbox"][data-target-id]').forEach((cb) => {
      cb.addEventListener("change", () => {
        const id = cb.dataset.targetId;
        if (id) {
          this._selectedTargets[id] = cb.checked;
          this._refreshFormState();
        }
      });
    });
  }

  _refreshFormState() {
    const contextLine = this._id("wau-context-line");
    const fileMeta = this._id("wau-file-meta");
    const uriPreview = this._id("wau-uri-preview");
    const warningList = this._id("wau-warning-list");
    const submitBtn = this._id("wau-submit-btn");
    const submitLabel = this._id("wau-submit-label");

    const sourceLabel =
      this._source === "block-editor"
        ? isSocialMode()
          ? cmt("uploader.originSocial")
          : cmt("uploader.originBlockEditor")
        : cmt("uploader.originToolbar");
    const dirVal = this._id("wau-dir-input")?.value ?? this._defaultDir;
    const nameVal = this._id("wau-name-input")?.value ?? "";
    const file = this._selectedFile;

    if (contextLine) {
      contextLine.textContent = "";
      const parts = [
        cmt("uploader.contextOrigin", { source: sourceLabel }),
        cmt("uploader.contextFolder", { folder: this._defaultDir }),
        cmt("uploader.contextLimits", {
          imgLimit: formatBytes(IMAGE_WARNING_BYTES),
          kvLimit: formatBytes(CF_KV_LIMIT_BYTES),
        }),
      ];
      parts.forEach((p, idx) => {
        if (idx > 0) {
          const sep = document.createElement("span");
          sep.setAttribute("aria-hidden", "true");
          sep.textContent = "·";
          contextLine.appendChild(sep);
        }
        const span = document.createElement("span");
        span.textContent = p;
        contextLine.appendChild(span);
      });
    }

    if (fileMeta) {
      if (file) {
        const detectedMime = inferAssetContentType(nameVal || file.name, file.type);
        fileMeta.removeAttribute("hidden");
        fileMeta.textContent = `${file.name} · ${formatBytes(file.size)} · ${detectedMime}`;
      } else {
        fileMeta.setAttribute("hidden", "");
        fileMeta.textContent = "";
      }
    }

    const pathResult = nameVal.trim()
      ? buildAssetTargetPath(dirVal, nameVal)
      : { ok: false, error: file ? cmt("uploader.enterFilename") : "" };

    if (uriPreview) {
      if (pathResult.ok) {
        uriPreview.innerHTML = `${escapeHtml(cmt("uploader.destUri"))} <strong>${escapeHtml(pathResult.uri)}</strong>`;
      } else if (pathResult.error) {
        uriPreview.innerHTML = `<span style="color: var(--danger);">${escapeHtml(pathResult.error)}</span>`;
      } else {
        uriPreview.innerHTML = `${escapeHtml(cmt("uploader.destFolder"))} <strong>${escapeHtml(dirVal || this._defaultDir)}</strong>`;
      }
    }

    const warnings = file
      ? evaluateAssetWarnings({
          filename: nameVal.trim() || file.name,
          size: file.size,
          mimeType: file.type,
        })
      : [];

    if (warningList) {
      if (warnings.length > 0) {
        const rawFilename = String(nameVal.trim() || file.name || "");
        const dotPos = rawFilename.lastIndexOf(".");
        const extLabel =
          dotPos > 0 && dotPos < rawFilename.length - 1
            ? `.${rawFilename.slice(dotPos + 1).toLowerCase()}`
            : getEffectiveCmsLocale() === "it"
            ? "nessuna estensione"
            : "no extension";
        const sizeLabel = formatBytes(file.size);
        warningList.removeAttribute("hidden");
        warningList.innerHTML = warnings
          .map((w) => {
            const titleKey = `uploader.warn.${w.code}.title`;
            const detailKey = `uploader.warn.${w.code}.detail`;
            const params = { ext: extLabel, size: sizeLabel };
            const titleText =
              w.code === "NON_STANDARD_EXTENSION" ||
              w.code === "IMAGE_TOO_LARGE" ||
              w.code === "CF_KV_LIMIT_EXCEEDED"
                ? cmt(titleKey, params)
                : w.title;
            const detailText =
              w.code === "NON_STANDARD_EXTENSION" ||
              w.code === "IMAGE_TOO_LARGE" ||
              w.code === "CF_KV_LIMIT_EXCEEDED"
                ? cmt(detailKey, params)
                : w.detail;
            return `
              <div class="wau-warning-item">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/warning.svg" class="icon"></svg-icon>
                <div>
                  <div class="wau-warning-title">${escapeHtml(titleText)}</div>
                  <div class="wau-warning-detail">${escapeHtml(detailText)}</div>
                </div>
              </div>
            `;
          })
          .join("");
      } else {
        warningList.setAttribute("hidden", "");
        warningList.innerHTML = "";
      }
    }

    const chosenTargetCount = ["opfs", "fsapi", "git", "cf"].filter(
      (id) => this._availability?.targets?.[id]?.available && this._selectedTargets[id]
    ).length;

    const hasActiveTargets = Boolean(this._availability?.hasAnyActive);
    if (!hasActiveTargets && this._availability) {
      this._showError(cmt("uploader.noActiveErr"), "no-targets");
    } else if (this._phase === "form" && this._id("wau-error-banner")?.dataset?.source === "no-targets") {
      this._clearError();
    }

    if (submitBtn) {
      const canSubmit =
        this._phase === "form" &&
        Boolean(file) &&
        Boolean(pathResult.ok) &&
        hasActiveTargets &&
        chosenTargetCount > 0;
      submitBtn.disabled = !canSubmit;
    }

    if (submitLabel) {
      submitLabel.textContent =
        this._phase === "uploading" ? cmt("uploader.uploading") : cmt("uploader.submit");
    }
  }

  _showError(message, source = "validation") {
    const banner = this._id("wau-error-banner");
    if (!banner) return;
    banner.dataset.source = source;
    banner.removeAttribute("hidden");
    banner.innerHTML = `
      <svg-icon src="${SYS_ROOT}/ionicons/svg/alert-circle.svg" class="icon" style="flex-shrink:0;margin-top:2px;"></svg-icon>
      <span>${escapeHtml(message)}</span>
    `;
  }

  _clearError() {
    const banner = this._id("wau-error-banner");
    if (!banner) return;
    delete banner.dataset.source;
    banner.setAttribute("hidden", "");
    banner.innerHTML = "";
  }

  async _performUpload() {
    if (this._phase !== "form") return;
    this._clearError();

    const file = this._selectedFile;
    if (!file) {
      this._showError(cmt("uploader.chooseFileErr"));
      return;
    }

    const dirVal = this._id("wau-dir-input")?.value ?? this._defaultDir;
    const nameVal = this._id("wau-name-input")?.value ?? file.name;
    const targetPath = buildAssetTargetPath(dirVal, nameVal);
    if (!targetPath.ok) {
      this._showError(targetPath.error || "Invalid asset destination path.");
      return;
    }

    const avail = await detectActiveAssetTargets();
    this._availability = avail;

    const chosenTargets = ["opfs", "fsapi", "git", "cf"].filter(
      (id) => avail.targets[id]?.available && this._selectedTargets[id]
    );
    if (chosenTargets.length === 0) {
      this._showError(cmt("uploader.selectTargetErr"));
      return;
    }

    this._phase = "uploading";
    this._refreshFormState();

    const results = [];
    let activeKeypair = null;
    const needsKeypair = chosenTargets.includes("cf") || chosenTargets.includes("git");

    try {
      if (needsKeypair) {
        activeKeypair = await ensureUnlockedKeypair({
          promptTitle: cmt("uploader.unlockPrompt"),
        });
      }
    } catch (err) {
      this._phase = "form";
      this._refreshFormState();
      this._showError(err?.message || cmt("uploader.unlockErr"));
      return;
    }

    const detectedContentType = inferAssetContentType(targetPath.siteRelPath, file.type);

    if (chosenTargets.includes("opfs")) {
      try {
        const probe = await probeOpfsSupport();
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isBinary = isLikelyBinaryData(bytes, targetPath.siteRelPath, detectedContentType);

        if (!probe.supported) {
          throw new Error(probe.reason || "OPFS local staging is unavailable in this browser.");
        }

        await writeBinaryToOpfs(targetPath.siteRelPath, file, { rawPath: true });
        await captureStagingBaseline(targetPath.siteRelPath, {
          isBinary,
          contentType: detectedContentType,
          size: file.size,
          statusHint: "uploaded",
          rawPath: true,
        }).catch(() => {});
        if (isBinary) {
          await putStagingMeta({
            path: targetPath.siteRelPath,
            status: "uploaded",
            isBinary: true,
            contentType: detectedContentType,
            size: file.size,
            baselineLoaded: true,
            updatedAt: Date.now(),
          }).catch(() => {});
        }
        recordPendingChange({
          path: targetPath.siteRelPath,
          kind: "asset",
          size: file.size,
          contentType: detectedContentType,
          targets: ["opfs"],
          rawPath: true,
        });
        await syncServiceWorkerWithPrefs({ editModeActive: true, useOpfs: true }).catch(() => {});
        results.push({
          id: "opfs",
          label: "OPFS Local Staging",
          ok: true,
          detail: `Staged at ${targetPath.uri} for instant preview`,
        });
      } catch (err) {
        results.push({
          id: "opfs",
          label: "OPFS Local Staging",
          ok: false,
          detail: err?.message || "Failed staging asset locally.",
        });
      }
    }

    if (chosenTargets.includes("fsapi")) {
      try {
        const rootDirHandle = await getStoredDirHandle();
        if (!rootDirHandle) {
          throw new Error("Master Directory handle is no longer available.");
        }
        const permitted = await verifyDirPermission(rootDirHandle, true);
        if (!permitted) {
          throw new Error("Write permission was denied for the connected Master Directory.");
        }
        await writeRawAssetToDir(rootDirHandle, targetPath.siteRelPath, file);
        results.push({
          id: "fsapi",
          label: "Local Folder (FS API)",
          ok: true,
          detail: `Written to ${targetPath.uri}`,
        });
      } catch (err) {
        results.push({
          id: "fsapi",
          label: "Local Folder (FS API)",
          ok: false,
          detail: err?.message || "Failed writing to local directory.",
        });
      }
    }

    if (chosenTargets.includes("cf")) {
      try {
        const cfRes = await publishToCfWorker({
          path: targetPath.siteRelPath,
          content: file,
          contentType: detectedContentType,
          keypair: activeKeypair,
        });
        results.push({
          id: "cf",
          label: "Cloudflare Worker API",
          ok: true,
          detail: cfRes?.tier ? `Stored (${cfRes.tier} tier)` : "Uploaded to Cloudflare Worker",
        });
      } catch (err) {
        results.push({
          id: "cf",
          label: "Cloudflare Worker API",
          ok: false,
          detail: err?.message || "Cloudflare Worker upload failed.",
        });
      }
    }

    if (chosenTargets.includes("git")) {
      try {
        const gitRes = await commitToGitWorker({
          files: [{ path: targetPath.siteRelPath, content: file }],
          message: `Upload asset ${targetPath.uri}`,
          keypair: activeKeypair,
        });
        results.push({
          id: "git",
          label: "Git Worker API",
          ok: true,
          detail: gitRes?.branch ? `Committed to ${gitRes.branch}` : "Committed to Git",
        });
      } catch (err) {
        results.push({
          id: "git",
          label: "Git Worker API",
          ok: false,
          detail: err?.message || "Git Worker commit failed.",
        });
      }
    }

    const successCount = results.filter((r) => r.ok).length;
    if (successCount === 0) {
      this._phase = "form";
      this._refreshFormState();
      this._showError(
        cmt("uploader.uploadFailed", {
          details: results.map((r) => `${r.label}: ${r.detail}`).join(" | "),
        })
      );
      return;
    }

    const remoteTargets = chosenTargets.filter((t) => t !== "opfs");
    if (remoteTargets.length > 0 && remoteTargets.every((t) => results.find((r) => r.id === t)?.ok) && !chosenTargets.includes("opfs")) {
      await removePendingChanges([targetPath.siteRelPath]).catch(() => {});
    }

    this._lastUploadResult = { uri: targetPath.uri, results };
    this._renderCompletionView(targetPath.uri, results);
    this._setPhaseView("complete");

    const isImage = isImageAsset(targetPath.filename, file.type);

    emitWooshEvent(WOOSH_EVENTS.ASSET_UPLOADED, {
      uri: targetPath.uri,
      siteRelPath: targetPath.siteRelPath,
      source: this._source,
      requestId: this._requestId || null,
      filename: targetPath.filename,
      mimeType: file.type || "",
      isImage,
      results,
    });

    emitWooshEvent(WOOSH_EVENTS.FLASH, {
      message:
        successCount === results.length
          ? cmt("uploader.flashOk", { uri: targetPath.uri })
          : cmt("uploader.flashPartial", {
              uri: targetPath.uri,
              ok: successCount,
              total: results.length,
            }),
      isError: successCount < results.length,
    });

    if (this._autoCloseOnUpload) {
      this._requestId = null;
      this._autoCloseOnUpload = false;
      this.close();
    }
  }

  _renderCompletionView(uri, results) {
    const statusBox = this._id("wau-result-status");
    const uriInput = this._id("wau-result-uri");
    const targetsList = this._id("wau-result-targets");
    const copyLabel = this._id("wau-copy-label");
    const copyIcon = this._id("wau-copy-icon");

    const allOk = results.every((r) => r.ok);
    if (statusBox) {
      statusBox.className = `wau-result-status${allOk ? "" : " is-partial"}`;
      statusBox.innerHTML = allOk
        ? `<svg-icon src="${SYS_ROOT}/ionicons/svg/checkmark-circle.svg" class="icon" style="color:var(--success);"></svg-icon>
           <span>${escapeHtml(cmt("uploader.completeClean"))}</span>`
        : `<svg-icon src="${SYS_ROOT}/ionicons/svg/warning.svg" class="icon" style="color:var(--warning);"></svg-icon>
           <span>${escapeHtml(cmt("uploader.completePartial"))}</span>`;
    }

    if (uriInput) {
      uriInput.value = uri;
    }
    if (copyLabel) {
      copyLabel.textContent = cmt("uploader.copyUri");
    }
    if (copyIcon) {
      copyIcon.setAttribute("src", `${SYS_ROOT}/ionicons/svg/copy.svg`);
    }

    if (targetsList) {
      targetsList.innerHTML = results
        .map(
          (r) => `
            <div class="wau-result-target-row">
              <span>${escapeHtml(r.label)}</span>
              <span class="${r.ok ? "wau-status-ok" : "wau-status-err"}">${escapeHtml(
            r.ok
              ? cmt("uploader.statusOk", { detail: r.detail })
              : cmt("uploader.statusErr", { detail: r.detail })
          )}</span>
            </div>
          `
        )
        .join("");
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-asset-uploader")) {
  customElements.define("woosh-asset-uploader", AssetUploaderPlugin);
}

registerWooshPlugin({
  id: "cms-asset-uploader",
  category: "cms",
  tagName: "woosh-asset-uploader",
  description: "Asset upload modal for FS API, Git Worker, and Cloudflare Worker targets.",
});
