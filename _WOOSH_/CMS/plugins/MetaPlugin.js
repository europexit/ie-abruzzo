/**
 * @file MetaPlugin.js
 * @module woosh/cms/plugins/MetaPlugin
 * @description CMS Web Component plugin (`<woosh-meta-plugin>`) providing the
 * Page Metadata & Schema.org Graph editor modal and the post-save Online Conflict warning modal.
 * Communicates strictly via DOM events on `document`.
 *
 * @customElement woosh-meta-plugin
 * @listens woosh:open-meta-editor
 * @listens woosh:online-conflict
 * @listens woosh:close-overlays
 * @fires woosh:content-dirty
 * @fires woosh:meta-updated
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import {
  readPageMeta,
  applyPageMeta,
  autofillMeta,
  resolveBaseUrl,
  buildUnifiedSchemaGraph,
} from "../lib/syncMetadata.js";
import { loadSiteConfig } from "../../lib/siteConfigStore.js";
import { OverlayManager } from "../../lib/OverlayManager.js";
import { formatReadableDate } from "../../lib/utils.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../lib/engine.js";

/**
 * Decoupled Page Metadata & Online Conflict modal Web Component.
 * @extends HTMLElement
 */
export class MetaPlugin extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._jsonLdExtra = {};
    this._customMeta = [];
    this._metaManager = null;
    this._conflictOverlay = null;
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

  render() {
    const cssUrl = new URL("../engine/SmartPageComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';
      </style>

      <!-- PAGE META MODAL -->
      <div id="woosh-meta-overlay" hidden>
        <div id="woosh-meta-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.25rem;">
            <h2 style="margin: 0;"><svg-icon src="/_WOOSH_/ionicons/svg/pricetag.svg" class="icon"></svg-icon> Page Metadata &amp; SEO</h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-meta-close-btn" title="Close" aria-label="Close" style="min-height: 36px; min-width: 36px; padding: 4px 10px; font-size: 14px; border-radius: 8px;">✕</button>
          </div>
          <div style="max-height: 60vh; overflow-y: auto; padding-right: 10px;">
            <p class="woosh-help-text" style="font-size:0.85rem; margin:0 0 16px 0; color:var(--text-secondary, #64748b);">
              Define your page metadata once. Woosh automatically generates standard HTML meta, OpenGraph, Twitter Cards, and interconnected Schema.org JSON-LD.
            </p>

            <div class="woosh-form-group">
              <label for="woosh-meta-title">Page Title</label>
              <input type="text" id="woosh-meta-title" placeholder="My Page Title">
            </div>
            <div class="woosh-form-group">
              <label for="woosh-meta-desc">Description</label>
              <textarea id="woosh-meta-desc" placeholder="A concise summary of this page (150-160 characters recommended)"></textarea>
            </div>
            <div class="woosh-form-group">
              <label for="woosh-meta-image">Featured / Social Image URL</label>
              <div style="display: flex; gap: 8px;">
                <input type="text" id="woosh-meta-image" placeholder="https://example.com/banner.jpg or /assets/banner.jpg" style="flex: 1;">
                <button type="button" class="woosh-btn" id="woosh-meta-img-preview-btn" style="min-height: 36px; padding: 4px 10px; font-size: 12px;">Inspect</button>
              </div>
              <div id="woosh-meta-img-thumb" style="display: none; margin-top: 8px; border-radius: 6px; overflow: hidden; max-height: 120px; border: 1px solid var(--border-color, #e2e8f0);">
                <img src="" alt="Preview" style="max-width: 100%; height: auto; display: block; object-fit: cover;">
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
              <div class="woosh-form-group">
                <label for="woosh-meta-type">Content Type</label>
                <select id="woosh-meta-type">
                  <option value="WebPage">WebPage (General)</option>
                  <option value="Article">Article</option>
                  <option value="BlogPosting">Blog Post</option>
                  <option value="NewsArticle">News Article</option>
                  <option value="AboutPage">About Page</option>
                  <option value="ContactPage">Contact Page</option>
                  <option value="FAQPage">FAQ Page</option>
                  <option value="Product">Product</option>
                  <option value="Event">Event</option>
                </select>
              </div>
              <div class="woosh-form-group">
                <label for="woosh-meta-lang">Language</label>
                <input type="text" id="woosh-meta-lang" placeholder="it, en, fr...">
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
              <div class="woosh-form-group">
                <label for="woosh-meta-author-name">Author Name</label>
                <input type="text" id="woosh-meta-author-name" placeholder="Author or Creator">
              </div>
              <div class="woosh-form-group">
                <label for="woosh-meta-author-type">Author Type</label>
                <select id="woosh-meta-author-type">
                  <option value="Person">Person</option>
                  <option value="Organization">Organization</option>
                </select>
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
              <div class="woosh-form-group">
                <label for="woosh-meta-date">Publication Date</label>
                <input type="text" id="woosh-meta-date" placeholder="YYYY-MM-DD">
              </div>
              <div class="woosh-form-group">
                <label for="woosh-meta-canonical">Canonical URL</label>
                <input type="text" id="woosh-meta-canonical" placeholder="https://example.com/page.html">
              </div>
            </div>

            <details class="woosh-meta-section" id="woosh-meta-overrides-details" style="margin-top: 14px;">
              <summary style="font-weight: 600; cursor: pointer; color: var(--text-primary, inherit);">Advanced &amp; Social Overrides</summary>
              <div class="woosh-meta-section-body" style="padding-top: 12px;">
                <p class="woosh-help-text" style="font-size:0.8rem; margin:0 0 10px 0; color:var(--text-secondary, #64748b);">
                  Leave empty to automatically use the core metadata above.
                </p>

                <div class="woosh-form-group">
                  <label for="woosh-meta-ogtitle">Custom OG Title</label>
                  <input type="text" id="woosh-meta-ogtitle" placeholder="Falls back to Page Title">
                </div>
                <div class="woosh-form-group">
                  <label for="woosh-meta-ogdesc">Custom OG Description</label>
                  <textarea id="woosh-meta-ogdesc" placeholder="Falls back to Description"></textarea>
                </div>
                <div class="woosh-form-group">
                  <label for="woosh-meta-ogimage">Custom OG Image URL</label>
                  <input type="text" id="woosh-meta-ogimage" placeholder="Falls back to Featured Image">
                </div>

                <div class="woosh-separator" style="margin: 12px 0; width: 100%; height: 1px; background: var(--border-color, #e2e8f0);"></div>

                <div class="woosh-form-group">
                  <label for="woosh-meta-twcard">Twitter Card Type</label>
                  <select id="woosh-meta-twcard">
                    <option value="">— auto (summary / summary_large_image) —</option>
                    <option value="summary">summary</option>
                    <option value="summary_large_image">summary_large_image</option>
                    <option value="player">player</option>
                    <option value="app">app</option>
                  </select>
                </div>
                <div class="woosh-form-group">
                  <label for="woosh-meta-twtitle">Custom Twitter Title</label>
                  <input type="text" id="woosh-meta-twtitle" placeholder="Falls back to Page Title">
                </div>
                <div class="woosh-form-group">
                  <label for="woosh-meta-twdesc">Custom Twitter Description</label>
                  <textarea id="woosh-meta-twdesc" placeholder="Falls back to Description"></textarea>
                </div>

                <div class="woosh-separator" style="margin: 12px 0; width: 100%; height: 1px; background: var(--border-color, #e2e8f0);"></div>

                <div class="woosh-form-group">
                  <label for="woosh-meta-up">rel="up" (Parent Directory / Page)</label>
                  <input type="text" id="woosh-meta-up" placeholder="../index.html">
                  <p class="woosh-help-text" style="font-size: 0.75rem; margin-top: 4px; color: var(--text-secondary, #64748b);">
                    Page reading order and Previous / Next sequence are inferred directly from their position in the Sitemap. Click the <strong style="color: var(--accent-primary, #6366f1);">Sitemap</strong> button on the toolbar to re-arrange pages and folders.
                  </p>
                </div>

                <div class="woosh-separator" style="margin: 12px 0; width: 100%; height: 1px; background: var(--border-color, #e2e8f0);"></div>
                <div class="woosh-form-group">
                  <label for="woosh-meta-jsonld-preview" style="display: flex; justify-content: space-between; align-items: center;">
                    <span>Generated Schema.org Graph</span>
                    <span style="font-size: 0.75rem; color: var(--accent-primary, #6366f1); font-weight: normal;">Live Linked Preview</span>
                  </label>
                  <pre id="woosh-meta-jsonld-preview" style="margin: 0; padding: 10px; background: var(--bg-tertiary, #0f172a); color: var(--text-code, #38bdf8); font-family: monospace; font-size: 0.75rem; border-radius: 6px; overflow-x: auto; max-height: 180px;"></pre>
                </div>
              </div>
            </details>
          </div>
          <div id="woosh-meta-actions" style="margin-top: 20px; display: flex; gap: 10px; justify-content: flex-end;">
            <button class="woosh-btn woosh-overlay-cancel" id="woosh-meta-cancel">Cancel</button>
            <button class="woosh-btn active woosh-overlay-apply" id="woosh-meta-apply">✅ Apply &amp; Sync</button>
          </div>
        </div>
      </div>

      <!-- ONLINE CONFLICT WARNING MODAL (Post-Save) -->
      <div id="woosh-conflict-overlay" hidden>
        <div id="woosh-conflict-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.25rem;">
            <h2 style="margin: 0; color: var(--warning, #b45309); font-size: 1.25rem; display: flex; align-items: center; gap: 8px;">
              <svg-icon src="/_WOOSH_/ionicons/svg/alert-circle.svg" class="icon" style="color: var(--warning, #b45309);"></svg-icon>
              Online Site Changed
            </h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-conflict-close-btn" title="Close" aria-label="Close" style="min-height: 36px; min-width: 36px; padding: 4px 10px; font-size: 14px; border-radius: 8px;">✕</button>
          </div>
          <div style="font-size: 0.95rem; line-height: 1.6; margin-bottom: 20px;">
            <p style="margin: 0 0 12px 0;"><strong>Notice:</strong> Your page was saved locally, but the live site has changed online since your last edit.</p>
            <div style="background: var(--background-main, #f8fafc); border: 1px solid var(--border, #e2e8f0); border-radius: 10px; padding: 14px; font-size: 0.85rem; margin-bottom: 14px; color: var(--text-main, #0f172a);">
              <p style="margin: 0 0 8px 0;"><strong>Online version:</strong> <span id="woosh-conflict-online-time">Unknown</span> (<a id="woosh-conflict-online-link" href="#" target="_blank" rel="noopener noreferrer" style="color: var(--text-link, #0369a1); text-decoration: underline;">view sitemap</a>)</p>
              <p style="margin: 0;"><strong>Local baseline:</strong> <span id="woosh-conflict-local-time">Unknown</span></p>
            </div>
            <p style="margin: 0; color: var(--text-alt, #475569);">Please check whether the online version now clashes with your edits.</p>
          </div>
          <div style="display: flex; gap: 10px; justify-content: flex-end;">
            <a id="woosh-conflict-review-btn" href="#" target="_blank" rel="noopener noreferrer" class="woosh-btn" style="text-decoration: none; display: inline-flex; align-items: center; gap: 6px;">
              <svg-icon src="/_WOOSH_/ionicons/svg/globe.svg" class="icon"></svg-icon> Open Online Site
            </a>
            <button type="button" class="woosh-btn active woosh-overlay-apply" id="woosh-conflict-dismiss-btn">Understood, Dismiss</button>
          </div>
        </div>
      </div>
    `;
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const metaOverlay = id("woosh-meta-overlay");
    const metaModal = id("woosh-meta-modal");
    const metaTitle = id("woosh-meta-title");
    const metaDesc = id("woosh-meta-desc");
    const metaImage = id("woosh-meta-image");
    const metaImgPreviewBtn = id("woosh-meta-img-preview-btn");
    const metaImgThumb = id("woosh-meta-img-thumb");
    const metaType = id("woosh-meta-type");
    const metaLang = id("woosh-meta-lang");
    const metaAuthorName = id("woosh-meta-author-name");
    const metaAuthorType = id("woosh-meta-author-type");
    const metaDate = id("woosh-meta-date");
    const metaCanonical = id("woosh-meta-canonical");
    const metaOgTitle = id("woosh-meta-ogtitle");
    const metaOgDesc = id("woosh-meta-ogdesc");
    const metaOgImage = id("woosh-meta-ogimage");
    const metaTwCard = id("woosh-meta-twcard");
    const metaTwTitle = id("woosh-meta-twtitle");
    const metaTwDesc = id("woosh-meta-twdesc");
    const metaUp = id("woosh-meta-up");
    const metaJsonLdPreview = id("woosh-meta-jsonld-preview");

    let activeSiteConfig = null;

    const updateImageThumb = (url) => {
      if (!metaImgThumb) return;
      const img = metaImgThumb.querySelector("img");
      if (url && url.trim()) {
        if (img) img.src = url.trim();
        metaImgThumb.style.display = "block";
      } else {
        metaImgThumb.style.display = "none";
        if (img) img.src = "";
      }
    };

    const collectMetaFields = () => ({
      title: metaTitle.value.trim(),
      desc: metaDesc.value.trim(),
      image: metaImage.value.trim(),
      type: metaType.value || "WebPage",
      lang: metaLang.value.trim() || "it",
      authorName: metaAuthorName.value.trim(),
      authorType: metaAuthorType.value || "Person",
      date: metaDate.value.trim(),
      canonical: metaCanonical.value.trim(),
      ogTitle: metaOgTitle.value.trim(),
      ogDesc: metaOgDesc.value.trim(),
      ogImage: metaOgImage.value.trim(),
      twCard: metaTwCard.value.trim(),
      twTitle: metaTwTitle.value.trim(),
      twDesc: metaTwDesc.value.trim(),
      up: metaUp.value.trim(),
      jsonLd: {
        type: metaType.value || "WebPage",
        headline: metaTitle.value.trim(),
        image: metaImage.value.trim() || metaOgImage.value.trim(),
        description: metaDesc.value.trim(),
        authorType: metaAuthorType.value || "Person",
        authorName: metaAuthorName.value.trim(),
        datePublished: metaDate.value.trim(),
        inLanguage: metaLang.value.trim() || "it",
        _extra: this._jsonLdExtra || {},
      },
      customMeta: this._customMeta || [],
    });

    const updateLiveGraphPreview = () => {
      if (!metaJsonLdPreview) return;
      try {
        const fields = collectMetaFields();
        const graph = buildUnifiedSchemaGraph(fields, activeSiteConfig);
        metaJsonLdPreview.textContent = JSON.stringify(graph, null, 2);
      } catch (e) {
        metaJsonLdPreview.textContent = "// Error generating graph: " + e.message;
      }
    };

    const populateMetaFields = (v) => {
      metaTitle.value = v.title || "";
      metaDesc.value = v.desc || "";
      metaImage.value = v.image || v.ogImage || "";
      metaType.value = v.type || "WebPage";
      metaLang.value = v.lang || "it";
      metaAuthorName.value = v.authorName || "";
      metaAuthorType.value = v.authorType || "Person";
      metaDate.value = v.date || "";
      metaCanonical.value = v.canonical || "";
      metaOgTitle.value = v.ogTitle || "";
      metaOgDesc.value = v.ogDesc || "";
      metaOgImage.value = v.ogImage || "";
      metaTwCard.value = v.twCard || "";
      metaTwTitle.value = v.twTitle || "";
      metaTwDesc.value = v.twDesc || "";
      metaUp.value = v.up || "";

      metaOgTitle.placeholder = v.title ? `Falls back to: "${v.title}"` : "Falls back to Page Title";
      metaOgDesc.placeholder = v.desc ? `Falls back to: "${v.desc.slice(0, 32)}..."` : "Falls back to Description";
      metaOgImage.placeholder =
        v.image || v.ogImage
          ? `Falls back to: "${(v.image || v.ogImage).slice(0, 32)}..."`
          : "Falls back to Featured Image";
      metaTwTitle.placeholder = v.title ? `Falls back to: "${v.title}"` : "Falls back to Page Title";
      metaTwDesc.placeholder = v.desc ? `Falls back to: "${v.desc.slice(0, 32)}..."` : "Falls back to Description";

      updateImageThumb(v.image || v.ogImage);
      updateLiveGraphPreview();
    };

    const onCoreFieldChange = () => {
      const curTitle = metaTitle.value.trim();
      const curDesc = metaDesc.value.trim();
      const curImg = metaImage.value.trim();

      metaOgTitle.placeholder = curTitle ? `Falls back to: "${curTitle}"` : "Falls back to Page Title";
      metaOgDesc.placeholder = curDesc ? `Falls back to: "${curDesc.slice(0, 32)}..."` : "Falls back to Description";
      metaOgImage.placeholder = curImg ? `Falls back to: "${curImg.slice(0, 32)}..."` : "Falls back to Featured Image";
      metaTwTitle.placeholder = curTitle ? `Falls back to: "${curTitle}"` : "Falls back to Page Title";
      metaTwDesc.placeholder = curDesc ? `Falls back to: "${curDesc.slice(0, 32)}..."` : "Falls back to Description";

      updateImageThumb(curImg || metaOgImage.value.trim());
      updateLiveGraphPreview();
    };

    [
      metaTitle,
      metaDesc,
      metaImage,
      metaType,
      metaLang,
      metaAuthorName,
      metaAuthorType,
      metaDate,
      metaCanonical,
      metaOgTitle,
      metaOgDesc,
      metaOgImage,
      metaTwCard,
      metaTwTitle,
      metaTwDesc,
      metaUp,
    ]
      .filter(Boolean)
      .forEach((el) => {
        el.addEventListener("input", onCoreFieldChange);
        el.addEventListener("change", onCoreFieldChange);
      });

    metaImgPreviewBtn?.addEventListener("click", () => {
      const url = metaImage.value.trim() || metaOgImage.value.trim();
      if (url) {
        updateImageThumb(url);
        emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "Inspecting image preview" });
      } else {
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "Please enter an image URL first",
          isError: true,
        });
      }
    });

    if (metaModal) {
      metaModal.addEventListener("mousedown", (e) => e.stopPropagation());
      metaModal.addEventListener("click", (e) => e.stopPropagation());
    }

    this._metaManager = new OverlayManager(metaOverlay, {
      closeOnBackdrop: false,
      onOpen: async () => {
        const values = readPageMeta();
        this._jsonLdExtra = values.jsonLd?._extra || {};
        this._customMeta = values.customMeta || [];
        activeSiteConfig = await loadSiteConfig();
        autofillMeta(values, resolveBaseUrl(activeSiteConfig));
        populateMetaFields(values);
      },
      onApply: () => {
        const fields = collectMetaFields();
        applyPageMeta(fields, activeSiteConfig);
        emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: "meta-plugin" });
        emitWooshEvent("woosh:meta-updated", {
          fields,
          siteConfig: activeSiteConfig,
        });
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: "✅ Meta information & Schema.org graph updated",
        });
      },
    });

    this._conflictOverlay = id("woosh-conflict-overlay");
    const closeConflict = () => {
      this._conflictOverlay?.setAttribute("hidden", "");
      this._conflictOverlay?.classList.remove("visible");
    };
    id("woosh-conflict-close-btn")?.addEventListener("click", closeConflict);
    id("woosh-conflict-dismiss-btn")?.addEventListener("click", closeConflict);
    this._conflictOverlay?.addEventListener("click", (e) => {
      if (e.target === this._conflictOverlay) closeConflict();
    });

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_META_EDITOR, () => {
        this._metaManager?.open();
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

    overlay.removeAttribute("hidden");
    overlay.classList.add("visible");

    emitWooshEvent(WOOSH_EVENTS.FLASH, {
      message: "⚠️ Notice: The site changed online since last edit! Please check for clashes.",
      isError: true,
      action: {
        label: "View Details",
        callback: () => {
          overlay.removeAttribute("hidden");
          overlay.classList.add("visible");
        },
      },
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-meta-plugin")) {
  customElements.define("woosh-meta-plugin", MetaPlugin);
}

registerWooshPlugin({
  id: "cms-meta-editor",
  category: "cms",
  tagName: "woosh-meta-plugin",
  description: "Page metadata, Schema.org graph preview, and online conflict warning modals.",
});
