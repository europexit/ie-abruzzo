/**
 * @file AiPanelPlugin.js
 * @module woosh/cms/plugins/AiPanelPlugin
 * @description Docked CMS Web Component plugin (`<woosh-ai-panel>`) providing a live
 * AI assistant interfaced with Google Gemini and OpenAI / compatible APIs.
 * Operates directly on the current WOOSH CMS page (`<block-editor>`, `<head>` metadata,
 * and Admin `<body>` source) with Undo integration and per-operation Revert.
 *
 * @customElement woosh-ai-panel
 * @listens woosh:open-ai-panel
 * @listens woosh:close-overlays
 * @listens woosh:ai-config-changed
 * @listens woosh:edit-role-change
 * @fires woosh:ai-panel-open
 * @fires woosh:ai-panel-close
 * @license AGPL-3.0-only
 */

import {
  getSystemRootPrefix,
  getCachedSiteConfig,
  loadSiteConfig,
} from "../../../lib/siteConfigStore.js";
import { escapeHtml } from "../../../lib/utils.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
  isAdminMode,
  getEditRole,
} from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";
import {
  AI_CONFIG_CHANGED_EVENT,
  GEMINI_MODEL_PRESETS,
  OPENAI_MODEL_PRESETS,
  loadAiConfig,
  saveAiConfig,
  hasProviderKey,
  maskApiKey,
} from "../../lib/aiConfigStore.js";
import {
  AI_SKILLS_CHANGED_EVENT,
  AI_SKILL_WARN_TOKENS,
  loadAiSkills,
  toggleAiSkill,
  getActiveSkillsForRole,
  estimateSkillTokens,
  normalizeSkillRoles,
} from "../../lib/aiSkillStore.js";
import { runAiAgentTurn, listOpenAiModels } from "../../lib/aiClient.js";
import {
  inspectCurrentPage,
  getAiToolDefinitions,
  buildPageAgentSystemInstruction,
  executePageOperation,
  revertPageOperation,
} from "../../lib/aiPageOps.js";

const STARTER_PROMPTS = [
  {
    label: "Improve readability & structure",
    prompt: "Review the current page blocks and rewrite or restructure them for clearer headings, concise paragraphs, and better semantic HTML5.",
  },
  {
    label: "Generate SEO title & description",
    prompt: "Read the page content and update the page <title>, meta description, and Open Graph metadata to optimize search clarity.",
  },
  {
    label: "Append a helpful FAQ section",
    prompt: "Append a concise Frequently Asked Questions (<section> with <h2> and question/answer blocks) matching this page's topic.",
  },
];

/**
 * Docked AI assistant drawer operating on the live WOOSH CMS page.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class AiPanelPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._themeUnsub = null;
    this._storageHandler = null;
    this._isOpen = false;
    this._isBusy = false;
    this._abortController = null;
    this._config = loadAiConfig();
    this._skills = loadAiSkills();
    this._includeContext = true;
    this._messages = []; // { id, role: "user"|"assistant", text, provider, model, via, operations: [] }
    this._errorText = "";
    this._statusText = "";
    this._pageSnapshot = null;
    this._fetchedOpenAiModels = [];
    this._fetchingModels = false;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this._bindEvents();
    this._refreshState();
  }

  disconnectedCallback() {
    if (this._isOpen) {
      this._isOpen = false;
      closeTopPanel("ai-panel", { immediate: true, restoreScroll: false });
    }
    this._abortController?.abort();
    this._abortController = null;
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    if (this._storageHandler) {
      window.removeEventListener("storage", this._storageHandler);
      this._storageHandler = null;
    }
    this._themeUnsub?.();
    this._themeUnsub = null;
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  _getAdvConfigUrl(hash = "#ai-providers-panel") {
    return new URL(`../../advanced-config.html${hash}`, import.meta.url).href;
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    const sysRoot = getSystemRootPrefix(null, import.meta.url);
    const advConfigUrl = this._getAdvConfigUrl();
    const skillsConfigUrl = this._getAdvConfigUrl("#ai-skills-manager");

    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';

        .wai-dock-wrap {
          position: relative;
          z-index: auto;
          width: 100%;
          background: var(--surface-soft);
          padding: 14px 16px;
          box-sizing: border-box;
          display: flex;
          justify-content: center;
        }

        .wai-dock-wrap[hidden] {
          display: none !important;
        }

        #woosh-ai-drawer {
          all: initial;
          box-sizing: border-box;
          font-family: var(--font-ui);
          font-size: 13px;
          line-height: 1.42;
          color: var(--text-main);
          position: relative;
          z-index: auto;
          width: min(860px, 100%);
          max-height: 76vh;
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          background: var(--background-alt);
          border: 1px solid var(--border);
          border-radius: 12px;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
          overflow: hidden;
          -webkit-font-smoothing: antialiased;
        }

        #woosh-ai-drawer[hidden] {
          display: none !important;
        }

        @media (max-width: 600px) {
          .wai-dock-wrap {
            padding: 8px;
          }
          #woosh-ai-drawer {
            max-height: 80vh;
          }
        }

        .wai-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 10px 12px;
          background: var(--background-main);
          border-bottom: 1px solid var(--border);
          flex-shrink: 0;
        }

        .wai-title-wrap {
          min-width: 0;
          flex: 1 1 auto;
        }

        .wai-title {
          margin: 0;
          font-size: 13.5px;
          font-weight: 700;
          color: var(--text-h);
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .wai-page-meta {
          margin-top: 2px;
          font-size: 11px;
          color: var(--text-alt);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .wai-header-actions {
          display: flex;
          align-items: center;
          gap: 5px;
          flex-shrink: 0;
        }

        .wai-controls {
          padding: 9px 12px;
          background: var(--background-main);
          border-bottom: 1px solid var(--border);
          display: flex;
          flex-direction: column;
          gap: 8px;
          flex-shrink: 0;
        }

        .wai-provider-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .wai-segmented {
          display: inline-flex;
          border: 1px solid var(--border);
          border-radius: 7px;
          background: var(--background-alt);
          padding: 2px;
          gap: 2px;
          flex-shrink: 0;
        }

        .wai-seg-btn {
          border: none;
          background: transparent;
          color: var(--text-alt);
          font-family: inherit;
          font-size: 11.5px;
          font-weight: 700;
          padding: 4px 8px;
          border-radius: 5px;
          cursor: pointer;
          white-space: nowrap;
          transition: background var(--transition), color var(--transition);
        }

        .wai-seg-btn:hover {
          color: var(--text-h);
        }

        .wai-seg-btn.active {
          background: var(--accent);
          color: var(--accent-contrast);
        }

        .wai-model-wrap {
          flex: 1 1 135px;
          min-width: 0;
          display: flex;
          align-items: center;
          gap: 5px;
        }

        .wai-model-wrap input {
          padding: 4px 8px;
          font-size: 12px;
          min-height: 28px;
          min-width: 0;
          flex: 1 1 auto;
        }

        .wai-fetch-models-btn {
          min-height: 28px;
          padding: 3px 7px;
          flex-shrink: 0;
        }

        .wai-fetched-models-row {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .wai-fetched-models-row[hidden],
        .wai-fetch-models-btn[hidden] {
          display: none !important;
        }

        .wai-fetched-models-row select {
          width: 100%;
          padding: 4px 8px;
          font-size: 11.5px;
          min-height: 28px;
        }

        .wai-key-banner {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11.5px;
          padding: 6px 9px;
          border-radius: 7px;
          border: 1px solid var(--border);
          background: var(--background-alt);
          color: var(--text-alt);
        }

        .wai-key-banner.missing {
          border-color: var(--warning);
          background: rgba(180, 83, 9, 0.1);
          color: var(--text-main);
        }

        .wai-key-banner a {
          color: var(--text-link);
          font-weight: 700;
          text-decoration: underline;
          white-space: nowrap;
        }

        .wai-options-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          font-size: 11.5px;
          color: var(--text-alt);
        }

        .wai-check {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          margin: 0;
          cursor: pointer;
          font-weight: 600;
          font-size: 11.5px;
          color: var(--text-main);
        }

        .wai-check input {
          width: 13px;
          height: 13px;
          accent-color: var(--accent);
          margin: 0;
        }

        .wai-skills-bar {
          display: flex;
          flex-direction: column;
          gap: 5px;
          padding-top: 6px;
          border-top: 1px solid var(--border);
        }

        .wai-skills-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11px;
          color: var(--text-alt);
        }

        .wai-skills-head-left {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }

        .wai-skills-title {
          font-weight: 700;
          color: var(--text-h);
        }

        .wai-skills-meta {
          font-variant-numeric: tabular-nums;
          color: var(--text-alt);
        }

        .wai-skills-meta.warn {
          color: var(--warning);
          font-weight: 700;
        }

        .wai-skills-head a {
          color: var(--text-link);
          font-weight: 700;
          text-decoration: underline;
          white-space: nowrap;
        }

        .wai-skills-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
        }

        .wai-skill-chip {
          border: 1px solid var(--border);
          background: var(--background-alt);
          color: var(--text-main);
          font-family: inherit;
          font-size: 11px;
          font-weight: 600;
          padding: 3px 8px;
          border-radius: 5px;
          cursor: pointer;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          transition: background var(--transition), border-color var(--transition), color var(--transition);
        }

        .wai-skill-chip:hover {
          border-color: var(--accent);
          color: var(--text-h);
        }

        .wai-skill-chip.active {
          background: var(--accent);
          border-color: var(--accent);
          color: var(--accent-contrast);
        }

        .wai-skills-empty {
          font-size: 11px;
          color: var(--text-alt);
        }

        .wai-stream {
          flex: 1 1 auto;
          min-height: 140px;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          background: var(--background-alt);
        }

        .wai-empty {
          padding: 12px;
          border: 1px dashed var(--border);
          border-radius: 9px;
          background: var(--background-main);
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .wai-empty p {
          margin: 0;
          font-size: 12px;
          color: var(--text-alt);
        }

        .wai-starters {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }

        .wai-starter-btn {
          text-align: left;
          justify-content: flex-start;
          padding: 7px 10px;
          font-size: 12px;
          white-space: normal;
          height: auto;
        }

        .wai-msg {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 9px 11px;
          border-radius: 9px;
          border: 1px solid var(--border);
          background: var(--background-main);
          word-break: break-word;
        }

        .wai-msg.user {
          background: var(--surface-soft);
          border-color: var(--accent);
        }

        .wai-msg-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11px;
          font-weight: 700;
          color: var(--text-alt);
        }

        .wai-msg-body {
          font-size: 12.5px;
          line-height: 1.5;
          white-space: pre-wrap;
          color: var(--text-main);
        }

        .wai-ops {
          display: flex;
          flex-direction: column;
          gap: 6px;
          margin-top: 2px;
        }

        .wai-op-card {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 8px;
          border-radius: 7px;
          border: 1px solid var(--border);
          background: var(--background-alt);
          font-size: 11.5px;
        }

        .wai-op-card.pending {
          border-color: var(--warning);
        }

        .wai-op-card.error {
          border-color: var(--danger);
        }

        .wai-op-summary {
          min-width: 0;
          flex: 1 1 auto;
          font-weight: 600;
          color: var(--text-h);
        }

        .wai-op-actions {
          display: flex;
          align-items: center;
          gap: 5px;
          flex-shrink: 0;
        }

        .wai-error-box {
          margin: 0 12px 8px;
          padding: 8px 10px;
          border-radius: 7px;
          border: 1px solid var(--danger);
          background: rgba(185, 28, 28, 0.1);
          color: var(--danger);
          font-size: 12px;
          line-height: 1.4;
          flex-shrink: 0;
        }

        .wai-error-box[hidden] {
          display: none !important;
        }

        .wai-status-row {
          margin: 0 12px 6px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11.5px;
          color: var(--text-alt);
          flex-shrink: 0;
        }

        .wai-status-row[hidden] {
          display: none !important;
        }

        .wai-footer {
          padding: 10px 12px;
          border-top: 1px solid var(--border);
          background: var(--background-main);
          display: flex;
          flex-direction: column;
          gap: 7px;
          flex-shrink: 0;
        }

        .wai-footer textarea {
          resize: vertical;
          min-height: 58px;
          max-height: 150px;
          font-size: 12.5px;
          padding: 7px 9px;
        }

        .wai-footer-actions {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          flex-wrap: wrap;
        }

        .wai-footer-left,
        .wai-footer-right {
          display: flex;
          align-items: center;
          gap: 6px;
        }
      </style>

      <div id="woosh-ai-overlay" class="wai-dock-wrap" hidden>
      <aside id="woosh-ai-drawer" role="dialog" aria-label="AI Page Assistant" hidden>
        <div class="wai-header">
          <div class="wai-title-wrap">
            <h2 class="wai-title">
              <svg-icon src="${sysRoot}/ionicons/svg/hardware-chip.svg" class="icon"></svg-icon>
              <span>AI Page Assistant</span>
            </h2>
            <div class="wai-page-meta" id="wai-page-meta">Inspecting current page...</div>
          </div>
          <div class="wai-header-actions">
            <button type="button" class="woosh-btn" id="wai-refresh-btn" title="Refresh current page snapshot" aria-label="Refresh page context">
              <svg-icon src="${sysRoot}/ionicons/svg/refresh.svg" class="icon"></svg-icon>
            </button>
            <a class="woosh-btn" id="wai-config-link" href="${advConfigUrl}" title="Configure API Keys in Advanced Configuration">
              <svg-icon src="${sysRoot}/ionicons/svg/settings.svg" class="icon"></svg-icon>
              <span>Keys</span>
            </a>
            <button type="button" class="woosh-btn" id="wai-close-btn" title="Close AI Panel (Esc)" aria-label="Close AI Panel">
              <svg-icon src="${sysRoot}/ionicons/svg/close.svg" class="icon"></svg-icon>
            </button>
          </div>
        </div>

        <div class="wai-controls">
          <div class="wai-provider-row">
            <div class="wai-segmented" role="group" aria-label="AI Provider">
              <button type="button" class="wai-seg-btn" id="wai-provider-gemini" data-provider="gemini" aria-pressed="true">Gemini</button>
              <button type="button" class="wai-seg-btn" id="wai-provider-openai" data-provider="openai" aria-pressed="false">OpenAI</button>
            </div>
            <div class="wai-model-wrap">
              <input type="text" id="wai-model-input" list="wai-model-datalist" aria-label="Model ID" placeholder="Model ID" />
              <datalist id="wai-model-datalist"></datalist>
              <button type="button" class="woosh-btn wai-fetch-models-btn" id="wai-fetch-models-btn" title="List available models from OpenAI / local endpoint (/v1/models)" aria-label="List available OpenAI models" hidden>
                <svg-icon src="${sysRoot}/ionicons/svg/refresh.svg" class="icon"></svg-icon>
              </button>
            </div>
          </div>
          <div class="wai-fetched-models-row" id="wai-fetched-models-row" hidden>
            <select id="wai-model-select" aria-label="Select fetched OpenAI model"></select>
          </div>

          <div class="wai-key-banner" id="wai-key-banner">
            <span id="wai-key-banner-text">Checking API key...</span>
            <a href="${advConfigUrl}" id="wai-key-banner-link">Advanced Config</a>
          </div>

          <div class="wai-options-row">
            <label class="wai-check">
              <input type="checkbox" id="wai-include-context" checked />
              <span>Include page context</span>
            </label>
            <label class="wai-check">
              <input type="checkbox" id="wai-confirm-edits" />
              <span>Confirm edits first</span>
            </label>
          </div>

          <div class="wai-skills-bar" id="wai-skills-bar">
            <div class="wai-skills-head">
              <div class="wai-skills-head-left">
                <span class="wai-skills-title">Skills</span>
                <span class="wai-skills-meta" id="wai-skills-meta">0 active</span>
              </div>
              <a href="${skillsConfigUrl}" id="wai-skills-manage-link" title="Import, export, and edit AI skills">Manage</a>
            </div>
            <div class="wai-skills-chips" id="wai-skills-chips"></div>
          </div>
        </div>

        <div class="wai-stream" id="wai-stream" aria-live="polite"></div>

        <div class="wai-status-row" id="wai-status-row" hidden>
          <span id="wai-status-text">Working...</span>
          <button type="button" class="woosh-btn woosh-delete-btn" id="wai-stop-btn" style="min-height: 22px; padding: 2px 8px; font-size: 11px;">
            <svg-icon src="${sysRoot}/ionicons/svg/stop-circle.svg" class="icon"></svg-icon>
            <span>Stop</span>
          </button>
        </div>

        <div class="wai-error-box" id="wai-error-box" role="alert" hidden></div>

        <form class="wai-footer" id="wai-composer-form">
          <textarea
            id="wai-prompt-input"
            placeholder="Ask AI to edit blocks, rewrite copy, update SEO metadata, or inspect this page..."
            aria-label="Prompt for AI Page Assistant"
          ></textarea>
          <div class="wai-footer-actions">
            <div class="wai-footer-left">
              <button type="button" class="woosh-btn" id="wai-clear-btn" title="Clear conversation">
                <svg-icon src="${sysRoot}/ionicons/svg/trash.svg" class="icon"></svg-icon>
                <span>Clear</span>
              </button>
              <button type="button" class="woosh-btn woosh-save-btn" id="wai-persist-btn" title="Persist current page edits">
                <svg-icon src="${sysRoot}/ionicons/svg/save.svg" class="icon"></svg-icon>
                <span>Persist</span>
              </button>
            </div>
            <div class="wai-footer-right">
              <button type="submit" class="woosh-btn active" id="wai-send-btn">
                <svg-icon src="${sysRoot}/ionicons/svg/send.svg" class="icon"></svg-icon>
                <span>Send</span>
              </button>
            </div>
          </div>
        </form>
      </aside>
      </div>
    `;

    syncCmsThemeNow(this);
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    this._id("wai-close-btn")?.addEventListener("click", () => this.close());
    this._id("wai-refresh-btn")?.addEventListener("click", () => this._refreshPageSnapshot());

    this._id("wai-provider-gemini")?.addEventListener("click", () => this._switchProvider("gemini"));
    this._id("wai-provider-openai")?.addEventListener("click", () => this._switchProvider("openai"));

    this._id("wai-model-input")?.addEventListener("change", (e) => {
      const val = String(e.target.value || "").trim();
      if (!val) return;
      if (this._config.provider === "openai") {
        this._config = saveAiConfig({ openaiModel: val });
      } else {
        this._config = saveAiConfig({ geminiModel: val });
      }
      this._renderConfigUi();
    });

    this._id("wai-fetch-models-btn")?.addEventListener("click", () => this._fetchOpenAiModels());

    this._id("wai-model-select")?.addEventListener("change", (e) => {
      const val = String(e.target.value || "").trim();
      if (!val) return;
      this._config = saveAiConfig({ openaiModel: val });
      this._renderConfigUi();
    });

    this._id("wai-include-context")?.addEventListener("change", (e) => {
      this._includeContext = Boolean(e.target.checked);
    });

    this._id("wai-confirm-edits")?.addEventListener("change", (e) => {
      this._config = saveAiConfig({ confirmEdits: Boolean(e.target.checked) });
    });

    this._id("wai-clear-btn")?.addEventListener("click", () => {
      this._messages = [];
      this._errorText = "";
      this._renderMessages();
      this._renderError();
    });

    this._id("wai-persist-btn")?.addEventListener("click", async () => {
      const ui = document.querySelector("woosh-ui");
      if (typeof ui?.savePage === "function") {
        await ui.savePage();
      }
    });

    this._id("wai-stop-btn")?.addEventListener("click", () => {
      this._abortController?.abort();
    });

    const promptInput = this._id("wai-prompt-input");
    promptInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this._id("wai-composer-form")?.requestSubmit();
      }
    });

    this._id("wai-composer-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      this._submitPrompt();
    });

    if (this._storageHandler) {
      window.removeEventListener("storage", this._storageHandler);
    }
    this._storageHandler = (e) => {
      if (e.key === "woosh" || e.key === "woosh.aiConfig" || e.key === null) {
        this._config = loadAiConfig();
        this._renderConfigUi();
      }
      if (e.key === "woosh" || e.key === "woosh.aiSkills" || e.key === null) {
        this._skills = loadAiSkills();
        this._renderSkillsBar();
        if (this._messages.length === 0) this._renderMessages();
      }
    };
    window.addEventListener("storage", this._storageHandler);

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_AI_PANEL, (e) => {
        const d = e.detail || {};
        if (d.toggle) {
          this.toggle();
        } else if (d.close) {
          this.close();
        } else {
          this.open();
        }
      }),
      onWooshEvent("woosh:close-overlays", () => {
        if (this._isOpen) this.close();
      }),
      onWooshEvent(AI_CONFIG_CHANGED_EVENT, (e) => {
        this._config = e.detail?.config || loadAiConfig();
        this._renderConfigUi();
      }),
      onWooshEvent(AI_SKILLS_CHANGED_EVENT, (e) => {
        this._skills = e.detail?.skills || loadAiSkills();
        this._renderSkillsBar();
        if (this._messages.length === 0) this._renderMessages();
      }),
      onWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, () => {
        this._refreshPageSnapshot();
        this._renderSkillsBar();
        if (this._messages.length === 0) this._renderMessages();
      }),
      onWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, () => {
        if (this._isOpen) this._refreshPageSnapshot();
      })
    );
  }

  _finalizeHide() {
    const overlay = this._id("woosh-ai-overlay");
    const drawer = this._id("woosh-ai-drawer");
    overlay?.setAttribute("hidden", "");
    drawer?.setAttribute("hidden", "");
  }

  open() {
    const overlay = this._id("woosh-ai-overlay");
    const drawer = this._id("woosh-ai-drawer");
    if (!drawer) return;
    this._config = loadAiConfig();
    this._skills = loadAiSkills();
    this._isOpen = true;
    overlay?.removeAttribute("hidden");
    drawer.removeAttribute("hidden");
    requestTopPanelOpen({
      id: "ai-panel",
      onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
      onFinalizeHide: () => this._finalizeHide(),
    });
    this._refreshState();
    emitWooshEvent("woosh:ai-panel-open", { aiPanel: this });
    queueMicrotask(() => this._id("wai-prompt-input")?.focus());
  }

  close(opts = {}) {
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    const drawer = this._id("woosh-ai-drawer");
    if (!drawer) return;
    const wasOpen = this._isOpen;
    this._isOpen = false;
    if (!_fromDock) {
      closeTopPanel("ai-panel", {
        immediate,
        restoreScroll: skipScrollRestore ? false : true,
        onFinalizeHide: () => this._finalizeHide(),
      });
    } else {
      this._finalizeHide();
    }
    if (wasOpen) {
      emitWooshEvent("woosh:ai-panel-close", { aiPanel: this });
    }
  }

  toggle() {
    if (this._isOpen) this.close();
    else this.open();
  }

  _switchProvider(provider) {
    this._config = saveAiConfig({ provider });
    this._errorText = "";
    this._renderError();
    this._renderConfigUi();
  }

  async _fetchOpenAiModels() {
    if (this._fetchingModels) return;
    this._config = loadAiConfig();
    this._fetchingModels = true;
    this._errorText = "";
    this._renderError();
    this._renderConfigUi();

    try {
      const result = await listOpenAiModels({ config: this._config });
      this._fetchedOpenAiModels = result.models;
      if (result.models.length === 0) {
        this._errorText = `Connected to ${result.url}, but no models were returned.`;
        this._renderError();
      } else if (
        (!this._config.openaiModel || this._config.openaiModel === "gpt-4.1-mini") &&
        !result.models.includes("gpt-4.1-mini")
      ) {
        this._config = saveAiConfig({ openaiModel: result.models[0] });
      }
    } catch (err) {
      this._errorText = err?.message || String(err);
      this._renderError();
    } finally {
      this._fetchingModels = false;
      this._renderConfigUi();
    }
  }

  _refreshState() {
    this._renderConfigUi();
    this._renderSkillsBar();
    this._refreshPageSnapshot();
    this._renderMessages();
    this._renderError();
    this._renderBusy();
  }

  _refreshPageSnapshot() {
    this._pageSnapshot = inspectCurrentPage(document, { isAdmin: isAdminMode() });
    const metaEl = this._id("wai-page-meta");
    if (!metaEl) return;
    const blocksLabel = this._pageSnapshot.hasBlockEditor
      ? `${this._pageSnapshot.blockCount} block${this._pageSnapshot.blockCount === 1 ? "" : "s"}`
      : "No <block-editor>";
    metaEl.textContent = `${this._pageSnapshot.pathname} · ${blocksLabel} · ${this._pageSnapshot.role} mode`;
  }

  _renderConfigUi() {
    const cfg = this._config || loadAiConfig();
    const isOpenAi = cfg.provider === "openai";
    const isGemini = !isOpenAi;

    const geminiBtn = this._id("wai-provider-gemini");
    const openaiBtn = this._id("wai-provider-openai");
    if (geminiBtn) {
      geminiBtn.classList.toggle("active", isGemini);
      geminiBtn.setAttribute("aria-pressed", String(isGemini));
    }
    if (openaiBtn) {
      openaiBtn.classList.toggle("active", isOpenAi);
      openaiBtn.setAttribute("aria-pressed", String(isOpenAi));
    }

    const modelInput = this._id("wai-model-input");
    const datalist = this._id("wai-model-datalist");
    const fetchModelsBtn = this._id("wai-fetch-models-btn");
    const fetchedRow = this._id("wai-fetched-models-row");
    const modelSelect = this._id("wai-model-select");

    if (modelInput) {
      modelInput.value = isOpenAi ? cfg.openaiModel : cfg.geminiModel;
    }
    if (datalist) {
      const basePresets = isOpenAi ? OPENAI_MODEL_PRESETS : GEMINI_MODEL_PRESETS;
      const merged = isOpenAi
        ? Array.from(new Set([...this._fetchedOpenAiModels, ...basePresets]))
        : basePresets;
      datalist.innerHTML = merged.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");
    }
    if (fetchModelsBtn) {
      if (isOpenAi) {
        fetchModelsBtn.removeAttribute("hidden");
      } else {
        fetchModelsBtn.setAttribute("hidden", "");
      }
      fetchModelsBtn.disabled = this._fetchingModels;
    }
    if (fetchedRow && modelSelect) {
      if (isOpenAi && this._fetchedOpenAiModels.length > 0) {
        fetchedRow.removeAttribute("hidden");
        const optsHtml = [
          `<option value="">Select model (${this._fetchedOpenAiModels.length} found)...</option>`,
          ...this._fetchedOpenAiModels.map(
            (m) =>
              `<option value="${escapeHtml(m)}"${m === cfg.openaiModel ? " selected" : ""}>${escapeHtml(m)}</option>`
          ),
        ].join("");
        modelSelect.innerHTML = optsHtml;
      } else {
        fetchedRow.setAttribute("hidden", "");
      }
    }

    const confirmCheck = this._id("wai-confirm-edits");
    if (confirmCheck) confirmCheck.checked = Boolean(cfg.confirmEdits);

    const banner = this._id("wai-key-banner");
    const bannerText = this._id("wai-key-banner-text");
    const bannerLink = this._id("wai-key-banner-link");
    if (banner && bannerText && bannerLink) {
      const effectiveProvider = isOpenAi ? "openai" : "gemini";
      const keySet = hasProviderKey(cfg, effectiveProvider);
      const providerName = isOpenAi ? "OpenAI" : "Gemini";
      banner.classList.toggle("missing", !keySet);
      if (keySet) {
        const rawKey = isOpenAi ? cfg.openaiApiKey : cfg.geminiApiKey;
        const endpointNote =
          isOpenAi && cfg.openaiBaseUrl !== "https://api.openai.com"
            ? ` · ${cfg.openaiBaseUrl}`
            : "";
        bannerText.textContent = `${providerName} key ready (${maskApiKey(rawKey)})${endpointNote}`;
        bannerLink.textContent = "Edit Keys";
      } else {
        bannerText.textContent = `No ${providerName} API key saved yet.`;
        bannerLink.textContent = "Configure Key";
      }
    }
  }

  _renderError() {
    const box = this._id("wai-error-box");
    if (!box) return;
    if (this._errorText) {
      box.textContent = this._errorText;
      box.removeAttribute("hidden");
    } else {
      box.textContent = "";
      box.setAttribute("hidden", "");
    }
  }

  _renderBusy() {
    const statusRow = this._id("wai-status-row");
    const statusText = this._id("wai-status-text");
    const sendBtn = this._id("wai-send-btn");
    const promptInput = this._id("wai-prompt-input");

    if (sendBtn) sendBtn.disabled = this._isBusy;
    if (promptInput) promptInput.disabled = this._isBusy;
    if (statusRow) {
      if (this._isBusy) {
        statusRow.removeAttribute("hidden");
        if (statusText) statusText.textContent = this._statusText || "Thinking...";
      } else {
        statusRow.setAttribute("hidden", "");
      }
    }
  }

  _renderSkillsBar() {
    const metaEl = this._id("wai-skills-meta");
    const chipsEl = this._id("wai-skills-chips");
    if (!chipsEl) return;

    const skills = Array.isArray(this._skills) ? this._skills : loadAiSkills();
    const role = this._pageSnapshot?.role || getEditRole();
    const roleSkills = skills.filter((s) => normalizeSkillRoles(s.roles).includes(role));
    const activeSkills = getActiveSkillsForRole(skills, role);
    const est = estimateSkillTokens(activeSkills);

    if (metaEl) {
      metaEl.textContent =
        activeSkills.length > 0
          ? `${activeSkills.length} active · ~${est.tokens.toLocaleString()} tok`
          : `0 active (${role})`;
      metaEl.classList.toggle("warn", est.tokens > AI_SKILL_WARN_TOKENS);
    }

    chipsEl.textContent = "";
    if (roleSkills.length === 0) {
      const empty = document.createElement("span");
      empty.className = "wai-skills-empty";
      empty.textContent = `No skills configured for ${role} mode.`;
      chipsEl.appendChild(empty);
      return;
    }

    for (const skill of roleSkills) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wai-skill-chip${skill.enabled ? " active" : ""}`;
      btn.setAttribute("aria-pressed", String(Boolean(skill.enabled)));
      btn.title = skill.description
        ? `${skill.name}: ${skill.description}`
        : `${skill.name} (click to ${skill.enabled ? "disable" : "activate"})`;
      btn.textContent = skill.enabled ? `✓ ${skill.name}` : skill.name;
      btn.addEventListener("click", () => {
        this._skills = toggleAiSkill(skill.id, !skill.enabled);
        this._renderSkillsBar();
        if (this._messages.length === 0) this._renderMessages();
      });
      chipsEl.appendChild(btn);
    }
  }

  _renderMessages() {
    const stream = this._id("wai-stream");
    if (!stream) return;
    stream.textContent = "";

    if (this._messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "wai-empty";
      const intro = document.createElement("p");
      intro.textContent =
        "Ask the AI to edit content blocks, improve SEO metadata, or add sections directly on this page.";
      empty.appendChild(intro);

      const starters = document.createElement("div");
      starters.className = "wai-starters";

      const role = this._pageSnapshot?.role || getEditRole();
      const activeSkillPrompts = getActiveSkillsForRole(this._skills, role)
        .filter((s) => Boolean(s.starterPrompt))
        .map((s) => ({
          label: `${s.name}: ${s.starterPrompt}`,
          prompt: s.starterPrompt,
        }));

      for (const s of [...activeSkillPrompts, ...STARTER_PROMPTS]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "woosh-btn wai-starter-btn";
        btn.textContent = s.label;
        btn.addEventListener("click", () => {
          const input = this._id("wai-prompt-input");
          if (input) {
            input.value = s.prompt;
            input.focus();
          }
        });
        starters.appendChild(btn);
      }
      empty.appendChild(starters);
      stream.appendChild(empty);
      return;
    }

    for (const msg of this._messages) {
      const card = document.createElement("div");
      card.className = `wai-msg ${msg.role === "user" ? "user" : "assistant"}`;

      const head = document.createElement("div");
      head.className = "wai-msg-head";
      const who = document.createElement("span");
      who.textContent =
        msg.role === "user"
          ? "You"
          : `${msg.provider === "anthropic" ? "Anthropic" : msg.provider === "openai" ? "OpenAI" : "Gemini"} (${msg.model || ""})`;
      head.appendChild(who);

      if (msg.via) {
        const viaSpan = document.createElement("span");
        viaSpan.textContent = msg.via === "proxy" ? "via local proxy" : "direct";
        head.appendChild(viaSpan);
      }
      card.appendChild(head);

      if (msg.text) {
        const body = document.createElement("div");
        body.className = "wai-msg-body";
        body.textContent = msg.text;
        card.appendChild(body);
      }

      if (Array.isArray(msg.operations) && msg.operations.length > 0) {
        const opsWrap = document.createElement("div");
        opsWrap.className = "wai-ops";

        msg.operations.forEach((op) => {
          const opCard = document.createElement("div");
          opCard.className = `wai-op-card${op.pendingApproval ? " pending" : op.ok === false ? " error" : ""}`;

          const summary = document.createElement("div");
          summary.className = "wai-op-summary";
          summary.textContent = op.reverted
            ? `${op.summary} (Reverted)`
            : op.dismissed
              ? `${op.summary} (Dismissed)`
              : op.summary || op.toolName;
          opCard.appendChild(summary);

          const actions = document.createElement("div");
          actions.className = "wai-op-actions";

          if (op.pendingApproval && op.plannedOp && !op.dismissed && !op.applied) {
            const applyBtn = document.createElement("button");
            applyBtn.type = "button";
            applyBtn.className = "woosh-btn active";
            applyBtn.style.cssText = "min-height: 22px; padding: 2px 8px; font-size: 11px;";
            applyBtn.textContent = "Apply";
            applyBtn.addEventListener("click", async () => {
              const res = await executePageOperation(op.plannedOp.name, op.plannedOp.args, { doc: document });
              op.pendingApproval = false;
              op.applied = res.ok;
              op.ok = res.ok;
              op.mutated = res.mutated;
              op.summary = res.summary || op.summary;
              op.revertRecord = res.revertRecord || null;
              this._refreshPageSnapshot();
              this._renderMessages();
            });

            const dismissBtn = document.createElement("button");
            dismissBtn.type = "button";
            dismissBtn.className = "woosh-btn";
            dismissBtn.style.cssText = "min-height: 22px; padding: 2px 8px; font-size: 11px;";
            dismissBtn.textContent = "Dismiss";
            dismissBtn.addEventListener("click", () => {
              op.pendingApproval = false;
              op.dismissed = true;
              this._renderMessages();
            });

            actions.append(applyBtn, dismissBtn);
          } else if (op.mutated && op.revertRecord && !op.reverted) {
            const revertBtn = document.createElement("button");
            revertBtn.type = "button";
            revertBtn.className = "woosh-btn";
            revertBtn.style.cssText = "min-height: 22px; padding: 2px 8px; font-size: 11px;";
            revertBtn.textContent = "Revert";
            revertBtn.addEventListener("click", async () => {
              const rev = await revertPageOperation(op.revertRecord, { doc: document });
              if (rev.ok) {
                op.reverted = true;
                this._refreshPageSnapshot();
                this._renderMessages();
              }
            });
            actions.appendChild(revertBtn);
          }

          if (actions.children.length > 0) {
            opCard.appendChild(actions);
          }
          opsWrap.appendChild(opCard);
        });

        card.appendChild(opsWrap);
      }

      stream.appendChild(card);
    }

    stream.scrollTop = stream.scrollHeight;
  }

  async _submitPrompt() {
    if (this._isBusy) return;
    const input = this._id("wai-prompt-input");
    const prompt = String(input?.value || "").trim();
    if (!prompt) return;

    this._config = loadAiConfig();
    const effectiveProvider = this._config.provider === "openai" ? "openai" : "gemini";
    const effectiveConfig =
      effectiveProvider === this._config.provider
        ? this._config
        : { ...this._config, provider: effectiveProvider };
    const providerLabel = effectiveProvider === "openai" ? "OpenAI" : "Gemini";
    if (!hasProviderKey(effectiveConfig, effectiveProvider)) {
      this._errorText = `${providerLabel} API key is not configured yet. Open Keys / Advanced Configuration to enter your API key.`;
      this._renderError();
      return;
    }

    this._errorText = "";
    this._renderError();
    if (input) input.value = "";

    const activeModel =
      effectiveProvider === "openai"
        ? effectiveConfig.openaiModel
        : effectiveConfig.geminiModel;

    this._messages.push({
      id: `u_${Date.now()}`,
      role: "user",
      text: prompt,
      provider: effectiveProvider,
      model: activeModel,
    });
    this._renderMessages();

    this._isBusy = true;
    this._statusText = `Contacting ${providerLabel}...`;
    this._renderBusy();
    this._abortController = new AbortController();

    try {
      const admin = isAdminMode();
      const snapshot = inspectCurrentPage(document, { isAdmin: admin });
      this._pageSnapshot = snapshot;
      this._skills = loadAiSkills();
      const activeSkills = getActiveSkillsForRole(this._skills, snapshot.role);
      const siteConfig = getCachedSiteConfig() || (await loadSiteConfig().catch(() => null));

      const systemInstruction = buildPageAgentSystemInstruction(snapshot, {
        customSystemPrompt: effectiveConfig.systemPrompt,
        includePageContext: this._includeContext,
        activeSkills,
        siteConfig,
      });

      const tools = getAiToolDefinitions({ isAdmin: admin });
      const historyForApi = this._messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        text: m.text || "",
      }));

      const result = await runAiAgentTurn({
        config: effectiveConfig,
        history: historyForApi,
        systemInstruction,
        tools,
        signal: this._abortController.signal,
        onProgress: ({ step, phase, toolName }) => {
          this._statusText =
            phase === "tool"
              ? `Running ${toolName} (step ${step})...`
              : `Waiting on ${providerLabel} (step ${step})...`;
          this._renderBusy();
        },
        onToolCall: async (name, args) => {
          if (this._config.confirmEdits && name !== "get_page_context") {
            return {
              ok: true,
              mutated: false,
              pendingApproval: true,
              opType: "staged",
              summary: `Proposed ${name.replace(/_/g, " ")}`,
              plannedOp: { name, args },
            };
          }
          const res = await executePageOperation(name, args, { doc: document });
          this._refreshPageSnapshot();
          return res;
        },
      });

      this._messages.push({
        id: `a_${Date.now()}`,
        role: "assistant",
        text: result.text,
        provider: result.provider,
        model: result.model,
        via: result.via,
        operations: result.operations || [],
      });
      this._refreshPageSnapshot();
      this._renderMessages();
    } catch (err) {
      if (err?.name === "AbortError") {
        this._errorText = "Request canceled.";
      } else {
        this._errorText = err?.message || String(err);
      }
      this._renderError();
    } finally {
      this._isBusy = false;
      this._abortController = null;
      this._statusText = "";
      this._renderBusy();
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-ai-panel")) {
  customElements.define("woosh-ai-panel", AiPanelPlugin);
}

registerWooshPlugin({
  id: "cms-ai-panel",
  category: "cms",
  tagName: "woosh-ai-panel",
  description: "Docked AI assistant panel supporting Gemini and OpenAI-compatible APIs with live page tools.",
});
