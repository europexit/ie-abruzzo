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

import { saveFileSmart, downloadAsBlob } from "../../lib/fileIO.js";
import { cleanLibreOfficeHTML } from "../lib/oocleanup.js";
import { OverlayManager } from "../../lib/OverlayManager.js";
import { prepareLifecycleHooks } from "../../lib/lifecycleRegistry.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../lib/engine.js";

/**
 * Decoupled Page Actions Web Component (Create, Import, Download, Delete, Snapshots).
 * @extends HTMLElement
 */
export class PageActionsPlugin extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._cloneManager = null;
    this._snapOverlay = null;
    this._deleteOverlay = null;
    this._pendingSnapTarget = null;
    this._pendingDeleteDetail = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  _getEditableContent() {
    return document.getElementById("woosh-editable-content") || document.querySelector("block-editor");
  }

  _getSuggestedFilename() {
    const canonicalLink = document.head.querySelector('link[rel="canonical"]');
    if (canonicalLink) {
      const href = canonicalLink.getAttribute("href");
      if (href) {
        try {
          return new URL(href).pathname.split("/").pop() || "index.html";
        } catch {
          return href.split("/").pop() || "index.html";
        }
      }
    }
    return location.pathname.split("/").pop() || "index.html";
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
      throw new Error("SmartPageEngine is not active to serialize HTML.");
    }
    return htmlPromise;
  }

  _flashOfferLoad(targetUrl, message) {
    if (targetUrl === window.location.pathname) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, { message: `${message} (Current Page)` });
      return;
    }
    emitWooshEvent(WOOSH_EVENTS.FLASH, {
      message,
      action: {
        label: "🚀 Load Page",
        callback: () => {
          window.location.href = targetUrl;
        },
      },
    });
  }

  render() {
    const cssUrl = new URL("../engine/SmartPageComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';
      </style>

      <input type="file" id="woosh-import-input" accept=".html,.htm" style="display: none;">

      <!-- CREATE NEW PAGE MODAL -->
      <div id="woosh-clone-overlay" hidden>
        <div id="woosh-clone-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.25rem;">
            <h2 style="margin: 0;"><svg-icon src="/_WOOSH_/ionicons/svg/add-circle.svg" class="icon"></svg-icon> Create New Page</h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-clone-close-btn" title="Close" aria-label="Close" style="min-height: 36px; min-width: 36px; padding: 4px 10px; font-size: 14px; border-radius: 8px;">✕</button>
          </div>
          <div class="woosh-form-group">
            <label for="woosh-clone-title">Page Title</label>
            <input type="text" id="woosh-clone-title" placeholder="e.g. Nuova Notizia">
          </div>
          <div class="woosh-form-group">
            <label for="woosh-clone-filename">Filename or Folder Slug</label>
            <input type="text" id="woosh-clone-filename" placeholder="e.g. nuova-notizia.html or nuova-sezione">
          </div>
          <div class="woosh-form-group">
            <label>Page Structure Choice</label>
            <div class="woosh-radio-group" style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px;">
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 500;">
                <input type="radio" name="clone-location" value="sister" checked>
                <svg-icon src="/_WOOSH_/ionicons/svg/document-text.svg" class="icon"></svg-icon> Sister page (same folder)
              </label>
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 500;">
                <input type="radio" name="clone-location" value="peer">
                <svg-icon src="/_WOOSH_/ionicons/svg/folder.svg" class="icon"></svg-icon> Peer page (new folder on same level)
              </label>
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 500;">
                <input type="radio" name="clone-location" value="child">
                <svg-icon src="/_WOOSH_/ionicons/svg/folder-open.svg" class="icon"></svg-icon> Child page (new folder inside current folder)
              </label>
            </div>
          </div>
          <div id="woosh-clone-actions" style="margin-top: 20px; display: flex; gap: 10px; justify-content: flex-end;">
            <button class="woosh-btn woosh-overlay-cancel" id="woosh-clone-cancel">Cancel</button>
            <button class="woosh-btn active woosh-overlay-apply" id="woosh-clone-confirm">Save Draft Page</button>
          </div>
        </div>
      </div>

      <!-- SNAPSHOT LABEL MODAL -->
      <div id="woosh-snap-overlay" class="woosh-modal-backdrop" hidden style="position:fixed;inset:0;background:rgba(15,23,42,0.55);display:none;align-items:center;justify-content:center;z-index:10050;padding:16px;">
        <div id="woosh-snap-modal" style="background:var(--background-alt,#fff);color:var(--text-main,#0f172a);border:1px solid var(--border,#cbd5e1);border-radius:14px;padding:22px;width:min(440px,94vw);box-shadow:var(--shadow);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
            <h2 style="margin:0;font-size:1.15rem;"><svg-icon src="/_WOOSH_/ionicons/svg/camera.svg" class="icon"></svg-icon> Save Version Snapshot</h2>
            <button type="button" class="woosh-btn" id="woosh-snap-close-btn" aria-label="Close" style="min-height:32px;min-width:32px;padding:4px 8px;">✕</button>
          </div>
          <div class="woosh-form-group">
            <label for="woosh-snap-label">Snapshot Label</label>
            <input type="text" id="woosh-snap-label" placeholder="Version label">
          </div>
          <div style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;">
            <button type="button" class="woosh-btn" id="woosh-snap-cancel">Cancel</button>
            <button type="button" class="woosh-btn active" id="woosh-snap-confirm">Save Snapshot</button>
          </div>
        </div>
      </div>

      <!-- DELETE PAGE CONFIRMATION MODAL -->
      <div id="woosh-delete-overlay" hidden style="position:fixed;inset:0;background:rgba(15,23,42,0.55);display:none;align-items:center;justify-content:center;z-index:10050;padding:16px;">
        <div id="woosh-delete-modal" style="background:var(--background-alt,#fff);color:var(--text-main,#0f172a);border:1px solid var(--border,#cbd5e1);border-radius:14px;padding:22px;width:min(460px,94vw);box-shadow:var(--shadow);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
            <h2 style="margin:0;font-size:1.15rem;color:var(--danger,#b91c1c);"><svg-icon src="/_WOOSH_/ionicons/svg/trash.svg" class="icon"></svg-icon> Mark Page for Deletion</h2>
            <button type="button" class="woosh-btn" id="woosh-delete-close-btn" aria-label="Close" style="min-height:32px;min-width:32px;padding:4px 8px;">✕</button>
          </div>
          <p id="woosh-delete-prompt" style="margin:0 0 18px 0;font-size:0.92rem;line-height:1.5;"></p>
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button type="button" class="woosh-btn" id="woosh-delete-cancel">Cancel</button>
            <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-delete-confirm">Mark for Deletion</button>
          </div>
        </div>
      </div>
    `;
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const importInput = id("woosh-import-input");
    const cloneOverlay = id("woosh-clone-overlay");
    const cloneModal = id("woosh-clone-modal");
    const cloneTitle = id("woosh-clone-title");
    const cloneFilename = id("woosh-clone-filename");

    if (cloneModal) {
      cloneModal.addEventListener("mousedown", (e) => e.stopPropagation());
      cloneModal.addEventListener("click", (e) => e.stopPropagation());
    }

    this._cloneManager = new OverlayManager(cloneOverlay, {
      closeOnBackdrop: false,
      onOpen: () => {
        const currentName = this._getSuggestedFilename();
        const nameParts = currentName.split(".");
        nameParts.pop();
        cloneTitle.value = "Nuova Pagina";
        cloneFilename.value = nameParts.join(".") + "-nuova.html";
      },
      onApply: async () => {
        await this._createDraftPage({
          titleVal: cloneTitle.value.trim() || "Nuova Pagina",
          rawName: cloneFilename.value.trim(),
          selectedLoc:
            this.shadowRoot.querySelector('input[name="clone-location"]:checked')?.value || "sister",
        });
      },
    });

    // ── Snapshot Modal ──
    const snapOverlay = id("woosh-snap-overlay");
    const snapInput = id("woosh-snap-label");
    const closeSnap = () => {
      if (snapOverlay) {
        snapOverlay.style.display = "none";
        snapOverlay.setAttribute("hidden", "");
      }
      this._pendingSnapTarget = null;
    };
    const openSnap = (target) => {
      this._pendingSnapTarget = target || this._getEditableContent();
      if (!this._pendingSnapTarget?.saveVersion) {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "No <block-editor> found to snapshot.",
          isError: true,
        });
        return;
      }
      if (snapInput) snapInput.value = `Version ${new Date().toLocaleString()}`;
      if (snapOverlay) {
        snapOverlay.removeAttribute("hidden");
        snapOverlay.style.display = "flex";
        requestAnimationFrame(() => snapInput?.select());
      }
    };
    id("woosh-snap-close-btn")?.addEventListener("click", closeSnap);
    id("woosh-snap-cancel")?.addEventListener("click", closeSnap);
    snapOverlay?.addEventListener("click", (e) => {
      if (e.target === snapOverlay) closeSnap();
    });
    id("woosh-snap-confirm")?.addEventListener("click", () => {
      const label = snapInput?.value?.trim() || `Version ${new Date().toLocaleString()}`;
      this._pendingSnapTarget?.saveVersion?.(label);
      closeSnap();
      emitWooshEvent(WOOSH_EVENTS.FLASH, { message: `📸 Snapshot saved: "${label}"` });
    });

    // ── Delete Confirmation Modal ──
    const deleteOverlay = id("woosh-delete-overlay");
    const deletePrompt = id("woosh-delete-prompt");
    const closeDelete = () => {
      if (deleteOverlay) {
        deleteOverlay.style.display = "none";
        deleteOverlay.setAttribute("hidden", "");
      }
      this._pendingDeleteDetail = null;
    };
    const openDeleteConfirm = (detail) => {
      const currentName = detail?.suggestedFilename || this._getSuggestedFilename();
      this._pendingDeleteDetail = { currentName, renderOriginal: detail?.renderOriginal ?? true };
      if (deletePrompt) {
        deletePrompt.textContent = `Are you sure you want to mark "${currentName}" for deletion? This creates a -todelete marker file without destroying source history.`;
      }
      if (deleteOverlay) {
        deleteOverlay.removeAttribute("hidden");
        deleteOverlay.style.display = "flex";
      }
    };
    id("woosh-delete-close-btn")?.addEventListener("click", closeDelete);
    id("woosh-delete-cancel")?.addEventListener("click", closeDelete);
    deleteOverlay?.addEventListener("click", (e) => {
      if (e.target === deleteOverlay) closeDelete();
    });
    id("woosh-delete-confirm")?.addEventListener("click", async () => {
      const ctx = this._pendingDeleteDetail;
      closeDelete();
      if (ctx) await this._executeDeleteMarker(ctx);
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
        if (content) content.innerHTML = cleaned;
        emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "import" });
        await this._emitPhase("woosh:after-import", {
          file,
          html: cleaned,
          target: content,
        });
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message:
            beforeImport.warnings.length > 0
              ? `⚠️ HTML imported with ${beforeImport.warnings.length} warning(s) (see console).`
              : "✅ HTML document imported and cleaned.",
          isError: beforeImport.warnings.length > 0,
        });
      } catch (err) {
        console.error("Import error:", err);
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "Import failed: " + err.message,
          isError: true,
        });
      } finally {
        importInput.value = "";
      }
    });

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_PAGE_CREATOR, () => this._cloneManager?.open()),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_IMPORT, () => importInput?.click()),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_DOWNLOAD, (e) => this._downloadCleanPage(e.detail || {})),
      onWooshEvent(WOOSH_EVENTS.TRIGGER_DELETE, (e) => openDeleteConfirm(e.detail || {})),
      onWooshEvent("woosh:open-snapshot-modal", (e) => openSnap(e.detail?.target)),
      onWooshEvent("woosh:close-overlays", () => {
        this._cloneManager?.close();
        closeSnap();
        closeDelete();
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
          ? `⚠️ Downloaded ${filename} with ${beforeDownload.warnings.length} component warning(s).`
          : `📥 Downloaded: ${filename}`;
      this._flashOfferLoad(filename, downloadMsg);
    } catch (err) {
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: "Download failed: " + err.message,
        isError: true,
      });
    }
  }

  async _createDraftPage({ titleVal, rawName, selectedLoc }) {
    if (!rawName) return;
    if (!rawName.endsWith(".html") && !rawName.endsWith(".htm")) {
      rawName += ".html";
    }

    const currentPath = location.pathname;
    const currentDir = currentPath.substring(0, currentPath.lastIndexOf("/") + 1);
    let targetPath = "";
    let relUpHref = "";

    if (selectedLoc === "sister") {
      targetPath = currentDir + rawName;
      const currentUp = document.head.querySelector('link[rel="up"]');
      relUpHref = currentUp ? currentUp.getAttribute("href") : "index.html";
    } else if (selectedLoc === "peer") {
      const folderName = rawName.replace(/\.html$/, "");
      const parentDir = currentDir.replace(/[^/]+\/$/, "");
      targetPath = parentDir + folderName + "/index.html";
      relUpHref = "../index.html";
    } else if (selectedLoc === "child") {
      const folderName = rawName.replace(/\.html$/, "");
      targetPath = currentDir + folderName + "/index.html";
      relUpHref = "../" + this._getSuggestedFilename();
    }

    const beforeCreate = await this._emitPhase(
      WOOSH_EVENTS.BEFORE_CREATE_PAGE,
      { targetPath, title: titleVal, locationType: selectedLoc, relUpHref },
      { cancelable: true }
    );
    if (!beforeCreate.notCanceled) return;

    const { html: templateHtml, notCanceled } = await this._requestCleanHtml("create-page", targetPath);
    if (!notCanceled) return;

    const doc = new DOMParser().parseFromString(templateHtml, "text/html");
    doc.title = titleVal;

    let statusMeta = doc.head.querySelector('meta[name="woosh-status"]');
    if (!statusMeta) {
      statusMeta = doc.createElement("meta");
      statusMeta.setAttribute("name", "woosh-status");
      doc.head.appendChild(statusMeta);
    }
    statusMeta.setAttribute("content", "draft");

    if (relUpHref) {
      let upLink = doc.head.querySelector('link[rel="up"]');
      if (!upLink) {
        upLink = doc.createElement("link");
        upLink.setAttribute("rel", "up");
        doc.head.appendChild(upLink);
      }
      upLink.setAttribute("href", relUpHref);
    }

    const finalHtml = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
    const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];

    try {
      const saveRes = await saveFileSmart(targetPath, finalHtml, targetPath.split("/").pop(), types, {
        kind: "page",
      });
      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, { path: targetPath });
      await this._emitPhase(WOOSH_EVENTS.AFTER_CREATE_PAGE, {
        targetPath,
        title: titleVal,
        locationType: selectedLoc,
        relUpHref,
        savedDirectly: Boolean(saveRes?.savedDirectly),
        html: finalHtml,
      });
      this._flashOfferLoad(targetPath, `🚀 Draft page created: ${targetPath}`);
    } catch (err) {
      if (err?.name === "AbortError") return;
      downloadAsBlob(finalHtml, targetPath.split("/").pop());
      await this._emitPhase(WOOSH_EVENTS.AFTER_CREATE_PAGE, {
        targetPath,
        title: titleVal,
        locationType: selectedLoc,
        relUpHref,
        savedDirectly: false,
        html: finalHtml,
      });
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: `📥 Downloaded draft page: ${targetPath}`,
      });
    }
  }

  async _executeDeleteMarker({ currentName, renderOriginal }) {
    try {
      const nameParts = currentName.split(".");
      const ext = nameParts.pop();
      const newName = nameParts.join(".") + "-todelete." + ext;
      const currentDir = location.pathname.substring(0, location.pathname.lastIndexOf("/") + 1);
      const targetPath = currentDir + newName;

      const beforeDelete = await this._emitPhase(
        WOOSH_EVENTS.BEFORE_DELETE,
        { path: location.pathname, targetPath, currentName, newName },
        { cancelable: true }
      );
      if (!beforeDelete.notCanceled) return;

      const { html, notCanceled } = await this._requestCleanHtml("delete", targetPath);
      if (!notCanceled) return;

      const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
      const saveRes = await saveFileSmart(targetPath, html, newName, types, {
        kind: "delete-marker",
      });
      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, { path: targetPath });
      await this._emitPhase(WOOSH_EVENTS.AFTER_DELETE, {
        path: location.pathname,
        targetPath,
        currentName,
        newName,
        savedDirectly: Boolean(saveRes?.savedDirectly),
        renderOriginal,
      });
      emitWooshEvent(WOOSH_EVENTS.FLASH, {
        message: `✅ Page marked for deletion as "${newName}".`,
      });
    } catch (err) {
      if (err?.name !== "AbortError") {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "Deletion failed: " + err.message,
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
