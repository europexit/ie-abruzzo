/**
 * @file SriGeneratorPlugin.js
 * @module woosh/cms/plugins/sri-generator/SriGeneratorPlugin
 * @description Modular CMS Web Component (`<woosh-sri-generator>`) providing a built-in
 * SHA-384 (plus SHA-256 / SHA-512) Web Crypto Subresource Integrity generator, manual SRI
 * hash validator, and native Import Map (`"integrity"`) / `<script type="module">`
 * `<head>` snippet builder for cross-domain CMS and add-on plugin loading.
 *
 * @customElement woosh-sri-generator
 * @listens woosh:open-sri-generator
 * @listens woosh:close-overlays
 * @license AGPL-3.0-only
 */

import {
  ALLOWED_SRI_ALGORITHMS,
  DEFAULT_SRI_ALGORITHM,
  normalizeExternalModuleUri,
  validateSriHash,
  fetchAndComputeExternalSri,
  deriveDefaultSpecifier,
  buildExternalHeadSnippet,
} from "../../../engine/sriIntegrity.js";
import {
  WOOSH_EVENTS,
  onWooshEvent,
  registerWooshPlugin,
} from "../../../engine/WooshBaseEngine.js";
import { PLUGIN_CATALOG } from "../../../engine/pluginManager.js";
import { getSystemRootPrefix } from "../../../lib/siteConfigStore.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

const OUTPUT_MODES = [
  { id: "combined", label: "Import Map + Module Scripts", includeImportMap: true, includeModuleScripts: true },
  { id: "script", label: "Script Tags Only", includeImportMap: false, includeModuleScripts: true },
  { id: "importmap", label: "Import Map Only", includeImportMap: true, includeModuleScripts: false },
];

export class SriGeneratorPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._open = false;
    this._outputMode = "combined";
    this._entries = [];
    this._nextRowId = 1;
    this._copyMsg = "";
    this._copyTimer = null;
    this._themeUnsub = null;
    this._unsubs = [];
    this._sysRoot = "/_WOOSH_";

    this._onKeyDown = (e) => {
      if (e.key === "Escape" && this._open) {
        e.preventDefault();
        this.close();
      }
    };
  }

  connectedCallback() {
    this._sysRoot = getSystemRootPrefix(null, import.meta.url);
    this._ensureDefaultEntry();
    this.renderShell();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);

    this._unsubs.forEach((fn) => fn());
    this._unsubs = [
      onWooshEvent(WOOSH_EVENTS.OPEN_SRI_GENERATOR, (e) => {
        const detail = e?.detail || {};
        if (detail.uri) {
          this.openWithUri(detail.uri, detail.specifier || "");
          return;
        }
        if (detail.toggle) this.toggle();
        else this.open();
      }),
      onWooshEvent(WOOSH_EVENTS.CLOSE_OVERLAYS, () => {
        if (this._open) this.close();
      }),
    ];

    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._onKeyDown);
    }
  }

  disconnectedCallback() {
    this._themeUnsub?.();
    this._themeUnsub = null;
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    if (this._copyTimer) {
      clearTimeout(this._copyTimer);
      this._copyTimer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  _resolveEngineUrl() {
    try {
      return new URL("../../../woosh.js", import.meta.url).href;
    } catch {
      const root = this._sysRoot || "/_WOOSH_";
      return `${root.replace(/\/+$/, "")}/woosh.js`;
    }
  }

  _resolveModuleUrlFromEntryPath(relEntryPath) {
    const clean = String(relEntryPath || "").replace(/^\/+/, "");
    try {
      return new URL(`../../../${clean}`, import.meta.url).href;
    } catch {
      const root = this._sysRoot || "/_WOOSH_";
      return `${root.replace(/\/+$/, "")}/${clean}`;
    }
  }

  _createEntry({ uri = "", specifier = "", algorithm = DEFAULT_SRI_ALGORITHM, integrity = "" } = {}) {
    const rowId = this._nextRowId++;
    return {
      rowId,
      uri,
      specifier: specifier || (uri ? deriveDefaultSpecifier(uri) : ""),
      algorithm: ALLOWED_SRI_ALGORITHMS.includes(algorithm) ? algorithm : DEFAULT_SRI_ALGORITHM,
      integrity,
      status: "idle", // "idle" | "loading" | "ok" | "error"
      statusText: "",
      bytes: 0,
    };
  }

  _ensureDefaultEntry() {
    if (this._entries.length > 0) return;
    this._entries.push(
      this._createEntry({
        uri: this._resolveEngineUrl(),
        specifier: "woosh",
        algorithm: DEFAULT_SRI_ALGORITHM,
      })
    );
  }

  toggle() {
    if (this._open) this.close();
    else this.open();
  }

  open() {
    this._sysRoot = getSystemRootPrefix(null, import.meta.url);
    this._ensureDefaultEntry();
    this._open = true;
    const overlay = this._id("wsg-overlay");
    if (overlay) {
      overlay.removeAttribute("hidden");
      overlay.classList.add("visible");
    }
    this.setAttribute("data-open", "true");
    syncCmsThemeNow(this);
    this._renderEntries();
    this._renderOutput();
    if (overlay) {
      requestTopPanelOpen({
        id: "sri-generator",
        onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: () => {
          overlay.setAttribute("hidden", "");
          overlay.classList.remove("visible");
        },
      });
    }
  }

  openWithUri(uri, specifier = "") {
    const cleanUri = String(uri || "").trim();
    if (cleanUri) {
      const existing = this._entries.find((item) => item.uri === cleanUri);
      if (!existing) {
        this._entries.push(
          this._createEntry({
            uri: cleanUri,
            specifier: specifier || deriveDefaultSpecifier(cleanUri),
          })
        );
      }
    }
    this.open();
  }

  close(opts = {}) {
    this._open = false;
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    const overlay = this._id("wsg-overlay");
    this.removeAttribute("data-open");
    const finalizeHide = () => {
      if (overlay) {
        overlay.setAttribute("hidden", "");
        overlay.classList.remove("visible");
      }
    };
    if (!_fromDock) {
      closeTopPanel("sri-generator", {
        immediate,
        restoreScroll: !skipScrollRestore,
        onFinalizeHide: finalizeHide,
      });
    } else {
      finalizeHide();
    }
  }

  renderShell() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);

    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        [hidden] {
          display: none !important;
        }

        #wsg-overlay {
          all: initial;
          box-sizing: border-box;
          font-family: var(--font-ui);
          font-size: 13px;
          line-height: 1.45;
          color: var(--text-main);
          position: relative;
          z-index: auto;
          width: 100%;
          background: var(--surface-soft);
          display: none;
          align-items: flex-start;
          justify-content: center;
          padding: 14px 16px;
          -webkit-font-smoothing: antialiased;
        }

        #wsg-overlay.visible {
          display: flex;
        }

        .wsg-modal {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
          width: min(940px, 100%);
          max-height: 78vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        .wsg-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 11px 16px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
          flex-shrink: 0;
        }

        .wsg-header-title {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }

        .wsg-header-title h2 {
          margin: 0;
          font-size: 1rem;
          font-weight: 700;
          color: var(--text-h);
        }

        .wsg-body {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        .wsg-intro {
          margin: 0;
          font-size: 12.5px;
          color: var(--text-alt);
          line-height: 1.45;
        }

        .wsg-toolbar-strip {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          padding: 9px 10px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          flex-shrink: 0;
        }

        .wsg-catalog-picker {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
          flex: 1 1 220px;
          min-width: 0;
          max-width: 100%;
        }

        .wsg-catalog-picker select {
          flex: 1 1 140px;
          min-width: 0;
          max-width: 100%;
        }

        .wsg-entries {
          display: flex;
          flex-direction: column;
          gap: 10px;
          flex-shrink: 0;
        }

        .wsg-entry-card {
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 10px 12px;
          background: var(--background-main);
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .wsg-entry-grid {
          display: grid;
          grid-template-columns: minmax(210px, 2.2fr) minmax(110px, 0.9fr) auto auto auto;
          gap: 8px;
          align-items: end;
        }

        .wsg-hash-grid {
          display: grid;
          grid-template-columns: minmax(220px, 1fr);
          gap: 4px;
        }

        .wsg-field {
          display: flex;
          flex-direction: column;
          gap: 4px;
          min-width: 0;
        }

        .wsg-field label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.4px;
          color: var(--text-alt);
          margin: 0;
        }

        .wsg-status-line {
          font-size: 11.5px;
          min-height: 16px;
          line-height: 1.35;
          word-break: break-word;
        }

        .wsg-status-line.ok {
          color: var(--success);
        }

        .wsg-status-line.warn {
          color: var(--warning);
        }

        .wsg-status-line.error {
          color: var(--danger);
        }

        .wsg-status-line.muted {
          color: var(--text-muted);
        }

        .wsg-output-panel {
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--background-main);
          overflow: hidden;
          display: flex;
          flex-direction: column;
        }

        .wsg-output-tabs {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px 0 10px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          flex-wrap: wrap;
        }

        .wsg-tab-row {
          display: flex;
          gap: 4px;
          overflow-x: auto;
          max-width: 100%;
        }

        .wsg-tab {
          background: transparent;
          border: 1px solid transparent;
          border-bottom: 2px solid transparent;
          border-radius: 6px 6px 0 0;
          padding: 5px 9px;
          font-family: inherit;
          font-size: 12px;
          font-weight: 600;
          color: var(--text-alt);
          cursor: pointer;
          white-space: nowrap;
        }

        .wsg-tab:hover {
          color: var(--text-h);
        }

        .wsg-tab.active {
          color: var(--accent);
          border-bottom-color: var(--accent);
          background: var(--background-main);
        }

        .wsg-snippet-pre {
          margin: 0;
          padding: 12px;
          font-family: var(--font-ui);
          font-size: 12px;
          line-height: 1.5;
          color: var(--text-main);
          white-space: pre;
          overflow-x: auto;
          max-height: 220px;
          overflow-y: auto;
          overscroll-behavior: contain;
          tab-size: 2;
        }

        .wsg-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 16px;
          border-top: 1px solid var(--border);
          background: var(--background-main);
          flex-wrap: wrap;
          flex-shrink: 0;
        }

        .wsg-footer-note {
          font-size: 11.5px;
          color: var(--text-alt);
          flex: 1 1 260px;
        }

        .wsg-footer-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }

        .wsg-copy-msg {
          font-size: 12px;
          font-weight: 600;
          color: var(--success);
        }

        @media (max-width: 720px) {
          .wsg-entry-grid {
            grid-template-columns: 1fr 1fr;
          }
          .wsg-entry-grid .wsg-uri-field {
            grid-column: 1 / -1;
          }
        }
      </style>

      <div id="wsg-overlay" role="dialog" aria-modal="true" aria-labelledby="wsg-title" hidden>
        <div class="wsg-modal">
          <div class="wsg-header">
            <div class="wsg-header-title">
              <svg-icon src="${sysRoot}/ionicons/svg/shield-checkmark.svg" class="icon"></svg-icon>
              <h2 id="wsg-title">SRI Integrity &amp; External URI Generator</h2>
            </div>
            <button type="button" class="woosh-btn" id="wsg-close-btn" aria-label="Close" title="Close (Esc)">✕</button>
          </div>

          <div class="wsg-body">
            <p class="wsg-intro">
              Compute SHA-384 cryptographic Subresource Integrity (SRI) digests or paste verified hashes manually for external cross-domain scripts and native Import Map <code>&quot;integrity&quot;</code> entries. Consuming static sites need zero custom server headers.
            </p>

            <div class="wsg-toolbar-strip">
              <button type="button" class="woosh-btn" id="wsg-add-engine-btn">+ Active Engine (woosh.js)</button>
              <div class="wsg-catalog-picker">
                <select id="wsg-plugin-select" aria-label="Select add-on plugin"></select>
                <button type="button" class="woosh-btn" id="wsg-add-plugin-btn">+ Add Selected</button>
              </div>
              <button type="button" class="woosh-btn" id="wsg-add-custom-btn">+ Custom URI</button>
            </div>

            <div class="wsg-entries" id="wsg-entries"></div>

            <div class="wsg-output-panel">
              <div class="wsg-output-tabs">
                <div class="wsg-tab-row" id="wsg-tabs" role="tablist"></div>
                <span class="wsg-copy-msg" id="wsg-copy-msg"></span>
              </div>
              <pre class="wsg-snippet-pre" id="wsg-snippet-preview"></pre>
            </div>
          </div>

          <div class="wsg-footer">
            <span class="wsg-footer-note">
              Place Import Maps before any <code>&lt;script type=&quot;module&quot;&gt;</code>. When <code>woosh.js</code> loads cross-origin, optional CMS tools load from that same origin.
            </span>
            <div class="wsg-footer-actions">
              <button type="button" class="woosh-btn" id="wsg-compute-all-btn">Compute All Hashes</button>
              <button type="button" class="woosh-btn btn-primary" id="wsg-copy-btn">Copy &lt;head&gt; HTML</button>
              <button type="button" class="woosh-btn" id="wsg-done-btn">Close</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this._populateCatalogSelect();
    this._renderTabs();
    this._bindShellListeners();
  }

  _populateCatalogSelect() {
    const sel = this._id("wsg-plugin-select");
    if (!sel) return;
    sel.textContent = "";

    const addable = PLUGIN_CATALOG.filter(
      (p) => p && (p.tier === "vanilla" || p.tier === "woosh") && p.entry
    );

    const optPlaceholder = document.createElement("option");
    optPlaceholder.value = "";
    optPlaceholder.textContent = "Add-on plugin preset...";
    sel.appendChild(optPlaceholder);

    for (const p of addable) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.tagName || p.id})`;
      sel.appendChild(opt);
    }
  }

  _renderTabs() {
    const tabsEl = this._id("wsg-tabs");
    if (!tabsEl) return;
    tabsEl.textContent = "";

    for (const mode of OUTPUT_MODES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wsg-tab${this._outputMode === mode.id ? " active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", this._outputMode === mode.id ? "true" : "false");
      btn.textContent = mode.label;
      btn.addEventListener("click", () => {
        this._outputMode = mode.id;
        this._renderTabs();
        this._renderOutput();
      });
      tabsEl.appendChild(btn);
    }
  }

  _bindShellListeners() {
    this._id("wsg-close-btn")?.addEventListener("click", () => this.close());
    this._id("wsg-done-btn")?.addEventListener("click", () => this.close());

    this._id("wsg-add-engine-btn")?.addEventListener("click", () => {
      const engineUri = this._resolveEngineUrl();
      const existing = this._entries.find((e) => e.uri === engineUri);
      if (!existing) {
        this._entries.push(this._createEntry({ uri: engineUri, specifier: "woosh" }));
        this._renderEntries();
        this._renderOutput();
      } else {
        this._flashCopyMessage("Active woosh.js entry is already listed.");
      }
    });

    this._id("wsg-add-plugin-btn")?.addEventListener("click", () => {
      const sel = this._id("wsg-plugin-select");
      const id = sel?.value;
      if (!id) return;
      const plugin = PLUGIN_CATALOG.find((p) => p.id === id);
      if (!plugin) return;
      const uri = this._resolveModuleUrlFromEntryPath(plugin.entry);
      const spec = deriveDefaultSpecifier(uri, plugin.tagName || plugin.id);
      if (!this._entries.some((e) => e.uri === uri)) {
        this._entries.push(this._createEntry({ uri, specifier: spec }));
        this._renderEntries();
        this._renderOutput();
      }
      sel.value = "";
    });

    this._id("wsg-add-custom-btn")?.addEventListener("click", () => {
      this._entries.push(
        this._createEntry({
          uri: "",
          specifier: "",
          algorithm: DEFAULT_SRI_ALGORITHM,
        })
      );
      this._renderEntries();
      this._renderOutput();
    });

    this._id("wsg-compute-all-btn")?.addEventListener("click", async () => {
      await Promise.all(this._entries.map((entry) => this._computeRowSri(entry)));
    });

    this._id("wsg-copy-btn")?.addEventListener("click", () => this._copySnippet());
  }

  _evaluateRowStatus(entry) {
    const uriCheck = normalizeExternalModuleUri(entry.uri);
    const hashVal = String(entry.integrity || "").trim();
    const sriCheck = validateSriHash(hashVal);

    if (entry.status === "loading") {
      return { cls: "muted", text: "Fetching module bytes over CORS and hashing with SubtleCrypto..." };
    }
    if (entry.status === "error" && entry.statusText) {
      return { cls: "error", text: entry.statusText };
    }
    if (hashVal && !sriCheck.valid) {
      return { cls: "error", text: sriCheck.error || "Invalid SRI hash syntax." };
    }
    if (entry.uri && !uriCheck.ok) {
      return { cls: "error", text: uriCheck.error };
    }
    if (uriCheck.ok && uriCheck.isInsecureHttp) {
      return {
        cls: "warn",
        text: "Warning: plain http:// on a non-localhost host may be blocked by mixed-content rules; prefer https://.",
      };
    }
    if (sriCheck.valid) {
      const byteNote = entry.bytes > 0 ? ` (${entry.bytes.toLocaleString()} bytes verified)` : " (manual SRI format valid)";
      return { cls: "ok", text: `Verified ${sriCheck.primaryAlgorithm.toUpperCase()} checksum${byteNote}.` };
    }
    if (entry.statusText) {
      return { cls: "muted", text: entry.statusText };
    }
    return {
      cls: "muted",
      text: "Click Generate to compute SHA-384 hash automatically, or paste a precomputed hash below.",
    };
  }

  _updateRowStatusDom(rowId) {
    const entry = this._entries.find((e) => e.rowId === rowId);
    const statusEl = this._id(`wsg-status-${rowId}`);
    if (!entry || !statusEl) return;
    const status = this._evaluateRowStatus(entry);
    statusEl.className = `wsg-status-line ${status.cls}`;
    statusEl.textContent = status.text;
  }

  async _computeRowSri(entry) {
    if (!entry || !entry.uri.trim()) {
      entry.status = "error";
      entry.statusText = "Enter a valid module URI before computing checksum.";
      this._updateRowStatusDom(entry.rowId);
      return;
    }

    entry.status = "loading";
    entry.statusText = "";
    entry.bytes = 0;
    this._updateRowStatusDom(entry.rowId);

    const genBtn = this._id(`wsg-gen-${entry.rowId}`);
    if (genBtn) genBtn.disabled = true;

    try {
      const res = await fetchAndComputeExternalSri(entry.uri, {
        algorithm: entry.algorithm,
      });

      if (res.ok) {
        entry.uri = res.uri;
        entry.integrity = res.integrity;
        entry.bytes = res.bytes;
        entry.status = "ok";
        entry.statusText = "";

        const uriInput = this._id(`wsg-uri-${entry.rowId}`);
        const hashInput = this._id(`wsg-hash-${entry.rowId}`);
        if (uriInput && uriInput.value !== res.uri) uriInput.value = res.uri;
        if (hashInput) hashInput.value = res.integrity;
      } else {
        entry.status = "error";
        entry.statusText = res.error;
      }
    } finally {
      if (genBtn) genBtn.disabled = false;
      this._updateRowStatusDom(entry.rowId);
      this._renderOutput();
    }
  }

  _renderEntries() {
    const container = this._id("wsg-entries");
    if (!container) return;
    container.textContent = "";

    if (this._entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "wsg-entry-card";
      empty.textContent = "No external modules added yet. Use the toolbar above to add woosh.js, a plugin preset, or a custom URI.";
      container.appendChild(empty);
      return;
    }

    for (const entry of this._entries) {
      const card = document.createElement("div");
      card.className = "wsg-entry-card";

      const grid = document.createElement("div");
      grid.className = "wsg-entry-grid";

      // URI field
      const uriField = document.createElement("div");
      uriField.className = "wsg-field wsg-uri-field";
      const uriLabel = document.createElement("label");
      uriLabel.htmlFor = `wsg-uri-${entry.rowId}`;
      uriLabel.textContent = "Module URI (https:// or /path)";
      const uriInput = document.createElement("input");
      uriInput.type = "url";
      uriInput.id = `wsg-uri-${entry.rowId}`;
      uriInput.placeholder = "https://cms.example.com/_WOOSH_/woosh.js";
      uriInput.spellcheck = false;
      uriInput.value = entry.uri;
      uriInput.addEventListener("input", () => {
        entry.uri = uriInput.value.trim();
        entry.status = "idle";
        entry.statusText = "";
        entry.bytes = 0;
        if (!entry.specifier) {
          const specInput = this._id(`wsg-spec-${entry.rowId}`);
          if (specInput) specInput.placeholder = deriveDefaultSpecifier(entry.uri);
        }
        this._updateRowStatusDom(entry.rowId);
        this._renderOutput();
      });
      uriField.append(uriLabel, uriInput);

      // Bare Specifier field
      const specField = document.createElement("div");
      specField.className = "wsg-field";
      const specLabel = document.createElement("label");
      specLabel.htmlFor = `wsg-spec-${entry.rowId}`;
      specLabel.textContent = "Import Map Key";
      const specInput = document.createElement("input");
      specInput.type = "text";
      specInput.id = `wsg-spec-${entry.rowId}`;
      specInput.placeholder = deriveDefaultSpecifier(entry.uri) || "woosh";
      specInput.spellcheck = false;
      specInput.value = entry.specifier;
      specInput.addEventListener("input", () => {
        entry.specifier = specInput.value.trim();
        this._renderOutput();
      });
      specField.append(specLabel, specInput);

      // Algorithm select
      const algField = document.createElement("div");
      algField.className = "wsg-field";
      const algLabel = document.createElement("label");
      algLabel.htmlFor = `wsg-alg-${entry.rowId}`;
      algLabel.textContent = "Alg";
      const algSelect = document.createElement("select");
      algSelect.id = `wsg-alg-${entry.rowId}`;
      for (const alg of ALLOWED_SRI_ALGORITHMS) {
        const opt = document.createElement("option");
        opt.value = alg;
        opt.textContent = alg.toUpperCase();
        opt.selected = entry.algorithm === alg;
        algSelect.appendChild(opt);
      }
      algSelect.addEventListener("change", () => {
        entry.algorithm = algSelect.value;
      });
      algField.append(algLabel, algSelect);

      // Generate button
      const genBtn = document.createElement("button");
      genBtn.type = "button";
      genBtn.className = "woosh-btn btn-primary";
      genBtn.id = `wsg-gen-${entry.rowId}`;
      genBtn.textContent = "Generate Hash";
      genBtn.addEventListener("click", () => this._computeRowSri(entry));

      // Remove button
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "woosh-btn btn-danger";
      rmBtn.title = "Remove module entry";
      rmBtn.setAttribute("aria-label", "Remove module entry");
      rmBtn.textContent = "✕";
      rmBtn.addEventListener("click", () => {
        this._entries = this._entries.filter((e) => e.rowId !== entry.rowId);
        this._renderEntries();
        this._renderOutput();
      });

      grid.append(uriField, specField, algField, genBtn, rmBtn);

      // Manual hash input
      const hashGrid = document.createElement("div");
      hashGrid.className = "wsg-hash-grid";
      const hashField = document.createElement("div");
      hashField.className = "wsg-field";
      const hashLabel = document.createElement("label");
      hashLabel.htmlFor = `wsg-hash-${entry.rowId}`;
      hashLabel.textContent = "SRI Integrity Checksum (auto-computed or paste manual sha384-...)";
      const hashInput = document.createElement("input");
      hashInput.type = "text";
      hashInput.id = `wsg-hash-${entry.rowId}`;
      hashInput.placeholder = "sha384-...";
      hashInput.spellcheck = false;
      hashInput.value = entry.integrity;
      hashInput.addEventListener("input", () => {
        entry.integrity = hashInput.value.trim();
        entry.status = "idle";
        entry.statusText = "";
        entry.bytes = 0;
        this._updateRowStatusDom(entry.rowId);
        this._renderOutput();
      });
      hashField.append(hashLabel, hashInput);
      hashGrid.appendChild(hashField);

      // Status line
      const statusEl = document.createElement("div");
      statusEl.id = `wsg-status-${entry.rowId}`;
      const status = this._evaluateRowStatus(entry);
      statusEl.className = `wsg-status-line ${status.cls}`;
      statusEl.textContent = status.text;

      card.append(grid, hashGrid, statusEl);
      container.appendChild(card);
    }
  }

  _renderOutput() {
    const preview = this._id("wsg-snippet-preview");
    if (!preview) return;
    const mode = OUTPUT_MODES.find((m) => m.id === this._outputMode) || OUTPUT_MODES[0];

    const safeEntries = this._entries
      .filter((entry) => {
        const uriCheck = normalizeExternalModuleUri(entry.uri);
        return uriCheck.ok;
      })
      .map((entry) => ({
        uri: entry.uri.trim(),
        specifier: entry.specifier.trim(),
        integrity: entry.integrity.trim(),
      }));

    if (safeEntries.length === 0) {
      preview.textContent = "<!-- Enter at least one valid https:// or /path module URI above -->";
      return;
    }

    preview.textContent = buildExternalHeadSnippet({
      entries: safeEntries,
      includeImportMap: mode.includeImportMap,
      includeModuleScripts: mode.includeModuleScripts,
      emitComments: true,
    });
  }

  _flashCopyMessage(text) {
    const msgEl = this._id("wsg-copy-msg");
    if (!msgEl) return;
    msgEl.textContent = text;
    if (this._copyTimer) clearTimeout(this._copyTimer);
    this._copyTimer = setTimeout(() => {
      msgEl.textContent = "";
    }, 3000);
  }

  async _copySnippet() {
    const preview = this._id("wsg-snippet-preview");
    const text = preview?.textContent || "";
    if (!text) return;

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        this._flashCopyMessage("Copied HTML snippet");
        return;
      }
    } catch {}

    try {
      const range = document.createRange();
      range.selectNodeContents(preview);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.execCommand("copy");
      sel?.removeAllRanges();
      this._flashCopyMessage("Copied HTML snippet");
    } catch {
      this._flashCopyMessage("Select snippet text to copy");
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-sri-generator")) {
  customElements.define("woosh-sri-generator", SriGeneratorPlugin);
}

registerWooshPlugin({
  id: "cms-sri-generator",
  category: "cms",
  tagName: "woosh-sri-generator",
  description:
    "SHA-384 SRI checksum generator, manual hash validator, and Import Map integrity snippet builder.",
});
