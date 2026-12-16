/**
 * @file BaseUrlEditor.js
 * @module woosh/cms/plugins/BaseUrlEditor
 * @description CMS Web Component (`<base-url-editor>`) for editing, managing, and
 * testing `<base href="...">` tags across site pages.
 *
 * @customElement base-url-editor
 * @listens woosh:open-base-editor - Mounts and opens floating tester modal on demand.
 * @listens woosh:close-overlays - Closes floating modal on Escape/close broadcast.
 * @fires base-url-change - Fired when `<base>` tag is applied or removed.
 * @license AGPL-3.0-only
 */

import { loadSiteConfig } from "../../../lib/siteConfigStore.js";
import { escapeHtml } from "../../../lib/utils.js";
import { onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { mountInTopDock, requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

/**
 * Normalizes a URL string to ensure valid base URL syntax (trailing slash for directories/origins).
 * @param {string} urlStr
 * @returns {string}
 */
export function normalizeBaseUrl(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return "";
  let trimmed = urlStr.trim();
  if (!trimmed) return "";

  // Add protocol if missing and resembles a domain
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith("/") && !trimmed.startsWith(".")) {
    if (trimmed.includes(".") && !trimmed.startsWith("localhost")) {
      trimmed = "https://" + trimmed;
    }
  }

  // Ensure trailing slash if it looks like a folder or root URL without file extension
  if (!trimmed.endsWith("/")) {
    const lastPart = trimmed.split("/").pop() || "";
    if (!lastPart.includes(".")) {
      trimmed += "/";
    }
  }
  return trimmed;
}

/**
 * Resolves the configured site URL / base URL from siteConfigStore, meta tags, or document attributes.
 * @param {HTMLElement} [element]
 * @returns {Promise<string>}
 */
export async function resolveConfiguredSiteUrl(element = null) {
  // 1. Element attribute override
  if (element) {
    const attr = element.getAttribute("siteurl") ||
                 element.getAttribute("site-url") ||
                 element.getAttribute("base-url") ||
                 element.getAttribute("default-base") ||
                 element.getAttribute("href");
    if (attr && attr.trim()) {
      return normalizeBaseUrl(attr);
    }
  }

  // 2. Document head meta tags
  const metaSiteUrl = document.head.querySelector('meta[name="siteurl"], meta[name="site-url"]')?.getAttribute("content");
  if (metaSiteUrl && metaSiteUrl.trim()) {
    return normalizeBaseUrl(metaSiteUrl);
  }

  const metaBaseUrl = document.head.querySelector('meta[name="base-url"]')?.getAttribute("content");
  if (metaBaseUrl && metaBaseUrl.trim()) {
    return normalizeBaseUrl(metaBaseUrl);
  }

  // 3. Central site configuration from sitemap.html / nsstore
  try {
    const config = await loadSiteConfig();
    if (config) {
      if (config.baseUrl && config.baseUrl.trim()) {
        return normalizeBaseUrl(config.baseUrl);
      }
      if (config.siteurl && config.siteurl.trim()) {
        return normalizeBaseUrl(config.siteurl);
      }
      if (config.siteUrl && config.siteUrl.trim()) {
        return normalizeBaseUrl(config.siteUrl);
      }
      if (config.domain && config.domain.trim()) {
        return normalizeBaseUrl("https://" + config.domain.trim());
      }
    }
  } catch (err) {
    console.warn("BaseUrlEditor: Could not load site config:", err);
  }

  // 4. Default fallback: window location origin
  return normalizeBaseUrl(window.location.origin);
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class BaseUrlEditor extends BaseHTMLElement {
  static get observedAttributes() {
    return ["siteurl", "base-url", "mode", "collapsed"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._configuredSiteUrl = "";
    this._currentInput = "";
    this._mode = this.getAttribute("mode") || "inline"; // "inline" | "floating"
    this._isCollapsed = this.hasAttribute("collapsed") || this._mode === "floating";
    this._previewActive = false;
    this._inspectorActive = false;
    this._statusMessage = "";
    this._statusType = "info"; // "info" | "success" | "error"
    this._statusTimeout = null;
    this._themeUnsub = null;
    this._onKeyDown = (e) => {
      if (e.key === "Escape" && this._mode === "floating" && !this._isCollapsed) {
        e.preventDefault();
        this.close();
      }
    };

    // Check URL parameter for testing page with base URL
    this._checkUrlParamTest();
  }

  /**
   * Detects ?woosh_base_test=... in search params to auto-apply when testing pages separately.
   */
  _checkUrlParamTest() {
    try {
      const params = new URLSearchParams(window.location.search);
      const testBase = params.get("woosh_base_test");
      if (testBase) {
        this.applyBaseToHead(testBase);
        this._showStatus(`Testing page with base: ${testBase}`, "success", 6000);
      }
    } catch {}
  }

  async connectedCallback() {
    this._mode = this.getAttribute("mode") || (this.classList.contains("floating") ? "floating" : "inline");
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);

    // Resolve configured siteurl
    this._configuredSiteUrl = await resolveConfiguredSiteUrl(this);

    // Initial base value: existing <base> in head, or configured siteurl if present, or origin
    const existingHeadBase = this.getHeadBaseHref();
    this._currentInput = existingHeadBase || this._configuredSiteUrl || normalizeBaseUrl(window.location.origin);

    this.render();
    this.setupListeners();
    this._unsubClose = onWooshEvent("woosh:close-overlays", () => {
      if (this._mode === "floating" && !this._isCollapsed) {
        this.close();
      }
    });
  }

  disconnectedCallback() {
    if (this._mode === "floating" && !this._isCollapsed) {
      this._isCollapsed = true;
      closeTopPanel("base-url-editor", { immediate: true, restoreScroll: false });
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
    this._themeUnsub?.();
    this._themeUnsub = null;
    this._unsubClose?.();
    this._unsubClose = null;
    if (this._statusTimeout) {
      clearTimeout(this._statusTimeout);
      this._statusTimeout = null;
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (name === "mode") {
      this._mode = newVal || "inline";
      this.render();
      this.setupListeners();
    } else if (name === "collapsed") {
      this._isCollapsed = this.hasAttribute("collapsed");
      this.render();
      this.setupListeners();
    } else if (name === "siteurl" || name === "base-url") {
      if (newVal) {
        this._configuredSiteUrl = normalizeBaseUrl(newVal);
        if (!this.getHeadBaseHref()) {
          this._currentInput = this._configuredSiteUrl;
        }
        this.render();
        this.setupListeners();
      }
    }
  }

  /**
   * Retrieves active href of <base> tag in document.head
   * @returns {string}
   */
  getHeadBaseHref() {
    const el = document.head.querySelector("base");
    return el ? (el.getAttribute("href") || "") : "";
  }

  /**
   * Injects or updates <base href="..."> in document.head
   * @param {string} href
   */
  applyBaseToHead(href) {
    const normalized = normalizeBaseUrl(href);
    if (!normalized) {
      this.removeBaseFromHead();
      return;
    }

    let baseEl = document.head.querySelector("base");
    const prev = baseEl ? baseEl.getAttribute("href") : "";

    if (!baseEl) {
      baseEl = document.createElement("base");
      document.head.insertBefore(baseEl, document.head.firstChild);
    }
    baseEl.setAttribute("href", normalized);

    this.dispatchEvent(
      new CustomEvent("base-url-change", {
        bubbles: true,
        composed: true,
        detail: { baseUrl: normalized, previous: prev, action: "applied" },
      })
    );
  }

  /**
   * Removes <base> tag from document.head
   */
  removeBaseFromHead() {
    const baseEl = document.head.querySelector("base");
    const prev = baseEl ? baseEl.getAttribute("href") : "";
    if (baseEl) {
      baseEl.remove();
    }
    this.dispatchEvent(
      new CustomEvent("base-url-change", {
        bubbles: true,
        composed: true,
        detail: { baseUrl: "", previous: prev, action: "removed" },
      })
    );
  }

  /**
   * Shows a brief feedback message
   */
  _showStatus(msg, type = "info", duration = 3500) {
    this._statusMessage = msg;
    this._statusType = type;
    const msgEl = this.shadowRoot.getElementById("status-banner");
    if (msgEl) {
      msgEl.textContent = msg;
      msgEl.className = `woosh-status-banner visible ${type}`;
    }
    if (this._statusTimeout) clearTimeout(this._statusTimeout);
    this._statusTimeout = setTimeout(() => {
      this._statusMessage = "";
      if (msgEl) msgEl.className = "woosh-status-banner";
    }, duration);
  }

  /**
   * Scans relative assets on the page to display resolution diagnostics
   */
  _getRelativeAssets() {
    const assets = [];
    const baseHref = this.getHeadBaseHref() || window.location.href;

    // Check images
    document.querySelectorAll("img[src]").forEach((img) => {
      const raw = img.getAttribute("src");
      if (raw && !raw.startsWith("data:") && !raw.startsWith("blob:") && !raw.startsWith("//")) {
        try {
          const resolved = new URL(raw, baseHref).href;
          assets.push({ type: "image", raw, resolved });
        } catch {}
      }
    });

    // Check stylesheets
    document.querySelectorAll('link[rel="stylesheet"][href]').forEach((link) => {
      const raw = link.getAttribute("href");
      if (raw && !raw.startsWith("//")) {
        try {
          const resolved = new URL(raw, baseHref).href;
          assets.push({ type: "stylesheet", raw, resolved });
        } catch {}
      }
    });

    // Check scripts
    document.querySelectorAll("script[src]").forEach((s) => {
      const raw = s.getAttribute("src");
      if (raw && !raw.startsWith("//") && !raw.includes("node_modules")) {
        try {
          const resolved = new URL(raw, baseHref).href;
          assets.push({ type: "script", raw, resolved });
        } catch {}
      }
    });

    // Check relative links
    document.querySelectorAll("a[href]").forEach((a) => {
      const raw = a.getAttribute("href");
      if (raw && !raw.startsWith("#") && !raw.startsWith("javascript:") && !raw.startsWith("mailto:") && !raw.startsWith("tel:") && !raw.startsWith("//")) {
        try {
          const resolved = new URL(raw, baseHref).href;
          assets.push({ type: "link", raw, resolved });
        } catch {}
      }
    });

    // Deduplicate
    const seen = new Set();
    return assets.filter((item) => {
      const key = `${item.type}:${item.raw}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 20);
  }

  /**
   * Public API: Toggle visibility or expand/collapse
   */
  _finalizeHide() {
    this._isCollapsed = true;
    this.render();
    this.setupListeners();
  }

  toggle() {
    if (this._isCollapsed) {
      this.show();
    } else {
      this.hide();
    }
  }

  show() {
    this._isCollapsed = false;
    this.render();
    this.setupListeners();
    if (this._mode === "floating") {
      if (typeof window !== "undefined") {
        window.addEventListener("keydown", this._onKeyDown);
      }
      requestTopPanelOpen({
        id: "base-url-editor",
        onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: () => this._finalizeHide(),
      });
    }
  }

  hide(opts = {}) {
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
    if (this._mode === "floating" && !_fromDock) {
      closeTopPanel("base-url-editor", {
        immediate,
        restoreScroll: skipScrollRestore ? false : true,
        onFinalizeHide: () => this._finalizeHide(),
      });
    } else {
      this._finalizeHide();
    }
  }

  close(opts = {}) {
    this.hide(opts);
  }

  render() {
    const activeBase = this.getHeadBaseHref();
    const siteUrl = this._configuredSiteUrl || "";
    const isFloating = this._mode === "floating";
    const currentPagePath = window.location.pathname.split("/").pop() || "index.html";

    // If floating and collapsed, hide completely
    if (isFloating && this._isCollapsed) {
      this.shadowRoot.innerHTML = ``;
      return;
    }

    this.shadowRoot.innerHTML = `
      <style>
        :host,
        [data-woosh-theme="light"] {
          --background-main: #f4f8f5;
          --background-alt: #ffffff;
          --text-main: #23382b;
          --text-alt: #3b5946;
          --text-link: #1b7a43;
          --text-h: #122218;
          --text-muted: #3b5946;
          --accent: #1b7a43;
          --accent-hover: #156235;
          --accent-contrast: #ffffff;
          --accent-glow: rgba(27, 122, 67, 0.2);
          --danger: #b91c1c;
          --success: #1b7a43;
          --warning: #b45309;
          --border: #cde2d3;
          --radius: 7px;
          --font-ui: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          --transition: 180ms cubic-bezier(0.4, 0, 0.2, 1);
          color-scheme: light;
        }

        :host([data-woosh-theme="dark"]),
        [data-woosh-theme="dark"] {
          --background-main: #0b1410;
          --background-alt: #122019;
          --text-main: #c8ebd0;
          --text-alt: #8fb89b;
          --text-link: #5fe082;
          --text-h: #e2f8e8;
          --text-muted: #8fb89b;
          --accent: #5fe082;
          --accent-hover: #7ae898;
          --accent-contrast: #0b1410;
          --accent-glow: rgba(95, 224, 130, 0.22);
          --danger: #f87171;
          --success: #5fe082;
          --warning: #fbbf24;
          --border: #1e3629;
          color-scheme: dark;
        }

        @media (prefers-color-scheme: dark) {
          :host(:not([data-woosh-theme="light"])) {
            --background-main: #0b1410;
            --background-alt: #122019;
            --text-main: #c8ebd0;
            --text-alt: #8fb89b;
            --text-link: #5fe082;
            --text-h: #e2f8e8;
            --text-muted: #8fb89b;
            --accent: #5fe082;
            --accent-hover: #7ae898;
            --accent-contrast: #0b1410;
            --accent-glow: rgba(95, 224, 130, 0.22);
            --danger: #f87171;
            --success: #5fe082;
            --warning: #fbbf24;
            --border: #1e3629;
            color-scheme: dark;
          }
        }

        :host {
          all: initial;
          display: block;
          font-family: var(--font-ui);
          color: var(--text-main);
          box-sizing: border-box;
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          -webkit-font-smoothing: antialiased;
        }

        *, *::before, *::after {
          box-sizing: border-box;
        }

        .woosh-overlay,
        .woosh-card-inline {
          all: initial;
          box-sizing: border-box;
          font-family: var(--font-ui);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--text-main);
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

        /* Top-Docked Flow Panel Wrapper */
        .woosh-overlay {
          position: relative;
          z-index: auto;
          width: 100%;
          background: rgba(27, 122, 67, 0.06);
          display: flex;
          flex-direction: column;
          padding: 14px 16px;
        }

        :host([data-woosh-theme="dark"]) .woosh-overlay {
          background: var(--background-main);
        }

        /* Modal Dialog (matches #woosh-meta-modal) */
        .woosh-modal {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          padding: 16px 20px;
          max-width: 760px;
          width: 100%;
          margin: 0 auto;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
          color: var(--text-main);
          display: flex;
          flex-direction: column;
        }

        /* Inline Card Mode */
        .woosh-card-inline {
          display: block;
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          padding: 14px 16px;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
          color: var(--text-main);
        }

        /* Header (matches Meta modal header) */
        .modal-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 12px;
        }
        .modal-header h2 {
          color: var(--text-h);
          font-size: 1.08rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
          margin: 0;
          font-family: var(--font-ui);
        }

        .scrollable-body {
          max-height: 64vh;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding-right: 6px;
        }

        /* Status Banner */
        .woosh-status-banner {
          display: none;
          padding: 7px 11px;
          border-radius: 7px;
          font-size: 12.5px;
          font-weight: 500;
          margin-bottom: 10px;
        }
        .woosh-status-banner.visible {
          display: block;
        }
        .woosh-status-banner.info {
          background: var(--accent-glow);
          border: 1px solid var(--accent);
          color: var(--text-main);
        }
        .woosh-status-banner.success {
          background: rgba(27, 122, 67, 0.14);
          border: 1px solid var(--success);
          color: var(--success);
        }
        .woosh-status-banner.error {
          background: rgba(185, 28, 28, 0.14);
          border: 1px solid var(--danger);
          color: var(--danger);
        }

        /* Info Badge Bar */
        .woosh-info-bar {
          background: rgba(255, 255, 255, 0.03);
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 8px 12px;
          margin-bottom: 12px;
          font-size: 12.5px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .info-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .info-label {
          color: var(--text-muted);
          font-weight: 600;
        }
        .info-value {
          font-family: var(--font-ui);
          font-weight: 600;
          word-break: break-all;
        }
        .info-value.active {
          color: var(--success);
        }
        .info-value.empty {
          color: var(--text-muted);
          font-style: italic;
        }

        .link-chip {
          color: var(--text-link);
          background: var(--accent-glow);
          border: 1px dashed var(--text-link);
          padding: 2px 7px;
          border-radius: 5px;
          cursor: pointer;
          font-family: var(--font-ui);
          font-size: 12px;
          text-decoration: underline;
        }
        .link-chip:hover {
          background: rgba(27, 122, 67, 0.25);
        }

        /* Collapsible Section (matches .woosh-meta-section) */
        .woosh-meta-section {
          border: 1px solid var(--border);
          border-radius: 9px;
          margin-bottom: 10px;
          overflow: hidden;
        }
        .woosh-meta-section > summary {
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 8px 12px;
          font-weight: 700;
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: 0.4px;
          color: var(--text-muted);
          background: rgba(255, 255, 255, 0.03);
          cursor: pointer;
          user-select: none;
          list-style: none;
          transition: background 180ms;
        }
        .woosh-meta-section > summary::-webkit-details-marker {
          display: none;
        }
        .woosh-meta-section > summary::before {
          content: '\\25B6';
          font-size: 9px;
          transition: transform 180ms;
        }
        .woosh-meta-section[open] > summary::before {
          transform: rotate(90deg);
        }
        .woosh-meta-section > summary:hover {
          background: rgba(255, 255, 255, 0.06);
        }
        .woosh-meta-section-body {
          padding: 10px 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        /* Form Controls (matches .woosh-form-group) */
        .woosh-form-group {
          margin-bottom: 8px;
        }
        label {
          display: block;
          margin-bottom: 4px;
          font-weight: 600;
          font-size: 12.5px;
          color: var(--text-main);
          font-family: var(--font-ui);
        }
        .woosh-help-text {
          font-size: 11.5px;
          color: var(--text-muted);
          margin-top: 4px;
          margin-bottom: 0;
          line-height: 1.35;
        }
        input[type="text"], input[type="url"], select, textarea {
          width: 100%;
          padding: 6px 10px;
          border: 1px solid var(--border);
          border-radius: 6px;
          background: var(--background-main);
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 12.5px;
          box-sizing: border-box;
          transition: border-color var(--transition), box-shadow var(--transition);
        }
        input:focus, select:focus, textarea:focus {
          outline: none;
          border-color: var(--accent);
          box-shadow: 0 0 0 2px var(--accent-glow);
        }

        /* Button Styling (matches .woosh-btn) */
        .woosh-btn {
          margin: 0;
          padding: 3px 9px;
          border: 1px solid var(--border);
          border-radius: var(--radius);
          background: var(--background-alt);
          color: var(--text-main);
          cursor: pointer;
          font-family: var(--font-ui);
          font-weight: 600;
          font-size: 12px;
          line-height: 1.2;
          min-height: 26px;
          transition: all var(--transition);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          white-space: nowrap;
          user-select: none;
        }
        .woosh-btn:hover {
          background: var(--accent);
          color: var(--accent-contrast);
          border-color: var(--accent);
          transform: translateY(-1px);
          box-shadow: 0 3px 10px var(--accent-glow);
        }
        .woosh-btn.active, .woosh-btn.btn-primary {
          background: var(--accent);
          color: var(--accent-contrast);
          border-color: var(--accent);
        }
        .woosh-btn.active:hover, .woosh-btn.btn-primary:hover {
          background: var(--accent-hover);
        }
        .woosh-btn.btn-danger {
          color: var(--danger);
          border-color: var(--danger);
        }
        .woosh-btn.btn-danger:hover {
          background: var(--danger);
          color: #ffffff;
        }
        .btn-row {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }

        /* Modal Actions Footer (matches #woosh-meta-actions) */
        .modal-actions {
          margin-top: 12px;
          display: flex;
          gap: 8px;
          justify-content: flex-end;
          border-top: 1px solid var(--border);
          padding-top: 10px;
        }

        /* Preview Sandbox Frame */
        .preview-container {
          display: none;
          flex-direction: column;
          gap: 6px;
          margin-top: 8px;
        }
        .preview-container.open {
          display: flex;
        }
        .preview-iframe {
          width: 100%;
          height: 210px;
          background: #ffffff;
          border: 1px solid var(--border);
          border-radius: 7px;
        }
        .test-url-bar {
          display: none;
          flex-direction: column;
          gap: 6px;
          margin-top: 8px;
          padding: 8px 10px;
          background: var(--background-main);
          border: 1px solid var(--border);
          border-radius: 7px;
        }
        .test-url-bar.open {
          display: flex;
        }
        .test-url-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
        }
        .test-url-row input[type="url"] {
          flex: 1 1 200px;
          min-width: 0;
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 5px;
          padding: 4px 8px;
          color: var(--text-main);
          font-family: var(--font-ui);
          font-size: 11px;
        }
        .woosh-btn-link {
          text-decoration: none;
        }

        /* Relative Asset Inspector Table */
        .inspector-list {
          display: none;
          max-height: 170px;
          overflow-y: auto;
          overscroll-behavior: contain;
          background: var(--background-main);
          border: 1px solid var(--border);
          border-radius: 7px;
          padding: 6px;
          font-size: 11px;
          font-family: var(--font-ui);
          margin-top: 8px;
        }
        .inspector-list.open {
          display: block;
        }
        .inspector-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 6px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.05);
          gap: 6px;
        }
        .inspector-item:last-child {
          border-bottom: none;
        }
        .item-type {
          font-size: 10px;
          padding: 1px 5px;
          border-radius: 4px;
          text-transform: uppercase;
          font-weight: 700;
        }
        .type-image { background: var(--accent-glow); color: var(--accent); }
        .type-stylesheet { background: rgba(27, 122, 67, 0.14); color: var(--text-link); }
        .type-script { background: rgba(180, 83, 9, 0.15); color: var(--warning); }
        .type-link { background: rgba(27, 122, 67, 0.14); color: var(--success); }
        .item-raw { color: var(--text-muted); max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .item-resolved { color: var(--text-main); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      </style>

      <div class="${isFloating ? 'woosh-overlay' : 'woosh-card-inline'}" id="panel-wrapper">
        <div class="${isFloating ? 'woosh-modal' : ''}" id="modal-container">
          
          <!-- Header with close button -->
          <div class="modal-header">
            <h2>
              <span style="font-size: 1.15em;">🌐</span>
              <span>Base URL Page Tester</span>
            </h2>
            ${isFloating ? `
              <button type="button" class="woosh-btn" id="btn-close-modal" title="Close" aria-label="Close" style="min-height: 26px; min-width: 26px; padding: 2px 7px; font-size: 12px; border-radius: 6px;">✕</button>
            ` : ''}
          </div>

          <div class="scrollable-body">
            <!-- Dynamic feedback banner -->
            <div id="status-banner" class="woosh-status-banner"></div>

            <!-- Active Base & Site URL Status Card -->
            <div class="woosh-info-bar">
              <div class="info-row">
                <span class="info-label">Live &lt;base&gt; in &lt;head&gt;:</span>
                <span class="info-value ${activeBase ? 'active' : 'empty'}">${activeBase ? escapeHtml(activeBase) : 'None (standard relative paths)'}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Configured Site URL:</span>
                ${
                  siteUrl
                    ? `<span class="link-chip" id="link-fill-siteurl" title="Click to autofill into input">${escapeHtml(siteUrl)}</span>`
                    : `<span class="info-value empty">None (configure in sitemap)</span>`
                }
              </div>
            </div>

            <!-- Section 1: Live Base URL Configuration -->
            <details class="woosh-meta-section" open>
              <summary>Base URL Configuration</summary>
              <div class="woosh-meta-section-body">
                <div class="woosh-form-group">
                  <label for="input-base-url">Base URL (&lt;base href="..."&gt;)</label>
                  <input 
                    type="url" 
                    id="input-base-url" 
                    value="${escapeHtml(this._currentInput)}" 
                    placeholder="https://example.com/ or /"
                    spellcheck="false"
                  />
                  <p class="woosh-help-text">Requires a trailing slash (e.g. <code>https://example.com/</code> or <code>/</code>). Injected into the document &lt;head&gt; to resolve all relative paths.</p>
                </div>

                <div class="btn-row">
                  <button type="button" class="woosh-btn active" id="btn-apply-live" title="Inject or update <base href> in page <head>">
                    Apply to Live Page
                  </button>
                  ${
                    siteUrl
                      ? `<button type="button" class="woosh-btn" id="btn-use-siteurl" title="Fill with configured siteurl">
                          Default Site URL
                        </button>`
                      : ""
                  }
                  <button type="button" class="woosh-btn" id="btn-use-origin" title="Fill with current window origin">
                    Window Origin
                  </button>
                  <button type="button" class="woosh-btn btn-danger" id="btn-clear-base" title="Remove <base> tag from head">
                    Clear &lt;base&gt;
                  </button>
                </div>
              </div>
            </details>

            <!-- Section 2: Test Pages Separately & Diagnostics -->
            <details class="woosh-meta-section" open>
              <summary>Test Pages Separately &amp; Asset Diagnostics</summary>
              <div class="woosh-meta-section-body">
                <div class="woosh-form-group">
                  <label for="input-test-page">Target Page to Test</label>
                  <input type="text" id="input-test-page" value="${escapeHtml(currentPagePath)}" placeholder="index.html or subpage/index.html" />
                  <p class="woosh-help-text">Select a page to verify relative asset resolution and isolation with the test base URL.</p>
                </div>

                <div class="btn-row">
                  <button type="button" class="woosh-btn" id="btn-open-separate-window" title="Generate test URL, open sandbox preview, or follow link in new tab">
                    ↗ Test URL / Tab
                  </button>
                  <button type="button" class="woosh-btn" id="btn-toggle-preview" title="Toggle embedded preview sandbox">
                    ${this._previewActive ? "Hide Sandbox" : "Sandbox Preview"}
                  </button>
                  <button type="button" class="woosh-btn" id="btn-toggle-inspector" title="Inspect how relative assets resolve">
                    ${this._inspectorActive ? "Hide Assets" : "Inspect Assets"}
                  </button>
                </div>

                <!-- Iframe-safe Inline Test URL Bar (replaces window.open) -->
                <div class="test-url-bar" id="test-url-bar">
                  <div class="test-url-row">
                    <input type="url" id="input-generated-test-url" readonly aria-label="Generated test page URL" />
                    <button type="button" class="woosh-btn" id="btn-load-test-sandbox">Load in Sandbox</button>
                    <button type="button" class="woosh-btn" id="btn-copy-test-url">Copy URL</button>
                    <a class="woosh-btn woosh-btn-link" id="link-open-test-tab" href="#" target="_blank" rel="noopener noreferrer">↗ Open Tab</a>
                    <button type="button" class="woosh-btn" id="btn-close-test-url" title="Dismiss" aria-label="Dismiss test URL bar">✕</button>
                  </div>
                </div>

                <!-- Sandbox Preview Frame -->
                <div class="preview-container ${this._previewActive ? "open" : ""}" id="preview-wrapper">
                  <iframe class="preview-iframe" id="preview-frame" src="about:blank"></iframe>
                </div>

                <!-- Relative Asset Inspector List -->
                <div class="inspector-list ${this._inspectorActive ? "open" : ""}" id="inspector-list">
                  <!-- Dynamically populated -->
                </div>
              </div>
            </details>
          </div>

          <!-- Modal Actions Footer -->
          <div class="modal-actions">
            ${isFloating ? `
              <button type="button" class="woosh-btn" id="btn-modal-cancel">Close</button>
            ` : ''}
            <button type="button" class="woosh-btn active" id="btn-footer-apply">Apply to Live Page</button>
          </div>

        </div>
      </div>
    `;
    syncCmsThemeNow(this);
  }

  setupListeners() {
    const root = this.shadowRoot;

    // Stop click/mousedown propagation on modal container to avoid accidental close
    const modalContainer = root.getElementById("modal-container");
    if (modalContainer) {
      modalContainer.addEventListener("mousedown", (e) => e.stopPropagation());
      modalContainer.addEventListener("click", (e) => e.stopPropagation());
    }

    // Close buttons (header ✕ and footer Close)
    const closeModal = () => this.hide();
    root.getElementById("btn-close-modal")?.addEventListener("click", closeModal);
    root.getElementById("btn-modal-cancel")?.addEventListener("click", closeModal);

    // Input change
    const baseInput = root.getElementById("input-base-url");
    if (baseInput) {
      baseInput.addEventListener("input", (e) => {
        this._currentInput = e.target.value;
      });
      baseInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          root.getElementById("btn-apply-live")?.click();
        }
      });
    }

    // Autofill from siteurl link or button
    const fillSiteUrl = () => {
      if (this._configuredSiteUrl) {
        this._currentInput = this._configuredSiteUrl;
        if (baseInput) baseInput.value = this._configuredSiteUrl;
        this._showStatus(`Filled with configured siteurl: ${this._configuredSiteUrl}`, "info");
      }
    };
    root.getElementById("link-fill-siteurl")?.addEventListener("click", fillSiteUrl);
    root.getElementById("btn-use-siteurl")?.addEventListener("click", fillSiteUrl);

    // Origin button
    root.getElementById("btn-use-origin")?.addEventListener("click", () => {
      const origin = normalizeBaseUrl(window.location.origin);
      this._currentInput = origin;
      if (baseInput) baseInput.value = origin;
      this._showStatus(`Filled with window origin: ${origin}`, "info");
    });

    // Apply to live page handler
    const applyLive = () => {
      const val = baseInput ? baseInput.value.trim() : this._currentInput;
      let statusMsg = "Cleared <base> tag from <head>";
      let statusType = "info";

      if (!val) {
        this.removeBaseFromHead();
        this._currentInput = "";
      } else {
        const normalized = normalizeBaseUrl(val);
        this.applyBaseToHead(normalized);
        this._currentInput = normalized;
        statusMsg = `Applied <base href="${normalized}"> to <head>`;
        statusType = "success";
      }

      this.render();
      this.setupListeners();
      this._showStatus(statusMsg, statusType);
    };

    root.getElementById("btn-apply-live")?.addEventListener("click", applyLive);
    root.getElementById("btn-footer-apply")?.addEventListener("click", applyLive);

    // Clear base tag
    root.getElementById("btn-clear-base")?.addEventListener("click", () => {
      this.removeBaseFromHead();
      this.render();
      this.setupListeners();
      this._showStatus("Removed <base> tag from <head>", "info");
    });

    const pageInput = root.getElementById("input-test-page");
    const testUrlBar = root.getElementById("test-url-bar");
    const generatedTestUrlInput = root.getElementById("input-generated-test-url");
    const openTestTabLink = root.getElementById("link-open-test-tab");

    const buildTestTarget = () => {
      const targetPage = pageInput?.value.trim() || "index.html";
      const targetBase = baseInput?.value.trim() || this.getHeadBaseHref() || this._configuredSiteUrl;
      let testUrl;
      try {
        testUrl = new URL(targetPage, window.location.href);
      } catch {
        testUrl = new URL("index.html", window.location.href);
      }
      if (targetBase) {
        testUrl.searchParams.set("woosh_base_test", normalizeBaseUrl(targetBase));
      }
      return { targetPage, targetBase: targetBase ? normalizeBaseUrl(targetBase) : "", testUrl };
    };

    const syncTestUrlBar = () => {
      const target = buildTestTarget();
      if (generatedTestUrlInput) generatedTestUrlInput.value = target.testUrl.href;
      if (openTestTabLink) openTestTabLink.href = target.testUrl.href;
      return target;
    };

    const loadSandboxPreview = async () => {
      this._previewActive = true;
      const previewWrapper = root.getElementById("preview-wrapper");
      const previewFrame = root.getElementById("preview-frame");
      const toggleBtn = root.getElementById("btn-toggle-preview");
      if (toggleBtn) toggleBtn.textContent = "Hide Sandbox";
      if (!previewFrame || !previewWrapper) return;

      previewWrapper.classList.add("open");
      const { targetPage, targetBase } = buildTestTarget();

      try {
        this._showStatus(`Loading sandbox preview for ${targetPage}...`, "info");
        const res = await fetch(targetPage);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let html = await res.text();

        if (targetBase) {
          if (html.includes("<base ")) {
            html = html.replace(/<base[^>]*>/i, `<base href="${targetBase}">`);
          } else if (html.includes("<head>")) {
            html = html.replace("<head>", `<head>\n<base href="${targetBase}">`);
          } else {
            html = `<base href="${targetBase}">` + html;
          }
        }

        previewFrame.srcdoc = html;
        this._showStatus(`Sandbox preview loaded${targetBase ? ` with base: ${targetBase}` : ""}`, "success");
      } catch (err) {
        console.error("Preview load error:", err);
        this._showStatus(`Could not load preview: ${err.message}`, "error");
      }
    };

    pageInput?.addEventListener("input", () => {
      if (testUrlBar?.classList.contains("open")) syncTestUrlBar();
    });
    baseInput?.addEventListener("input", () => {
      if (testUrlBar?.classList.contains("open")) syncTestUrlBar();
    });

    // Inline test URL bar (replaces blocked window.open popups inside iframes)
    root.getElementById("btn-open-separate-window")?.addEventListener("click", () => {
      const { targetPage } = syncTestUrlBar();
      testUrlBar?.classList.add("open");
      this._showStatus(`Prepared test URL for ${targetPage}. Use Load in Sandbox, Copy URL, or Open Tab.`, "info");
      generatedTestUrlInput?.select();
    });

    root.getElementById("btn-load-test-sandbox")?.addEventListener("click", () => {
      loadSandboxPreview();
    });

    root.getElementById("btn-copy-test-url")?.addEventListener("click", async () => {
      const { testUrl } = syncTestUrlBar();
      try {
        await navigator.clipboard.writeText(testUrl.href);
        this._showStatus("Copied test URL to clipboard.", "success");
      } catch {
        generatedTestUrlInput?.select();
        this._showStatus("Clipboard restricted — copy directly from the URL box.", "info");
      }
    });

    root.getElementById("btn-close-test-url")?.addEventListener("click", () => {
      testUrlBar?.classList.remove("open");
    });

    // Toggle Preview Sandbox
    root.getElementById("btn-toggle-preview")?.addEventListener("click", async () => {
      if (!this._previewActive) {
        await loadSandboxPreview();
      } else {
        this._previewActive = false;
        const previewWrapper = root.getElementById("preview-wrapper");
        const toggleBtn = root.getElementById("btn-toggle-preview");
        if (toggleBtn) toggleBtn.textContent = "Sandbox Preview";
        previewWrapper?.classList.remove("open");
      }
    });

    // Toggle Asset Inspector
    root.getElementById("btn-toggle-inspector")?.addEventListener("click", () => {
      this._inspectorActive = !this._inspectorActive;
      const listEl = root.getElementById("inspector-list");
      const toggleBtn = root.getElementById("btn-toggle-inspector");

      if (toggleBtn) {
        toggleBtn.textContent = this._inspectorActive ? "Hide Assets" : "Inspect Assets";
      }

      if (this._inspectorActive && listEl) {
        listEl.classList.add("open");
        const assets = this._getRelativeAssets();
        if (assets.length === 0) {
          listEl.innerHTML = `<div style="padding: 8px; color: var(--text-muted);">No relative assets detected on this page.</div>`;
        } else {
          listEl.innerHTML = assets
            .map(
              (item) => `
            <div class="inspector-item">
              <span class="item-type type-${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
              <span class="item-raw" title="${escapeHtml(item.raw)}">${escapeHtml(item.raw)}</span>
              <span style="color: var(--text-muted);">➔</span>
              <span class="item-resolved" title="${escapeHtml(item.resolved)}">${escapeHtml(item.resolved)}</span>
            </div>
          `
            )
            .join("");
        }
      } else if (listEl) {
        listEl.classList.remove("open");
      }
    });
  }
}

/**
 * Subclass alias for <base-url> custom element tag.
 */
export class BaseUrlTag extends BaseUrlEditor {}

if (typeof customElements !== "undefined") {
  if (!customElements.get("base-url-editor")) {
    customElements.define("base-url-editor", BaseUrlEditor);
  }
  if (!customElements.get("base-url")) {
    customElements.define("base-url", BaseUrlTag);
  }
}

if (typeof document !== "undefined") {
  onWooshEvent(WOOSH_EVENTS.OPEN_BASE_EDITOR, () => {
    let editor = document.querySelector("base-url-editor, base-url");
    if (!editor) {
      editor = document.createElement("base-url-editor");
      editor.setAttribute("mode", "floating");
      editor.setAttribute("data-woosh-artifact", "true");
      mountInTopDock(editor);
    }
    if (typeof editor.show === "function") editor.show();
    else if (typeof editor.toggle === "function") editor.toggle();
  });
}

registerWooshPlugin({
  id: "cms-base-url-editor",
  category: "cms",
  tagName: "base-url-editor",
  description: "Floating/inline <base href> tester and asset resolver.",
});
