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

import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { escapeHtml } from "../../lib/utils.js";
import { ensureUnlockedKeypair } from "../lib/cfWorkerAuth.js";
import { publishToCfWorker } from "../lib/cfWorkerClient.js";
import { commitToGitWorker } from "../lib/gitWorkerClient.js";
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
} from "../lib/assetUploaderCore.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../lib/engine.js";

/**
 * Writes an arbitrary File/Blob/bytes payload directly to the exact path under `rootDirHandle`
 * without forcing extensionless filenames into `/index.html` directories.
 *
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} siteRelPath
 * @param {Blob|File|Uint8Array|string} content
 * @returns {Promise<FileSystemFileHandle>}
 */
async function writeRawAssetToDir(rootDirHandle, siteRelPath, content) {
  const parts = String(siteRelPath || "").split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Invalid asset path for File System API write.");
  }
  let current = rootDirHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    current = await current.getDirectoryHandle(parts[i], { create: true });
  }
  const fileHandle = await current.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
  return fileHandle;
}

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

export class AssetUploaderPlugin extends HTMLElement {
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
    this._selectedTargets = { fsapi: false, git: false, cf: false };
    this._phase = "form"; // "form" | "uploading" | "complete"
    this._copyResetTimer = null;
    this._backdropDownTarget = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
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
    const cssUrl = new URL("../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        #woosh-asset-overlay {
          position: fixed;
          inset: 0;
          background: rgba(11, 20, 16, 0.78);
          backdrop-filter: blur(12px) saturate(180%);
          z-index: 10015;
          display: none;
          padding: 24px;
          overflow-y: auto;
          font-family: var(--font-ui);
        }

        #woosh-asset-overlay.visible {
          display: flex;
        }

        #woosh-asset-modal {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 16px;
          padding: 24px 28px;
          max-width: 640px;
          width: 94%;
          margin: auto;
          color: var(--text-main);
          box-shadow: 0 24px 56px rgba(0, 0, 0, 0.35);
          animation: wau-modal-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
        }

        @keyframes wau-modal-in {
          from {
            opacity: 0;
            transform: translateY(10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        .wau-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 10px;
        }

        .wau-header h2 {
          margin: 0;
          color: var(--text-h);
          font-size: 1.15rem;
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .wau-close-btn {
          min-height: 36px;
          min-width: 36px;
          padding: 4px 10px;
          border-radius: 8px;
          font-size: 14px;
        }

        .wau-context-line {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          font-size: 0.8rem;
          color: var(--text-alt);
          padding-bottom: 12px;
          margin-bottom: 16px;
          border-bottom: 1px solid var(--border);
          font-variant-numeric: tabular-nums;
        }

        .wau-dropzone {
          border: 1px dashed var(--border);
          border-radius: 10px;
          background: var(--background-main);
          padding: 16px;
          margin-bottom: 16px;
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
          font-size: 0.82rem;
          color: var(--text-alt);
          padding: 8px 12px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          margin-bottom: 14px;
          word-break: break-all;
        }

        .wau-uri-preview strong {
          color: var(--text-main);
        }

        .wau-warning-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 14px;
        }

        .wau-warning-list[hidden] {
          display: none;
        }

        .wau-warning-item {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 10px 12px;
          border: 1px solid var(--warning);
          border-radius: 8px;
          background: rgba(180, 83, 9, 0.09);
          font-size: 0.82rem;
          line-height: 1.45;
          color: var(--text-main);
        }

        :host-context([data-theme="dark"]) .wau-warning-item {
          background: rgba(250, 177, 160, 0.09);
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
          font-size: 0.78rem;
        }

        .wau-targets-box {
          border: 1px solid var(--border);
          border-radius: 10px;
          background: var(--background-main);
          margin-bottom: 14px;
          overflow: hidden;
        }

        .wau-target-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 9px 12px;
          border-bottom: 1px solid var(--border);
          font-size: 0.82rem;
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
              <svg-icon src="/_WOOSH_/ionicons/svg/push.svg" class="icon"></svg-icon>
              <span id="wau-title-text">Upload Asset</span>
            </h2>
            <button type="button" class="woosh-btn wau-close-btn" id="wau-close-btn" title="Close" aria-label="Close">✕</button>
          </div>

          <div class="wau-context-line" id="wau-context-line"></div>

          <!-- PHASE 1: FORM VIEW -->
          <div id="wau-form-view">
            <div class="wau-dropzone" id="wau-dropzone">
              <label for="wau-file-input">Select File (or drag &amp; drop here)</label>
              <input type="file" id="wau-file-input">
              <div class="wau-file-meta" id="wau-file-meta" hidden></div>
            </div>

            <div class="wau-path-grid">
              <div class="woosh-form-group" style="margin-bottom: 0;">
                <label for="wau-dir-input">Destination Folder</label>
                <input type="text" id="wau-dir-input" placeholder="/assets/2026/">
              </div>
              <div class="woosh-form-group" style="margin-bottom: 0;">
                <label for="wau-name-input">Filename</label>
                <input type="text" id="wau-name-input" placeholder="asset-file.webp">
              </div>
            </div>

            <div class="wau-uri-preview" id="wau-uri-preview"></div>

            <div class="wau-warning-list" id="wau-warning-list" hidden role="status" aria-live="polite"></div>

            <div class="woosh-form-group">
              <label id="wau-targets-label">Enabled Persistence Targets</label>
              <div class="wau-targets-box" id="wau-targets-box"></div>
            </div>

            <div class="wau-error-banner" id="wau-error-banner" role="alert" hidden></div>

            <div class="wau-actions">
              <button type="button" class="woosh-btn" id="wau-cancel-btn">Cancel</button>
              <button type="button" class="woosh-btn woosh-publish-btn" id="wau-submit-btn" disabled>
                <svg-icon src="/_WOOSH_/ionicons/svg/push.svg" class="icon"></svg-icon>
                <span id="wau-submit-label">Upload Asset</span>
              </button>
            </div>
          </div>

          <!-- PHASE 2: POST-UPLOAD COMPLETION MODAL VIEW -->
          <div id="wau-result-view" hidden>
            <div class="wau-result-status" id="wau-result-status"></div>

            <div class="woosh-form-group">
              <label for="wau-result-uri">Uploaded Asset URI</label>
              <div class="wau-uri-copy-row">
                <input type="text" id="wau-result-uri" readonly aria-label="Uploaded Asset URI">
                <button type="button" class="woosh-btn woosh-publish-btn" id="wau-copy-uri-btn">
                  <svg-icon src="/_WOOSH_/ionicons/svg/copy.svg" class="icon" id="wau-copy-icon"></svg-icon>
                  <span id="wau-copy-label">Copy URI</span>
                </button>
              </div>
            </div>

            <div class="wau-result-targets" id="wau-result-targets"></div>

            <div class="wau-actions">
              <button type="button" class="woosh-btn" id="wau-another-btn">Upload Another</button>
              <button type="button" class="woosh-btn woosh-save-btn" id="wau-done-btn">Done</button>
            </div>
          </div>
        </div>
      </div>
    `;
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
        copyLabel.textContent = "Copied";
        copyIcon?.setAttribute("src", "/_WOOSH_/ionicons/svg/checkmark.svg");
        if (this._copyResetTimer) clearTimeout(this._copyResetTimer);
        this._copyResetTimer = setTimeout(() => {
          copyLabel.textContent = "Copy URI";
          copyIcon?.setAttribute("src", "/_WOOSH_/ionicons/svg/copy.svg");
        }, 2000);
      } else {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "Select the URI field and press Ctrl/Cmd+C to copy.",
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

    if (overlay) {
      overlay.addEventListener("mousedown", (e) => {
        this._backdropDownTarget = e.target;
      });
      overlay.addEventListener("mouseup", (e) => {
        if (this._backdropDownTarget === overlay && e.target === overlay && this._phase !== "uploading") {
          this.close();
        }
        this._backdropDownTarget = null;
      });
    }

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
    }

    await this._refreshAvailability(true);
    this._refreshFormState();
    requestAnimationFrame(() => fileInput?.focus());
  }

  close() {
    const overlay = this._id("woosh-asset-overlay");
    if (overlay) {
      overlay.setAttribute("hidden", "");
      overlay.classList.remove("visible");
    }
    this._isOpen = false;
  }

  _resetForAnotherUpload() {
    this._selectedFile = null;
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
      if (titleText) titleText.textContent = "Asset Uploaded";
    } else {
      resultView?.setAttribute("hidden", "");
      formView?.removeAttribute("hidden");
      if (titleText) titleText.textContent = "Upload Asset";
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
        fsapi: avail.targets.fsapi.available,
        git: avail.targets.git.available,
        cf: avail.targets.cf.available,
      };
    } else {
      for (const id of ["fsapi", "git", "cf"]) {
        if (!avail.targets[id].available) {
          this._selectedTargets[id] = false;
        } else if (!this._selectedTargets[id] && avail.activeIds.length === 1) {
          this._selectedTargets[id] = true;
        }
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
          <span>No asset upload targets are currently enabled. Enable File System API, CF Worker, or Git Worker in <a href="/_WOOSH_/CMS/config.html" style="color: var(--text-link, var(--accent)); font-weight: 600;">Site Configuration</a>.</span>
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
        if (id && id !== "opfs") {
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

    const sourceLabel = this._source === "block-editor" ? "Block Editor" : "WOOSH Toolbar";
    const dirVal = this._id("wau-dir-input")?.value ?? this._defaultDir;
    const nameVal = this._id("wau-name-input")?.value ?? "";
    const file = this._selectedFile;

    if (contextLine) {
      contextLine.textContent = "";
      const parts = [
        `Origin: ${sourceLabel}`,
        `Default Folder: ${this._defaultDir}`,
        `Limits: Image ${formatBytes(IMAGE_WARNING_BYTES)} · CF KV ${formatBytes(CF_KV_LIMIT_BYTES)}`,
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
      : { ok: false, error: file ? "Enter a target filename." : "" };

    if (uriPreview) {
      if (pathResult.ok) {
        uriPreview.innerHTML = `Destination URI: <strong>${escapeHtml(pathResult.uri)}</strong>`;
      } else if (pathResult.error) {
        uriPreview.innerHTML = `<span style="color: var(--danger);">${escapeHtml(pathResult.error)}</span>`;
      } else {
        uriPreview.innerHTML = `Destination Folder: <strong>${escapeHtml(dirVal || this._defaultDir)}</strong>`;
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
        warningList.removeAttribute("hidden");
        warningList.innerHTML = warnings
          .map(
            (w) => `
              <div class="wau-warning-item">
                <svg-icon src="/_WOOSH_/ionicons/svg/warning.svg" class="icon"></svg-icon>
                <div>
                  <div class="wau-warning-title">${escapeHtml(w.title)}</div>
                  <div class="wau-warning-detail">${escapeHtml(w.detail)}</div>
                </div>
              </div>
            `
          )
          .join("");
      } else {
        warningList.setAttribute("hidden", "");
        warningList.innerHTML = "";
      }
    }

    const chosenTargetCount = ["fsapi", "git", "cf"].filter(
      (id) => this._availability?.targets?.[id]?.available && this._selectedTargets[id]
    ).length;

    const hasActiveTargets = Boolean(this._availability?.hasAnyActive);
    if (!hasActiveTargets && this._availability) {
      this._showError(
        "No active upload persistence targets available. Connect a Master Directory (File System API), enable Git Worker, or enable Cloudflare Worker API in Site Configuration."
      );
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
      submitLabel.textContent = this._phase === "uploading" ? "Uploading..." : "Upload Asset";
    }
  }

  _showError(message, source = "validation") {
    const banner = this._id("wau-error-banner");
    if (!banner) return;
    banner.dataset.source = source;
    banner.removeAttribute("hidden");
    banner.innerHTML = `
      <svg-icon src="/_WOOSH_/ionicons/svg/alert-circle.svg" class="icon" style="flex-shrink:0;margin-top:2px;"></svg-icon>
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
      this._showError("Please choose a file to upload.");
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

    const chosenTargets = ["fsapi", "git", "cf"].filter(
      (id) => avail.targets[id]?.available && this._selectedTargets[id]
    );
    if (chosenTargets.length === 0) {
      this._showError("Select at least one active persistence target before uploading.");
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
          promptTitle: "Unlock Publisher Keypair to Upload Asset",
        });
      }
    } catch (err) {
      this._phase = "form";
      this._refreshFormState();
      this._showError(err?.message || "Keypair unlock canceled or failed.");
      return;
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
          label: "File System API",
          ok: true,
          detail: `Written to ${targetPath.uri}`,
        });
      } catch (err) {
        results.push({
          id: "fsapi",
          label: "File System API",
          ok: false,
          detail: err?.message || "Failed writing to local directory.",
        });
      }
    }

    if (chosenTargets.includes("cf")) {
      try {
        const contentType = inferAssetContentType(targetPath.siteRelPath, file.type);
        const cfRes = await publishToCfWorker({
          path: targetPath.siteRelPath,
          content: file,
          contentType,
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
        `Upload failed: ${results.map((r) => `${r.label}: ${r.detail}`).join(" | ")}`
      );
      return;
    }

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
          ? `Asset uploaded to ${targetPath.uri}`
          : `Asset uploaded to ${targetPath.uri} (${successCount}/${results.length} targets succeeded)`,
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
        ? `<svg-icon src="/_WOOSH_/ionicons/svg/checkmark-circle.svg" class="icon" style="color:var(--success);"></svg-icon>
           <span>Asset uploaded cleanly and ready to reference.</span>`
        : `<svg-icon src="/_WOOSH_/ionicons/svg/warning.svg" class="icon" style="color:var(--warning);"></svg-icon>
           <span>Uploaded with partial target failures. Review target status below.</span>`;
    }

    if (uriInput) {
      uriInput.value = uri;
    }
    if (copyLabel) {
      copyLabel.textContent = "Copy URI";
    }
    if (copyIcon) {
      copyIcon.setAttribute("src", "/_WOOSH_/ionicons/svg/copy.svg");
    }

    if (targetsList) {
      targetsList.innerHTML = results
        .map(
          (r) => `
            <div class="wau-result-target-row">
              <span>${escapeHtml(r.label)}</span>
              <span class="${r.ok ? "wau-status-ok" : "wau-status-err"}">${escapeHtml(
            r.ok ? `OK · ${r.detail}` : `Error · ${r.detail}`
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
