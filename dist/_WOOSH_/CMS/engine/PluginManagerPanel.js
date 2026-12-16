/**
 * @file PluginManagerPanel.js
 * @module woosh/cms/engine/PluginManagerPanel
 * @description CMS Web Component (`<woosh-plugin-manager>`) providing a filterable,
 * searchable inspector and toggle manager across Engine, Vanilla, WOOSH-Aware,
 * and CMS plugin tiers, dynamically fetching each plugin's live `plugin.json`
 * and `README.md`.
 *
 * @customElement woosh-plugin-manager
 * @listens woosh:open-plugin-manager
 * @listens woosh:close-overlays
 * @listens woosh:plugins-changed
 * @fires woosh:plugins-changed
 * @license AGPL-3.0-only
 */

import {
  PLUGIN_CATALOG,
  getPluginCatalog,
  getPluginById,
  getPluginPrefs,
  isPluginEnabled,
  setPluginEnabled,
  resetPluginPrefs,
} from "../../engine/pluginManager.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../engine/WooshBaseEngine.js";
import { getSystemRootPrefix } from "../../lib/siteConfigStore.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../lib/topPanelDock.js";

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

const TIER_FILTERS = [
  { id: "all", label: "All" },
  { id: "engine", label: "Engine" },
  { id: "vanilla", label: "Vanilla" },
  { id: "woosh", label: "WOOSH-Aware" },
  { id: "cms", label: "CMS" },
];

const TIER_LABELS = {
  engine: "Core Engine",
  vanilla: "Vanilla",
  woosh: "WOOSH-Aware",
  cms: "CMS",
};

/**
 * Safely appends inline markdown spans (code, bold, safe links) into a parent DOM element.
 * Zero innerHTML — uses createTextNode & createElement exclusively.
 * @param {HTMLElement} parent
 * @param {string} text
 * @param {Document} doc
 */
function appendInlineMarkdown(parent, text, doc) {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(doc.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      const code = doc.createElement("code");
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      const strong = doc.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith("[")) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const [, label, rawHref] = linkMatch;
        const href = rawHref.trim();
        if (/^(https?:\/\/|\/|\.\/|\.\.\/|#)/i.test(href)) {
          const a = doc.createElement("a");
          a.href = href;
          a.textContent = label;
          if (/^https?:\/\//i.test(href)) {
            a.target = "_blank";
            a.rel = "noopener noreferrer";
          }
          parent.appendChild(a);
        } else {
          parent.appendChild(doc.createTextNode(label));
        }
      } else {
        parent.appendChild(doc.createTextNode(token));
      }
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(lastIndex)));
  }
}

/**
 * Renders basic Markdown cleanly into DOM nodes without HTML injection.
 * @param {HTMLElement} container
 * @param {string} markdown
 * @param {Document} [doc=document]
 */
function renderSafeMarkdownInto(container, markdown, doc = document) {
  container.textContent = "";
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  let listEl = null;
  let codeEl = null;
  let codeLines = [];

  const flushList = () => {
    if (listEl) {
      container.appendChild(listEl);
      listEl = null;
    }
  };

  for (const rawLine of lines) {
    if (codeEl) {
      if (rawLine.trim().startsWith("```")) {
        codeEl.textContent = codeLines.join("\n");
        container.appendChild(codeEl);
        codeEl = null;
        codeLines = [];
      } else {
        codeLines.push(rawLine);
      }
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      flushList();
      codeEl = doc.createElement("pre");
      codeEl.className = "wpm-readme-pre";
      codeLines = [];
      continue;
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(4, headingMatch[1].length);
      const h = doc.createElement(`h${level + 1}`);
      h.className = `wpm-readme-h wpm-readme-h${level}`;
      appendInlineMarkdown(h, headingMatch[2], doc);
      container.appendChild(h);
      continue;
    }

    const listMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (listMatch) {
      if (!listEl) {
        listEl = doc.createElement("ul");
        listEl.className = "wpm-readme-ul";
      }
      const li = doc.createElement("li");
      appendInlineMarkdown(li, listMatch[1], doc);
      listEl.appendChild(li);
      continue;
    }

    if (trimmed.startsWith(">")) {
      flushList();
      const bq = doc.createElement("blockquote");
      bq.className = "wpm-readme-quote";
      appendInlineMarkdown(bq, trimmed.replace(/^>\s?/, ""), doc);
      container.appendChild(bq);
      continue;
    }

    flushList();
    const p = doc.createElement("p");
    p.className = "wpm-readme-p";
    appendInlineMarkdown(p, trimmed, doc);
    container.appendChild(p);
  }

  flushList();
  if (codeEl) {
    codeEl.textContent = codeLines.join("\n");
    container.appendChild(codeEl);
  }
}

export class PluginManagerPanel extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._themeUnsub = null;
    this._isOpen = false;
    this._activeTier = "all";
    this._searchQuery = "";
    this._selectedId = PLUGIN_CATALOG[0]?.id || "cms-woosh-engine";
    this._needsReload = false;
    this._docCache = new Map();
    this._onKeyDown = (e) => {
      if (e.key === "Escape" && this._isOpen) {
        e.preventDefault();
        this.close();
      }
    };
    this._onStorage = (e) => {
      if (e.key === "woosh.pluginPrefs" || e.key === null) {
        if (this._isOpen) {
          this._renderTierTabs();
          this._renderList();
          this._renderDetail();
        }
      }
    };
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this._bindEvents();

    if (typeof window !== "undefined") {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("woosh_plugins") === "1") {
          const requestedTier = params.get("tier");
          if (requestedTier && TIER_FILTERS.some((t) => t.id === requestedTier)) {
            this._activeTier = requestedTier;
          }
          queueMicrotask(() => this.open());
        }
      } catch {}
    }
  }

  disconnectedCallback() {
    this._themeUnsub?.();
    this._themeUnsub = null;
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
      window.removeEventListener("storage", this._onStorage);
    }
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  render() {
    const cssUrl = new URL("./WooshComponent.css", import.meta.url).href;
    const sysRoot = getSystemRootPrefix(null, import.meta.url);
    this._sysRoot = sysRoot;

    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        [hidden] {
          display: none !important;
        }

        #woosh-plugin-manager-overlay {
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

        #woosh-plugin-manager-overlay.visible {
          display: flex;
        }

        .wpm-modal {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
          width: min(1060px, 100%);
          height: clamp(460px, 74vh, 720px);
          max-height: 78vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        .wpm-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-main);
          flex-shrink: 0;
        }

        .wpm-header-title {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }

        .wpm-header-title h2 {
          margin: 0;
          font-size: 1rem;
          font-weight: 700;
          color: var(--text-h);
          white-space: nowrap;
        }

        .wpm-summary-count {
          font-size: 11.5px;
          font-weight: 600;
          color: var(--text-alt);
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
        }

        .wpm-header-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
        }

        .wpm-reload-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 7px 14px;
          background: rgba(180, 83, 9, 0.12);
          border-bottom: 1px solid var(--warning);
          color: var(--text-main);
          font-size: 12px;
          flex-shrink: 0;
        }

        .wpm-controls-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 14px;
          border-bottom: 1px solid var(--border);
          background: var(--background-alt);
          flex-wrap: wrap;
          flex-shrink: 0;
        }

        .wpm-tabs {
          display: flex;
          align-items: center;
          gap: 4px;
          overflow-x: auto;
          scrollbar-width: none;
          max-width: 100%;
        }

        .wpm-tabs::-webkit-scrollbar {
          display: none;
        }

        .wpm-tab {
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
          display: inline-flex;
          align-items: center;
          gap: 5px;
          transition: color var(--transition), background var(--transition), border-color var(--transition);
        }

        .wpm-tab:hover {
          color: var(--text-h);
          background: var(--surface-soft);
        }

        .wpm-tab.active {
          color: var(--accent);
          border-bottom-color: var(--accent);
          background: var(--background-main);
        }

        .wpm-tab-count {
          font-size: 11px;
          opacity: 0.78;
          font-variant-numeric: tabular-nums;
        }

        .wpm-search-wrap {
          flex: 1 1 210px;
          max-width: 290px;
          min-width: 160px;
        }

        .wpm-search-wrap input {
          min-height: 28px;
          padding: 4px 9px;
          font-size: 12px;
        }

        .wpm-workspace {
          flex: 1 1 auto;
          min-height: 0;
          display: grid;
          grid-template-columns: minmax(270px, 340px) minmax(0, 1fr);
          background: var(--background-main);
        }

        .wpm-list-pane {
          border-right: 1px solid var(--border);
          overflow-y: auto;
          overscroll-behavior: contain;
          background: var(--background-alt);
        }

        .wpm-list-empty {
          padding: 20px 14px;
          text-align: center;
          color: var(--text-alt);
          font-size: 12px;
        }

        .wpm-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 8px 12px;
          border-bottom: 1px solid var(--border);
          cursor: pointer;
          transition: background var(--transition);
        }

        .wpm-row:hover {
          background: var(--surface-soft);
        }

        .wpm-row.selected {
          background: var(--surface-soft);
          box-shadow: inset 3px 0 0 var(--accent);
        }

        .wpm-row.is-disabled .wpm-row-title {
          opacity: 0.62;
        }

        .wpm-row-select {
          background: transparent;
          border: none;
          padding: 0;
          margin: 0;
          text-align: left;
          font-family: inherit;
          color: inherit;
          cursor: pointer;
          flex: 1 1 auto;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }

        .wpm-row-title {
          font-size: 12.5px;
          font-weight: 700;
          color: var(--text-h);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .wpm-row-meta {
          font-size: 11px;
          color: var(--text-alt);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .wpm-lock-note {
          font-size: 10.5px;
          font-weight: 700;
          color: var(--text-alt);
          text-transform: uppercase;
          letter-spacing: 0.04em;
          white-space: nowrap;
          flex-shrink: 0;
        }

        /* Accessible Switch Control */
        .wpm-switch {
          position: relative;
          width: 34px;
          height: 20px;
          border-radius: 10px;
          border: 1px solid var(--border);
          background: var(--background-main);
          padding: 0;
          cursor: pointer;
          flex-shrink: 0;
          transition: background var(--transition), border-color var(--transition);
        }

        .wpm-switch::after {
          content: "";
          position: absolute;
          top: 2px;
          left: 2px;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: var(--text-alt);
          transition: transform var(--transition), background var(--transition);
        }

        .wpm-switch[aria-checked="true"] {
          background: var(--accent);
          border-color: var(--accent);
        }

        .wpm-switch[aria-checked="true"]::after {
          transform: translateX(14px);
          background: var(--accent-contrast);
        }

        /* Detail Inspector Pane */
        .wpm-detail-pane {
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 12px;
          background: var(--background-main);
        }

        .wpm-detail-card {
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 12px 14px;
        }

        .wpm-detail-head {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 8px;
        }

        .wpm-detail-title {
          margin: 0;
          font-size: 1.05rem;
          font-weight: 700;
          color: var(--text-h);
        }

        .wpm-detail-subline {
          margin-top: 3px;
          font-size: 11.5px;
          color: var(--text-alt);
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
        }

        .wpm-detail-desc {
          margin: 0 0 10px 0;
          font-size: 12.5px;
          color: var(--text-main);
        }

        .wpm-meta-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
          gap: 8px;
          padding-top: 8px;
          border-top: 1px solid var(--border);
          font-size: 11.5px;
        }

        .wpm-meta-label {
          font-weight: 700;
          color: var(--text-alt);
          text-transform: uppercase;
          font-size: 10px;
          letter-spacing: 0.04em;
          margin-bottom: 2px;
        }

        .wpm-meta-value {
          color: var(--text-main);
          word-break: break-word;
        }

        .wpm-detail-toggle-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }

        .wpm-section-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 6px;
        }

        .wpm-section-title {
          margin: 0;
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--text-alt);
        }

        .wpm-section-path {
          font-size: 11px;
          color: var(--text-alt);
        }

        .wpm-readme-body {
          font-size: 12.5px;
          line-height: 1.5;
          color: var(--text-main);
        }

        .wpm-readme-h {
          margin: 8px 0 4px;
          color: var(--text-h);
          font-weight: 700;
        }
        .wpm-readme-h1 { font-size: 0.95rem; margin-top: 0; }
        .wpm-readme-h2 { font-size: 0.85rem; }
        .wpm-readme-h3, .wpm-readme-h4 { font-size: 0.8rem; }

        .wpm-readme-p {
          margin: 0 0 6px;
        }

        .wpm-readme-ul {
          margin: 0 0 8px;
          padding-left: 18px;
        }

        .wpm-readme-ul li {
          margin-bottom: 3px;
        }

        .wpm-readme-quote {
          margin: 6px 0;
          padding: 4px 10px;
          border-left: 2px solid var(--accent);
          color: var(--text-alt);
        }

        .wpm-readme-body code,
        .wpm-detail-card code {
          background: var(--background-main);
          border: 1px solid var(--border);
          border-radius: 4px;
          padding: 1px 4px;
          font-size: 11.5px;
        }

        .wpm-readme-pre,
        .wpm-json-pre {
          margin: 0;
          padding: 8px 10px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--background-main);
          color: var(--text-main);
          font-size: 11.5px;
          line-height: 1.45;
          overflow-x: auto;
          white-space: pre-wrap;
          word-break: break-word;
        }

        .wpm-manifest-details summary {
          cursor: pointer;
          font-size: 11.5px;
          font-weight: 700;
          color: var(--text-alt);
          user-select: none;
        }

        .wpm-manifest-details[open] summary {
          margin-bottom: 8px;
        }

        @media (max-width: 780px) {
          #woosh-plugin-manager-overlay {
            padding: 8px;
          }
          .wpm-modal {
            width: 100%;
            height: min(82vh, 680px);
            max-height: 82vh;
            border-radius: 10px;
          }
          .wpm-workspace {
            grid-template-columns: 1fr;
            grid-template-rows: minmax(180px, 42%) minmax(0, 1fr);
          }
          .wpm-list-pane {
            border-right: none;
            border-bottom: 1px solid var(--border);
          }
          .wpm-header {
            flex-wrap: wrap;
            gap: 6px 10px;
            padding: 8px 12px;
          }
          .wpm-header-title {
            flex-wrap: wrap;
            gap: 2px 8px;
          }
          .wpm-tabs {
            flex-wrap: wrap;
            overflow-x: visible;
          }
          .wpm-search-wrap {
            max-width: 100%;
            flex: 1 1 100%;
          }
        }
      </style>

      <div id="woosh-plugin-manager-overlay" role="dialog" aria-modal="true" aria-labelledby="wpm-title" hidden>
        <div class="wpm-modal">
          <header class="wpm-header">
            <div class="wpm-header-title">
              <svg-icon src="${sysRoot}/ionicons/svg/extension-puzzle.svg" class="icon"></svg-icon>
              <h2 id="wpm-title">Plugin Manager</h2>
              <span class="wpm-summary-count" id="wpm-summary-count"></span>
            </div>
            <div class="wpm-header-actions">
              <button type="button" class="woosh-btn" id="wpm-reset-btn" title="Enable all plugins">Reset Defaults</button>
              <button type="button" class="woosh-btn" id="wpm-close-btn" title="Close Plugin Manager (Esc)" aria-label="Close Plugin Manager">✕</button>
            </div>
          </header>

          <div class="wpm-reload-banner" id="wpm-reload-banner" hidden role="status">
            <span>Site plugin changes take full effect after reloading the page.</span>
            <button type="button" class="woosh-btn woosh-save-btn" id="wpm-reload-btn">Reload Page</button>
          </div>

          <div class="wpm-controls-bar">
            <div class="wpm-tabs" id="wpm-tabs" role="tablist" aria-label="Plugin Tiers"></div>
            <div class="wpm-search-wrap">
              <input
                type="text"
                id="wpm-search-input"
                placeholder="Search plugins, tags, or events..."
                aria-label="Search plugins"
              />
            </div>
          </div>

          <div class="wpm-workspace">
            <div class="wpm-list-pane" id="wpm-list-pane" role="listbox" aria-label="Plugin List"></div>
            <div class="wpm-detail-pane" id="wpm-detail-pane"></div>
          </div>
        </div>
      </div>
    `;
    syncCmsThemeNow(this);
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const overlay = this._id("woosh-plugin-manager-overlay");
    this._id("wpm-close-btn")?.addEventListener("click", () => this.close());
    this._id("wpm-reset-btn")?.addEventListener("click", () => this._handleReset());
    this._id("wpm-reload-btn")?.addEventListener("click", () => {
      if (typeof window !== "undefined") window.location.reload();
    });

    this._id("wpm-search-input")?.addEventListener("input", (e) => {
      this._searchQuery = String(e.target.value || "").trim().toLowerCase();
      this._renderList();
    });

    if (typeof window !== "undefined") {
      window.addEventListener("storage", this._onStorage);
    }

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_PLUGIN_MANAGER, (e) => {
        const detail = e?.detail || {};
        if (detail.tier && TIER_FILTERS.some((t) => t.id === detail.tier)) {
          this._activeTier = detail.tier;
        }
        if (detail.pluginId && getPluginById(detail.pluginId)) {
          this._selectedId = detail.pluginId;
        }
        if (detail.toggle) this.toggle();
        else this.open();
      }),
      onWooshEvent(WOOSH_EVENTS.CLOSE_OVERLAYS, () => {
        if (this._isOpen) this.close();
      }),
      onWooshEvent(WOOSH_EVENTS.PLUGINS_CHANGED, () => {
        if (this._isOpen) {
          this._renderTierTabs();
          this._renderList();
          this._renderDetail();
        }
      })
    );
  }

  open() {
    const overlay = this._id("woosh-plugin-manager-overlay");
    if (!overlay) return;
    this._isOpen = true;
    overlay.removeAttribute("hidden");
    overlay.classList.add("visible");
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._onKeyDown);
    }
    this._renderTierTabs();
    this._renderList();
    this._renderDetail();
    requestTopPanelOpen({
      id: "plugin-manager",
      onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
      onFinalizeHide: () => {
        overlay.setAttribute("hidden", "");
        overlay.classList.remove("visible");
      },
    });
    queueMicrotask(() => this._id("wpm-search-input")?.focus());
  }

  close(opts = {}) {
    const overlay = this._id("woosh-plugin-manager-overlay");
    if (!overlay) return;
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    this._isOpen = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._onKeyDown);
    }
    const finalizeHide = () => {
      overlay.setAttribute("hidden", "");
      overlay.classList.remove("visible");
    };
    if (!_fromDock) {
      closeTopPanel("plugin-manager", {
        immediate,
        restoreScroll: !skipScrollRestore,
        onFinalizeHide: finalizeHide,
      });
    } else {
      finalizeHide();
    }
  }

  toggle() {
    if (this._isOpen) this.close();
    else this.open();
  }

  _getFilteredPlugins() {
    const base = getPluginCatalog(this._activeTier);
    const q = this._searchQuery;
    if (!q) return base;
    return base.filter((p) => {
      const hay = [
        p.id,
        p.name,
        p.tier,
        p.tagName || "",
        p.description,
        ...(p.events || []),
        ...(p.dependencies || []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  _togglePlugin(plugin) {
    if (!plugin || plugin.toggleable === false) return;
    const nextEnabled = !isPluginEnabled(plugin.id);
    const res = setPluginEnabled(plugin.id, nextEnabled);
    if (!res.ok) return;

    if (plugin.tier === "vanilla" || plugin.tier === "woosh") {
      this._needsReload = true;
    }

    emitWooshEvent(WOOSH_EVENTS.PLUGINS_CHANGED, {
      id: plugin.id,
      tier: plugin.tier,
      enabled: res.enabled,
      disabledIds: res.disabledIds,
    });

    this._renderTierTabs();
    this._renderList();
    this._renderDetail();
  }

  _handleReset() {
    const prevPrefs = getPluginPrefs();
    const hadSiteChanges = prevPrefs.disabledIds.some((id) => {
      const meta = getPluginById(id);
      return meta && (meta.tier === "vanilla" || meta.tier === "woosh");
    });
    const nextPrefs = resetPluginPrefs();
    if (hadSiteChanges) {
      this._needsReload = true;
    }
    emitWooshEvent(WOOSH_EVENTS.PLUGINS_CHANGED, {
      id: null,
      tier: "all",
      enabled: true,
      disabledIds: nextPrefs.disabledIds,
      reset: true,
    });
    this._renderTierTabs();
    this._renderList();
    this._renderDetail();
  }

  _renderTierTabs() {
    const tabsEl = this._id("wpm-tabs");
    const summaryEl = this._id("wpm-summary-count");
    const reloadBanner = this._id("wpm-reload-banner");
    const resetBtn = this._id("wpm-reset-btn");

    const allPlugins = getPluginCatalog();
    const enabledCount = allPlugins.filter((p) => isPluginEnabled(p.id)).length;
    if (summaryEl) {
      summaryEl.textContent = `${enabledCount} / ${allPlugins.length} enabled`;
    }
    if (reloadBanner) {
      if (this._needsReload) reloadBanner.removeAttribute("hidden");
      else reloadBanner.setAttribute("hidden", "");
    }
    if (resetBtn) {
      resetBtn.disabled = getPluginPrefs().disabledIds.length === 0;
    }

    if (!tabsEl) return;
    tabsEl.textContent = "";
    for (const tier of TIER_FILTERS) {
      const items = getPluginCatalog(tier.id);
      const activeCount = items.filter((p) => isPluginEnabled(p.id)).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.className = `wpm-tab${this._activeTier === tier.id ? " active" : ""}`;
      btn.setAttribute("aria-selected", String(this._activeTier === tier.id));

      const labelSpan = document.createElement("span");
      labelSpan.textContent = tier.label;
      const countSpan = document.createElement("span");
      countSpan.className = "wpm-tab-count";
      countSpan.textContent = `${activeCount}/${items.length}`;
      btn.append(labelSpan, countSpan);

      btn.addEventListener("click", () => {
        this._activeTier = tier.id;
        const nextFiltered = this._getFilteredPlugins();
        if (nextFiltered.length > 0 && !nextFiltered.some((p) => p.id === this._selectedId)) {
          this._selectedId = nextFiltered[0].id;
        }
        this._renderTierTabs();
        this._renderList();
        this._renderDetail();
      });
      tabsEl.appendChild(btn);
    }
  }

  _renderList() {
    const listEl = this._id("wpm-list-pane");
    if (!listEl) return;
    listEl.textContent = "";

    const items = this._getFilteredPlugins();
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "wpm-list-empty";
      empty.textContent = "No plugins match your current filter.";
      listEl.appendChild(empty);
      return;
    }

    if (!items.some((p) => p.id === this._selectedId)) {
      this._selectedId = items[0].id;
    }

    for (const plugin of items) {
      const enabled = isPluginEnabled(plugin.id);
      const selected = plugin.id === this._selectedId;

      const row = document.createElement("div");
      row.className = `wpm-row${selected ? " selected" : ""}${enabled ? "" : " is-disabled"}`;
      row.dataset.pluginId = plugin.id;

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "wpm-row-select";
      selectBtn.setAttribute("role", "option");
      selectBtn.setAttribute("aria-selected", String(selected));

      const title = document.createElement("div");
      title.className = "wpm-row-title";
      title.textContent = plugin.name;

      const meta = document.createElement("div");
      meta.className = "wpm-row-meta";
      const metaParts = [TIER_LABELS[plugin.tier] || plugin.tier];
      if (plugin.tagName) metaParts.push(`<${plugin.tagName}>`);
      metaParts.push(enabled ? "Enabled" : "Disabled");
      meta.textContent = metaParts.join(" · ");

      selectBtn.append(title, meta);
      selectBtn.addEventListener("click", () => {
        this._selectedId = plugin.id;
        this._renderList();
        this._renderDetail();
      });

      row.appendChild(selectBtn);

      if (plugin.toggleable === false) {
        const lock = document.createElement("span");
        lock.className = "wpm-lock-note";
        lock.textContent = "Core";
        row.appendChild(lock);
      } else {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = "wpm-switch";
        sw.setAttribute("role", "switch");
        sw.setAttribute("aria-checked", String(enabled));
        sw.setAttribute("aria-label", `Toggle ${plugin.name}`);
        sw.addEventListener("click", (e) => {
          e.stopPropagation();
          this._selectedId = plugin.id;
          this._togglePlugin(plugin);
        });
        row.appendChild(sw);
      }

      listEl.appendChild(row);
    }
  }

  async _fetchPluginAssets(plugin) {
    if (!plugin) return null;
    if (this._docCache.has(plugin.id)) {
      return this._docCache.get(plugin.id);
    }

    const sysRoot = this._sysRoot || getSystemRootPrefix(null, import.meta.url);
    const readmeUrl = plugin.readme ? `${sysRoot}/${plugin.readme}` : null;
    const manifestUrl = plugin.hasFolder && plugin.entry
      ? `${sysRoot}/${plugin.entry.replace(/\/[^/]+$/, "/plugin.json")}`
      : null;

    const result = {
      readmeText: null,
      readmeError: null,
      manifestJson: null,
      manifestError: null,
    };

    await Promise.all([
      (async () => {
        if (!readmeUrl) return;
        try {
          const res = await fetch(readmeUrl, { cache: "no-cache" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          result.readmeText = await res.text();
        } catch (err) {
          result.readmeError = err?.message || "Could not load README.md";
        }
      })(),
      (async () => {
        if (!manifestUrl) return;
        try {
          const res = await fetch(manifestUrl, { cache: "no-cache" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          result.manifestJson = await res.json();
        } catch (err) {
          result.manifestError = err?.message || "Could not load plugin.json";
        }
      })(),
    ]);

    this._docCache.set(plugin.id, result);
    return result;
  }

  _renderDetail() {
    const pane = this._id("wpm-detail-pane");
    if (!pane) return;
    pane.textContent = "";

    const plugin = getPluginById(this._selectedId);
    if (!plugin) {
      const empty = document.createElement("div");
      empty.className = "wpm-detail-card";
      empty.textContent = "Select a plugin to inspect its documentation and manifest.";
      pane.appendChild(empty);
      return;
    }

    const enabled = isPluginEnabled(plugin.id);

    // 1. Overview Card
    const card = document.createElement("section");
    card.className = "wpm-detail-card";

    const head = document.createElement("div");
    head.className = "wpm-detail-head";

    const titleWrap = document.createElement("div");
    const h3 = document.createElement("h3");
    h3.className = "wpm-detail-title";
    h3.textContent = plugin.name;

    const sub = document.createElement("div");
    sub.className = "wpm-detail-subline";
    const subParts = [TIER_LABELS[plugin.tier] || plugin.tier, plugin.id];
    if (plugin.tagName) subParts.push(`<${plugin.tagName}>`);
    sub.textContent = subParts.join(" · ");
    titleWrap.append(h3, sub);

    const toggleWrap = document.createElement("div");
    toggleWrap.className = "wpm-detail-toggle-row";
    if (plugin.toggleable === false) {
      const lock = document.createElement("span");
      lock.className = "wpm-lock-note";
      lock.textContent = "Always On";
      toggleWrap.appendChild(lock);
    } else {
      const stateLabel = document.createElement("span");
      stateLabel.style.cssText = "font-size:11.5px;font-weight:700;color:var(--text-alt);";
      stateLabel.textContent = enabled ? "Enabled" : "Disabled";

      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "wpm-switch";
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-checked", String(enabled));
      sw.setAttribute("aria-label", `Enable or disable ${plugin.name}`);
      sw.addEventListener("click", () => this._togglePlugin(plugin));
      toggleWrap.append(stateLabel, sw);
    }
    head.append(titleWrap, toggleWrap);

    const desc = document.createElement("p");
    desc.className = "wpm-detail-desc";
    appendInlineMarkdown(desc, plugin.description, document);

    const grid = document.createElement("div");
    grid.className = "wpm-meta-grid";

    const addMetaItem = (label, valueText) => {
      const cell = document.createElement("div");
      const lbl = document.createElement("div");
      lbl.className = "wpm-meta-label";
      lbl.textContent = label;
      const val = document.createElement("div");
      val.className = "wpm-meta-value";
      val.textContent = valueText;
      cell.append(lbl, val);
      grid.appendChild(cell);
    };

    addMetaItem("Module Entry", plugin.entry || "—");
    addMetaItem("Tests", plugin.test || "—");
    addMetaItem("Dependencies", plugin.dependencies?.length ? plugin.dependencies.join(" · ") : "None (standalone)");
    addMetaItem("DOM Events", plugin.events?.length ? plugin.events.join(" · ") : "None");

    card.append(head, desc, grid);
    pane.appendChild(card);

    // 2. Live README Card
    const readmeCard = document.createElement("section");
    readmeCard.className = "wpm-detail-card";
    const rHead = document.createElement("div");
    rHead.className = "wpm-section-head";
    const rTitle = document.createElement("h4");
    rTitle.className = "wpm-section-title";
    rTitle.textContent = "Documentation";
    const rPath = document.createElement("span");
    rPath.className = "wpm-section-path";
    rPath.textContent = plugin.readme || "";
    rHead.append(rTitle, rPath);

    const rBody = document.createElement("div");
    rBody.className = "wpm-readme-body";
    rBody.textContent = "Loading README.md...";
    readmeCard.append(rHead, rBody);
    pane.appendChild(readmeCard);

    // 3. Live plugin.json Card (for packaged folder plugins)
    let manifestPre = null;
    if (plugin.hasFolder) {
      const mCard = document.createElement("section");
      mCard.className = "wpm-detail-card";
      const details = document.createElement("details");
      details.className = "wpm-manifest-details";
      details.open = true;
      const summary = document.createElement("summary");
      summary.textContent = "Manifest (plugin.json)";
      manifestPre = document.createElement("pre");
      manifestPre.className = "wpm-json-pre";
      manifestPre.textContent = "Loading plugin.json...";
      details.append(summary, manifestPre);
      mCard.appendChild(details);
      pane.appendChild(mCard);
    }

    const activeId = plugin.id;
    this._fetchPluginAssets(plugin).then((assets) => {
      if (this._selectedId !== activeId || !this.isConnected) return;
      if (assets?.readmeText) {
        renderSafeMarkdownInto(rBody, assets.readmeText, document);
      } else {
        rBody.textContent = assets?.readmeError || "No documentation available.";
      }
      if (manifestPre) {
        if (assets?.manifestJson) {
          manifestPre.textContent = JSON.stringify(assets.manifestJson, null, 2);
        } else {
          manifestPre.textContent = assets?.manifestError || "No plugin.json available.";
        }
      }
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-plugin-manager")) {
  customElements.define("woosh-plugin-manager", PluginManagerPanel);
}

registerWooshPlugin({
  id: "cms-plugin-manager",
  category: "engine",
  tagName: "woosh-plugin-manager",
  description: "Built-in Plugin Manager UI for inspecting docs/manifests and toggling plugin tiers.",
});
