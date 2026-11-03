/**
 * @file SmartPageComponent.js
 * @description Web Component shell for the Woosh SmartPage CMS toolbar.
 *
 * Encapsulates the toolbar UI, editing capabilities, draft/publish lifecycle,
 * metadata management, and direct File System Access API saving.
 */

import { generateSitemap } from "../lib/sitemap-generator.js";
import {
  readPageMeta,
  applyPageMeta,
  autofillMeta,
  resolveBaseUrl,
} from "../lib/syncMetadata.js";
import { loadSiteConfig, checkOfficialSitemapConflict } from "../lib/siteConfigStore.js";
import { getCleanHTML } from "../lib/serializer.js";
import {
  saveFileSmart,
  saveWithFsApi,
  downloadAsBlob,
  isFileSystemApiSupported,
  readFileFromDir,
  resolvePath,
} from "../lib/fileIO.js";
import { getStoredDirHandle, verifyDirPermission } from "../lib/dirStore.js";
import {
  registerDraftInCache,
  markDraftPublishedInCache,
  getSiteCache,
} from "../lib/siteScanner.js";
import { cleanLibreOfficeHTML } from "../lib/oocleanup.js";
import { OverlayManager } from "../lib/OverlayManager.js";

class SmartPageComponent extends HTMLElement {
  constructor() {
    super();
    this.isEditMode = localStorage.getItem("WooshEditMode") === "True";
    this.isDirty = false;
    this.fileHandle = null;
    this._isEditing = false;
    this._flashTimeout = null;

    this.attachShadow({ mode: "open" });
    this.initSmartPage = this.initSmartPage.bind(this);
    this.$ui = {};
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  connectedCallback() {
    console.log("SmartPageComponent connected. Initializing system...");
    this.initSmartPage();
    this.initDragging();
  }

  disconnectedCallback() {
    if (this._keydownHandler) {
      document.removeEventListener("keydown", this._keydownHandler);
    }
    if (this._beforeUnloadHandler) {
      window.removeEventListener("beforeunload", this._beforeUnloadHandler);
    }
  }

  _q(selector) {
    return this.shadowRoot.querySelector(selector);
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  getSuggestedFilename() {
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

  isCurrentDraft() {
    const metaStatus = document.head.querySelector('meta[name="woosh-status"]');
    if (metaStatus && metaStatus.getAttribute("content") === "draft") {
      return true;
    }
    const cache = getSiteCache();
    if (cache && Array.isArray(cache.drafts)) {
      return cache.drafts.includes(window.location.pathname);
    }
    return false;
  }

  // ── UI Initialisation ─────────────────────────────────────────────────────
  initSmartPage() {
    const cssUrl = new URL("./SmartPageComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
        <style>
          @import '${cssUrl}';
        </style>

        <div id="woosh-toolbar">
            <button class="woosh-btn" id="woosh-edit-btn" title="Toggle Edit Mode">
                <svg-icon src="/_WOOSH_/ionicons/svg/pencil.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Edit</span>
            </button>
            <button class="woosh-btn" id="woosh-import-btn" title="Import HTML Document">
                <svg-icon src="/_WOOSH_/ionicons/svg/log-in.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Import</span>
            </button>
            <input type="file" id="woosh-import-input" accept=".html,.htm" style="display: none;">

            <button class="woosh-btn" id="woosh-meta-btn" title="Edit Page Meta (desc, rel)">
                <svg-icon src="/_WOOSH_/ionicons/svg/pricetag.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Meta</span>
            </button>
            <button class="woosh-btn" id="woosh-baseurl-btn" title="Base URL Page Tester (test pages with site assets)">
                <svg-icon src="/_WOOSH_/ionicons/svg/globe.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Base</span>
            </button>



            <div class="woosh-separator"></div>

            <button class="woosh-btn" id="woosh-undo-btn" title="Undo (Ctrl+Z)">
                <svg-icon src="/_WOOSH_/ionicons/svg/arrow-undo.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Undo</span>
            </button>
            <button class="woosh-btn" id="woosh-redo-btn" title="Redo (Ctrl+Y)">
                <svg-icon src="/_WOOSH_/ionicons/svg/arrow-redo.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Redo</span>
            </button>

            <div class="woosh-separator"></div>

            <button class="woosh-btn" id="woosh-version-save-btn" title="Save Snapshot/Version">
                <svg-icon src="/_WOOSH_/ionicons/svg/camera.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Snap</span>
            </button>

            <div class="woosh-separator"></div>

            <button class="woosh-btn woosh-save-btn" id="woosh-save-btn" title="Save Page">
                <svg-icon src="/_WOOSH_/ionicons/svg/save.svg" class="icon"></svg-icon> <span class="woosh-dirty-dot" id="woosh-dirty-dot"></span>
                <span class="woosh-btn-label">Save</span>
            </button>

            <button class="woosh-btn woosh-publish-btn" id="woosh-publish-btn" title="Publish Draft Page" style="display: none;">
                <svg-icon src="/_WOOSH_/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Publish</span>
            </button>

            <button class="woosh-btn woosh-save-btn" id="woosh-download-btn" title="Download HTML file">
                <svg-icon src="/_WOOSH_/ionicons/svg/download.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Download</span>
            </button>

            <div class="woosh-separator"></div>

            <label class="woosh-checkbox-label" title="When ON, saves original structural tags.">
                <input type="checkbox" id="woosh-render-original" checked>
                <span>Orig</span>
            </label>

            <div class="woosh-separator"></div>

            <button class="woosh-btn" id="woosh-clone-btn" title="Create New Page">
                <svg-icon src="/_WOOSH_/ionicons/svg/add-circle.svg" class="icon"></svg-icon> <span class="woosh-btn-label">New Page</span>
            </button>

            <button class="woosh-btn woosh-delete-btn" id="woosh-delete-btn" title="Delete this page">
                <svg-icon src="/_WOOSH_/ionicons/svg/trash.svg" class="icon"></svg-icon> <span class="woosh-btn-label">Delete</span>
            </button>





            <div class="woosh-spacer"></div>
            <button type="button" class="woosh-btn" id="woosh-drag-handle" title="Drag to move toolbar" aria-label="Drag to move toolbar">
                <svg-icon src="/_WOOSH_/ionicons/svg/move.svg" class="icon"></svg-icon>
                <span class="woosh-btn-label">Move</span>
            </button>
        </div>



        <!-- PAGE META MODAL -->
        <div id="woosh-meta-overlay" hidden>
            <div id="woosh-meta-modal">
                <h2>🏷️ Edit Page Meta</h2>
                <div style="max-height: 60vh; overflow-y: auto; padding-right: 10px;">

                    <!-- ── Basic SEO ── -->
                    <div class="woosh-form-group">
                        <label for="woosh-meta-title">Page Title</label>
                        <input type="text" id="woosh-meta-title">
                    </div>
                    <div class="woosh-form-group">
                        <label for="woosh-meta-lang">Language</label>
                        <input type="text" id="woosh-meta-lang">
                    </div>
                    <div class="woosh-form-group">
                        <label for="woosh-meta-desc">Description</label>
                        <textarea id="woosh-meta-desc"></textarea>
                    </div>
                    <div class="woosh-form-group">
                        <label for="woosh-meta-date">Publication Date</label>
                        <input type="text" id="woosh-meta-date">
                    </div>

                    <!-- ── Social Previews ── -->
                    <details class="woosh-meta-section" open>
                        <summary>Social Previews (OG / Twitter)</summary>
                        <div class="woosh-meta-section-body">
                            <div class="woosh-form-group">
                                <label for="woosh-meta-ogtitle">OG Title</label>
                                <input type="text" id="woosh-meta-ogtitle" placeholder="Falls back to Page Title">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-ogdesc">OG Description</label>
                                <textarea id="woosh-meta-ogdesc" placeholder="Falls back to Description"></textarea>
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-ogimage">OG Image URL</label>
                                <input type="text" id="woosh-meta-ogimage" placeholder="https://example.com/image.jpg">
                            </div>
                            <div class="woosh-separator" style="margin: 12px 0; width: 100%; height: 1px;"></div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-twcard">Twitter Card Type</label>
                                <select id="woosh-meta-twcard">
                                    <option value="">— auto —</option>
                                    <option value="summary">summary</option>
                                    <option value="summary_large_image">summary_large_image</option>
                                    <option value="player">player</option>
                                    <option value="app">app</option>
                                </select>
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-twtitle">Twitter Title</label>
                                <input type="text" id="woosh-meta-twtitle" placeholder="Falls back to Page Title">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-twdesc">Twitter Description</label>
                                <textarea id="woosh-meta-twdesc" placeholder="Falls back to Description"></textarea>
                            </div>
                        </div>
                    </details>

                    <!-- ── JSON-LD Structured Data ── -->
                    <details class="woosh-meta-section" open>
                        <summary>Page-Specific JSON-LD (Structured Data)</summary>
                        <div class="woosh-meta-section-body">
                            <p class="woosh-help-text" style="font-size:0.8rem; margin:0 0 10px 0; color:var(--text-secondary, #64748b);">
                                Page-specific metadata. Global website &amp; publisher schema is managed in <a href="/_WOOSH_/smartpage/config.html" target="_blank" style="color:var(--accent-primary, #6366f1); text-decoration:underline;">Site Configuration</a>.
                            </p>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-jld-type">@type</label>
                                <select id="woosh-meta-jld-type">
                                    <option value="">— select —</option>
                                    <option value="Article">Article</option>
                                    <option value="BlogPosting">BlogPosting</option>
                                    <option value="NewsArticle">NewsArticle</option>
                                    <option value="WebPage">WebPage</option>
                                    <option value="Product">Product</option>
                                    <option value="Event">Event</option>
                                    <option value="FAQPage">FAQPage</option>
                                    <option value="LocalBusiness">LocalBusiness</option>
                                    <option value="Organization">Organization</option>
                                    <option value="Person">Person</option>
                                    <option value="Recipe">Recipe</option>
                                    <option value="HowTo">HowTo</option>
                                    <option value="Course">Course</option>
                                    <option value="Review">Review</option>
                                </select>
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-jld-headline">Headline</label>
                                <input type="text" id="woosh-meta-jld-headline" placeholder="Falls back to Page Title">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-jld-image">Image URL</label>
                                <input type="text" id="woosh-meta-jld-image" placeholder="https://example.com/image.jpg">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-jld-description">Description</label>
                                <textarea id="woosh-meta-jld-description" placeholder="Falls back to Description"></textarea>
                            </div>
                            <div class="woosh-separator" style="margin: 12px 0; width: 100%; height: 1px;"></div>
                            <div class="woosh-jsonld-grid">
                                <div class="woosh-form-group">
                                    <label for="woosh-meta-jld-authortype">Author Type</label>
                                    <select id="woosh-meta-jld-authortype">
                                        <option value="Person">Person</option>
                                        <option value="Organization">Organization</option>
                                    </select>
                                </div>
                                <div class="woosh-form-group">
                                    <label for="woosh-meta-jld-authorname">Author Name</label>
                                    <input type="text" id="woosh-meta-jld-authorname">
                                </div>
                            </div>
                            <div class="woosh-jsonld-grid">
                                <div class="woosh-form-group">
                                    <label for="woosh-meta-jld-publishertype">Publisher Type</label>
                                    <select id="woosh-meta-jld-publishertype">
                                        <option value="Organization">Organization</option>
                                        <option value="Person">Person</option>
                                    </select>
                                </div>
                                <div class="woosh-form-group">
                                    <label for="woosh-meta-jld-publishername">Publisher Name</label>
                                    <input type="text" id="woosh-meta-jld-publishername">
                                </div>
                            </div>
                        </div>
                    </details>

                    <!-- ── Navigation Links ── -->
                    <details class="woosh-meta-section">
                        <summary>Navigation Links</summary>
                        <div class="woosh-meta-section-body">
                            <div class="woosh-form-group">
                                <label for="woosh-meta-canonical">Canonical URL</label>
                                <input type="text" id="woosh-meta-canonical">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-prev">rel="prev"</label>
                                <input type="text" id="woosh-meta-prev">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-next">rel="next"</label>
                                <input type="text" id="woosh-meta-next">
                            </div>
                            <div class="woosh-form-group">
                                <label for="woosh-meta-up">rel="up"</label>
                                <input type="text" id="woosh-meta-up">
                            </div>
                        </div>
                    </details>

                </div>
                <div id="woosh-meta-actions" style="margin-top: 20px; display: flex; gap: 10px; justify-content: flex-end;">
                    <button class="woosh-btn woosh-overlay-cancel" id="woosh-meta-cancel">Cancel</button>
                    <button class="woosh-btn active woosh-overlay-apply" id="woosh-meta-apply">✅ Apply</button>
                </div>
            </div>
        </div>

        <!-- CREATE NEW PAGE MODAL -->
        <div id="woosh-clone-overlay" hidden>
            <div id="woosh-clone-modal">
                <h2><svg-icon src="/_WOOSH_/ionicons/svg/add-circle.svg" class="icon"></svg-icon> Create New Page</h2>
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

        <div id="woosh-flash"></div>
    `;

    this._cacheUiRefs();
    this._wireListeners();
  }

  _cacheUiRefs() {
    const id = (i) => this._id(i);
    this.$ui.editBtn = id("woosh-edit-btn");
    this.$ui.saveBtn = id("woosh-save-btn");
    this.$ui.publishBtn = id("woosh-publish-btn");
    this.$ui.downloadBtn = id("woosh-download-btn");
    this.$ui.importBtn = id("woosh-import-btn") || id("woosh-upload-btn");
    this.$ui.importInput = id("woosh-import-input") || id("woosh-upload-input");
    this.$ui.uploadBtn = this.$ui.importBtn;
    this.$ui.uploadInput = this.$ui.importInput;
    this.$ui.gitBtn = id("woosh-git-btn");
    this.$ui.metaBtn = id("woosh-meta-btn");
    this.$ui.undoBtn = id("woosh-undo-btn");
    this.$ui.redoBtn = id("woosh-redo-btn");
    this.$ui.snapBtn = id("woosh-version-save-btn");
    this.$ui.cloneBtn = id("woosh-clone-btn");
    this.$ui.deleteBtn = id("woosh-delete-btn");

    this.$ui.dirtyDot = id("woosh-dirty-dot");
    this.$ui.flash = id("woosh-flash");

    this.$ui.metaOverlay = id("woosh-meta-overlay");
    this.$ui.cloneOverlay = id("woosh-clone-overlay");
    this.$ui.baseUrlBtn = id("woosh-baseurl-btn");
    this.$ui.metaTitle = id("woosh-meta-title");
    this.$ui.metaLang = id("woosh-meta-lang");
    this.$ui.metaDesc = id("woosh-meta-desc");
    this.$ui.metaDate = id("woosh-meta-date");
    this.$ui.metaOgTitle = id("woosh-meta-ogtitle");
    this.$ui.metaOgDesc = id("woosh-meta-ogdesc");
    this.$ui.metaOgImage = id("woosh-meta-ogimage");
    this.$ui.metaTwCard = id("woosh-meta-twcard");
    this.$ui.metaTwTitle = id("woosh-meta-twtitle");
    this.$ui.metaTwDesc = id("woosh-meta-twdesc");
    this.$ui.metaJldType = id("woosh-meta-jld-type");
    this.$ui.metaJldHeadline = id("woosh-meta-jld-headline");
    this.$ui.metaJldImage = id("woosh-meta-jld-image");
    this.$ui.metaJldDescription = id("woosh-meta-jld-description");
    this.$ui.metaJldAuthorType = id("woosh-meta-jld-authortype");
    this.$ui.metaJldAuthorName = id("woosh-meta-jld-authorname");
    this.$ui.metaJldPublisherType = id("woosh-meta-jld-publishertype");
    this.$ui.metaJldPublisherName = id("woosh-meta-jld-publishername");
    this.$ui.metaCanonical = id("woosh-meta-canonical");
    this.$ui.metaPrev = id("woosh-meta-prev");
    this.$ui.metaNext = id("woosh-meta-next");
    this.$ui.metaUp = id("woosh-meta-up");

    this.$ui.cloneTitle = id("woosh-clone-title");
    this.$ui.cloneFilename = id("woosh-clone-filename");
    this.$ui.renderOriginal = id("woosh-render-original");
  }

  _wireListeners() {
    const {
      editBtn, saveBtn, publishBtn, downloadBtn, importBtn, importInput, uploadBtn, uploadInput,
      gitBtn, gitOverlay, gitCommands, gitCopy,
      metaBtn, metaOverlay, baseUrlBtn,
      metaTitle, metaLang, metaDesc, metaDate,
      metaOgTitle, metaOgDesc, metaOgImage,
      metaTwCard, metaTwTitle, metaTwDesc,
      metaJldType, metaJldHeadline, metaJldImage, metaJldDescription,
      metaJldAuthorType, metaJldAuthorName,
      metaJldPublisherType, metaJldPublisherName,
      metaCanonical, metaPrev, metaNext, metaUp,
      undoBtn, redoBtn, snapBtn,
      cloneBtn, cloneOverlay, cloneTitle, cloneFilename,
      deleteBtn,
    } = this.$ui;

    const content = document.getElementById("woosh-editable-content");

    // ── Check if current page is draft & show publish button ──
    const isDraft = this.isCurrentDraft();
    if (isDraft) {
      publishBtn.style.display = "inline-flex";
    }

    // ── Edit toggle ──
    editBtn.addEventListener("click", () => {
      this._isEditing = !this._isEditing;
      if (content) content.editable = this._isEditing;
      editBtn.classList.toggle("active", this._isEditing);
      document.body.classList.toggle("woosh-editing", this._isEditing);
      this.showFlash(
        this._isEditing ? "Edit mode ON — click any block to edit" : "Edit mode OFF",
      );
    });

    if (content) {
      content.addEventListener("input", () => this.markDirty());
    }

    undoBtn.addEventListener("click", () => {
      if (content?.undo) content.undo();
    });

    redoBtn.addEventListener("click", () => {
      if (content?.redo) content.redo();
    });

    snapBtn.addEventListener("click", () => {
      if (content?.saveVersion) {
        const label = prompt(
          "Enter a label for this version:",
          `Version ${new Date().toLocaleString()}`,
        );
        if (label !== null) content.saveVersion(label);
      }
    });

    // ── Save Page ──
    saveBtn.addEventListener("click", async () => {
      try {
        const safe = await checkOfficialSitemapConflict();
        if (!safe) return;

        const html = await this._getCleanHTML();
        const suggestedName = this.getSuggestedFilename();
        const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];

        const res = await saveFileSmart(location.pathname, html, suggestedName, types);
        this.markClean();

        this.sitemapEditor.saveSitemap();
        if (res.savedDirectly) {
          this.showFlash("✅ Saved directly to site folder! Sitemap and feeds updated.");
        } else {
          this.showFlash("✅ Saved! Sitemap and feeds updated.");
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        console.error("Save error:", err);
        this.showFlash("Save failed: " + err.message, true);
      }
    });

    // ── Publish Draft Page ──
    publishBtn.addEventListener("click", async () => {
      try {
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

        const currentPath = location.pathname;
        const currentFileName = currentPath.split("/").pop() || "index.html";
        const pageTitle = document.title || currentFileName;

        // 2. Read rel="up" link to find parent page
        const upLink = document.head.querySelector('link[rel="up"]');
        const upHref = upLink ? upLink.getAttribute("href") : "";

        if (upHref) {
          const parentPath = "/" + resolvePath(currentPath, upHref);
          const rootDirHandle = await getStoredDirHandle();
          let parentHtml = "";

          try {
            if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
              parentHtml = await readFileFromDir(rootDirHandle, parentPath.substring(1));
            } else {
              const res = await fetch(parentPath);
              if (res.ok) parentHtml = await res.text();
            }
          } catch (e) {
            console.warn("Could not fetch parent page to update index:", e);
          }

          if (parentHtml) {
            const parser = new DOMParser();
            const parentDoc = parser.parseFromString(parentHtml, "text/html");

            // Look for index list in parent
            let indexList = parentDoc.querySelector(".woosh-dynamic-indexer-list");
            if (!indexList) {
              const editableBlock = parentDoc.querySelector("block-editor") || parentDoc.querySelector("main");
              if (editableBlock) {
                indexList = parentDoc.createElement("ul");
                indexList.className = "woosh-dynamic-indexer-list";
                editableBlock.appendChild(indexList);
              }
            }

            if (indexList) {
              // Check if link already exists
              const relLinkPath = currentFileName;
              const existingLink = Array.from(indexList.querySelectorAll("a")).find(
                (a) => a.getAttribute("href") === relLinkPath || a.getAttribute("href") === `./${relLinkPath}`
              );

              if (!existingLink) {
                const li = parentDoc.createElement("li");
                li.innerHTML = ` <a href="./${relLinkPath}">${pageTitle}</a> `;
                indexList.appendChild(li);

                const finalParentHtml = "<!DOCTYPE html>\n" + parentDoc.documentElement.outerHTML;
                const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
                await saveFileSmart(parentPath, finalParentHtml, parentPath.split("/").pop(), types);
                console.log(`✅ Updated parent page index list at ${parentPath}`);
              }
            }
          }
        }

        // 3. Save current page
        const html = await this._getCleanHTML();
        const suggestedName = this.getSuggestedFilename();
        const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];
        await saveFileSmart(currentPath, html, suggestedName, types);

        // 4. Update Sitemap & Cache
        this.sitemapEditor.saveSitemap();
        markDraftPublishedInCache(currentPath);

        this.markClean();
        publishBtn.style.display = "none";
        this.showFlash("🚀 Page published! Parent index, links, sitemap, and feeds updated.");
      } catch (err) {
        console.error("Publish failed:", err);
        this.showFlash("Publish failed: " + err.message, true);
      }
    });

    // ── Download ──
    downloadBtn.addEventListener("click", async () => {
      const html = await this._getCleanHTML();
      const filename = this.getSuggestedFilename();
      downloadAsBlob(html, filename);
      this._offerToLoadPageByPath(filename, "📥 Downloaded: " + filename);
    });

    // ── Import HTML Document ──
    const activeImportBtn = importBtn || uploadBtn;
    const activeImportInput = importInput || uploadInput;
    if (activeImportBtn && activeImportInput) {
      activeImportBtn.addEventListener("click", () => activeImportInput.click());
      activeImportInput.addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const cleaned = cleanLibreOfficeHTML(text);
          if (content) content.innerHTML = cleaned;
          this.markDirty();
          this.showFlash("✅ HTML document imported and cleaned.");
          activeImportInput.value = "";
        } catch (err) {
          console.error("Import error:", err);
          this.showFlash("Import failed: " + err.message, true);
        }
      });
    }




    // ── Base URL Page Tester Button ──
    if (baseUrlBtn) {
      baseUrlBtn.addEventListener("click", () => {
        let editor = document.querySelector("base-url-editor, base-url");
        if (!editor) {
          editor = document.createElement("base-url-editor");
          editor.setAttribute("mode", "floating");
          document.body.appendChild(editor);
        }
        if (typeof editor.show === "function") {
          editor.show();
        } else if (typeof editor.toggle === "function") {
          editor.toggle();
        }
      });
    }

    // ── Meta Overlay ──
    const populateMetaFields = (v) => {
      metaTitle.value    = v.title;
      metaLang.value     = v.lang;
      metaDesc.value     = v.desc;
      metaDate.value     = v.date;
      metaOgTitle.value  = v.ogTitle;
      metaOgDesc.value   = v.ogDesc;
      metaOgImage.value  = v.ogImage;
      metaTwCard.value   = v.twCard;
      metaTwTitle.value  = v.twTitle;
      metaTwDesc.value   = v.twDesc;
      metaCanonical.value = v.canonical;
      metaPrev.value     = v.prev;
      metaNext.value     = v.next;
      metaUp.value       = v.up;

      // JSON-LD structured fields
      const jld = v.jsonLd || {};
      metaJldType.value          = jld.type || "";
      metaJldHeadline.value      = jld.headline || "";
      metaJldImage.value         = jld.image || "";
      metaJldDescription.value   = jld.description || "";
      metaJldAuthorType.value    = jld.authorType || "Person";
      metaJldAuthorName.value    = jld.authorName || "";
      metaJldPublisherType.value = jld.publisherType || "Organization";
      metaJldPublisherName.value = jld.publisherName || "";
    };

    const collectMetaFields = () => ({
      title:     metaTitle.value,
      lang:      metaLang.value,
      desc:      metaDesc.value,
      date:      metaDate.value,
      ogTitle:   metaOgTitle.value,
      ogDesc:    metaOgDesc.value,
      ogImage:   metaOgImage.value,
      twCard:    metaTwCard.value,
      twTitle:   metaTwTitle.value,
      twDesc:    metaTwDesc.value,
      canonical: metaCanonical.value,
      prev:      metaPrev.value,
      next:      metaNext.value,
      up:        metaUp.value,
      jsonLd: {
        type:          metaJldType.value,
        headline:      metaJldHeadline.value,
        image:         metaJldImage.value,
        description:   metaJldDescription.value,
        authorType:    metaJldAuthorType.value,
        authorName:    metaJldAuthorName.value,
        publisherType: metaJldPublisherType.value,
        publisherName: metaJldPublisherName.value,
        _extra:        this._jsonLdExtra || {},
      },
    });

    const metaManager = new OverlayManager(metaOverlay, {
      onOpen: async () => {
        const values = readPageMeta();
        // Preserve _extra for round-tripping non-form JSON-LD fields
        this._jsonLdExtra = values.jsonLd?._extra || {};
        // Auto-autofill empty fields on open
        const config = await loadSiteConfig();
        autofillMeta(values, resolveBaseUrl(config));
        populateMetaFields(values);
      },
      onApply: () => {
        applyPageMeta(collectMetaFields());
        this.markDirty();
        this.showFlash("Meta information updated");
      },
    });
    metaBtn.addEventListener("click", () => metaManager.open());

    // ── Create Page Overlay (Sister, Peer, Child options) ──
    const cloneManager = new OverlayManager(cloneOverlay, {
      onOpen: () => {
        const currentName = this.getSuggestedFilename();
        const nameParts = currentName.split(".");
        nameParts.pop();
        cloneTitle.value = "Nuova Pagina";
        cloneFilename.value = nameParts.join(".") + "-nuova.html";
      },
      onApply: async () => {
        const titleVal = cloneTitle.value.trim() || "Nuova Pagina";
        let rawName = cloneFilename.value.trim();
        if (!rawName) return;
        if (!rawName.endsWith(".html") && !rawName.endsWith(".htm")) {
          rawName += ".html";
        }

        const selectedLoc = this.shadowRoot.querySelector('input[name="clone-location"]:checked')?.value || "sister";
        const currentPath = location.pathname;
        const currentDir = currentPath.substring(0, currentPath.lastIndexOf("/") + 1);

        let targetPath = "";
        let relUpHref = "";
        let relPrevHref = "";

        if (selectedLoc === "sister") {
          // Sister page in same folder e.g. /notizie/nuova.html
          targetPath = currentDir + rawName;
          const currentUp = document.head.querySelector('link[rel="up"]');
          relUpHref = currentUp ? currentUp.getAttribute("href") : "index.html";
          relPrevHref = this.getSuggestedFilename();
        } else if (selectedLoc === "peer") {
          // Peer page in its own folder on same level e.g. /nuova-sezione/index.html
          const folderName = rawName.replace(/\.html$/, "");
          const parentDir = currentDir.replace(/[^/]+\/$/, ""); // move one directory up
          targetPath = parentDir + folderName + "/index.html";
          relUpHref = "../index.html";
          relPrevHref = "";
        } else if (selectedLoc === "child") {
          // Child page in a folder contained in current folder e.g. /notizie/subfolder/index.html
          const folderName = rawName.replace(/\.html$/, "");
          targetPath = currentDir + folderName + "/index.html";
          relUpHref = "../" + this.getSuggestedFilename();
          relPrevHref = "";
        }

        // Generate draft template HTML
        const templateHtml = await this._getCleanHTML(targetPath);
        const parser = new DOMParser();
        const doc = parser.parseFromString(templateHtml, "text/html");
        const head = doc.head;

        // Set Title
        doc.title = titleVal;

        // Add woosh-status draft tag
        let statusMeta = head.querySelector('meta[name="woosh-status"]');
        if (!statusMeta) {
          statusMeta = doc.createElement("meta");
          statusMeta.setAttribute("name", "woosh-status");
          head.appendChild(statusMeta);
        }
        statusMeta.setAttribute("content", "draft");

        // Set rel="up"
        if (relUpHref) {
          let upLink = head.querySelector('link[rel="up"]');
          if (!upLink) {
            upLink = doc.createElement("link");
            upLink.setAttribute("rel", "up");
            head.appendChild(upLink);
          }
          upLink.setAttribute("href", relUpHref);
        }

        // Set rel="prev"
        if (relPrevHref) {
          let prevLink = head.querySelector('link[rel="prev"]');
          if (!prevLink) {
            prevLink = doc.createElement("link");
            prevLink.setAttribute("rel", "prev");
            head.appendChild(prevLink);
          }
          prevLink.setAttribute("href", relPrevHref);
        }

        // Reset rel="next" on draft
        let nextLink = head.querySelector('link[rel="next"]');
        if (nextLink) nextLink.setAttribute("href", "");

        const finalHtml = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
        const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];

        try {
          await saveFileSmart(targetPath, finalHtml, targetPath.split("/").pop(), types);
          registerDraftInCache(targetPath);
          this._offerToLoadPageByPath(targetPath, `🚀 Draft page created: ${targetPath}`);
        } catch (err) {
          if (err.name === "AbortError") return;
          downloadAsBlob(finalHtml, targetPath.split("/").pop());
          this.showFlash(`📥 Downloaded draft page: ${targetPath}`);
        }
      },
    });
    cloneBtn.addEventListener("click", () => cloneManager.open());

    // ── Delete Page ──
    deleteBtn.addEventListener("click", async () => {
      const currentName = this.getSuggestedFilename();
      const confirmMsg = `Are you sure you want to delete "${currentName}"?\n\nThis will mark the file for deletion.`;
      if (!confirm(confirmMsg)) return;

      try {
        const html = await this._getCleanHTML();
        const nameParts = currentName.split(".");
        const ext = nameParts.pop();
        const newName = nameParts.join(".") + "-todelete." + ext;
        const currentDir = location.pathname.substring(0, location.pathname.lastIndexOf("/") + 1);
        const targetPath = currentDir + newName;
        const types = [{ description: "HTML Files", accept: { "text/html": [".html", ".htm"] } }];

        await saveFileSmart(targetPath, html, newName, types);
        this.showFlash(`✅ Page marked for deletion as "${newName}".`);
      } catch (err) {
        if (err.name !== "AbortError") {
          this.showFlash("Deletion failed: " + err.message, true);
        }
      }
    });

    // ── Keyboard shortcuts ──
    const allManagers = [metaManager, cloneManager];
    this._keydownHandler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        saveBtn.click();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "e") {
        e.preventDefault();
        editBtn.click();
      }
      if (e.key === "Escape") {
        allManagers.forEach((m) => m.close());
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

  // ── Dragging ──────────────────────────────────────────────────────────────
  initDragging() {
    const toolbar = this._id("woosh-toolbar");
    const dragHandle = this._id("woosh-drag-handle");
    if (!toolbar || !dragHandle) return;

    let activePointerId = null;

    const onStart = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      this._isDragging = true;
      dragHandle.classList.add("dragging");

      if (e.pointerId !== undefined) {
        activePointerId = e.pointerId;
        try {
          dragHandle.setPointerCapture(e.pointerId);
        } catch (_) {}
      }

      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;

      const rect = toolbar.getBoundingClientRect();
      this._startX = clientX;
      this._startY = clientY;
      this._initialX = rect.left;
      this._initialY = rect.top;

      toolbar.style.transition = "none";
      toolbar.style.bottom = "auto";
      toolbar.style.left = `${this._initialX}px`;
      toolbar.style.top = `${this._initialY}px`;
      toolbar.style.transform = "none";
      toolbar.style.margin = "0";
      document.body.style.userSelect = "none";
    };

    const onMove = (e) => {
      if (!this._isDragging) return;
      if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;

      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;

      const maxX = Math.max(0, window.innerWidth - toolbar.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - toolbar.offsetHeight);
      const newX = Math.max(0, Math.min(maxX, this._initialX + (clientX - this._startX)));
      const newY = Math.max(0, Math.min(maxY, this._initialY + (clientY - this._startY)));

      toolbar.style.left = `${newX}px`;
      toolbar.style.top = `${newY}px`;
    };

    const onEnd = (e) => {
      if (!this._isDragging) return;
      this._isDragging = false;
      dragHandle.classList.remove("dragging");

      const pointerIdToRelease = (e && e.pointerId !== undefined) ? e.pointerId : activePointerId;
      if (pointerIdToRelease !== null) {
        try {
          dragHandle.releasePointerCapture(pointerIdToRelease);
        } catch (_) {}
      }
      activePointerId = null;

      toolbar.style.transition = "";
      document.body.style.userSelect = "";
    };

    // Modern Pointer Events (handles mouse, touch, pen with capture)
    if (window.PointerEvent) {
      dragHandle.addEventListener("pointerdown", onStart);
      dragHandle.addEventListener("pointerup", onEnd);
      dragHandle.addEventListener("pointercancel", onEnd);
      dragHandle.addEventListener("lostpointercapture", onEnd);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    }

    // Fallbacks for mouse and touch
    dragHandle.addEventListener("mousedown", onStart);
    dragHandle.addEventListener("touchstart", onStart, { passive: false });
    dragHandle.addEventListener("mouseup", onEnd);
    dragHandle.addEventListener("touchend", onEnd);
    dragHandle.addEventListener("touchcancel", onEnd);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("mouseup", onEnd);
    window.addEventListener("touchend", onEnd);
    window.addEventListener("touchcancel", onEnd);

    dragHandle.addEventListener("click", (e) => {
      e.preventDefault();
      if (this._isDragging) onEnd(e);
    });
  }

  // ── Flash Notification ────────────────────────────────────────────────────
  showFlash(msg, isError = false, action = null) {
    const flash = this.$ui.flash;
    if (!flash) return;

    flash.innerHTML = "";
    const icon = document.createElement("svg-icon");
    const iconName = isError ? "alert-circle" : action ? "rocket" : "checkmark-circle";
    icon.setAttribute("src", `/_WOOSH_/ionicons/svg/${iconName}.svg`);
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
      closeBtn.innerHTML = '<svg-icon src="/_WOOSH_/ionicons/svg/close.svg" class="icon"></svg-icon>';
      closeBtn.onclick = () => flash.classList.remove("visible");
      flash.appendChild(closeBtn);
      flash.style.pointerEvents = "auto";
    } else {
      flash.style.pointerEvents = "none";
    }

    flash.className = "visible" + (isError ? " error" : "");
    clearTimeout(this._flashTimeout);
    if (!action) {
      this._flashTimeout = setTimeout(
        () => flash.classList.remove("visible"),
        5000,
      );
    }
  }

  markDirty() {
    if (!this.isDirty) {
      this.isDirty = true;
      this.$ui.dirtyDot?.classList.add("visible");
    }
  }

  markClean() {
    this.isDirty = false;
    this.$ui.dirtyDot?.classList.remove("visible");
  }

  _offerToLoadPage(targetUrl, message) {
    this._offerToLoadPageByPath(targetUrl, message);
  }

  _offerToLoadPageByPath(targetUrl, message) {
    if (targetUrl === window.location.pathname) {
      this.showFlash(message + " (Current Page)");
      return;
    }
    this.showFlash(message, false, {
      label: "🚀 Load Page",
      callback: () => { window.location.href = targetUrl; },
    });
  }

  async _getCleanHTML(targetUrl = null) {
    return getCleanHTML({
      isEditing: this._isEditing,
      renderOriginal: this.$ui.renderOriginal?.checked ?? true,
      $ui: this.$ui,
    });
  }

  async savePage() {
    this.$ui.saveBtn?.click();
  }
}

if (!customElements.get("smart-page-ui")) {
  customElements.define("smart-page-ui", SmartPageComponent);
}
