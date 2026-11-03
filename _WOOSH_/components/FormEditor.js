/**
 * @file FormEditor.js
 * @description Web component specialized in dynamic forms building, inspecting, and editing.
 * Operates similarly to BlockEditor with visual inspection, undo/redo, and field management,
 * while utilizing UI.js for form serialization, JSON mapping, readonly toggling, and date handling.
 *
 * @license AGPL-3.0-only
 * @customElement form-editor
 */

import {
  ignoreReturnKey,
  formToJson,
  JsonToForm,
  makeFormReadonly,
  makeFormRW,
  parseShorthandDate,
  asDate,
  attachShorthandDateHandler,
} from "../lib/UI.js";

export class FormEditor extends HTMLElement {
  static get observedAttributes() {
    return ["editable"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._editable = false;
    this.activeField = null; // Currently targeted form row or field

    // History and Undo/Redo stack
    this.undoStack = [];
    this.redoStack = [];
    this.maxStackSize = 50;
    this.storageKey = `WooshFormUndo_${window.location.pathname}_${this.id || "default"}`;

    this._onWindowResize = () => {
      if (this.toolbar && this.toolbar.style.display !== "none" && this.activeField) {
        this.positionToolbar(this.activeField);
      }
    };
  }

  // ── Getters / Setters ───────────────────────────────────────────────────────

  get editable() {
    return this._editable;
  }

  set editable(val) {
    const v = val === true || val === "true" || val === "";
    this._editable = v;
    if (v) {
      if (!this.hasAttribute("editable")) {
        this.setAttribute("editable", "");
      }
      this.injectGlobalStyles();
    } else {
      if (this.hasAttribute("editable")) {
        this.removeAttribute("editable");
      }
      this.removeGlobalStyles();
      this.deselectField();
    }

    if (this.addBtn) {
      this.addBtn.style.display = v ? "flex" : "none";
    }
  }

  get form() {
    return this.querySelector("form");
  }

  // ── Public Form API ────────────────────────────────────────────────────────

  /**
   * Serializes current form fields into nested JSON using UI.formToJson
   */
  getData() {
    return this.form ? formToJson(this.form) : {};
  }

  /**
   * Hydrates form fields from a record object using UI.JsonToForm
   * @param {Object} record - Data record
   * @param {string} prefix - Optional namespace prefix (e.g. 'team')
   */
  setData(record, prefix = "") {
    if (this.form) {
      JsonToForm(record, this.form, prefix);
    }
  }

  /**
   * Sets readonly state across the form while respecting .alwaysRW elements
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
   * Returns clean HTML of the form stripped of internal editing classes
   */
  serialize() {
    const temp = this.cloneNode(true);
    const formEl = temp.querySelector("form");
    if (!formEl) return "";

    formEl.querySelectorAll(".woosh-form-field-target, .woosh-form-entered").forEach((el) => {
      el.classList.remove("woosh-form-field-target", "woosh-form-entered");
      if (el.classList.length === 0) el.removeAttribute("class");
    });

    return formEl.outerHTML;
  }

  // ── Lifecycle Callbacks ────────────────────────────────────────────────────

  connectedCallback() {
    this.render();
    this.ensureFormExists();
    this.setupEventListeners();
    this.setupRuntimeEnhancements();

    window.addEventListener("resize", this._onWindowResize);

    if (this.hasAttribute("editable")) {
      this.editable = true;
    }

    this.loadHistory();
  }

  disconnectedCallback() {
    window.removeEventListener("resize", this._onWindowResize);
    this.removeGlobalStyles();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (name === "editable") {
      this.editable = newVal !== null;
    }
  }

  // ── DOM Initialization ─────────────────────────────────────────────────────

  ensureFormExists() {
    if (!this.querySelector("form")) {
      const defaultForm = document.createElement("form");
      defaultForm.id = "form-detail";
      defaultForm.innerHTML = `
        <div class="form-row">
          <label for="field_name" class="form-label">Name:</label>
          <div class="form-control-wrap">
            <input id="field_name" name="name" type="text" class="form-input" autocomplete="off" required>
          </div>
        </div>
        <div class="form-row form-actions" style="margin-top: 1.5rem; display: flex; gap: 0.75rem;">
          <input type="submit" class="btn-primary" value="Submit">
        </div>
      `;
      this.appendChild(defaultForm);
    }
  }

  setupRuntimeEnhancements() {
    const f = this.form;
    if (!f) return;

    // Suppress Enter key from submitting form early
    ignoreReturnKey(f);

    // Attach shorthand date expansion on inputs with data-shorthand-date
    f.querySelectorAll("input[data-shorthand-date], input.date-input").forEach((inp) => {
      attachShorthandDateHandler(inp);
    });
  }

  injectGlobalStyles() {
    if (document.getElementById("woosh-form-editor-global-styles")) return;
    const style = document.createElement("style");
    style.id = "woosh-form-editor-global-styles";
    style.setAttribute("data-woosh-artifact", "true");
    style.textContent = `
      form-editor[editable] .form-row,
      form-editor[editable] tr,
      form-editor[editable] .form-field-block {
        position: relative;
        cursor: pointer;
        transition: outline 0.15s ease, background-color 0.15s ease;
      }
      form-editor[editable] .form-row:hover,
      form-editor[editable] tr:hover {
        background-color: rgba(99, 102, 241, 0.04);
        outline: 1px dashed #818cf8;
      }
      form-editor[editable] .woosh-form-field-target {
        outline: 2px solid #6366f1 !important;
        outline-offset: 3px !important;
        border-radius: 6px !important;
        background-color: rgba(99, 102, 241, 0.08) !important;
        box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.15) !important;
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
        :host {
          display: block;
          position: relative;
          font-family: inherit;
        }

        /* Modern Form Row Default Styling (applies inside slot if inherited) */
        ::slotted(form) {
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
          max-width: 100%;
        }

        ::slotted(.form-row) {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 1rem;
          margin-bottom: 0.5rem;
        }

        ::slotted(.form-label) {
          flex: 0 0 180px;
          font-weight: 600;
          color: var(--heading-color, var(--text-color, #111));
        }

        ::slotted(.form-control-wrap) {
          flex: 1 1 300px;
          display: flex;
          align-items: center;
          gap: 0.5rem;
        }

        ::slotted(input),
        ::slotted(textarea),
        ::slotted(select) {
          font-family: inherit;
          font-size: 1rem;
          padding: 0.5rem 0.75rem;
          border: 1px solid var(--border-color, #cbd5e1);
          border-radius: 6px;
          background-color: var(--surface-color, #fff);
          color: var(--text-color, #111);
          box-sizing: border-box;
          width: 100%;
          max-width: 480px;
        }

        ::slotted(input[type="checkbox"]),
        ::slotted(input[type="radio"]) {
          width: 1.25rem;
          height: 1.25rem;
          cursor: pointer;
        }

        ::slotted(input.readonly),
        ::slotted(textarea.readonly),
        ::slotted(select.readonly) {
          opacity: 0.65;
          cursor: not-allowed;
          background-color: rgba(0,0,0,0.05);
        }

        /* Floating Toolbar */
        .toolbar {
          position: absolute;
          z-index: 3500;
          display: none;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 0.75rem;
          padding: 0.5rem 0.75rem;
          box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.15), 0 8px 10px -6px rgba(0, 0, 0, 0.1);
          font-family: 'JetBrains Mono', monospace;
          color: #334155;
          gap: 0.5rem;
          align-items: center;
          animation: popIn 0.15s ease-out;
        }

        @keyframes popIn {
          from { opacity: 0; transform: translateY(6px); }
          to { opacity: 1; transform: translateY(0); }
        }

        .toolbar-group {
          display: flex;
          gap: 0.35rem;
          align-items: center;
          border-right: 1px solid #e2e8f0;
          padding-right: 0.5rem;
          margin-right: 0.25rem;
        }
        .toolbar-group:last-child {
          border-right: none;
          padding-right: 0;
          margin-right: 0;
        }

        button {
          padding: 0.4rem 0.75rem;
          border: 1px solid #cbd5e1;
          background: white;
          border-radius: 0.4rem;
          cursor: pointer;
          font-size: 0.8125rem;
          font-weight: 600;
          font-family: 'JetBrains Mono', monospace;
          color: #334155;
          display: inline-flex;
          align-items: center;
          gap: 0.35rem;
          transition: all 0.15s ease;
        }

        button:hover {
          background: #f1f5f9;
          border-color: #94a3b8;
          color: #0f172a;
        }

        button.btn-primary {
          background: #6366f1;
          color: white;
          border-color: #6366f1;
        }
        button.btn-primary:hover {
          background: #4f46e5;
        }

        button.btn-danger {
          color: #dc2626;
          border-color: #fecaca;
        }
        button.btn-danger:hover {
          background: #fef2f2;
          border-color: #f87171;
        }

        .btn-add-field {
          margin: 1.5rem 0;
          padding: 0.75rem 1.5rem;
          border: 2px dashed #94a3b8;
          background: #f8fafc;
          border-radius: 0.75rem;
          cursor: pointer;
          font-weight: 600;
          font-size: 0.9375rem;
          color: #475569;
          display: none;
          align-items: center;
          gap: 0.5rem;
          transition: all 0.2s;
        }
        .btn-add-field:hover {
          border-color: #6366f1;
          color: #4f46e5;
          background: #eef2ff;
        }

        /* Modal Styles */
        .modal-overlay {
          position: fixed;
          top: 0; left: 0; right: 0; bottom: 0;
          background: rgba(15, 23, 42, 0.6);
          backdrop-filter: blur(4px);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 5000;
          visibility: hidden;
          opacity: 0;
          transition: all 0.2s ease;
        }
        .modal-overlay.open {
          visibility: visible;
          opacity: 1;
        }

        .modal-card {
          background: white;
          padding: 1.75rem;
          border-radius: 1rem;
          width: 90%;
          max-width: 520px;
          box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
          font-family: 'JetBrains Mono', monospace;
          color: #1e293b;
          max-height: 90vh;
          overflow-y: auto;
        }

        .modal-card h3 {
          margin-top: 0;
          margin-bottom: 1.25rem;
          font-size: 1.25rem;
          font-weight: 700;
          border-bottom: 1px solid #e2e8f0;
          padding-bottom: 0.5rem;
        }

        .field-group {
          margin-bottom: 1rem;
        }
        .field-group label {
          display: block;
          font-size: 0.8125rem;
          font-weight: 600;
          margin-bottom: 0.35rem;
          color: #475569;
        }
        .field-group input[type="text"],
        .field-group input[type="number"],
        .field-group select,
        .field-group textarea {
          width: 100%;
          padding: 0.5rem 0.75rem;
          border: 1px solid #cbd5e1;
          border-radius: 0.4rem;
          font-size: 0.875rem;
          font-family: 'JetBrains Mono', monospace;
          box-sizing: border-box;
        }
        .field-group-checkbox {
          display: flex;
          align-items: center;
          gap: 0.5rem;
        }

        /* Lightweight HTML5 Validation Details */
        .validation-details {
          margin-top: 1rem;
          margin-bottom: 0.75rem;
          border: 1px solid #cbd5e1;
          border-radius: 0.5rem;
          background: #f8fafc;
          overflow: hidden;
        }
        .validation-details summary {
          padding: 0.6rem 0.75rem;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #334155;
          cursor: pointer;
          background: #f1f5f9;
          user-select: none;
          outline: none;
          transition: background-color 0.15s;
        }
        .validation-details summary:hover {
          background: #e2e8f0;
        }
        .validation-details[open] summary {
          border-bottom: 1px solid #cbd5e1;
        }
        .validation-body {
          padding: 0.75rem;
        }
        .validation-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 0.65rem;
        }
        .field-hint {
          font-size: 0.71875rem;
          color: #64748b;
          margin-top: 0.25rem;
          line-height: 1.3;
        }

        .modal-actions {
          display: flex;
          justify-content: flex-end;
          gap: 0.75rem;
          margin-top: 1.5rem;
          border-top: 1px solid #e2e8f0;
          padding-top: 1rem;
        }
      </style>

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

      <slot></slot>

      <button type="button" id="btn-add-field-bottom" class="btn-add-field">+ Add New Form Field</button>

      <!-- Field Attributes Modal -->
      <div class="modal-overlay" id="attr-modal">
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

            <!-- HTML5 Validation Attributes (Lightweight Manual Inputs) -->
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
    `;

    this.toolbar = this.shadowRoot.getElementById("form-toolbar");
    this.addBtn = this.shadowRoot.getElementById("btn-add-field-bottom");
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

    // Validation fields
    this.detailsValidation = this.shadowRoot.getElementById("edit-validation-details");
    this.inpPattern = this.shadowRoot.getElementById("edit-field-pattern");
    this.inpTitle = this.shadowRoot.getElementById("edit-field-title");
    this.inpMinLength = this.shadowRoot.getElementById("edit-field-minlength");
    this.inpMaxLength = this.shadowRoot.getElementById("edit-field-maxlength");
    this.inpMin = this.shadowRoot.getElementById("edit-field-min");
    this.inpMax = this.shadowRoot.getElementById("edit-field-max");
    this.inpStep = this.shadowRoot.getElementById("edit-field-step");
  }

  // ── Event Handlers & Builder Actions ───────────────────────────────────────

  setupEventListeners() {
    // Click on form fields when in edit mode
    this.addEventListener("click", (e) => {
      if (!this._editable) return;
      const row = this.findTargetRow(e.target);
      if (row) {
        e.preventDefault();
        this.selectField(row);
      }
    });

    // Add field from bottom button
    this.addBtn.addEventListener("click", (e) => {
      e.preventDefault();
      this.openAddFieldModal();
    });

    // Toolbar buttons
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
    if (!target || target === this) return null;
    let curr = target;
    while (curr && curr !== this && curr !== document.body) {
      if (curr.nodeName === "TR" || curr.classList.contains("form-row") || curr.classList.contains("form-field-block")) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return null;
  }

  selectField(row) {
    this.deselectField();
    this.activeField = row;
    row.classList.add("woosh-form-field-target");
    this.positionToolbar(row);
  }

  deselectField() {
    if (this.activeField) {
      this.activeField.classList.remove("woosh-form-field-target");
      this.activeField = null;
    }
    if (this.toolbar) {
      this.toolbar.style.display = "none";
    }
  }

  positionToolbar(targetEl) {
    if (!targetEl || !this.toolbar) return;
    const rect = targetEl.getBoundingClientRect();
    const hostRect = this.getBoundingClientRect();

    const top = rect.top - hostRect.top - 46;
    const left = Math.max(8, rect.left - hostRect.left);

    this.toolbar.style.display = "flex";
    this.toolbar.style.top = `${Math.max(0, top)}px`;
    this.toolbar.style.left = `${left}px`;
  }

  // ── Field CRUD Operations ──────────────────────────────────────────────────

  moveFieldUp() {
    if (!this.activeField) return;
    const prev = this.activeField.previousElementSibling;
    if (prev) {
      this.pushSnapshot();
      prev.parentNode.insertBefore(this.activeField, prev);
      this.positionToolbar(this.activeField);
    }
  }

  moveFieldDown() {
    if (!this.activeField) return;
    const next = this.activeField.nextElementSibling;
    if (next) {
      this.pushSnapshot();
      next.parentNode.insertBefore(this.activeField, next.nextElementSibling);
      this.positionToolbar(this.activeField);
    }
  }

  duplicateField() {
    if (!this.activeField) return;
    this.pushSnapshot();
    const clone = this.activeField.cloneNode(true);
    clone.classList.remove("woosh-form-field-target");

    // Adjust cloned field ID and name slightly to prevent collisions
    const input = clone.querySelector("input, textarea, select");
    if (input) {
      if (input.id) input.id = `${input.id}_copy`;
      if (input.name) input.name = `${input.name}_copy`;
    }

    this.activeField.parentNode.insertBefore(clone, this.activeField.nextElementSibling);
    this.selectField(clone);
  }

  deleteField() {
    if (!this.activeField) return;
    this.pushSnapshot();
    const parent = this.activeField.parentNode;
    this.activeField.remove();
    this.deselectField();
  }

  openAddFieldModal() {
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

    // Reset validation fields
    this.inpPattern.value = "";
    this.inpTitle.value = "";
    this.inpMinLength.value = "";
    this.inpMaxLength.value = "";
    this.inpMin.value = "";
    this.inpMax.value = "";
    this.inpStep.value = "";
    this.detailsValidation.open = false;
    this.detailsValidation.style.display = "block";

    this.modal.classList.add("open");
  }

  openEditModal(row) {
    this._modalMode = "edit";
    this.shadowRoot.getElementById("modal-title").textContent = "Edit Form Field";

    const label = row.querySelector("label");
    const input = row.querySelector("input, textarea, select");

    this.inpLabel.value = label ? label.textContent.replace(/:$/, "").trim() : "";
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

      // Auto-open validation details if any validation rule is already set on the element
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
    this.modal.classList.add("open");
  }

  closeModal() {
    this.modal.classList.remove("open");
  }

  commitModalChanges() {
    this.pushSnapshot();
    const targetForm = this.form;
    if (!targetForm) return;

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

    const escapeAttr = (val) => String(val).replace(/"/g, "&quot;");

    let inputValidationAttrs = "";
    if (patternVal) inputValidationAttrs += ` pattern="${escapeAttr(patternVal)}"`;
    if (titleVal) inputValidationAttrs += ` title="${escapeAttr(titleVal)}"`;
    if (minVal) inputValidationAttrs += ` min="${escapeAttr(minVal)}"`;
    if (maxVal) inputValidationAttrs += ` max="${escapeAttr(maxVal)}"`;
    if (stepVal) inputValidationAttrs += ` step="${escapeAttr(stepVal)}"`;
    if (minLenVal) inputValidationAttrs += ` minlength="${escapeAttr(minLenVal)}"`;
    if (maxLenVal) inputValidationAttrs += ` maxlength="${escapeAttr(maxLenVal)}"`;

    let textareaValidationAttrs = "";
    if (titleVal) textareaValidationAttrs += ` title="${escapeAttr(titleVal)}"`;
    if (minLenVal) textareaValidationAttrs += ` minlength="${escapeAttr(minLenVal)}"`;
    if (maxLenVal) textareaValidationAttrs += ` maxlength="${escapeAttr(maxLenVal)}"`;

    const titleAttr = titleVal ? ` title="${escapeAttr(titleVal)}"` : "";

    let controlHtml = "";
    if (typeVal === "textarea") {
      controlHtml = `<textarea id="${idVal}" name="${nameVal}" rows="3" ${isRequired ? "required" : ""} ${placeholder ? `placeholder="${escapeAttr(placeholder)}"` : ""}${textareaValidationAttrs} class="${isAlwaysRW ? "alwaysRW" : ""}"></textarea>`;
    } else if (typeVal === "select") {
      const opts = this.inpOptions.value.split("\n").filter((l) => l.trim().length > 0);
      const optHtml = opts
        .map((optLine) => {
          const parts = optLine.split("|");
          const val = parts[0] ? parts[0].trim() : "";
          const txt = parts[1] ? parts[1].trim() : val;
          return `<option value="${escapeAttr(val)}">${txt}</option>`;
        })
        .join("\n");
      controlHtml = `<select id="${idVal}" name="${nameVal}" ${isRequired ? "required" : ""}${titleAttr} class="${isAlwaysRW ? "alwaysRW" : ""}">${optHtml}</select>`;
    } else if (typeVal === "checkbox") {
      controlHtml = `<input type="checkbox" id="${idVal}" name="${nameVal}" value="1" ${isRequired ? "required" : ""}${titleAttr} class="${isAlwaysRW ? "alwaysRW" : ""}">`;
    } else if (typeVal === "date") {
      controlHtml = `<input type="text" id="${idVal}" name="${nameVal}" data-shorthand-date="true" class="date-input ${isAlwaysRW ? "alwaysRW" : ""}" placeholder="${escapeAttr(placeholder || "dd/mm/yy")}" ${isRequired ? "required" : ""}${inputValidationAttrs}>`;
    } else if (typeVal === "submit") {
      controlHtml = `<input type="submit" class="action ${isAlwaysRW ? "alwaysRW" : ""}" value="${escapeAttr(labelText || "Submit")}"${titleAttr}>`;
    } else if (typeVal === "button") {
      controlHtml = `<button type="button" id="${idVal}" class="action ${isAlwaysRW ? "alwaysRW" : ""}"${titleAttr}>${labelText || "Action"}</button>`;
    } else {
      controlHtml = `<input type="${typeVal}" id="${idVal}" name="${nameVal}" ${placeholder ? `placeholder="${escapeAttr(placeholder)}"` : ""} ${isRequired ? "required" : ""}${inputValidationAttrs} class="${isAlwaysRW ? "alwaysRW" : ""}">`;
    }

    if (this._modalMode === "add") {
      if (this.activeField && this.activeField.nodeName === "TR") {
        const newTr = document.createElement("tr");
        if (typeVal === "submit" || typeVal === "button") {
          newTr.innerHTML = `<td></td><td>${controlHtml}</td>`;
        } else {
          newTr.innerHTML = `<td align="right"><label for="${idVal}">${labelText}:</label></td><td>${controlHtml}</td>`;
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
            <label for="${idVal}" class="form-label">${labelText}:</label>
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
        if (tdLabel) tdLabel.innerHTML = `<label for="${idVal}">${labelText}:</label>`;
        if (tdCtrl) tdCtrl.innerHTML = controlHtml;
      } else {
        if (typeVal === "submit" || typeVal === "button") {
          this.activeField.className = "form-row form-actions";
          this.activeField.innerHTML = `<div class="form-control-wrap">${controlHtml}</div>`;
        } else {
          this.activeField.innerHTML = `
            <label for="${idVal}" class="form-label">${labelText}:</label>
            <div class="form-control-wrap">${controlHtml}</div>
          `;
        }
      }
      this.positionToolbar(this.activeField);
    }

    this.closeModal();
    this.setupRuntimeEnhancements();
  }

  // ── Undo / Redo Snapshot Stack ─────────────────────────────────────────────

  pushSnapshot() {
    const f = this.form;
    if (!f) return;
    const state = f.innerHTML;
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
    if (this.undoStack.length <= 1) return;
    const curr = this.undoStack.pop();
    this.redoStack.push(curr);
    const prev = this.undoStack[this.undoStack.length - 1];
    if (this.form && prev) {
      this.form.innerHTML = prev;
      this.deselectField();
      this.saveHistory();
      this.setupRuntimeEnhancements();
    }
  }

  redo() {
    if (this.redoStack.length === 0) return;
    const next = this.redoStack.pop();
    this.undoStack.push(next);
    if (this.form && next) {
      this.form.innerHTML = next;
      this.deselectField();
      this.saveHistory();
      this.setupRuntimeEnhancements();
    }
  }

  saveHistory() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.undoStack));
    } catch (e) {}
  }

  loadHistory() {
    try {
      const saved = localStorage.getItem(this.storageKey);
      if (saved) {
        this.undoStack = JSON.parse(saved);
      } else {
        queueMicrotask(() => {
          if (this.undoStack.length === 0 && this.form) {
            this.pushSnapshot();
          }
        });
      }
    } catch (e) {}
  }
}

if (typeof customElements !== "undefined" && !customElements.get("form-editor")) {
  customElements.define("form-editor", FormEditor);
}
