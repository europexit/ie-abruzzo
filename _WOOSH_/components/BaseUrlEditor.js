/**
 * @file BaseUrlEditor.js
 * @description Web component for editing, managing, and testing <base href="...">
 * tags on pages separately. Resolves the configured siteurl as its default base.
 *
 * Can be embedded as an inline element (<base-url-editor> or <base-url>)
 * or launched as a floating tester widget to test pages with remote/local site assets.
 *
 * @license AGPL-3.0-only
 */

import { loadSiteConfig } from "../lib/siteConfigStore.js";

/**
 * Normalizes a URL string to ensure valid base URL syntax (trailing slash for directories/origins).
 * @param {string} urlStr
 * @returns {string}
 */
function normalizeBaseUrl(urlStr) {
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

export class BaseUrlEditor extends HTMLElement {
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
    
    // Resolve configured siteurl
    this._configuredSiteUrl = await resolveConfiguredSiteUrl(this);

    // Initial base value: existing <base> in head, or configured siteurl if present, or origin
    const existingHeadBase = this.getHeadBaseHref();
    this._currentInput = existingHeadBase || this._configuredSiteUrl || normalizeBaseUrl(window.location.origin);

    this.render();
    this.setupListeners();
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
  _showStatus(msg, type = "info", duration = 3000) {
    this._statusMessage = msg;
    this._statusType = type;
    const msgEl = this.shadowRoot.getElementById("status-banner");
    if (msgEl) {
      msgEl.textContent = msg;
      msgEl.className = `status-banner visible ${type}`;
    }
    if (this._statusTimeout) clearTimeout(this._statusTimeout);
    this._statusTimeout = setTimeout(() => {
      this._statusMessage = "";
      if (msgEl) msgEl.className = "status-banner";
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

    // Remove duplicates
    const seen = new Set();
    return assets.filter((item) => {
      const key = `${item.type}:${item.raw}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 15); // Top 15 assets
  }

  /**
   * Public API: Toggle visibility or expand/collapse
   */
  toggle() {
    this._isCollapsed = !this._isCollapsed;
    this.render();
    this.setupListeners();
  }

  show() {
    this._isCollapsed = false;
    this.render();
    this.setupListeners();
  }

  hide() {
    this._isCollapsed = true;
    this.render();
    this.setupListeners();
  }

  render() {
    const activeBase = this.getHeadBaseHref();
    const siteUrl = this._configuredSiteUrl || "";
    const isFloating = this._mode === "floating";
    const currentPagePath = window.location.pathname.split("/").pop() || "index.html";

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          --bue-bg: #14171f;
          --bue-bg-subtle: #1c212c;
          --bue-border: #2d3748;
          --bue-text: #e2e8f0;
          --bue-text-muted: #94a3b8;
          --bue-primary: #38bdf8;
          --bue-primary-hover: #0284c7;
          --bue-accent: #818cf8;
          --bue-success: #34d399;
          --bue-danger: #f87171;
          --bue-radius: 8px;
          --bue-font: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace;
          
          display: block;
          font-family: var(--bue-font);
          color: var(--bue-text);
          box-sizing: border-box;
          font-size: 13px;
          line-height: 1.5;
        }

        :host([mode="floating"]), .container.floating {
          position: fixed;
          bottom: 20px;
          right: 20px;
          z-index: 10000;
          max-width: 440px;
          width: calc(100vw - 40px);
          box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--bue-border);
        }

        .container {
          background: var(--bue-bg);
          border: 1px solid var(--bue-border);
          border-radius: var(--bue-radius);
          overflow: hidden;
          transition: all 0.2s ease;
        }

        /* Floating Pill (when collapsed) */
        .floating-pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 8px 14px;
          background: var(--bue-bg);
          border: 1px solid var(--bue-border);
          border-radius: 30px;
          cursor: pointer;
          box-shadow: 0 6px 18px rgba(0,0,0,0.35);
          user-select: none;
          color: var(--bue-text);
          font-weight: 500;
          transition: transform 0.15s ease, border-color 0.15s ease;
        }
        .floating-pill:hover {
          transform: translateY(-2px);
          border-color: var(--bue-primary);
        }
        .pill-badge {
          display: inline-block;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: ${activeBase ? "var(--bue-success)" : "var(--bue-text-muted)"};
        }

        /* Panel Header */
        .panel-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 14px;
          background: var(--bue-bg-subtle);
          border-bottom: 1px solid var(--bue-border);
          cursor: default;
        }
        .header-title {
          display: flex;
          align-items: center;
          gap: 8px;
          font-weight: 600;
          font-size: 13px;
          letter-spacing: 0.02em;
        }
        .header-actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .icon-btn {
          background: none;
          border: none;
          color: var(--bue-text-muted);
          cursor: pointer;
          padding: 4px;
          border-radius: 4px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 14px;
        }
        .icon-btn:hover {
          color: var(--bue-text);
          background: rgba(255,255,255,0.08);
        }

        /* Body */
        .panel-body {
          padding: 14px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        /* Status banner */
        .status-banner {
          display: none;
          padding: 6px 10px;
          border-radius: 6px;
          font-size: 12px;
        }
        .status-banner.visible {
          display: block;
        }
        .status-banner.info {
          background: rgba(56, 189, 248, 0.15);
          color: var(--bue-primary);
          border: 1px solid rgba(56, 189, 248, 0.3);
        }
        .status-banner.success {
          background: rgba(52, 211, 153, 0.15);
          color: var(--bue-success);
          border: 1px solid rgba(52, 211, 153, 0.3);
        }
        .status-banner.error {
          background: rgba(248, 113, 113, 0.15);
          color: var(--bue-danger);
          border: 1px solid rgba(248, 113, 113, 0.3);
        }

        /* Active Base Status Tag */
        .active-tag-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 12px;
          background: rgba(255,255,255,0.03);
          padding: 8px 10px;
          border-radius: 6px;
          border: 1px solid rgba(255,255,255,0.06);
        }
        .active-tag-value {
          font-family: monospace;
          color: ${activeBase ? "var(--bue-success)" : "var(--bue-text-muted)"};
          word-break: break-all;
        }

        /* Form elements */
        .field-group {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .field-label {
          font-size: 12px;
          font-weight: 500;
          color: var(--bue-text-muted);
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .input-row {
          display: flex;
          gap: 8px;
        }
        input[type="text"], input[type="url"] {
          flex: 1;
          padding: 7px 10px;
          background: var(--bue-bg-subtle);
          border: 1px solid var(--bue-border);
          border-radius: 6px;
          color: var(--bue-text);
          font-family: monospace;
          font-size: 12px;
          outline: none;
          min-width: 0;
        }
        input[type="text"]:focus, input[type="url"]:focus {
          border-color: var(--bue-primary);
          box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.2);
        }

        /* Buttons */
        .btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 6px;
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          border: 1px solid transparent;
          transition: all 0.15s ease;
          user-select: none;
          white-space: nowrap;
        }
        .btn-primary {
          background: var(--bue-primary);
          color: #0f172a;
          border-color: var(--bue-primary);
        }
        .btn-primary:hover {
          background: var(--bue-primary-hover);
        }
        .btn-secondary {
          background: var(--bue-bg-subtle);
          border-color: var(--bue-border);
          color: var(--bue-text);
        }
        .btn-secondary:hover {
          background: #283040;
          border-color: #475569;
        }
        .btn-danger {
          background: rgba(248, 113, 113, 0.15);
          border-color: rgba(248, 113, 113, 0.3);
          color: var(--bue-danger);
        }
        .btn-danger:hover {
          background: rgba(248, 113, 113, 0.25);
        }
        .btn-group {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }

        /* Configured Site URL bar */
        .siteurl-badge {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11px;
          color: var(--bue-text-muted);
          background: rgba(129, 140, 248, 0.08);
          border: 1px dashed rgba(129, 140, 248, 0.3);
          padding: 6px 8px;
          border-radius: 6px;
        }
        .siteurl-link {
          color: var(--bue-accent);
          font-family: monospace;
          cursor: pointer;
          text-decoration: underline;
        }

        /* Section divider */
        .divider {
          height: 1px;
          background: var(--bue-border);
          margin: 4px 0;
        }

        /* Separate testing box */
        .test-section {
          background: rgba(0,0,0,0.15);
          border: 1px solid var(--bue-border);
          border-radius: 6px;
          padding: 10px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .section-header {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--bue-text-muted);
          display: flex;
          justify-content: space-between;
          align-items: center;
        }

        /* Preview Frame */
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
          height: 240px;
          background: #fff;
          border: 1px solid var(--bue-border);
          border-radius: 6px;
        }

        /* Asset Inspector Table */
        .inspector-list {
          display: none;
          max-height: 180px;
          overflow-y: auto;
          background: var(--bue-bg-subtle);
          border: 1px solid var(--bue-border);
          border-radius: 6px;
          padding: 6px;
          font-size: 11px;
          font-family: monospace;
        }
        .inspector-list.open {
          display: block;
        }
        .inspector-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 6px;
          border-bottom: 1px solid rgba(255,255,255,0.04);
          gap: 8px;
        }
        .inspector-item:last-child {
          border-bottom: none;
        }
        .item-type {
          font-size: 9px;
          padding: 2px 4px;
          border-radius: 3px;
          text-transform: uppercase;
          font-weight: bold;
        }
        .type-image { background: rgba(56, 189, 248, 0.2); color: var(--bue-primary); }
        .type-stylesheet { background: rgba(129, 140, 248, 0.2); color: var(--bue-accent); }
        .type-script { background: rgba(251, 191, 36, 0.2); color: #fbbf24; }
        .type-link { background: rgba(52, 211, 153, 0.2); color: var(--bue-success); }
        .item-raw { color: var(--bue-text-muted); max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .item-resolved { color: var(--bue-text); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      </style>

      ${
        isFloating && this._isCollapsed
          ? `
        <div class="floating-pill" id="btn-expand-pill" title="Open Base URL Page Tester">
          <span class="pill-badge"></span>
          <span>🌐 Base: <strong>${activeBase ? new URL(activeBase).hostname || activeBase : "None"}</strong></span>
        </div>
      `
          : `
        <div class="container ${isFloating ? "floating" : ""}">
          <div class="panel-header">
            <div class="header-title">
              <span>🌐</span>
              <span>Base URL Page Tester</span>
            </div>
            <div class="header-actions">
              ${
                isFloating
                  ? `<button class="icon-btn" id="btn-collapse" title="Minimize">─</button>`
                  : ""
              }
            </div>
          </div>

          <div class="panel-body">
            <!-- Dynamic feedback -->
            <div id="status-banner" class="status-banner"></div>

            <!-- Active Base Status -->
            <div class="active-tag-row">
              <span>Live &lt;base&gt; in &lt;head&gt;:</span>
              <span class="active-tag-value">${activeBase || "None (standard relative paths)"}</span>
            </div>

            <!-- Default siteurl configured notice -->
            <div class="siteurl-badge">
              <span>Configured Site URL:</span>
              ${
                siteUrl
                  ? `<span class="siteurl-link" id="link-fill-siteurl" title="Click to autofill">${siteUrl}</span>`
                  : `<span style="font-style: italic;">None (configure in sitemap)</span>`
              }
            </div>

            <!-- Base URL input -->
            <div class="field-group">
              <label class="field-label" for="input-base-url">
                <span>Base URL (&lt;base href&gt;)</span>
                <span style="font-size: 10px; opacity: 0.7;">Requires trailing /</span>
              </label>
              <div class="input-row">
                <input 
                  type="url" 
                  id="input-base-url" 
                  value="${this._currentInput}" 
                  placeholder="https://example.com/ or /"
                  spellcheck="false"
                />
              </div>
            </div>

            <!-- Quick Action Buttons -->
            <div class="btn-group">
              <button class="btn btn-primary" id="btn-apply-live" title="Inject or update <base href> in page <head>">
                Apply to Live Page
              </button>
              ${
                siteUrl
                  ? `<button class="btn btn-secondary" id="btn-use-siteurl" title="Fill with configured siteurl">
                      Default Site URL
                    </button>`
                  : ""
              }
              <button class="btn btn-secondary" id="btn-use-origin" title="Fill with current window origin">
                Origin
              </button>
              <button class="btn btn-danger" id="btn-clear-base" title="Remove <base> tag from head">
                Clear
              </button>
            </div>

            <div class="divider"></div>

            <!-- Test Pages Separately Section -->
            <div class="test-section">
              <div class="section-header">
                <span>Test Pages Separately</span>
                <span style="font-size: 10px; opacity: 0.7;">Asset Isolation</span>
              </div>

              <div class="field-group">
                <label class="field-label" for="input-test-page">Target Page to Test</label>
                <div class="input-row">
                  <input type="text" id="input-test-page" value="${currentPagePath}" placeholder="index.html or path" />
                </div>
              </div>

              <div class="btn-group">
                <button class="btn btn-secondary" id="btn-open-separate-window" title="Open page in a separate tab with test base URL">
                  ↗ Open in Test Window
                </button>
                <button class="btn btn-secondary" id="btn-toggle-preview" title="Toggle embedded preview sandbox">
                  ${this._previewActive ? "Hide Sandbox" : "Sandbox Preview"}
                </button>
                <button class="btn btn-secondary" id="btn-toggle-inspector" title="Inspect how relative assets resolve">
                  ${this._inspectorActive ? "Hide Assets" : "Inspect Assets"}
                </button>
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
          </div>
        </div>
      `
      }
    `;
  }

  setupListeners() {
    const root = this.shadowRoot;

    // Pill expand (if floating & collapsed)
    const pill = root.getElementById("btn-expand-pill");
    if (pill) {
      pill.addEventListener("click", () => {
        this._isCollapsed = false;
        this.render();
        this.setupListeners();
      });
      return;
    }

    // Collapse button
    const collapseBtn = root.getElementById("btn-collapse");
    if (collapseBtn) {
      collapseBtn.addEventListener("click", () => {
        this._isCollapsed = true;
        this.render();
        this.setupListeners();
      });
    }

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

    // Apply to live page
    root.getElementById("btn-apply-live")?.addEventListener("click", () => {
      const val = baseInput ? baseInput.value.trim() : this._currentInput;
      if (!val) {
        this.removeBaseFromHead();
        this._showStatus("Cleared <base> tag from <head>", "info");
      } else {
        const normalized = normalizeBaseUrl(val);
        this.applyBaseToHead(normalized);
        this._currentInput = normalized;
        if (baseInput) baseInput.value = normalized;
        this._showStatus(`Applied <base href="${normalized}"> to <head>`, "success");
      }
      this.render();
      this.setupListeners();
    });

    // Clear base tag
    root.getElementById("btn-clear-base")?.addEventListener("click", () => {
      this.removeBaseFromHead();
      this._showStatus("Removed <base> tag from <head>", "info");
      this.render();
      this.setupListeners();
    });

    // Open in separate test window
    root.getElementById("btn-open-separate-window")?.addEventListener("click", () => {
      const pageInput = root.getElementById("input-test-page");
      const targetPage = pageInput?.value.trim() || "index.html";
      const targetBase = baseInput?.value.trim() || this.getHeadBaseHref() || this._configuredSiteUrl;

      const testUrl = new URL(targetPage, window.location.href);
      if (targetBase) {
        testUrl.searchParams.set("woosh_base_test", normalizeBaseUrl(targetBase));
      }
      window.open(testUrl.href, "_blank");
      this._showStatus(`Opened separate test window for ${targetPage}`, "success");
    });

    // Toggle Preview Sandbox
    root.getElementById("btn-toggle-preview")?.addEventListener("click", async () => {
      this._previewActive = !this._previewActive;
      const previewWrapper = root.getElementById("preview-wrapper");
      const previewFrame = root.getElementById("preview-frame");
      const toggleBtn = root.getElementById("btn-toggle-preview");

      if (toggleBtn) {
        toggleBtn.textContent = this._previewActive ? "Hide Sandbox" : "Sandbox Preview";
      }

      if (this._previewActive && previewFrame && previewWrapper) {
        previewWrapper.classList.add("open");
        const pageInput = root.getElementById("input-test-page");
        const targetPage = pageInput?.value.trim() || "index.html";
        const targetBase = normalizeBaseUrl(baseInput?.value.trim() || this.getHeadBaseHref() || this._configuredSiteUrl);

        try {
          this._showStatus(`Loading sandbox preview for ${targetPage}...`, "info");
          const res = await fetch(targetPage);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          let html = await res.text();

          // Inject base tag right after <head> in preview HTML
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
          this._showStatus(`Sandbox preview loaded with base: ${targetBase}`, "success");
        } catch (err) {
          console.error("Preview load error:", err);
          this._showStatus(`Could not load preview: ${err.message}`, "error");
        }
      } else if (previewWrapper) {
        previewWrapper.classList.remove("open");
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
          listEl.innerHTML = `<div style="padding: 8px; color: var(--bue-text-muted);">No relative assets detected on this page.</div>`;
        } else {
          listEl.innerHTML = assets
            .map(
              (item) => `
            <div class="inspector-item">
              <span class="item-type type-${item.type}">${item.type}</span>
              <span class="item-raw" title="${item.raw}">${item.raw}</span>
              <span style="color: var(--bue-text-muted);">➔</span>
              <span class="item-resolved" title="${item.resolved}">${item.resolved}</span>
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
