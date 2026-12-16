/**
 * @file FormEditor.js
 * @module woosh/cms/plugins/FormEditor
 * @description CMS document-wide form inspection and editing Web Component (`<form-editor>`).
 *
 * Discovers and edits `<form data-woosh-form>` elements across the page via DOM events:
 * - `woosh:open-form-editor` (`detail: { form }`) opens/toggles the panel.
 * - `woosh:close-overlays` closes the panel.
 *
 * @license AGPL-3.0-only
 * @customElement form-editor
 * @listens woosh:open-form-editor
 * @listens woosh:close-overlays
 * @fires woosh-form-change
 */

import {
  ignoreReturnKey,
  formToJson,
  JsonToForm,
  makeFormReadonly,
  makeFormRW,
  attachShorthandDateHandler,
} from "../../../lib/UI.js";
import { createNSStore } from "../../../lib/nsstore.js";
import { escapeHtml } from "../../../lib/utils.js";
import { onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../../engine/WooshBaseEngine.js";
import { attachCmsThemeSync } from "../../lib/cmsTheme.js";
import { mountInTopDock, requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

const formUndoStore = createNSStore({ storage: typeof localStorage !== "undefined" ? localStorage : null, namespace: "woosh-form-undo" });

const FORM_ATTR = "data-woosh-form";
const TARGET_ATTR = "data-woosh-form-target";

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class FormEditor extends BaseHTMLElement {
  static get observedAttributes() {
    return ["open", "editable"];
  }

  /**
   * Finds or mounts a <form-editor> host and opens it with an optional target form.
   * @param {HTMLFormElement|string|null} [targetForm=null]
   * @returns {FormEditor}
   */
  static openEditor(targetForm = null) {
    let editor = document.querySelector("form-editor");
    if (!editor) {
      editor = document.createElement("form-editor");
      editor.setAttribute("data-woosh-artifact", "true");
      mountInTopDock(editor);
    }
    editor.open(targetForm);
    return editor;
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._isOpen = false;
    this._editable = false;
    this._activeForm = null;
    this.activeField = null;

    // Per-form Undo / Redo stacks
    this.undoStack = [];
    this.redoStack = [];
    this.maxStackSize = 50;
    this.storageKey = `${window.location.pathname}::default`;

    this._modalMode = "add";
    this._docClickBound = false;
    this._suppressAttrObserver = false;
    this._themeUnsub = null;

    this._onDocumentClick = this._handleDocumentClick.bind(this);
    this._onDocumentKeydown = this._handleDocumentKeydown.bind(this);
    this._onFormSubmitPrevent = (e) => {
      if (this._isOpen && this._activeForm) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    this._onOpenEvent = (e) => {
      const target = e?.detail?.form || null;
      if (e?.detail?.toggle && !target && typeof this.toggle === "function") {
        this.toggle();
      } else {
        this.open(target);
      }
    };
    this._onViewportChange = () => {
      if (this.toolbar && this.toolbar.style.display !== "none" && this.activeField && this.activeField.isConnected) {
        this.positionToolbar(this.activeField);
      }
    };
  }

  // ── Getters / Setters ───────────────────────────────────────────────────────

  get isOpen() {
    return this._isOpen;
  }

  get editable() {
    return this._editable;
  }

  set editable(val) {
    const v = val === true || val === "true" || val === "";
    if (v) {
      this.open();
    } else {
      this.close();
    }
  }

  get form() {
    if (this._activeForm && this._activeForm.isConnected) {
      return this._activeForm;
    }
    return null;
  }

  get activeForm() {
    return this.form;
  }

  // ── Discovery & Metadata Helpers ───────────────────────────────────────────

  /**
   * Returns all <form data-woosh-form> elements across the document.
   * @returns {HTMLFormElement[]}
   */
  getManagedForms() {
    return Array.from(document.querySelectorAll(`form[${FORM_ATTR}]`));
  }

  /**
   * Returns any unmarked <form> elements in the document for optional discovery hints.
   * @returns {HTMLFormElement[]}
   */
  getUnmarkedForms() {
    return Array.from(document.querySelectorAll("form")).filter(
      (f) => !f.hasAttribute(FORM_ATTR) && !this.contains(f)
    );
  }

  getFormLabel(formEl, index = 0) {
    if (!formEl) return `Form #${index + 1}`;
    const customLabel = formEl.getAttribute(FORM_ATTR)?.trim();
    if (customLabel) return customLabel;

    const ariaLabel = formEl.getAttribute("aria-label")?.trim();
    if (ariaLabel) return ariaLabel;

    const name = formEl.getAttribute("name")?.trim();
    if (name) return name;

    if (formEl.id) return `#${formEl.id}`;

    const legendOrHeading = formEl.querySelector("legend, h1, h2, h3, h4, h5, h6");
    if (legendOrHeading && legendOrHeading.textContent.trim()) {
      return legendOrHeading.textContent.trim().slice(0, 48);
    }

    return `Form #${index + 1}`;
  }

  getFormContextLabel(formEl) {
    if (!formEl) return "Page DOM";
    return formEl.closest("block-editor") ? "Inside BlockEditor" : "Page DOM";
  }

  getFormFieldRows(formEl = this.form) {
    if (!formEl) return [];
    const candidates = Array.from(
      formEl.querySelectorAll(".form-row, tr, .form-field-block")
    );
    if (candidates.length > 0) {
      return candidates.filter((el) => !el.parentElement?.closest(".form-row, .form-field-block"));
    }
    // Fallback for generic forms without .form-row / table rows
    return Array.from(formEl.children).filter((child) => {
      if (child.tagName === "STYLE" || child.tagName === "SCRIPT") return false;
      return Boolean(
        child.matches("input, textarea, select, button, fieldset") ||
          child.querySelector("input, textarea, select, button")
      );
    });
  }

  getFieldRowSummary(row, idx) {
    const label = row.querySelector("label");
    const ctrl = row.querySelector("input, textarea, select, button");
    const labelText = label
      ? label.textContent.replace(/:$/, "").trim()
      : ctrl?.getAttribute("value") || ctrl?.textContent?.trim() || "";
    const ctrlType =
      ctrl?.nodeName === "TEXTAREA"
        ? "textarea"
        : ctrl?.nodeName === "SELECT"
          ? "select"
          : ctrl?.getAttribute("type") || ctrl?.tagName?.toLowerCase() || "row";
    const nameOrId = ctrl?.getAttribute("name") || ctrl?.getAttribute("id") || "";
    return {
      title: labelText || nameOrId || `Field #${idx + 1}`,
      meta: [ctrlType, nameOrId ? `name="${nameOrId}"` : ""].filter(Boolean).join(" · "),
    };
  }

  getFormStorageKey(formEl) {
    const forms = this.getManagedForms();
    const idx = Math.max(0, forms.indexOf(formEl));
    const identifier =
      formEl?.id ||
      formEl?.getAttribute("name") ||
      formEl?.getAttribute(FORM_ATTR)?.trim() ||
      `form-${idx}`;
    return `${window.location.pathname}::${identifier}`;
  }

  // ── Public Form & Panel API ────────────────────────────────────────────────

  /**
   * Opens the FormEditor panel at the <form-editor> tag position.
   * Priority for initial form selection:
   *   1. Explicit targetForm argument (element or selector)
   *   2. Form marked with [data-woosh-form-target]
   *   3. Default to the editable forms chooser list (activeForm = null)
   *
   * @param {HTMLFormElement|string|null} [targetForm=null]
   */
  open(targetForm = null) {
    let resolved = null;
    if (typeof targetForm === "string" && targetForm.trim()) {
      resolved = document.querySelector(targetForm) || document.getElementById(targetForm);
    } else if (targetForm instanceof HTMLFormElement) {
      resolved = targetForm;
    }

    if (!resolved) {
      resolved = document.querySelector(`form[${TARGET_ATTR}]`);
    }

    this._isOpen = true;
    this._editable = true;

    this._suppressAttrObserver = true;
    this.setAttribute("open", "");
    this.setAttribute("editable", "");
    this._suppressAttrObserver = false;

    if (this.getAttribute("data-woosh-artifact") === "true") {
      mountInTopDock(this);
      requestTopPanelOpen({
        id: "form-editor",
        onClose: (opts) => this.close({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: () => this._finalizeHide(),
      });
    }

    this.injectGlobalStyles();
    this._bindDocumentListeners();

    if (resolved) {
      this.selectForm(resolved, { scroll: false });
    } else {
      this.showFormList();
    }

    this.dispatchEvent(new CustomEvent("woosh-form-editor-open", { bubbles: true, composed: true }));
    document.dispatchEvent(new CustomEvent("woosh-form-editor-open", { detail: { editor: this } }));
  }

  _finalizeHide() {
    this._suppressAttrObserver = true;
    this.removeAttribute("open");
    this.removeAttribute("editable");
    this._suppressAttrObserver = false;
  }

  /**
   * Closes the FormEditor panel and cleans up transient selection/highlighting.
   */
  close(opts = {}) {
    const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
    if (!this._isOpen && !this.hasAttribute("open")) return;

    this.closeModal();
    this.deselectField();
    this._clearActiveFormState();

    this._isOpen = false;
    this._editable = false;

    document.querySelectorAll(`[${TARGET_ATTR}]`).forEach((el) => {
      el.removeAttribute(TARGET_ATTR);
    });

    this.removeGlobalStyles();
    this._unbindDocumentListeners();

    if (this.getAttribute("data-woosh-artifact") === "true" && !_fromDock) {
      closeTopPanel("form-editor", {
        immediate,
        restoreScroll: skipScrollRestore ? false : true,
        onFinalizeHide: () => this._finalizeHide(),
      });
    } else {
      this._finalizeHide();
    }

    this.dispatchEvent(new CustomEvent("woosh-form-editor-close", { bubbles: true, composed: true }));
    document.dispatchEvent(new CustomEvent("woosh-form-editor-close", { detail: { editor: this } }));
  }

  show() {
    this.open();
  }

  toggle(targetForm = null) {
    if (this._isOpen) {
      this.close();
    } else {
      this.open(targetForm);
    }
  }

  /**
   * Switches the panel back to the list of all editable forms on the page.
   */
  showFormList() {
    this.deselectField();
    this._clearActiveFormState();
    this._renderPanelState();
  }

  /**
   * Selects a specific <form> element for editing.
   * Ensures the form carries [data-woosh-form] so it remains managed.
   * @param {HTMLFormElement} formEl
   * @param {{ scroll?: boolean }} [opts={}]
   */
  selectForm(formEl, opts = {}) {
    if (!formEl || !(formEl instanceof HTMLFormElement) || !formEl.isConnected) {
      this.showFormList();
      return;
    }

    if (!formEl.hasAttribute(FORM_ATTR)) {
      formEl.setAttribute(FORM_ATTR, "");
      this._notifyFormMutated(formEl);
    }

    this.deselectField();
    this._clearActiveFormState();

    document.querySelectorAll(`form[${TARGET_ATTR}]`).forEach((f) => {
      if (f !== formEl) f.removeAttribute(TARGET_ATTR);
    });
    formEl.setAttribute(TARGET_ATTR, "");
    formEl.classList.add("woosh-form-active");
    formEl.addEventListener("submit", this._onFormSubmitPrevent, true);

    this._activeForm = formEl;
    this.storageKey = this.getFormStorageKey(formEl);

    this.setupRuntimeEnhancements(formEl);
    this.loadHistory();
    this._renderPanelState();

    if (opts.scroll) {
      formEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  /**
   * Serializes current active form fields into nested JSON using UI.formToJson
   */
  getData() {
    return this.form ? formToJson(this.form) : {};
  }

  /**
   * Hydrates active form fields from a record object using UI.JsonToForm
   * @param {Object} record - Data record
   * @param {string} prefix - Optional namespace prefix (e.g. 'team')
   */
  setData(record, prefix = "") {
    if (this.form) {
      JsonToForm(record, this.form, prefix);
    }
  }

  /**
   * Sets readonly state across the active form while respecting .alwaysRW elements
   * @param {boolean} readonly
   */
  setReadonly(readonly = true) {
    if (!this.form) return;
    if (readonly) {
      makeFormReadonly(this.form);
    } else {
      makeFormRW(this.form);
    }
  }

  /**
   * Returns clean HTML of the active form (or first managed form) stripped of internal editing classes
   */
  serialize(targetForm = this.form || this.getManagedForms()[0]) {
    if (!targetForm) return "";
    const clone = targetForm.cloneNode(true);
    clone.removeAttribute(TARGET_ATTR);
    clone.classList.remove("woosh-form-active", "woosh-form-managed");
    if (clone.classList.length === 0) clone.removeAttribute("class");

    clone
      .querySelectorAll(".woosh-form-field-target, .woosh-form-entered, .woosh-editing-target")
      .forEach((el) => {
        el.classList.remove("woosh-form-field-target", "woosh-form-entered", "woosh-editing-target");
        if (el.classList.length === 0) el.removeAttribute("class");
      });

    return clone.outerHTML;
  }

  // ── Lifecycle Callbacks ────────────────────────────────────────────────────

  connectedCallback() {
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this.setupEventListeners();

    document.removeEventListener("woosh:open-form-editor", this._onOpenEvent);
    document.addEventListener("woosh:open-form-editor", this._onOpenEvent);
    this._unsubCloseOverlays?.();
    this._unsubCloseOverlays = onWooshEvent("woosh:close-overlays", () => {
      if (this._isOpen) this.close();
    });

    // Initialize runtime enhancements for all marked forms on the page
    this.getManagedForms().forEach((f) => this.setupRuntimeEnhancements(f));

    if (this.hasAttribute("open") || this.hasAttribute("editable")) {
      this.open();
    }
  }

  disconnectedCallback() {
    if (this.getAttribute("data-woosh-artifact") === "true" && this._isOpen) {
      this._isOpen = false;
      closeTopPanel("form-editor", { immediate: true, restoreScroll: false });
    }
    this._themeUnsub?.();
    this._themeUnsub = null;
    document.removeEventListener("woosh:open-form-editor", this._onOpenEvent);
    this._unsubCloseOverlays?.();
    this._unsubCloseOverlays = null;
    this._unbindDocumentListeners();
    this._clearActiveFormState();
    this.removeGlobalStyles();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (this._suppressAttrObserver) return;
    if (name === "open" || name === "editable") {
      if (newVal !== null) {
        this.open();
      } else {
        this.close();
      }
    }
  }

  // ── Runtime & Listener Management ──────────────────────────────────────────

  setupRuntimeEnhancements(formEl = this.form) {
    if (!formEl) return;
    ignoreReturnKey(formEl);
    formEl.querySelectorAll("input[data-shorthand-date], input.date-input").forEach((inp) => {
      attachShorthandDateHandler(inp);
    });
  }

  _clearActiveFormState() {
    if (this._activeForm) {
      this._activeForm.removeEventListener("submit", this._onFormSubmitPrevent, true);
      this._activeForm.removeAttribute(TARGET_ATTR);
      this._activeForm.classList.remove("woosh-form-active");
      if (this._activeForm.classList.length === 0) {
        this._activeForm.removeAttribute("class");
      }
      this._activeForm = null;
    }
  }

  _bindDocumentListeners() {
    if (!this._docClickBound) {
      this._docClickBound = true;
      document.addEventListener("click", this._onDocumentClick, true);
      document.addEventListener("keydown", this._onDocumentKeydown);
      window.addEventListener("resize", this._onViewportChange);
      window.addEventListener("scroll", this._onViewportChange, true);
    }
  }

  _unbindDocumentListeners() {
    if (this._docClickBound) {
      this._docClickBound = false;
      document.removeEventListener("click", this._onDocumentClick, true);
      document.removeEventListener("keydown", this._onDocumentKeydown);
      window.removeEventListener("resize", this._onViewportChange);
      window.removeEventListener("scroll", this._onViewportChange, true);
    }
  }

  _handleDocumentClick(e) {
    if (!this._isOpen || !this._activeForm) return;

    const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    if (
      path.includes(this) ||
      path.some(
        (node) =>
          node instanceof Element &&
          (node.tagName === "WOOSH-UI" ||
            node.tagName === "FORM-EDITOR" ||
            node.id === "woosh-toolbar")
      )
    ) {
      return;
    }

    if (!this._activeForm.contains(e.target)) return;

    const row = this.findTargetRow(e.target);
    if (row) {
      e.preventDefault();
      e.stopPropagation();
      this.selectField(row);
    }
  }

  _handleDocumentKeydown(e) {
    if (!this._isOpen) return;
    if (e.key === "Escape") {
      if (this.modal?.classList.contains("open")) {
        e.preventDefault();
        e.stopPropagation();
        this.closeModal();
      } else {
        e.preventDefault();
        this.close();
      }
    }
  }

  injectGlobalStyles() {
    if (document.getElementById("woosh-form-editor-global-styles")) return;
    const style = document.createElement("style");
    style.id = "woosh-form-editor-global-styles";
    style.setAttribute("data-woosh-artifact", "true");
    style.textContent = `
      form[${FORM_ATTR}].woosh-form-active {
        outline: 2px dashed rgba(99, 102, 241, 0.55) !important;
        outline-offset: 6px !important;
        border-radius: 8px;
      }
      form[${FORM_ATTR}].woosh-form-active .form-row,
      form[${FORM_ATTR}].woosh-form-active tr,
      form[${FORM_ATTR}].woosh-form-active .form-field-block,
      form[${FORM_ATTR}].woosh-form-active > div,
      form[${FORM_ATTR}].woosh-form-active > p {
        position: relative;
        cursor: pointer;
        transition: outline 0.15s ease, background-color 0.15s ease;
      }
      form[${FORM_ATTR}].woosh-form-active .form-row:hover,
      form[${FORM_ATTR}].woosh-form-active tr:hover,
      form[${FORM_ATTR}].woosh-form-active .form-field-block:hover {
        background-color: rgba(27, 122, 67, 0.06);
        outline: 1px dashed #1b7a43;
      }
      form[${FORM_ATTR}].woosh-form-active .woosh-form-field-target {
        outline: 2px solid #1b7a43 !important;
        outline-offset: 3px !important;
        border-radius: 6px !important;
        background-color: rgba(27, 122, 67, 0.09) !important;
        box-shadow: 0 0 0 4px rgba(27, 122, 67, 0.18) !important;
      }
    `;
    document.head.appendChild(style);
  }

  removeGlobalStyles() {
    const s = document.getElementById("woosh-form-editor-global-styles");
    if (s && s.parentNode) {
      s.parentNode.removeChild(s);
    }
  }

  // ── Render Internal Shadow DOM ─────────────────────────────────────────────

  render() {
    this.shadowRoot.innerHTML = `
      <style>
        :host,
        [data-woosh-theme="light"] {
          --fe-bg-main: #f4f8f5;
          --fe-bg-alt: #ffffff;
          --fe-text-main: #23382b;
          --fe-text-alt: #3b5946;
          --fe-heading: #122218;
          --fe-border: #cde2d3;
          --fe-border-subtle: #dcebe0;
          --fe-accent: #1b7a43;
          --fe-accent-hover: #156235;
          --fe-accent-contrast: #ffffff;
          --fe-accent-soft: rgba(27, 122, 67, 0.1);
          --fe-accent-glow: rgba(27, 122, 67, 0.2);
          --fe-backdrop: rgba(11, 20, 16, 0.68);
          --fe-danger: #b91c1c;
          --fe-danger-bg: #fef2f2;
          --fe-danger-border: #fca5a5;
          --fe-font: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          color-scheme: light;
        }

        :host([data-woosh-theme="dark"]),
        [data-woosh-theme="dark"] {
          --fe-bg-main: #0b1410;
          --fe-bg-alt: #122019;
          --fe-text-main: #c8ebd0;
          --fe-text-alt: #8fb89b;
          --fe-heading: #e2f8e8;
          --fe-border: #1e3629;
          --fe-border-subtle: #1a3024;
          --fe-accent: #5fe082;
          --fe-accent-hover: #7ae898;
          --fe-accent-contrast: #0b1410;
          --fe-accent-soft: rgba(95, 224, 130, 0.14);
          --fe-accent-glow: rgba(95, 224, 130, 0.22);
          --fe-backdrop: rgba(5, 10, 8, 0.78);
          --fe-danger: #f87171;
          --fe-danger-bg: rgba(185, 28, 28, 0.16);
          --fe-danger-border: rgba(248, 113, 113, 0.45);
          color-scheme: dark;
        }

        @media (prefers-color-scheme: dark) {
          :host(:not([data-woosh-theme="light"])) {
            --fe-bg-main: #0b1410;
            --fe-bg-alt: #122019;
            --fe-text-main: #c8ebd0;
            --fe-text-alt: #8fb89b;
            --fe-heading: #e2f8e8;
            --fe-border: #1e3629;
            --fe-border-subtle: #1a3024;
            --fe-accent: #5fe082;
            --fe-accent-hover: #7ae898;
            --fe-accent-contrast: #0b1410;
            --fe-accent-soft: rgba(95, 224, 130, 0.14);
            --fe-accent-glow: rgba(95, 224, 130, 0.22);
            --fe-backdrop: rgba(5, 10, 8, 0.78);
            --fe-danger: #f87171;
            --fe-danger-bg: rgba(185, 28, 28, 0.16);
            --fe-danger-border: rgba(248, 113, 113, 0.45);
            color-scheme: dark;
          }
        }

        :host {
          all: initial;
          display: none;
          position: relative;
          font-family: var(--fe-font);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--fe-text-main);
          box-sizing: border-box;
          margin: 0.75rem 0;
          z-index: 2500;
          -webkit-font-smoothing: antialiased;
        }

        :host([open]),
        :host([editable]) {
          display: block;
        }

        :host([data-woosh-artifact="true"]) {
          position: relative;
          z-index: auto;
          width: 100%;
          max-height: none;
          margin: 0;
          padding: 14px 16px;
          background: rgba(27, 122, 67, 0.06);
        }

        :host([data-woosh-artifact="true"][data-woosh-theme="dark"]) {
          background: var(--fe-bg-main);
        }

        :host([data-woosh-artifact="true"]) .fe-panel {
          max-width: 840px;
          width: 100%;
          margin: 0 auto;
          max-height: 74vh;
          box-shadow: 0 8px 24px rgba(11, 20, 16, 0.12);
        }

        *, *::before, *::after {
          box-sizing: border-box;
        }

        .fe-panel,
        .toolbar,
        .modal-overlay {
          all: initial;
          box-sizing: border-box;
          font-family: var(--fe-font);
          font-size: 13px;
          line-height: 1.4;
          letter-spacing: normal;
          word-spacing: normal;
          text-transform: none;
          text-shadow: none;
          font-weight: 400;
          font-style: normal;
          text-align: left;
          color: var(--fe-text-main);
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

        .fe-panel {
          background: var(--fe-bg-alt);
          border: 1px solid var(--fe-border);
          border-radius: 10px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
          overflow: hidden;
          display: flex;
          flex-direction: column;
          max-height: 72vh;
        }

        .fe-header {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 0.5rem;
          padding: 0.5rem 0.75rem;
          background: var(--fe-bg-main);
          border-bottom: 1px solid var(--fe-border);
        }

        .fe-header-left {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          flex-wrap: wrap;
          min-width: 0;
        }

        .fe-title {
          font-size: 0.88rem;
          font-weight: 700;
          color: var(--fe-heading);
          margin: 0;
          white-space: nowrap;
        }

        .fe-header-controls {
          display: flex;
          align-items: center;
          gap: 0.35rem;
          flex-wrap: wrap;
        }

        select#form-selector {
          min-height: 28px;
          min-width: 170px;
          max-width: 260px;
          padding: 0.25rem 1.75rem 0.25rem 0.6rem;
          border: 1px solid var(--fe-border);
          border-radius: 6px;
          background: var(--fe-bg-alt);
          color: var(--fe-text-main);
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
        }

        .fe-body {
          padding: 0.65rem 0.75rem;
          overflow-y: auto;
          overscroll-behavior: contain;
          display: flex;
          flex-direction: column;
          gap: 0.6rem;
        }

        .fe-action-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 0.4rem;
          padding-bottom: 0.5rem;
          border-bottom: 1px solid var(--fe-border-subtle);
        }

        .fe-action-group {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 0.35rem;
        }

        .fe-section-label {
          font-size: 0.74rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--fe-text-alt);
        }

        .fe-list {
          display: flex;
          flex-direction: column;
          border: 1px solid var(--fe-border-subtle);
          border-radius: 7px;
          overflow: hidden;
          background: var(--fe-bg-main);
        }

        .fe-list-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.55rem;
          padding: 0.4rem 0.65rem;
          min-height: 34px;
          background: var(--fe-bg-alt);
          border-bottom: 1px solid var(--fe-border-subtle);
          transition: background-color 0.15s ease;
        }

        .fe-list-row:last-child {
          border-bottom: none;
        }

        .fe-list-row:hover {
          background: var(--fe-accent-soft);
        }

        .fe-list-row.selected {
          background: var(--fe-accent-soft);
          box-shadow: inset 3px 0 0 var(--fe-accent);
        }

        .fe-row-info {
          display: flex;
          flex-direction: column;
          gap: 0.1rem;
          min-width: 0;
          flex: 1;
        }

        .fe-row-title {
          font-size: 0.82rem;
          font-weight: 700;
          color: var(--fe-heading);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .fe-row-meta {
          font-size: 0.72rem;
          color: var(--fe-text-alt);
          font-variant-numeric: tabular-nums;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .fe-empty {
          padding: 0.9rem;
          border: 1px dashed var(--fe-border);
          border-radius: 7px;
          background: var(--fe-bg-main);
          color: var(--fe-text-alt);
          font-size: 0.8rem;
          line-height: 1.45;
        }

        .fe-empty code {
          background: var(--fe-bg-alt);
          border: 1px solid var(--fe-border-subtle);
          padding: 0.1rem 0.3rem;
          border-radius: 4px;
          color: var(--fe-text-main);
        }

        button {
          margin: 0;
          min-height: 26px;
          padding: 0.2rem 0.55rem;
          border: 1px solid var(--fe-border);
          background: var(--fe-bg-alt);
          border-radius: 6px;
          cursor: pointer;
          font-size: 0.78rem;
          line-height: 1.2;
          font-weight: 600;
          color: var(--fe-text-main);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.3rem;
          white-space: nowrap;
          transition: all 0.15s ease;
        }

        button:hover {
          background: var(--fe-bg-main);
          border-color: var(--fe-accent);
          color: var(--fe-accent);
        }

        button:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }

        button.btn-primary {
          background: var(--fe-accent);
          color: var(--fe-accent-contrast);
          border-color: var(--fe-accent);
        }

        button.btn-primary:hover {
          background: var(--fe-accent-hover);
          border-color: var(--fe-accent-hover);
          color: var(--fe-accent-contrast);
        }

        button.btn-danger {
          color: var(--fe-danger);
          border-color: var(--fe-danger-border);
        }

        button.btn-danger:hover {
          background: var(--fe-danger-bg);
          border-color: var(--fe-danger);
          color: var(--fe-danger);
        }

        button.btn-icon {
          min-width: 26px;
          min-height: 26px;
          padding: 0.2rem 0.45rem;
        }

        /* Floating Field Toolbar (viewport-positioned above/below selected field anywhere on page) */
        .toolbar {
          position: fixed;
          z-index: 9500;
          display: none;
          background: var(--fe-bg-alt);
          border: 1px solid var(--fe-border);
          border-radius: 8px;
          padding: 0.28rem 0.45rem;
          box-shadow: 0 12px 28px rgba(0, 0, 0, 0.18);
          color: var(--fe-text-main);
          gap: 0.35rem;
          align-items: center;
          flex-wrap: wrap;
          max-width: calc(100vw - 16px);
          animation: popIn 0.15s ease-out;
        }

        @keyframes popIn {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: translateY(0); }
        }

        .toolbar-group {
          display: flex;
          gap: 0.25rem;
          align-items: center;
          border-right: 1px solid var(--fe-border-subtle);
          padding-right: 0.35rem;
        }
        .toolbar-group:last-child {
          border-right: none;
          padding-right: 0;
        }

        .toolbar button {
          min-height: 24px;
          padding: 0.18rem 0.5rem;
          font-size: 0.76rem;
        }

        /* Inline Field Attributes Drawer */
        .modal-overlay {
          display: none;
          border-bottom: 1px solid var(--fe-border);
          background: var(--fe-bg-main);
          padding: 0.75rem;
          max-height: 52vh;
          overflow-y: auto;
          overscroll-behavior: contain;
        }
        .modal-overlay.open {
          display: block;
        }
        .modal-overlay[hidden] {
          display: none !important;
        }

        .modal-card {
          background: var(--fe-bg-alt);
          border: 1px solid var(--fe-border);
          padding: 0.85rem 1rem;
          border-radius: 8px;
          width: 100%;
          box-shadow: 0 4px 12px rgba(11, 20, 16, 0.08);
          color: var(--fe-text-main);
        }

        .modal-card h3 {
          margin-top: 0;
          margin-bottom: 0.75rem;
          font-size: 1rem;
          font-weight: 700;
          color: var(--fe-heading);
          border-bottom: 1px solid var(--fe-border-subtle);
          padding-bottom: 0.4rem;
        }

        .field-group {
          margin-bottom: 0.6rem;
        }
        .field-group label {
          display: block;
          font-size: 0.78rem;
          font-weight: 600;
          margin-bottom: 0.22rem;
          color: var(--fe-text-alt);
        }
        .field-group input[type="text"],
        .field-group input[type="number"],
        .field-group select,
        .field-group textarea {
          width: 100%;
          padding: 0.35rem 0.55rem;
          border: 1px solid var(--fe-border);
          border-radius: 6px;
          font-size: 0.82rem;
          background: var(--fe-bg-main);
          color: var(--fe-text-main);
        }
        .field-group-checkbox {
          display: flex;
          align-items: center;
          gap: 0.45rem;
        }
        .field-group-checkbox label {
          margin-bottom: 0;
        }

        .validation-details {
          margin-top: 0.65rem;
          margin-bottom: 0.55rem;
          border: 1px solid var(--fe-border);
          border-radius: 7px;
          background: var(--fe-bg-main);
          overflow: hidden;
        }
        .validation-details summary {
          padding: 0.42rem 0.65rem;
          font-size: 0.78rem;
          font-weight: 600;
          color: var(--fe-text-main);
          cursor: pointer;
          user-select: none;
          outline: none;
        }
        .validation-details[open] summary {
          border-bottom: 1px solid var(--fe-border);
        }
        .validation-body {
          padding: 0.55rem;
        }
        .validation-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 0.5rem;
        }
        .field-hint {
          font-size: 0.7rem;
          color: var(--fe-text-alt);
          margin-top: 0.2rem;
          line-height: 1.3;
        }

        .modal-actions {
          display: flex;
          justify-content: flex-end;
          gap: 0.5rem;
          margin-top: 0.85rem;
          border-top: 1px solid var(--fe-border-subtle);
          padding-top: 0.65rem;
        }
      </style>

      <!-- Anchored FormEditor Panel -->
      <section class="fe-panel" aria-label="Form Editor">
        <header class="fe-header">
          <div class="fe-header-left">
            <h3 class="fe-title">Form Editor</h3>
            <select id="form-selector" aria-label="Select form to edit"></select>
          </div>
          <div class="fe-header-controls">
            <button type="button" id="btn-all-forms" title="View all editable forms">All Forms</button>
            <button type="button" id="btn-refresh-forms" title="Rescan page forms">Refresh</button>
            <button type="button" id="btn-close-panel" class="btn-icon" title="Close Form Editor" aria-label="Close Form Editor">✕</button>
          </div>
        </header>

        <!-- Inline Field Attributes Drawer -->
        <div class="modal-overlay" id="attr-modal" hidden>
          <div class="modal-card">
            <h3 id="modal-title">Configure Form Field</h3>
            <div id="modal-body">
              <div class="field-group">
                <label for="edit-field-label">Label Text:</label>
                <input type="text" id="edit-field-label">
              </div>
              <div class="field-group">
                <label for="edit-field-name">Field Name (e.g. team[nome]):</label>
                <input type="text" id="edit-field-name">
              </div>
              <div class="field-group">
                <label for="edit-field-id">Field ID:</label>
                <input type="text" id="edit-field-id">
              </div>
              <div class="field-group">
                <label for="edit-field-type">Field Type:</label>
                <select id="edit-field-type">
                  <option value="text">Text Input</option>
                  <option value="number">Number Input</option>
                  <option value="email">Email Input</option>
                  <option value="tel">Telephone Input</option>
                  <option value="url">URL Input</option>
                  <option value="password">Password Input</option>
                  <option value="textarea">Multiline Textarea</option>
                  <option value="select">Dropdown Select</option>
                  <option value="checkbox">Checkbox</option>
                  <option value="date">Shorthand Date (dd/mm/yy)</option>
                  <option value="submit">Submit Button</option>
                  <option value="button">Action / Delete Button</option>
                </select>
              </div>
              <div class="field-group" id="options-group" style="display: none;">
                <label for="edit-field-options">Select Options (one per line, format: value|Label):</label>
                <textarea id="edit-field-options" rows="4" placeholder="val1|First Option&#10;val2|Second Option"></textarea>
              </div>
              <div class="field-group">
                <label for="edit-field-placeholder">Placeholder:</label>
                <input type="text" id="edit-field-placeholder">
              </div>
              <div class="field-group field-group-checkbox">
                <input type="checkbox" id="edit-field-required">
                <label for="edit-field-required">Required Field</label>
              </div>
              <div class="field-group field-group-checkbox">
                <input type="checkbox" id="edit-field-alwaysrw">
                <label for="edit-field-alwaysrw">Always Writable (.alwaysRW - remains interactive in readonly mode)</label>
              </div>

              <details class="validation-details" id="edit-validation-details">
                <summary>HTML5 Validation (Pattern, Min/Max, Lengths)</summary>
                <div class="validation-body">
                  <div class="field-group">
                    <label for="edit-field-pattern">Pattern (RegEx):</label>
                    <input type="text" id="edit-field-pattern" placeholder="e.g. [A-Za-z0-9_-]{3,20}">
                    <div class="field-hint">Native pattern regex syntax. Input manually.</div>
                  </div>
                  <div class="field-group">
                    <label for="edit-field-title">Validation Title / Error Hint:</label>
                    <input type="text" id="edit-field-title" placeholder="e.g. 3-20 letters, digits or dashes">
                    <div class="field-hint">Tooltip/message presented to user when input does not match pattern.</div>
                  </div>
                  <div class="validation-grid">
                    <div class="field-group">
                      <label for="edit-field-minlength">Min Length:</label>
                      <input type="number" id="edit-field-minlength" placeholder="e.g. 3" min="0">
                    </div>
                    <div class="field-group">
                      <label for="edit-field-maxlength">Max Length:</label>
                      <input type="number" id="edit-field-maxlength" placeholder="e.g. 50" min="0">
                    </div>
                  </div>
                  <div class="validation-grid">
                    <div class="field-group">
                      <label for="edit-field-min">Min Value:</label>
                      <input type="text" id="edit-field-min" placeholder="e.g. 0 or 2025-01-01">
                    </div>
                    <div class="field-group">
                      <label for="edit-field-max">Max Value:</label>
                      <input type="text" id="edit-field-max" placeholder="e.g. 100 or 2026-12-31">
                    </div>
                  </div>
                  <div class="field-group">
                    <label for="edit-field-step">Step:</label>
                    <input type="text" id="edit-field-step" placeholder="e.g. 1, 0.01, or any">
                  </div>
                </div>
              </details>
            </div>
            <div class="modal-actions">
              <button type="button" id="modal-cancel">Cancel</button>
              <button type="button" id="modal-save" class="btn-primary">Apply Changes</button>
            </div>
          </div>
        </div>

        <div class="fe-body" id="fe-body"></div>
      </section>

      <!-- Floating Field Toolbar -->
      <div class="toolbar" id="form-toolbar">
        <div class="toolbar-group">
          <button type="button" id="btn-add-menu">+ Add</button>
          <button type="button" id="btn-edit-attr">Edit</button>
        </div>
        <div class="toolbar-group">
          <button type="button" id="btn-move-up" title="Move Field Up">↑</button>
          <button type="button" id="btn-move-down" title="Move Field Down">↓</button>
        </div>
        <div class="toolbar-group">
          <button type="button" id="btn-duplicate" title="Duplicate Field">Duplicate</button>
          <button type="button" id="btn-delete" class="btn-danger" title="Delete Field">Delete</button>
        </div>
        <div class="toolbar-group">
          <button type="button" id="btn-undo" title="Undo">↺</button>
          <button type="button" id="btn-redo" title="Redo">↻</button>
        </div>
      </div>
    `;

    this.formSelector = this.shadowRoot.getElementById("form-selector");
    this.btnAllForms = this.shadowRoot.getElementById("btn-all-forms");
    this.btnRefreshForms = this.shadowRoot.getElementById("btn-refresh-forms");
    this.btnClosePanel = this.shadowRoot.getElementById("btn-close-panel");
    this.panelBody = this.shadowRoot.getElementById("fe-body");

    this.toolbar = this.shadowRoot.getElementById("form-toolbar");
    this.modal = this.shadowRoot.getElementById("attr-modal");

    this.inpLabel = this.shadowRoot.getElementById("edit-field-label");
    this.inpName = this.shadowRoot.getElementById("edit-field-name");
    this.inpId = this.shadowRoot.getElementById("edit-field-id");
    this.inpType = this.shadowRoot.getElementById("edit-field-type");
    this.inpOptions = this.shadowRoot.getElementById("edit-field-options");
    this.optionsGroup = this.shadowRoot.getElementById("options-group");
    this.inpPlaceholder = this.shadowRoot.getElementById("edit-field-placeholder");
    this.chkRequired = this.shadowRoot.getElementById("edit-field-required");
    this.chkAlwaysRW = this.shadowRoot.getElementById("edit-field-alwaysrw");

    this.detailsValidation = this.shadowRoot.getElementById("edit-validation-details");
    this.inpPattern = this.shadowRoot.getElementById("edit-field-pattern");
    this.inpTitle = this.shadowRoot.getElementById("edit-field-title");
    this.inpMinLength = this.shadowRoot.getElementById("edit-field-minlength");
    this.inpMaxLength = this.shadowRoot.getElementById("edit-field-maxlength");
    this.inpMin = this.shadowRoot.getElementById("edit-field-min");
    this.inpMax = this.shadowRoot.getElementById("edit-field-max");
    this.inpStep = this.shadowRoot.getElementById("edit-field-step");
  }

  _renderFormSelectorDropdown(managedForms) {
    if (!this.formSelector) return;
    this.formSelector.innerHTML = "";

    const placeholderOpt = document.createElement("option");
    placeholderOpt.value = "";
    placeholderOpt.textContent =
      managedForms.length > 0
        ? `— Choose form (${managedForms.length}) —`
        : "No marked forms";
    placeholderOpt.selected = !this._activeForm;
    this.formSelector.appendChild(placeholderOpt);

    managedForms.forEach((f, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      const rows = this.getFormFieldRows(f);
      opt.textContent = `${this.getFormLabel(f, idx)} (${rows.length})`;
      if (this._activeForm === f) {
        opt.selected = true;
      }
      this.formSelector.appendChild(opt);
    });
  }

  _renderPanelState() {
    const managedForms = this.getManagedForms();
    this._renderFormSelectorDropdown(managedForms);

    if (this.btnAllForms) {
      this.btnAllForms.disabled = !this._activeForm;
    }

    if (!this.panelBody) return;
    this.panelBody.innerHTML = "";

    // ── View 1: Editable Forms List (default when no form is selected) ──
    if (!this._activeForm || !this._activeForm.isConnected) {
      this._activeForm = null;

      const label = document.createElement("div");
      label.className = "fe-section-label";
      label.textContent = `Editable Forms on Page (${managedForms.length})`;
      this.panelBody.appendChild(label);

      if (managedForms.length === 0) {
        const empty = document.createElement("div");
        empty.className = "fe-empty";
        empty.innerHTML = `No forms marked with <code>${FORM_ATTR}</code> were found on this page. Add <code>${FORM_ATTR}</code> to any <code>&lt;form&gt;</code> element, or enable an existing form below.`;
        this.panelBody.appendChild(empty);

        const unmarked = this.getUnmarkedForms();
        if (unmarked.length > 0) {
          const unmarkedLabel = document.createElement("div");
          unmarkedLabel.className = "fe-section-label";
          unmarkedLabel.textContent = `Unmarked <form> Elements (${unmarked.length})`;
          this.panelBody.appendChild(unmarkedLabel);

          const unmarkedList = document.createElement("div");
          unmarkedList.className = "fe-list";
          unmarked.forEach((f, idx) => {
            const row = document.createElement("div");
            row.className = "fe-list-row";
            const info = document.createElement("div");
            info.className = "fe-row-info";
            const title = document.createElement("div");
            title.className = "fe-row-title";
            title.textContent = this.getFormLabel(f, idx);
            const meta = document.createElement("div");
            meta.className = "fe-row-meta";
            meta.textContent = `${this.getFormContextLabel(f)} · ${this.getFormFieldRows(f).length} fields`;
            info.append(title, meta);

            const enableBtn = document.createElement("button");
            enableBtn.type = "button";
            enableBtn.className = "btn-primary";
            enableBtn.textContent = "Manage Form";
            enableBtn.addEventListener("click", () => {
              this.selectForm(f, { scroll: true });
            });

            row.append(info, enableBtn);
            unmarkedList.appendChild(row);
          });
          this.panelBody.appendChild(unmarkedList);
        }
        return;
      }

      const list = document.createElement("div");
      list.className = "fe-list";
      managedForms.forEach((f, idx) => {
        const row = document.createElement("div");
        row.className = "fe-list-row";

        const info = document.createElement("div");
        info.className = "fe-row-info";
        const title = document.createElement("div");
        title.className = "fe-row-title";
        title.textContent = this.getFormLabel(f, idx);

        const meta = document.createElement("div");
        meta.className = "fe-row-meta";
        const fieldCount = this.getFormFieldRows(f).length;
        const idTag = f.id ? `#${f.id} · ` : "";
        meta.textContent = `${idTag}${this.getFormContextLabel(f)} · ${fieldCount} field${fieldCount === 1 ? "" : "s"}`;
        info.append(title, meta);

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn-primary";
        editBtn.textContent = "Edit Form";
        editBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.selectForm(f, { scroll: true });
        });

        row.addEventListener("click", () => this.selectForm(f, { scroll: true }));
        row.append(info, editBtn);
        list.appendChild(row);
      });
      this.panelBody.appendChild(list);
      return;
    }

    // ── View 2: Active Form Workspace ─────────────────────────────────────
    const activeForm = this._activeForm;
    const forms = managedForms;
    const formIdx = Math.max(0, forms.indexOf(activeForm));
    const rows = this.getFormFieldRows(activeForm);

    const actionBar = document.createElement("div");
    actionBar.className = "fe-action-bar";

    const leftMeta = document.createElement("div");
    leftMeta.className = "fe-row-info";
    const activeTitle = document.createElement("div");
    activeTitle.className = "fe-row-title";
    activeTitle.textContent = this.getFormLabel(activeForm, formIdx);
    const activeMeta = document.createElement("div");
    activeMeta.className = "fe-row-meta";
    activeMeta.textContent = `${this.getFormContextLabel(activeForm)} · ${rows.length} field${rows.length === 1 ? "" : "s"} · Click any field on page or below`;
    leftMeta.append(activeTitle, activeMeta);

    const actions = document.createElement("div");
    actions.className = "fe-action-group";

    const addFieldBtn = document.createElement("button");
    addFieldBtn.type = "button";
    addFieldBtn.className = "btn-primary";
    addFieldBtn.textContent = "+ Add Field";
    addFieldBtn.addEventListener("click", () => this.openAddFieldModal());

    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.textContent = "↺ Undo";
    undoBtn.disabled = this.undoStack.length <= 1;
    undoBtn.addEventListener("click", () => this.undo());

    const redoBtn = document.createElement("button");
    redoBtn.type = "button";
    redoBtn.textContent = "↻ Redo";
    redoBtn.disabled = this.redoStack.length === 0;
    redoBtn.addEventListener("click", () => this.redo());

    const locateBtn = document.createElement("button");
    locateBtn.type = "button";
    locateBtn.textContent = "Locate";
    locateBtn.title = "Scroll to form on page";
    locateBtn.addEventListener("click", () => {
      activeForm.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    actions.append(addFieldBtn, undoBtn, redoBtn, locateBtn);
    actionBar.append(leftMeta, actions);
    this.panelBody.appendChild(actionBar);

    if (rows.length === 0) {
      const emptyFields = document.createElement("div");
      emptyFields.className = "fe-empty";
      emptyFields.textContent = "This form has no field rows yet. Click '+ Add Field' to insert your first control.";
      this.panelBody.appendChild(emptyFields);
      return;
    }

    const fieldsList = document.createElement("div");
    fieldsList.className = "fe-list";

    rows.forEach((fieldRow, idx) => {
      const item = document.createElement("div");
      item.className = "fe-list-row" + (this.activeField === fieldRow ? " selected" : "");

      const summary = this.getFieldRowSummary(fieldRow, idx);
      const info = document.createElement("div");
      info.className = "fe-row-info";
      const title = document.createElement("div");
      title.className = "fe-row-title";
      title.textContent = summary.title;
      const meta = document.createElement("div");
      meta.className = "fe-row-meta";
      meta.textContent = summary.meta;
      info.append(title, meta);

      const rowBtns = document.createElement("div");
      rowBtns.className = "fe-action-group";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectField(fieldRow, { scroll: true });
        this.openEditModal(fieldRow);
      });

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.textContent = "Select";
      selectBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectField(fieldRow, { scroll: true });
      });

      rowBtns.append(selectBtn, editBtn);
      item.addEventListener("click", () => this.selectField(fieldRow, { scroll: true }));
      item.append(info, rowBtns);
      fieldsList.appendChild(item);
    });

    this.panelBody.appendChild(fieldsList);
  }

  // ── Event Handlers & Builder Actions ───────────────────────────────────────

  setupEventListeners() {
    this.formSelector.addEventListener("change", (e) => {
      const val = e.target.value;
      if (val === "") {
        this.showFormList();
        return;
      }
      const idx = parseInt(val, 10);
      const forms = this.getManagedForms();
      if (!isNaN(idx) && forms[idx]) {
        this.selectForm(forms[idx], { scroll: true });
      }
    });

    this.btnAllForms.addEventListener("click", () => this.showFormList());
    this.btnRefreshForms.addEventListener("click", () => this._renderPanelState());
    this.btnClosePanel.addEventListener("click", () => this.close());

    // Floating toolbar buttons
    this.shadowRoot.getElementById("btn-add-menu").addEventListener("click", () => {
      this.openAddFieldModal();
    });

    this.shadowRoot.getElementById("btn-edit-attr").addEventListener("click", () => {
      if (this.activeField) this.openEditModal(this.activeField);
    });

    this.shadowRoot.getElementById("btn-move-up").addEventListener("click", () => {
      this.moveFieldUp();
    });

    this.shadowRoot.getElementById("btn-move-down").addEventListener("click", () => {
      this.moveFieldDown();
    });

    this.shadowRoot.getElementById("btn-duplicate").addEventListener("click", () => {
      this.duplicateField();
    });

    this.shadowRoot.getElementById("btn-delete").addEventListener("click", () => {
      this.deleteField();
    });

    this.shadowRoot.getElementById("btn-undo").addEventListener("click", () => {
      this.undo();
    });

    this.shadowRoot.getElementById("btn-redo").addEventListener("click", () => {
      this.redo();
    });

    // Modal type change toggles options textarea & validation section
    this.inpType.addEventListener("change", () => {
      this.optionsGroup.style.display = this.inpType.value === "select" ? "block" : "none";
      const isAction = this.inpType.value === "submit" || this.inpType.value === "button";
      this.detailsValidation.style.display = isAction ? "none" : "block";
    });

    // Modal actions
    this.shadowRoot.getElementById("modal-cancel").addEventListener("click", () => {
      this.closeModal();
    });

    this.shadowRoot.getElementById("modal-save").addEventListener("click", () => {
      this.commitModalChanges();
    });
  }

  findTargetRow(target) {
    const form = this.form;
    if (!target || !form || !form.contains(target) || target === form) return null;
    let curr = target;
    while (curr && curr !== form && curr !== document.body) {
      if (
        curr.nodeName === "TR" ||
        curr.classList.contains("form-row") ||
        curr.classList.contains("form-field-block")
      ) {
        return curr;
      }
      if (
        curr.parentElement === form &&
        curr.matches("div, p, fieldset") &&
        curr.querySelector("input, textarea, select, button")
      ) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return null;
  }

  selectField(row, opts = {}) {
    this.deselectField();
    if (!row || !row.isConnected) return;
    this.activeField = row;
    row.classList.add("woosh-form-field-target");
    if (opts.scroll) {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    this.positionToolbar(row);
    this._renderPanelState();
  }

  deselectField() {
    if (this.activeField) {
      this.activeField.classList.remove("woosh-form-field-target");
      if (this.activeField.classList.length === 0) {
        this.activeField.removeAttribute("class");
      }
      this.activeField = null;
    }
    if (this.toolbar) {
      this.toolbar.style.display = "none";
    }
  }

  positionToolbar(targetEl) {
    if (!targetEl || !this.toolbar || !this._isOpen) return;
    const rect = targetEl.getBoundingClientRect();

    this.toolbar.style.display = "flex";
    const tbWidth = this.toolbar.offsetWidth || 380;
    const tbHeight = this.toolbar.offsetHeight || 44;

    const topAbove = rect.top - tbHeight - 8;
    const topBelow = rect.bottom + 8;
    let top = topAbove >= 8 ? topAbove : topBelow;
    top = Math.max(8, Math.min(window.innerHeight - tbHeight - 8, top));

    let left = Math.max(8, rect.left);
    left = Math.min(left, Math.max(8, window.innerWidth - tbWidth - 8));

    this.toolbar.style.top = `${Math.round(top)}px`;
    this.toolbar.style.left = `${Math.round(left)}px`;
  }

  // ── Field CRUD Operations ──────────────────────────────────────────────────

  moveFieldUp() {
    if (!this.activeField || !this.form) return;
    const prev = this.activeField.previousElementSibling;
    if (prev) {
      this.pushSnapshot();
      prev.parentNode.insertBefore(this.activeField, prev);
      this.positionToolbar(this.activeField);
      this._notifyFormMutated(this.form);
      this._renderPanelState();
    }
  }

  moveFieldDown() {
    if (!this.activeField || !this.form) return;
    const next = this.activeField.nextElementSibling;
    if (next) {
      this.pushSnapshot();
      next.parentNode.insertBefore(this.activeField, next.nextElementSibling);
      this.positionToolbar(this.activeField);
      this._notifyFormMutated(this.form);
      this._renderPanelState();
    }
  }

  duplicateField() {
    if (!this.activeField || !this.form) return;
    this.pushSnapshot();
    const clone = this.activeField.cloneNode(true);
    clone.classList.remove("woosh-form-field-target");
    if (clone.classList.length === 0) clone.removeAttribute("class");

    const input = clone.querySelector("input, textarea, select");
    const label = clone.querySelector("label");
    if (input) {
      if (input.id) {
        input.id = `${input.id}_copy`;
        if (label) label.setAttribute("for", input.id);
      }
      if (input.name) input.name = `${input.name}_copy`;
    }

    this.activeField.parentNode.insertBefore(clone, this.activeField.nextElementSibling);
    this._notifyFormMutated(this.form);
    this.selectField(clone);
  }

  deleteField() {
    if (!this.activeField || !this.form) return;
    const form = this.form;
    this.pushSnapshot();
    this.activeField.remove();
    this.deselectField();
    this._notifyFormMutated(form);
    this._renderPanelState();
  }

  openAddFieldModal() {
    if (!this.form) return;
    this._modalMode = "add";
    this.shadowRoot.getElementById("modal-title").textContent = "Add Form Field";

    this.inpLabel.value = "New Field";
    this.inpName.value = "field_name";
    this.inpId.value = "field_name";
    this.inpType.value = "text";
    this.optionsGroup.style.display = "none";
    this.inpOptions.value = "val1|Option 1\nval2|Option 2";
    this.inpPlaceholder.value = "";
    this.chkRequired.checked = false;
    this.chkAlwaysRW.checked = false;

    this.inpPattern.value = "";
    this.inpTitle.value = "";
    this.inpMinLength.value = "";
    this.inpMaxLength.value = "";
    this.inpMin.value = "";
    this.inpMax.value = "";
    this.inpStep.value = "";
    this.detailsValidation.open = false;
    this.detailsValidation.style.display = "block";

    if (this.modal) {
      this.modal.removeAttribute("hidden");
      this.modal.classList.add("open");
      this.modal.scrollTop = 0;
    }
  }

  openEditModal(row) {
    if (!this.form || !row) return;
    this._modalMode = "edit";
    this.shadowRoot.getElementById("modal-title").textContent = "Edit Form Field";

    const label = row.querySelector("label");
    const input = row.querySelector("input, textarea, select, button");

    this.inpLabel.value = label
      ? label.textContent.replace(/:$/, "").trim()
      : input?.getAttribute("value") || input?.textContent?.trim() || "";
    this.inpName.value = input ? input.getAttribute("name") || "" : "";
    this.inpId.value = input ? input.getAttribute("id") || "" : "";

    if (input) {
      if (input.nodeName === "TEXTAREA") {
        this.inpType.value = "textarea";
      } else if (input.nodeName === "SELECT") {
        this.inpType.value = "select";
        const opts = Array.from(input.options).map((o) => `${o.value}|${o.textContent}`);
        this.inpOptions.value = opts.join("\n");
      } else if (input.hasAttribute("data-shorthand-date") || input.classList.contains("date-input")) {
        this.inpType.value = "date";
      } else if (input.type === "submit") {
        this.inpType.value = "submit";
      } else if (input.type === "button" || input.classList.contains("action")) {
        this.inpType.value = "button";
      } else if (input.type === "checkbox") {
        this.inpType.value = "checkbox";
      } else {
        const detectedType = input.getAttribute("type") || input.type || "text";
        const validTypes = ["text", "number", "email", "tel", "url", "password"];
        this.inpType.value = validTypes.includes(detectedType) ? detectedType : "text";
      }

      this.inpPlaceholder.value = input.getAttribute("placeholder") || "";
      this.chkRequired.checked = input.hasAttribute("required");
      this.chkAlwaysRW.checked = input.classList.contains("alwaysRW");

      const pat = input.getAttribute("pattern") || "";
      const tit = input.getAttribute("title") || "";
      const minVal = input.getAttribute("min") || "";
      const maxVal = input.getAttribute("max") || "";
      const stepVal = input.getAttribute("step") || "";
      const minLen = input.getAttribute("minlength") || "";
      const maxLen = input.getAttribute("maxlength") || "";

      this.inpPattern.value = pat;
      this.inpTitle.value = tit;
      this.inpMinLength.value = minLen;
      this.inpMaxLength.value = maxLen;
      this.inpMin.value = minVal;
      this.inpMax.value = maxVal;
      this.inpStep.value = stepVal;

      this.detailsValidation.open = Boolean(pat || tit || minVal || maxVal || stepVal || minLen || maxLen);
    } else {
      this.inpPattern.value = "";
      this.inpTitle.value = "";
      this.inpMinLength.value = "";
      this.inpMaxLength.value = "";
      this.inpMin.value = "";
      this.inpMax.value = "";
      this.inpStep.value = "";
      this.detailsValidation.open = false;
    }

    const isAction = this.inpType.value === "submit" || this.inpType.value === "button";
    this.detailsValidation.style.display = isAction ? "none" : "block";
    this.optionsGroup.style.display = this.inpType.value === "select" ? "block" : "none";
    if (this.modal) {
      this.modal.removeAttribute("hidden");
      this.modal.classList.add("open");
      this.modal.scrollTop = 0;
    }
  }

  closeModal() {
    if (this.modal) {
      this.modal.classList.remove("open");
      this.modal.setAttribute("hidden", "");
    }
  }

  commitModalChanges() {
    const targetForm = this.form;
    if (!targetForm) return;
    this.pushSnapshot();

    const labelText = this.inpLabel.value.trim();
    const nameVal = this.inpName.value.trim();
    const idVal = this.inpId.value.trim() || nameVal;
    const typeVal = this.inpType.value;
    const placeholder = this.inpPlaceholder.value.trim();
    const isRequired = this.chkRequired.checked;
    const isAlwaysRW = this.chkAlwaysRW.checked;

    const patternVal = this.inpPattern.value.trim();
    const titleVal = this.inpTitle.value.trim();
    const minVal = this.inpMin.value.trim();
    const maxVal = this.inpMax.value.trim();
    const stepVal = this.inpStep.value.trim();
    const minLenVal = this.inpMinLength.value.trim();
    const maxLenVal = this.inpMaxLength.value.trim();

    let inputValidationAttrs = "";
    if (patternVal) inputValidationAttrs += ` pattern="${escapeHtml(patternVal)}"`;
    if (titleVal) inputValidationAttrs += ` title="${escapeHtml(titleVal)}"`;
    if (minVal) inputValidationAttrs += ` min="${escapeHtml(minVal)}"`;
    if (maxVal) inputValidationAttrs += ` max="${escapeHtml(maxVal)}"`;
    if (stepVal) inputValidationAttrs += ` step="${escapeHtml(stepVal)}"`;
    if (minLenVal) inputValidationAttrs += ` minlength="${escapeHtml(minLenVal)}"`;
    if (maxLenVal) inputValidationAttrs += ` maxlength="${escapeHtml(maxLenVal)}"`;

    let textareaValidationAttrs = "";
    if (titleVal) textareaValidationAttrs += ` title="${escapeHtml(titleVal)}"`;
    if (minLenVal) textareaValidationAttrs += ` minlength="${escapeHtml(minLenVal)}"`;
    if (maxLenVal) textareaValidationAttrs += ` maxlength="${escapeHtml(maxLenVal)}"`;

    const titleAttr = titleVal ? ` title="${escapeHtml(titleVal)}"` : "";
    const safeId = escapeHtml(idVal);
    const safeName = escapeHtml(nameVal);
    const safeLabel = escapeHtml(labelText);
    const safeType = escapeHtml(typeVal);

    let controlHtml = "";
    if (typeVal === "textarea") {
      controlHtml = `<textarea id="${safeId}" name="${safeName}" rows="3" ${isRequired ? "required" : ""} ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ""}${textareaValidationAttrs} class="${isAlwaysRW ? "alwaysRW" : ""}"></textarea>`;
    } else if (typeVal === "select") {
      const opts = this.inpOptions.value.split("\n").filter((l) => l.trim().length > 0);
      const optHtml = opts
        .map((optLine) => {
          const parts = optLine.split("|");
          const val = parts[0] ? parts[0].trim() : "";
          const txt = parts[1] ? parts[1].trim() : val;
          return `<option value="${escapeHtml(val)}">${escapeHtml(txt)}</option>`;
        })
        .join("\n");
      controlHtml = `<select id="${safeId}" name="${safeName}" ${isRequired ? "required" : ""}${titleAttr} class="${isAlwaysRW ? "alwaysRW" : ""}">${optHtml}</select>`;
    } else if (typeVal === "checkbox") {
      controlHtml = `<input type="checkbox" id="${safeId}" name="${safeName}" value="1" ${isRequired ? "required" : ""}${titleAttr} class="${isAlwaysRW ? "alwaysRW" : ""}">`;
    } else if (typeVal === "date") {
      controlHtml = `<input type="text" id="${safeId}" name="${safeName}" data-shorthand-date="true" class="date-input ${isAlwaysRW ? "alwaysRW" : ""}" placeholder="${escapeHtml(placeholder || "dd/mm/yy")}" ${isRequired ? "required" : ""}${inputValidationAttrs}>`;
    } else if (typeVal === "submit") {
      controlHtml = `<input type="submit" class="action ${isAlwaysRW ? "alwaysRW" : ""}" value="${escapeHtml(labelText || "Submit")}"${titleAttr}>`;
    } else if (typeVal === "button") {
      controlHtml = `<button type="button" id="${safeId}" class="action ${isAlwaysRW ? "alwaysRW" : ""}"${titleAttr}>${escapeHtml(labelText || "Action")}</button>`;
    } else {
      controlHtml = `<input type="${safeType}" id="${safeId}" name="${safeName}" ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ""} ${isRequired ? "required" : ""}${inputValidationAttrs} class="${isAlwaysRW ? "alwaysRW" : ""}">`;
    }

    if (this._modalMode === "add") {
      if (this.activeField && this.activeField.nodeName === "TR") {
        const newTr = document.createElement("tr");
        if (typeVal === "submit" || typeVal === "button") {
          newTr.innerHTML = `<td></td><td>${controlHtml}</td>`;
        } else {
          newTr.innerHTML = `<td align="right"><label for="${safeId}">${safeLabel}:</label></td><td>${controlHtml}</td>`;
        }
        this.activeField.parentNode.insertBefore(newTr, this.activeField.nextElementSibling);
        this.selectField(newTr);
      } else {
        const newRow = document.createElement("div");
        newRow.className = "form-row";
        if (typeVal === "submit" || typeVal === "button") {
          newRow.className = "form-row form-actions";
          newRow.innerHTML = `<div class="form-control-wrap">${controlHtml}</div>`;
        } else {
          newRow.innerHTML = `
            <label for="${safeId}" class="form-label">${safeLabel}:</label>
            <div class="form-control-wrap">${controlHtml}</div>
          `;
        }

        if (this.activeField && this.activeField.parentNode) {
          this.activeField.parentNode.insertBefore(newRow, this.activeField.nextElementSibling);
        } else {
          targetForm.appendChild(newRow);
        }
        this.selectField(newRow);
      }
    } else if (this._modalMode === "edit" && this.activeField) {
      if (this.activeField.nodeName === "TR") {
        const tdLabel = this.activeField.querySelector("td:first-child");
        const tdCtrl = this.activeField.querySelector("td:last-child");
        if (tdLabel) tdLabel.innerHTML = `<label for="${safeId}">${safeLabel}:</label>`;
        if (tdCtrl) tdCtrl.innerHTML = controlHtml;
      } else {
        if (typeVal === "submit" || typeVal === "button") {
          this.activeField.className = "form-row form-actions";
          this.activeField.innerHTML = `<div class="form-control-wrap">${controlHtml}</div>`;
        } else {
          this.activeField.className = "form-row";
          this.activeField.innerHTML = `
            <label for="${safeId}" class="form-label">${safeLabel}:</label>
            <div class="form-control-wrap">${controlHtml}</div>
          `;
        }
        this.activeField.classList.add("woosh-form-field-target");
      }
      this.positionToolbar(this.activeField);
    }

    this.closeModal();
    this.setupRuntimeEnhancements(targetForm);
    this._notifyFormMutated(targetForm);
    this._renderPanelState();
  }

  _notifyFormMutated(formEl) {
    if (!formEl) return;
    const blockEditor = formEl.closest("block-editor");
    if (blockEditor) {
      if (typeof blockEditor.pushSnapshot === "function") {
        blockEditor.pushSnapshot();
      }
      blockEditor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.dispatchEvent(
      new CustomEvent("woosh-form-change", {
        bubbles: true,
        composed: true,
        detail: { form: formEl },
      })
    );
    document.dispatchEvent(
      new CustomEvent("woosh-form-change", {
        detail: { form: formEl },
      })
    );
  }

  // ── Undo / Redo Snapshot Stack ─────────────────────────────────────────────

  _getCleanFormInnerHtml(formEl) {
    if (!formEl) return "";
    const clone = formEl.cloneNode(true);
    clone
      .querySelectorAll(".woosh-form-field-target, .woosh-form-entered, .woosh-editing-target")
      .forEach((el) => {
        el.classList.remove("woosh-form-field-target", "woosh-form-entered", "woosh-editing-target");
        if (el.classList.length === 0) el.removeAttribute("class");
      });
    return clone.innerHTML;
  }

  pushSnapshot() {
    const f = this.form;
    if (!f) return;
    const state = this._getCleanFormInnerHtml(f);
    const last = this.undoStack[this.undoStack.length - 1];
    if (last === state) return;

    this.undoStack.push(state);
    if (this.undoStack.length > this.maxStackSize) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.saveHistory();
  }

  undo() {
    if (this.undoStack.length <= 1 || !this.form) return;
    const curr = this.undoStack.pop();
    this.redoStack.push(curr);
    const prev = this.undoStack[this.undoStack.length - 1];
    if (prev !== undefined) {
      this.form.innerHTML = prev;
      this.deselectField();
      this.saveHistory();
      this.setupRuntimeEnhancements(this.form);
      this._notifyFormMutated(this.form);
      this._renderPanelState();
    }
  }

  redo() {
    if (this.redoStack.length === 0 || !this.form) return;
    const next = this.redoStack.pop();
    this.undoStack.push(next);
    if (next !== undefined) {
      this.form.innerHTML = next;
      this.deselectField();
      this.saveHistory();
      this.setupRuntimeEnhancements(this.form);
      this._notifyFormMutated(this.form);
      this._renderPanelState();
    }
  }

  saveHistory() {
    try {
      formUndoStore.setItem(this.storageKey, this.undoStack);
    } catch (e) {}
  }

  loadHistory() {
    this.undoStack = [];
    this.redoStack = [];
    try {
      const saved = formUndoStore.getItem(this.storageKey);
      if (Array.isArray(saved) && saved.length > 0) {
        this.undoStack = saved;
      } else if (this.form) {
        this.pushSnapshot();
      }
    } catch (e) {}
  }
}

if (typeof customElements !== "undefined" && !customElements.get("form-editor")) {
  customElements.define("form-editor", FormEditor);
}

if (typeof document !== "undefined") {
  onWooshEvent(WOOSH_EVENTS.OPEN_FORM_EDITOR, (e) => {
    if (!document.querySelector("form-editor")) {
      FormEditor.openEditor(e?.detail?.form || null);
    }
  });
}

registerWooshPlugin({
  id: "cms-form-editor",
  category: "cms",
  tagName: "form-editor",
  description: "Document-wide form schema and field inspection editor.",
});
