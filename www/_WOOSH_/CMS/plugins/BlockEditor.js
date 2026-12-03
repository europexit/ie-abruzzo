/**
 * @file BlockEditor.js
 * @module woosh/cms/plugins/BlockEditor
 * @description CMS In-place block editor custom element (`<block-editor>`) for WOOSH CMS.
 *
 * @warning IMPORTANT ARCHITECTURAL CONSTRAINT:
 * Only ONE `<block-editor>` tag pair (designated as `<block-editor id="woosh-editable-content">`)
 * should be present per HTML page.
 *
 * @customElement block-editor
 * @fires woosh:content-dirty - Emitted on content edits/undo/redo so the CMS toolbar updates dirty state.
 * @listens woosh:edit-mode-change - Synchronizes `editable` state when edit mode toggles.
 * @license AGPL-3.0-only
 */

import { createNSStore } from '../../lib/nsstore.js';
import { markdownToHtml, htmlToMarkdown } from '../lib/markdown.js';
import { escapeHtml } from '../../lib/utils.js';
import { emitWooshEvent, onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from '../../lib/engine.js';
import { detectActiveAssetTargets, getDefaultAssetDir } from '../lib/assetUploaderCore.js';

const undoStore = createNSStore({ storage: localStorage, namespace: 'woosh-undo' });
const versionStore = createNSStore({ storage: localStorage, namespace: 'woosh-versions' });

export class BlockEditor extends HTMLElement {
    static get observedAttributes() { return ['editable']; }

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.activeElement = null; // The element currently being edited
        this.isNewBlock = true;
        this.defaultTag = 'p';
        this.currentTag = this.defaultTag;
        this.clipboard = null; // Stores copied block HTML
        this._editable = false; // Default: not editable


        this.editRoot = this; // The element whose children are currently being edited
        this._editingAttrs = new Map(); // Decoupled in-memory attributes buffer
        this._indentState = null; // Stores stripped indentation state for restoration upon commit
        this.editorMode = 'html'; // Current mode: 'html' or 'markdown'

        this._hostClickListenerBound = false;
        this._onWindowKeydown = null;
        this._onWindowResize = () => {
            if (this.container && this.container.style.display !== 'none') {
                this.positionEditor(this.activeElement);
            }
        };

        // Undo/Redo & Versioning
        this.undoStack = [];
        this.redoStack = [];
        this.maxStackSize = 50;
        this.storageKey = window.location.pathname;
        this.versionKey = window.location.pathname;

        this.loadHistory();
    }

    get editable() {
        return this._editable;
    }

    set editable(val) {
        const v = val === true || val === 'true' || val === '';
        if (v) {
            if (!this.hasAttribute('editable')) {
                this.setAttribute('editable', '');
            } else {
                this._setEditableState(true);
            }
        } else {
            if (this.hasAttribute('editable')) {
                this.removeAttribute('editable');
            } else {
                this._setEditableState(false);
            }
        }
    }

    attributeChangedCallback(name, oldVal, newVal) {
        if (name === 'editable') {
            this._setEditableState(newVal !== null);
        }
    }

    _setEditableState(isEditable) {
        this._editable = Boolean(isEditable);
        if (this._editable) {
            this.injectGlobalStyles();
            this.injectEditStyles();
        } else {
            this.removeGlobalStyles();
            this.removeEditStyles();
            if (this.container && this.container.style.display !== 'none') {
                this.commitBlock(false);
                this.hideTextarea();
            }
            this.editRoot = this;
            this.querySelectorAll('.woosh-entered, .woosh-has-entered-child, .woosh-editing-target').forEach(el => {
                el.classList.remove('woosh-entered', 'woosh-has-entered-child', 'woosh-editing-target');
                if (el.classList.length === 0) el.removeAttribute('class');
            });
            this.classList.remove('has-entered-element');
        }
        if (this.addBlockBtn) {
            this.addBlockBtn.style.display = this._editable ? 'flex' : 'none';
        }
    }

    get value() {
        const temp = document.createElement('div');
        Array.from(this.childNodes).forEach(node => {
            if (node !== this.modalOverlay && node !== this.container) {
                temp.appendChild(node.cloneNode(true));
            }
        });

        // Clean up empty style attributes, transient form targets, and internal editing classes
        temp.querySelectorAll('*').forEach(el => {
            el.classList.remove('woosh-editing-target', 'woosh-entered', 'woosh-has-entered-child', 'has-entered-element', 'woosh-form-field-target', 'woosh-form-active', 'woosh-form-entered');
            el.removeAttribute('data-woosh-form-target');
            if (el.classList.length === 0) {
                el.removeAttribute('class');
            }
            if (el.hasAttribute('style') && !el.getAttribute('style')) {
                el.removeAttribute('style');
            }
        });

        return temp.innerHTML;
    }

    pushSnapshot() {
        const state = this.value;
        const lastState = this.undoStack[this.undoStack.length - 1];

        if (lastState && lastState.html === state) return;

        this.undoStack.push({
            timestamp: Date.now(),
            html: state
        });

        if (this.undoStack.length > this.maxStackSize) {
            this.undoStack.shift();
        }

        this.redoStack = []; // Clear redo on new action
        this.saveHistory();
    }

    undo() {
        if (this.undoStack.length <= 1) return; // Keep at least one (current)

        const current = this.undoStack.pop();
        this.redoStack.push(current);

        const previous = this.undoStack[this.undoStack.length - 1];
        this.value = previous.html;
        this.saveHistory();
        this.dispatchEvent(new Event('input', { bubbles: true }));
    }

    redo() {
        if (this.redoStack.length === 0) return;

        const next = this.redoStack.pop();
        this.undoStack.push(next);

        this.value = next.html;
        this.saveHistory();
        this.dispatchEvent(new Event('input', { bubbles: true }));
    }

    saveHistory() {
        try {
            undoStore.setItem(this.storageKey, this.undoStack);
        } catch (e) {
            console.warn('Failed to save history to undoStore', e);
        }
    }

    loadHistory() {
        try {
            const saved = undoStore.getItem(this.storageKey);
            if (saved) {
                this.undoStack = saved;
            } else {
                // Initial snapshot without delay
                queueMicrotask(() => {
                    if (this.undoStack.length === 0) this.pushSnapshot();
                });
            }
        } catch (e) {
            console.warn('Failed to load history from undoStore', e);
        }
    }

    getVersions() {
        const versions = versionStore.getItem(this.versionKey);
        return Array.isArray(versions) ? versions : [];
    }

    showVersions() {
        this.injectEditStyles();
        const versions = [...this.getVersions()];
        this.modalTitle.textContent = 'Version History';
        this.modalFields.innerHTML = versions.length === 0
            ? '<p style="color: #64748b; text-align: center; padding: 2rem;">No versions saved yet.</p>'
            : `<div style="max-height: 400px; overflow-y: auto;">
                ${versions.reverse().map((v, i) => `
                    <div class="version-list-item">
                        <div class="version-info">
                            <span class="version-label">${escapeHtml(v.label)}</span>
                            <span class="version-date">${escapeHtml(new Date(v.timestamp).toLocaleString())}</span>
                        </div>
                        <button type="button" class="btn-primary restore-btn" data-index="${versions.length - 1 - i}">Restore</button>
                    </div>
                `).join('')}
               </div>`;

        this.modalOverlay.classList.add('open');

        // Hide standard save button in modal when viewing history
        const saveBtn = this.shadowRoot.getElementById('modal-save');
        saveBtn.style.display = 'none';

        // Add restore event listeners
        this.modalFields.querySelectorAll('.restore-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const idx = parseInt(btn.dataset.index);
                const currentVersions = this.getVersions();
                if (confirm(`Restore this version? current unsaved changes will be lost.`)) {
                    this.value = currentVersions[idx].html;
                    this.pushSnapshot();
                    this.closeModal();
                    this.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });
        });
    }

    closeModal() {
        this.modalOverlay.classList.remove('open');
        // Reset save button visibility
        this.shadowRoot.getElementById('modal-save').style.display = '';
        if (!this._editable) {
            this.removeEditStyles();
        }
    }

    saveVersion(label = '') {
        try {
            const versions = this.getVersions();
            versions.push({
                timestamp: Date.now(),
                label: label || `Version ${versions.length + 1}`,
                html: this.value
            });
            versionStore.setItem(this.versionKey, versions);
        } catch (e) {
            console.warn('Failed to save version', e);
        }
    }

    set value(v) {
        this.editRoot = this;
        // Keep non-slotted shadow elements safe by modifyingLight DOM explicitly
        this.innerHTML = v || '';
        this.pushSnapshot();
    }

    connectedCallback() {
        this.render();
        this.setupEventListeners();
        window.removeEventListener('resize', this._onWindowResize);
        window.addEventListener('resize', this._onWindowResize);
        // Only show initial textarea and inject edit styles if editable
        if (this._editable) {
            this.injectEditStyles();
            this.ensureInitialTextarea();
            this.injectGlobalStyles();
        }
        if (this.addBlockBtn) {
            this.addBlockBtn.style.display = this._editable ? 'flex' : 'none';
        }
        this._unsubEditMode?.();
        this._unsubEditMode = onWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, (e) => {
            if (e.detail && typeof e.detail.isEditing === 'boolean') {
                if (this._editable !== e.detail.isEditing) {
                    this.editable = e.detail.isEditing;
                }
            }
        });
        this._unsubInputDirty?.();
        const notifyDirty = () => {
            emitWooshEvent(WOOSH_EVENTS.CONTENT_DIRTY, { source: 'block-editor' });
        };
        this.addEventListener('input', notifyDirty);
        this._unsubInputDirty = () => this.removeEventListener('input', notifyDirty);

        this._unsubUploadKeypair?.();
        this._unsubUploadKeypair = onWooshEvent(WOOSH_EVENTS.KEYPAIR_STATE_CHANGED, () => {
            this.refreshUploadButtonState();
        });
        this._unsubUploadCmsReady?.();
        this._unsubUploadCmsReady = onWooshEvent(WOOSH_EVENTS.CMS_READY, () => {
            this.refreshUploadButtonState();
        });
        if (!this._onUploadRefresh) {
            this._onUploadRefresh = () => this.refreshUploadButtonState();
        }
        window.removeEventListener('focus', this._onUploadRefresh);
        window.removeEventListener('storage', this._onUploadRefresh);
        window.addEventListener('focus', this._onUploadRefresh);
        window.addEventListener('storage', this._onUploadRefresh);
        this.refreshUploadButtonState();
    }

    injectGlobalStyles() {
        const existingStyle = document.getElementById('woosh-block-editor-global-styles');
        if (existingStyle) return;

        this._globalStylesElement = document.createElement('style');
        this._globalStylesElement.id = 'woosh-block-editor-global-styles';
        this._globalStylesElement.setAttribute('data-woosh-artifact', 'true');
        this._globalStylesElement.textContent = `
            /* Visual feedback for entered hierarchy elements in the document */
            .woosh-has-entered-child > *:not(.woosh-entered),
            .has-entered-element > *:not(.woosh-entered),
            block-editor.has-entered-element > *:not(.woosh-entered) {
                opacity: 0.3 !important;
                filter: blur(1px) grayscale(0.2);
                pointer-events: none !important;
                transition: all 0.3s ease;
            }

            .woosh-entered {
                opacity: 1 !important;
                filter: none !important;
                pointer-events: auto !important;
                position: relative;
                z-index: 5;
                box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.4), 0 10px 15px -3px rgba(0, 0, 0, 0.1);
                border-radius: 0.5rem;
            }

            /* Active element highlight: non-destructive outline while copy is being edited in Shadow DOM */
            .woosh-editing-target {
                outline: 2px solid #6366f1 !important;
                outline-offset: 3px !important;
                border-radius: 4px !important;
                box-shadow: 0 0 0 5px rgba(99, 102, 241, 0.15) !important;
                position: relative !important;
                z-index: 2 !important;
                transition: outline 0.15s ease, box-shadow 0.15s ease !important;
            }

            /* Ensure inline elements display cleanly when entered */
            span.woosh-entered, a.woosh-entered, b.woosh-entered, i.woosh-entered,
            strong.woosh-entered, em.woosh-entered, small.woosh-entered, u.woosh-entered,
            s.woosh-entered, sub.woosh-entered, sup.woosh-entered, mark.woosh-entered,
            code.woosh-entered, time.woosh-entered, label.woosh-entered, cite.woosh-entered,
            q.woosh-entered, abbr.woosh-entered {
                display: inline-block !important;
                min-width: 2rem;
                min-height: 1.5rem;
            }

            /* Ensure WOOSH CMS toolbar is always foremost */
            woosh-ui,
            #woosh-toolbar {
                z-index: 10000 !important;
            }
        `;
        document.head.appendChild(this._globalStylesElement);
    }

    removeGlobalStyles() {
        const style = document.getElementById('woosh-block-editor-global-styles');
        if (style && style.parentNode) {
            style.parentNode.removeChild(style);
        }
        this._globalStylesElement = null;
    }

    disconnectedCallback() {
        window.removeEventListener('resize', this._onWindowResize);
        if (this._onWindowKeydown) {
            window.removeEventListener('keydown', this._onWindowKeydown);
            this._onWindowKeydown = null;
        }
        if (this._onUploadRefresh) {
            window.removeEventListener('focus', this._onUploadRefresh);
            window.removeEventListener('storage', this._onUploadRefresh);
        }
        this._unsubEditMode?.();
        this._unsubInputDirty?.();
        this._unsubUploadKeypair?.();
        this._unsubUploadCmsReady?.();
        this.removeGlobalStyles();
        this.removeEditStyles();
    }

    getEditStylesCss() {
        return `
            :host([editable]) {
                position: relative;
            }
            /* Editing Feedback (Slotted elements) */
            :host([editable]) ::slotted(*:not(style)) {
                cursor: pointer;
                transition: background-color 0.2s, box-shadow 0.2s;
            }
            :host([editable]) ::slotted(*:not(style):hover) {
                background-color: rgba(99, 102, 241, 0.05);
                box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.1);
            }
            :host([editable]) ::slotted(.woosh-editing-target) {
                outline: 2px solid #6366f1;
                outline-offset: 3px;
                border-radius: 4px;
                box-shadow: 0 0 0 5px rgba(99, 102, 241, 0.15);
                position: relative;
                z-index: 2;
            }

            .textarea-container {
                all: initial;
                display: none;
                position: absolute;
                z-index: 3000;
                left: 0;
                right: 0;
                width: 100%;
                box-sizing: border-box;
                background: #ffffff;
                padding: 1.5rem;
                border-radius: 1rem;
                border: 1px solid #cbd5e1;
                box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.08);
                isolation: isolate;
                font-family: 'Iosevka Custom', monospace;
                color: #334155;
                line-height: 1.5;
                text-align: left;
                --glow: none;
                text-shadow: none;
                filter: none;
                margin: 0;
                animation: fadeIn 0.2s ease-out;
            }
            .textarea-container *,
            .modal-overlay *,
            .btn-add-block * {
                --glow: none;
                text-shadow: none;
                filter: none;
                box-sizing: border-box;
                font-family: 'Iosevka Custom', monospace;
            }
            .version-list-item {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 1rem;
                border-bottom: 1px solid #e2e8f0;
                transition: background 0.2s;
            }
            .version-list-item:hover {
                background: #f8fafc;
            }
            .version-info {
                display: flex;
                flex-direction: column;
                gap: 0.25rem;
            }
            .version-label {
                font-weight: 700;
                color: #1e293b;
            }
            .version-date {
                font-size: 0.75rem;
                color: #64748b;
            }
            .attr-row {
                display: flex;
                gap: 0.5rem;
                margin-bottom: 0.5rem;
                align-items: center;
            }
            .attr-row input {
                flex: 1;
                padding: 0.5rem;
                border: 1px solid #e2e8f0;
                border-radius: 0.4rem;
                font-size: 0.875rem;
                font-family: 'Iosevka Custom', monospace;
                color: #334155;
                background: white;
                text-shadow: none;
            }
            .editor-ui {
                background: #f8fafc;
                border: 1px solid #e2e8f0;
                padding: 1rem;
                display: flex;
                flex-direction: column;
                gap: 0.75rem;
                border-radius: 1rem;
                margin-bottom: 1.5rem;
                box-shadow: none;
            }
            .editor-breadcrumbs {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 0.35rem;
                padding-bottom: 0.65rem;
                border-bottom: 1px solid #e2e8f0;
                font-size: 0.8125rem;
                color: #64748b;
                line-height: 1.4;
                text-shadow: none;
            }
            .crumb-label {
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                font-size: 0.7rem;
                color: #94a3b8;
                margin-right: 0.25rem;
                user-select: none;
                text-shadow: none;
            }
            .crumb-trail {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 0.3rem;
            }
            .crumb-btn {
                background: white;
                border: 1px solid #cbd5e1;
                border-radius: 0.4rem;
                padding: 0.25rem 0.55rem;
                font-size: 0.8125rem;
                font-weight: 600;
                color: #334155;
                cursor: pointer;
                min-height: auto;
                min-width: auto;
                transition: all 0.15s ease;
                display: inline-flex;
                align-items: center;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                box-shadow: none;
                text-transform: none;
                text-decoration: none;
            }
            .crumb-btn:hover {
                background: #eef2ff;
                border-color: #6366f1;
                color: #4f46e5;
                transform: translateY(-1px);
                box-shadow: 0 2px 4px rgba(99, 102, 241, 0.15);
            }
            .crumb-separator {
                color: #94a3b8;
                font-weight: 600;
                user-select: none;
                margin: 0 0.1rem;
                text-shadow: none;
            }
            .crumb-current {
                background: #e0e7ff;
                border: 1px solid #c7d2fe;
                color: #3730a3;
                border-radius: 0.4rem;
                padding: 0.25rem 0.55rem;
                font-size: 0.8125rem;
                font-weight: 700;
                display: inline-flex;
                align-items: center;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
            }
            .toolbar-main-row {
                display: flex;
                flex-wrap: wrap;
                gap: 0.75rem;
                align-items: center;
                width: 100%;
            }
            .ui-group {
                display: flex;
                gap: 0.5rem;
                border-right: 2px solid #f1f5f9;
                padding-right: 1rem;
                margin-right: 0.5rem;
                align-items: center;
            }
            .ui-label {
                font-size: 0.8125rem;
                font-weight: 700;
                color: #475569;
                white-space: nowrap;
                user-select: none;
                margin-right: 0.25rem;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
            }
            #tag-selector {
                width: 100px;
                padding: 0.5rem 0.6rem;
                border: 1px solid #cbd5e1;
                border-radius: 0.5rem;
                font-size: 0.875rem;
                font-weight: 600;
                color: #334155;
                background: white;
                box-sizing: border-box;
                font-family: 'Iosevka Custom', monospace;
                text-shadow: none;
                box-shadow: none;
            }
            #tag-selector:focus {
                outline: none;
                border-color: #6366f1;
                box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
            }
            #tag-selector:disabled {
                background: #f1f5f9;
                color: #64748b;
                cursor: not-allowed;
                border-color: #e2e8f0;
            }
            #children-selector {
                max-width: 280px;
                min-width: 150px;
                padding: 0.5rem 2rem 0.5rem 0.65rem;
                border: 1px solid #cbd5e1;
                border-radius: 0.5rem;
                font-size: 0.875rem;
                font-weight: 600;
                color: #334155;
                background-color: white;
                cursor: pointer;
                text-overflow: ellipsis;
                white-space: nowrap;
                overflow: hidden;
                min-height: 40px;
                font-family: 'Iosevka Custom', monospace;
                text-shadow: none;
                box-shadow: none;
            }
            #children-selector:focus {
                outline: none;
                border-color: #6366f1;
                box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
            }
            #children-selector option {
                font-family: 'Iosevka Custom', monospace;
                color: #334155;
                background: white;
                text-shadow: none;
            }
            .textarea-container button,
            .textarea-container select {
                padding: 0.75rem 1.25rem;
                border: 1px solid #cbd5e1;
                background: white;
                border-radius: 0.75rem;
                cursor: pointer;
                font-size: 0.9375rem;
                font-weight: 600;
                font-family: 'Iosevka Custom', monospace;
                transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
                color: #334155;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 0.5rem;
                min-height: 48px;
                min-width: 48px;
                text-shadow: none;
                box-shadow: none;
                text-transform: none;
                text-decoration: none;
                letter-spacing: normal;
                filter: none;
            }
            .textarea-container button b,
            .textarea-container button i,
            .textarea-container button u {
                color: inherit;
                text-shadow: none;
                letter-spacing: normal;
            }
            .textarea-container button:hover {
                background: #f1f5f9;
                border-color: #cbd5e1;
                transform: translateY(-1px);
                color: #1e293b;
            }
            .textarea-container button:disabled {
                opacity: 0.48;
                cursor: not-allowed;
                background: #f8fafc;
                color: #94a3b8;
                border-color: #e2e8f0;
                transform: none;
            }
            .textarea-container button:disabled:hover {
                background: #f8fafc;
                color: #94a3b8;
                border-color: #e2e8f0;
                transform: none;
            }
            .textarea-container button.btn-danger {
                color: #dc2626;
                border-color: #fecaca;
            }
            .textarea-container button.btn-danger:hover {
                background: #fef2f2;
                border-color: #f87171;
                color: #b91c1c;
            }
            .textarea-container button.btn-secondary {
                background: #f8fafc;
                color: #475569;
            }
            .textarea-container button.btn-secondary:hover {
                background: #f1f5f9;
                color: #1e293b;
            }
            .textarea-container button:active {
                transform: translateY(0);
            }
            .textarea-container button.active {
                background: #eef2ff;
                border-color: #6366f1;
                color: #4f46e5;
            }
            .textarea-container button.mode-active {
                background: #0f172a;
                border-color: #0f172a;
                color: #ffffff;
                font-weight: 700;
            }
            .textarea-container button.mode-active:hover {
                background: #1e293b;
                border-color: #1e293b;
                color: #ffffff;
            }
            .textarea-container select {
                appearance: none;
                padding-right: 2rem;
                background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%23475569'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='M19 9l-7 7-7-7'%3E%3C/path%3E%3C/svg%3E");
                background-repeat: no-repeat;
                background-position: right 0.5rem center;
                background-size: 1rem;
            }
            textarea {
                width: 100%;
                min-height: 150px;
                padding: 1rem;
                border: 2px solid #6366f1;
                border-radius: 0.75rem;
                font-family: 'Iosevka Custom', monospace;
                font-size: 1rem;
                line-height: 1.6;
                outline: none;
                box-sizing: border-box;
                box-shadow: 0 4px 6px -1px rgba(99, 102, 241, 0.1);
                margin: 0;
                color: #0f172a;
                background: #ffffff;
                text-shadow: none;
                letter-spacing: normal;
                text-transform: none;
            }
            .editor-hint {
                font-size: 0.75rem;
                color: #94a3b8;
                margin-top: 0.5rem;
                font-weight: 500;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
                user-select: none;
            }
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(10px); }
                to { opacity: 1; transform: translateY(0); }
            }

            .btn-add-block {
                all: initial;
                margin: 1.5rem auto;
                width: auto;
                padding: 0.75rem 2rem;
                background: #f8fafc;
                border: 2px dashed #cbd5e1;
                color: #64748b;
                font-weight: 600;
                font-size: 0.9375rem;
                line-height: 1.5;
                display: none;
                align-items: center;
                justify-content: center;
                gap: 0.5rem;
                transition: all 0.2s;
                --glow: none;
                text-shadow: none;
                filter: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
                position: relative;
                z-index: 2000;
                isolation: isolate;
                cursor: pointer;
                border-radius: 0.75rem;
                box-sizing: border-box;
            }
            :host([editable]) .btn-add-block,
            :host([editable]) #btn-add-block-bottom {
                display: flex;
            }
            :host(:not([editable])) .btn-add-block,
            :host(:not([editable])) #btn-add-block-bottom {
                display: none;
            }
            .btn-add-block:hover {
                background: #f1f5f9;
                border-color: #6366f1;
                color: #4f46e5;
                transform: translateY(-2px);
            }

            /* Modal Styles */
            .modal-overlay {
                all: initial;
                position: fixed;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                background: rgba(15, 23, 42, 0.6);
                backdrop-filter: blur(8px);
                display: flex;
                align-items: center;
                justify-content: center;
                z-index: 4000;
                isolation: isolate;
                visibility: hidden;
                opacity: 0;
                transition: all 0.3s ease;
                --glow: none;
                text-shadow: none;
                filter: none;
                font-family: 'Iosevka Custom', monospace;
            }
            .modal-overlay.open { visibility: visible; opacity: 1; }
            .modal {
                background: white;
                padding: 2rem;
                border-radius: 1.5rem;
                width: 90%;
                max-width: 480px;
                box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.3);
                transform: scale(0.9) translateY(20px);
                transition: all 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
                color: #0f172a;
                text-shadow: none;
                --glow: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
            }
            .modal-overlay.open .modal { transform: scale(1) translateY(0); }
            .modal h3 {
                margin-top: 0;
                margin-bottom: 1.5rem;
                font-size: 1.5rem;
                font-weight: 800;
                color: #0f172a;
                letter-spacing: -0.025em;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                text-transform: none;
                text-decoration: none;
            }
            .modal-field { margin-bottom: 1.5rem; }
            .modal-field label {
                display: block;
                font-size: 0.875rem;
                font-weight: 600;
                margin-bottom: 0.5rem;
                color: #475569;
                text-shadow: none;
                text-transform: none;
                text-decoration: none;
            }
            .modal-field input {
                width: 100%;
                padding: 0.875rem;
                border: 1px solid #e2e8f0;
                border-radius: 0.75rem;
                box-sizing: border-box;
                font-size: 1rem;
                background: #f8fafc;
                color: #0f172a;
                transition: all 0.2s;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
            }
            .modal-field input:focus {
                outline: none;
                border-color: #6366f1;
                background: white;
                box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.1);
            }
            .modal-actions {
                display: flex;
                justify-content: flex-end;
                gap: 1rem;
                margin-top: 2rem;
            }
            .modal .btn-primary {
                background: #6366f1;
                color: white;
                border: none;
                padding: 0.75rem 1.5rem;
                cursor: pointer;
                border-radius: 0.75rem;
                font-weight: 600;
                font-size: 0.9375rem;
                transition: all 0.2s;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
            }
            .modal .btn-primary:hover {
                background: #4f46e5;
                transform: translateY(-1px);
                box-shadow: 0 4px 12px rgba(99, 102, 241, 0.3);
            }
            .modal .btn-secondary {
                background: #f1f5f9;
                color: #475569;
                border: 1px solid #e2e8f0;
                padding: 0.75rem 1.5rem;
                cursor: pointer;
                border-radius: 0.75rem;
                font-weight: 600;
                font-size: 0.9375rem;
                transition: all 0.2s;
                text-shadow: none;
                font-family: 'Iosevka Custom', monospace;
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
            }
            .modal .btn-secondary:hover {
                background: #e2e8f0;
                color: #1e293b;
            }
        `;
    }

    injectEditStyles() {
        if (!this.shadowRoot) return;
        if (this.shadowRoot.getElementById('woosh-block-editor-edit-styles')) return;
        const styleEl = document.createElement('style');
        styleEl.id = 'woosh-block-editor-edit-styles';
        styleEl.setAttribute('data-woosh-artifact', 'true');
        styleEl.textContent = this.getEditStylesCss();
        this.shadowRoot.prepend(styleEl);
    }

    removeEditStyles() {
        if (!this.shadowRoot) return;
        const styleEl = this.shadowRoot.getElementById('woosh-block-editor-edit-styles');
        if (styleEl && styleEl.parentNode) {
            styleEl.parentNode.removeChild(styleEl);
        }
    }

    render() {
        this.shadowRoot.innerHTML = `
            <style>
                :host {
                    display: block;
                }
                .textarea-container,
                .btn-add-block,
                .modal-overlay {
                    display: none;
                }
            </style>

            <div class="textarea-container" id="textarea-container" data-woosh-artifact="true">
                <div class="editor-ui" id="editor-toolbar">
                    <div class="editor-breadcrumbs" id="editor-breadcrumbs">
                        <span class="crumb-label">Path:</span>
                        <div class="crumb-trail" id="crumb-trail"></div>
                    </div>
                    <div class="toolbar-main-row">
                        <div class="ui-group">
                            <label for="tag-selector" class="ui-label">Tag:</label>
                            <input type="text" id="tag-selector" placeholder="Tag (e.g., p, div)" value="${this.currentTag}">
                            <button type="button" id="btn-attr" title="Edit Attributes">Attr</button>
                            <button type="button" id="btn-mode-toggle" title="Switch to Markdown editor">MD</button>
                            <button type="button" id="btn-form-editor" title="Open Form Editor">Form Editor</button>
                        </div>
                        <div class="ui-group">
                            <label for="children-selector" class="ui-label">Children:</label>
                            <select id="children-selector" title="Direct Children">
                                <option disabled selected value="">Children...</option>
                            </select>
                        </div>
                        <div class="ui-group">
                            <button type="button" data-cmd="bold" title="Bold"><b>B</b></button>
                            <button type="button" data-cmd="italic" title="Italic"><i>I</i></button>
                            <button type="button" data-cmd="underline" title="Underline"><u>U</u></button>
                        </div>
                        <div class="ui-group">
                            <button type="button" id="btn-link" title="Insert Link">Link</button>
                            <button type="button" id="btn-img" title="Insert Image">Img</button>
                            <button type="button" id="btn-upload-asset" title="Upload Asset" disabled>Upload</button>
                            <button type="button" data-cmd="br" title="Insert BR">&lt;br&gt;</button>
                        </div>
                        <div class="ui-group">
                            <button type="button" id="btn-prev-sibling" title="Edit Previous Sibling">◀</button>
                            <button type="button" id="btn-next-sibling" title="Edit Next Sibling">▶</button>
                            <button type="button" id="btn-up" title="Move Block Up">↑</button>
                            <button type="button" id="btn-down" title="Move Block Down">↓</button>
                        </div>
                        <div class="ui-group">
                             <button type="button" id="btn-copy" title="Copy Block">Copy</button>
                            <button type="button" id="btn-paste" title="Paste Block">Paste</button>
                        </div>
                        <div class="ui-group">
                            <button type="button" id="btn-discard" class="btn-secondary" title="Discard Changes">Discard</button>
                            <button type="button" id="btn-delete" class="btn-danger" title="Delete Block">Delete</button>
                        </div>
                    </div>
                </div>
                <textarea id="main-textarea"></textarea>
                <div class="editor-hint" id="editor-hint">Press ENTER to commit block | SHIFT+ENTER for new line</div>
            </div>

            <slot></slot>
            <button type="button" id="btn-add-block-bottom" class="btn-add-block">+ Add New Block</button>

            <div class="modal-overlay" id="modal-overlay" data-woosh-artifact="true">
                <div class="modal" id="modal-content">
                    <h3 id="modal-title">Edit</h3>
                    <div id="modal-fields"></div>
                    <div class="modal-actions">
                        <button type="button" id="modal-cancel" class="btn-secondary">Cancel</button>
                        <button type="button" id="modal-save" class="btn-primary">Save Changes</button>
                    </div>
                </div>
            </div>
        `;

        // Store references
        this.container = this.shadowRoot.getElementById('textarea-container');
        this.textarea = this.shadowRoot.getElementById('main-textarea');
        this.toolbar = this.shadowRoot.getElementById('editor-toolbar');
        this.crumbTrail = this.shadowRoot.getElementById('crumb-trail');
        this.tagSelector = this.shadowRoot.getElementById('tag-selector');
        this.childrenSelector = this.shadowRoot.getElementById('children-selector');
        this.btnPrevSibling = this.shadowRoot.getElementById('btn-prev-sibling');
        this.btnNextSibling = this.shadowRoot.getElementById('btn-next-sibling');
        this.modalOverlay = this.shadowRoot.getElementById('modal-overlay');
        this.modalTitle = this.shadowRoot.getElementById('modal-title');
        this.modalFields = this.shadowRoot.getElementById('modal-fields');
        this.addBlockBtn = this.shadowRoot.getElementById('btn-add-block-bottom');
        this.btnModeToggle = this.shadowRoot.getElementById('btn-mode-toggle');
        this.btnFormEditor = this.shadowRoot.getElementById('btn-form-editor');
        this.btnUploadAsset = this.shadowRoot.getElementById('btn-upload-asset');
        this.editorHint = this.shadowRoot.getElementById('editor-hint');
    }

    setupEventListeners() {
        if (this.btnModeToggle) {
            this.btnModeToggle.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.toggleEditorMode();
            });
        }

        if (this.btnFormEditor) {
            this.btnFormEditor.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.openInFormEditor();
            });
        }

        // Command buttons
        this.toolbar.querySelectorAll('button[data-cmd]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const cmd = btn.dataset.cmd;
                if (cmd === 'br') {
                    this.insertAtCursor('<br>\n');
                } else {
                    const tag = cmd === 'bold' ? 'b' : (cmd === 'italic' ? 'i' : 'u');
                    this.toggleFormat(tag);
                }
            });
        });

        // Link button
        this.container.querySelector('#btn-link').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.handleLinkAction();
        });

        this.container.querySelector('#btn-img').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.handleImageAction();
        });

        this.btnUploadAsset?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.openAssetUploader();
        });

        this.container.querySelector('#btn-copy').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.copyBlock();
        });

        this.container.querySelector('#btn-paste').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.pasteBlock();
        });

        this.container.querySelector('#btn-attr').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.editAttributes();
        });

        this.container.querySelector('#btn-delete').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.deleteBlock();
        });

        // Prev / Next sibling buttons
        if (this.btnPrevSibling) {
            this.btnPrevSibling.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!this.activeElement || this.activeElement === this) return;
                const prev = this.getPreviousSiblingElement(this.activeElement);
                if (prev) {
                    this.commitBlock(false);
                    this.startEditing(prev);
                }
            });
        }

        if (this.btnNextSibling) {
            this.btnNextSibling.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!this.activeElement || this.activeElement === this) return;
                const next = this.getNextSiblingElement(this.activeElement);
                if (next) {
                    this.commitBlock(false);
                    this.startEditing(next);
                }
            });
        }

        // Move Up button
        this.container.querySelector('#btn-up').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.moveUp();
        });

        // Move Down button
        this.container.querySelector('#btn-down').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.moveDown();
        });

        // Children selector
        if (this.childrenSelector) {
            this.childrenSelector.addEventListener('change', (e) => {
                const selectedKey = e.target.value;
                if (!selectedKey) return;

                const item = this._childrenMap ? this._childrenMap.get(selectedKey) : null;
                if (!item) return;

                const currentEditingEl = this.activeElement;
                const committed = this.commitBlock(false);

                let targetChild = null;
                const containerEl = committed || currentEditingEl;
                if (containerEl && containerEl.children && containerEl.children[item.index]) {
                    targetChild = containerEl.children[item.index];
                } else if (item.element && item.element.isConnected) {
                    targetChild = item.element;
                }

                if (targetChild) {
                    this.startEditing(targetChild);
                }
            });
        }

        // Discard button
        this.container.querySelector('#btn-discard').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.discardChanges();
        });

        // Add block bottom button
        this.shadowRoot.getElementById('btn-add-block-bottom').addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.showTextarea();
        });

        // Tag selector
        this.tagSelector.addEventListener('input', (e) => {
            this.currentTag = e.target.value.trim();
            if (!this.currentTag) {
                this.currentTag = this.defaultTag;
            }
            if (this.currentTag === 'img') {
                this.handleImageAction();
            }
            this.updateBreadcrumbs();
            this.updateChildrenDropdown();
        });

        // Textarea COMMIT (CR) and CANCEL (ESC)
        this.textarea.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                this.commitBlock();
            } else if (this.editorMode !== 'markdown' && e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                this.commitBlock();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.discardChanges();
            }
        });

        // Keyboard Shortcuts
        if (this._onWindowKeydown) {
            window.removeEventListener('keydown', this._onWindowKeydown);
        }
        this._onWindowKeydown = (e) => {
            if (!this._editable) return;

            if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
                e.preventDefault();
                if (e.shiftKey) {
                    this.redo();
                } else {
                    this.undo();
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'y') {
                e.preventDefault();
                this.redo();
            }
        };
        window.addEventListener('keydown', this._onWindowKeydown);

        if (!this._hostClickListenerBound) {
            this._hostClickListenerBound = true;
            this.addEventListener('click', (e) => {
                // Guard: only allow editing when editable is true
                if (!this._editable) return;

                const target = e.target;
                if (target === this || this.container.contains(target)) return;

                // Defer to an actively open FormEditor if user clicks inside the form it is editing
                const openFormEditor = document.querySelector('form-editor[open]');
                if (openFormEditor && openFormEditor.activeForm && openFormEditor.activeForm.contains(target)) {
                    return;
                }

                // Find the closest element that is a direct child of editRoot
                let blockEl = target;
                while (blockEl && blockEl.parentElement !== this.editRoot) {
                    blockEl = blockEl.parentElement;
                }

                if (blockEl && blockEl !== this.container && blockEl !== this.modalOverlay) {
                    e.preventDefault();
                    this.startEditing(blockEl);
                }
            });
        }

        // Modal actions
        this.shadowRoot.getElementById('modal-cancel').addEventListener('click', () => this.closeModal());
        this.shadowRoot.getElementById('modal-save').addEventListener('click', () => this.saveModal());
    }

    ensureInitialTextarea() {
        if (!this.activeElement) {
            this.showTextarea();
        }
    }

    stripBlockIndentation(rawHtml) {
        if (!rawHtml || typeof rawHtml !== 'string') {
            return { text: rawHtml || '', indentState: null };
        }

        let prefixNewline = false;
        let newlineChar = '\n';
        let suffixNewline = false;
        let suffixIndent = '';

        let content = rawHtml;
        if (content.startsWith('\r\n')) {
            prefixNewline = true;
            newlineChar = '\r\n';
            content = content.slice(2);
        } else if (content.startsWith('\n')) {
            prefixNewline = true;
            newlineChar = '\n';
            content = content.slice(1);
        }

        const trailingMatch = content.match(/(\r?\n)([ \t]*)$/);
        if (trailingMatch) {
            suffixNewline = true;
            suffixIndent = trailingMatch[2];
            content = content.slice(0, trailingMatch.index);
        }

        const lines = content.split(/\r?\n/);
        const nonBlankLines = lines.filter(l => l.trim().length > 0);

        if (nonBlankLines.length === 0) {
            return { text: rawHtml, indentState: null };
        }

        const firstMatch = nonBlankLines[0].match(/^[ \t]+/);
        if (!firstMatch) {
            return { text: rawHtml, indentState: null };
        }

        const firstWhitespaceType = firstMatch[0][0]; // ' ' or '\t'
        if (firstMatch[0].includes(' ') && firstMatch[0].includes('\t')) {
            return { text: rawHtml, indentState: null };
        }

        let commonIndent = firstMatch[0];

        for (let i = 1; i < nonBlankLines.length; i++) {
            const line = nonBlankLines[i];
            const match = line.match(/^[ \t]+/);
            if (!match) {
                return { text: rawHtml, indentState: null };
            }
            const indent = match[0];
            if (indent.includes(' ') && indent.includes('\t')) {
                return { text: rawHtml, indentState: null };
            }
            if (indent[0] !== firstWhitespaceType) {
                return { text: rawHtml, indentState: null };
            }

            let j = 0;
            while (j < commonIndent.length && j < indent.length && commonIndent[j] === indent[j]) {
                j++;
            }
            commonIndent = commonIndent.slice(0, j);
            if (!commonIndent) {
                return { text: rawHtml, indentState: null };
            }
        }

        if (!commonIndent) {
            return { text: rawHtml, indentState: null };
        }

        const strippedLines = lines.map(line => {
            if (line.startsWith(commonIndent)) {
                return line.slice(commonIndent.length);
            }
            return line.trim() === '' ? '' : line;
        });

        return {
            text: strippedLines.join('\n'),
            indentState: {
                indent: commonIndent,
                prefixNewline,
                newlineChar,
                suffixNewline,
                suffixIndent
            }
        };
    }

    applyBlockIndentation(text, indentState) {
        if (!text || !text.trim()) {
            return '';
        }
        if (!indentState || !indentState.indent) {
            return text.trim();
        }
        const { indent, prefixNewline, newlineChar = '\n', suffixNewline, suffixIndent } = indentState;
        const lines = text.split(/\r?\n/);
        const indentedLines = lines.map(line => {
            if (line.trim().length === 0) {
                return '';
            }
            return indent + line;
        });

        let result = indentedLines.join(newlineChar);
        if (prefixNewline) {
            result = newlineChar + result;
        }
        if (suffixNewline) {
            result = result + newlineChar + (suffixIndent || '');
        }
        return result;
    }

    toggleEditorMode() {
        if (!this.textarea) return;

        if (this.editorMode === 'html') {
            // Switch from HTML to Markdown
            this.editorMode = 'markdown';
            if (this.textarea.value) {
                this.textarea.value = htmlToMarkdown(this.textarea.value);
            }
            if (this.btnModeToggle) {
                this.btnModeToggle.textContent = 'HTML';
                this.btnModeToggle.title = 'Switch to HTML editor';
                this.btnModeToggle.classList.add('mode-active');
            }
            if (this.editorHint) {
                this.editorHint.textContent = 'Press CTRL+ENTER to commit Markdown | ENTER for new line';
            }
        } else {
            // Switch from Markdown to HTML
            this.editorMode = 'html';
            if (this.textarea.value) {
                this.textarea.value = markdownToHtml(this.textarea.value);
            }
            if (this.btnModeToggle) {
                this.btnModeToggle.textContent = 'MD';
                this.btnModeToggle.title = 'Switch to Markdown editor';
                this.btnModeToggle.classList.remove('mode-active');
            }
            if (this.editorHint) {
                this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line';
            }
        }
        this.textarea.focus();
    }

    prepareMarkdownCommit(compiledHtml, currentTag) {
        if (!compiledHtml) return { tag: currentTag, html: '' };

        const temp = document.createElement('div');
        temp.innerHTML = compiledHtml.trim();
        const children = Array.from(temp.children);

        if (children.length === 1) {
            const child = children[0];
            const childTag = child.tagName.toLowerCase();
            // If currentTag matches the compiled single child tag, unwrap it to avoid <p><p>...</p></p>
            if (currentTag.toLowerCase() === childTag) {
                return { tag: currentTag, html: child.innerHTML };
            }
            // If user typed a heading (#) while editing a p or another heading
            if (/^h[1-6]$/.test(childTag) && (currentTag === 'p' || /^h[1-6]$/.test(currentTag))) {
                return { tag: childTag, html: child.innerHTML };
            }
            // If currentTag is container, keep the child wrapper
            if (currentTag === 'div' || currentTag === 'section' || currentTag === 'article' || currentTag === 'main') {
                return { tag: currentTag, html: compiledHtml };
            }
            return { tag: childTag, html: child.innerHTML };
        } else if (children.length > 1) {
            // Multiple top-level blocks produced by markdown
            // If currentTag is a simple text element (p, h1-6), upgrade container to div
            if (/^(p|h[1-6])$/i.test(currentTag)) {
                return { tag: 'div', html: compiledHtml };
            }
        }
        return { tag: currentTag, html: compiledHtml };
    }

    showTextarea(content = '', targetEl = null) {
        // If we were editing something else, commit it first
        if (this.activeElement && this.activeElement !== targetEl) {
            this.commitBlock(false);
        }

        // Remove old highlight if any
        if (this.activeElement && this.activeElement !== this) {
            this.activeElement.classList.remove('woosh-editing-target');
        }

        // Reset to HTML mode by default upon opening any block
        this.editorMode = 'html';
        if (this.btnModeToggle) {
            this.btnModeToggle.textContent = 'MD';
            this.btnModeToggle.title = 'Switch to Markdown editor';
            this.btnModeToggle.classList.remove('mode-active');
        }
        if (this.editorHint) {
            this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line';
        }

        this.activeElement = targetEl;
        this.isNewBlock = !targetEl;
        this._editingAttrs = new Map();

        if (targetEl) {
            // Keep the active element in view with highlighted active outline (unless it's the editor root itself)
            if (targetEl !== this) {
                targetEl.classList.add('woosh-editing-target');
            }

            // In-memory copy: tag, content, attributes
            this.currentTag = targetEl.tagName.toLowerCase();
            this.tagSelector.value = this.currentTag;

            // Disallow renaming the host custom element itself
            if (targetEl === this) {
                this.tagSelector.disabled = true;
                this.tagSelector.title = "Root block-editor tag cannot be renamed";
                const { text, indentState } = this.stripBlockIndentation(this.innerHTML);
                this.textarea.value = text;
                this._indentState = indentState;
            } else {
                this.tagSelector.disabled = false;
                this.tagSelector.title = "Tag (e.g., p, div, custom-element)";
                const { text, indentState } = this.stripBlockIndentation(targetEl.innerHTML);
                this.textarea.value = text;
                this._indentState = indentState;
            }

            Array.from(targetEl.attributes).forEach(attr => {
                if (attr.name !== 'style' && !attr.name.startsWith('data-woosh')) {
                    if (attr.name === 'class') {
                        const clean = attr.value.split(/\s+/).filter(c => c && !c.startsWith('woosh')).join(' ');
                        if (clean) this._editingAttrs.set('class', clean);
                    } else {
                        this._editingAttrs.set(attr.name, attr.value);
                    }
                }
            });

            this.editRoot = (targetEl === this) ? this : (targetEl.parentElement || this);
        } else {
            // New block at the end
            this.textarea.value = '';
            this._indentState = null;
            this.defaultTag = this.getAppropriateChildTag(this.editRoot);
            this.tagSelector.disabled = false;
            this.tagSelector.title = "Tag (e.g., p, div, custom-element)";
            this.tagSelector.value = this.defaultTag;
            this.currentTag = this.defaultTag;
        }

        this.updateBreadcrumbs();
        this.updateChildrenDropdown();
        this.updateSiblingButtons();
        this.updateFormEditorButtonState();

        // Reveal container within Shadow DOM and position adjacent to block
        this.container.style.display = 'block';
        this.positionEditor(targetEl);

        setTimeout(() => this.textarea.focus(), 10);
    }

    positionEditor(targetEl = null) {
        if (!this.container) return;

        const offsetParent = this.container.offsetParent;
        const isHostOffsetParent = offsetParent === this;
        const hasPositionedParent =
            offsetParent &&
            offsetParent !== document.documentElement &&
            (offsetParent !== document.body || getComputedStyle(document.body).position !== 'static');

        const refRect = hasPositionedParent
            ? {
                top: offsetParent.getBoundingClientRect().top + offsetParent.clientTop,
                left: offsetParent.getBoundingClientRect().left + offsetParent.clientLeft
            }
            : {
                top: -window.scrollY,
                left: -window.scrollX
            };

        let leftPx = 0;
        let widthCss = '100%';
        if (!isHostOffsetParent) {
            const areaEl = this.getBoundingClientRect().width > 0
                ? this
                : (this.parentElement || targetEl || document.documentElement);
            const areaRect = areaEl.getBoundingClientRect();
            leftPx = Math.max(0, areaRect.left - refRect.left);
            if (areaRect.width > 0) {
                widthCss = `${areaRect.width}px`;
            }
        }

        if (!targetEl) {
            // Position for new block at the end of editRoot
            const lastChild = this.editRoot.lastElementChild;
            if (lastChild && lastChild.isConnected) {
                const lastRect = lastChild.getBoundingClientRect();
                const top = Math.max(0, lastRect.bottom - refRect.top + 10);
                this.container.style.top = `${top}px`;
            } else {
                const hostTop = this.getBoundingClientRect().height > 0
                    ? this.getBoundingClientRect().top
                    : (this.parentElement ? this.parentElement.getBoundingClientRect().top : 0);
                this.container.style.top = `${Math.max(0, hostTop - refRect.top)}px`;
            }
            this.container.style.left = `${leftPx}px`;
            this.container.style.width = widthCss;
            return;
        }

        const elRect = targetEl.getBoundingClientRect();
        const containerHeight = this.container.offsetHeight || 260;

        const spaceBelowViewport = window.innerHeight - elRect.bottom;
        const spaceAboveViewport = elRect.top;

        let targetTop;
        // Position directly below if there's room, otherwise directly above
        if (spaceBelowViewport >= containerHeight + 20 || spaceBelowViewport >= spaceAboveViewport) {
            targetTop = (elRect.bottom - refRect.top) + 8;
        } else {
            targetTop = (elRect.top - refRect.top) - containerHeight - 8;
        }

        this.container.style.top = `${Math.max(0, targetTop)}px`;
        this.container.style.left = `${leftPx}px`;
        this.container.style.width = widthCss;

        this.container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    hideTextarea() {
        if (this.container) {
            this.container.style.display = 'none';
        }
        if (this.activeElement) {
            this.activeElement.classList.remove('woosh-editing-target');
            if (this.activeElement.classList.length === 0) {
                this.activeElement.removeAttribute('class');
            }
        }
        this.activeElement = null;
        this.isNewBlock = true;
        this._editingAttrs = new Map();
        this._indentState = null;
        this.editorMode = 'html';
        if (this.btnModeToggle) {
            this.btnModeToggle.textContent = 'MD';
            this.btnModeToggle.title = 'Switch to Markdown editor';
            this.btnModeToggle.classList.remove('mode-active');
        }
        if (this.editorHint) {
            this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line';
        }
        this.updateFormEditorButtonState();
    }

    findActiveForm() {
        const candidates = [this.activeElement, this.editRoot].filter(
            (el) => el && el !== this && el instanceof Element
        );
        for (const el of candidates) {
            const form = el.tagName?.toLowerCase() === 'form' ? el : el.closest('form');
            if (form && this.contains(form)) {
                return form;
            }
        }
        return null;
    }

    updateFormEditorButtonState() {
        if (!this.btnFormEditor) return;
        const activeForm = this.findActiveForm();
        this.btnFormEditor.classList.toggle('active', Boolean(activeForm));
        this.btnFormEditor.title = activeForm
            ? 'Edit this form in Form Editor'
            : 'Open Form Editor (choose a form on page)';
    }

    openInFormEditor() {
        const preCommitForm = this.findActiveForm();
        let targetForm = preCommitForm;

        if (this.container && this.container.style.display !== 'none') {
            const committed = this.commitBlock(false);
            if (committed && committed instanceof Element) {
                const postCommitForm = committed.tagName?.toLowerCase() === 'form'
                    ? committed
                    : committed.closest('form');
                if (postCommitForm && this.contains(postCommitForm)) {
                    targetForm = postCommitForm;
                }
            }
            if (!targetForm && preCommitForm && preCommitForm.isConnected) {
                targetForm = preCommitForm;
            }
        }

        if (targetForm) {
            if (!targetForm.hasAttribute('data-woosh-form')) {
                targetForm.setAttribute('data-woosh-form', '');
                this.pushSnapshot();
                this.dispatchEvent(new Event('input', { bubbles: true }));
            }
            document.querySelectorAll('form[data-woosh-form-target]').forEach((f) => {
                if (f !== targetForm) f.removeAttribute('data-woosh-form-target');
            });
            targetForm.setAttribute('data-woosh-form-target', '');
        }

        let formEditor = document.querySelector('form-editor');
        if (!formEditor) {
            formEditor = document.createElement('form-editor');
            formEditor.setAttribute('data-woosh-artifact', 'true');
            document.body.appendChild(formEditor);
        }

        if (typeof formEditor.open === 'function') {
            formEditor.open(targetForm || null);
        } else {
            document.dispatchEvent(
                new CustomEvent('woosh:open-form-editor', { detail: { form: targetForm || null } })
            );
        }

        if (!formEditor.hasAttribute('data-woosh-artifact')) {
            formEditor.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    commitBlock(startNew = true) {
        if (!this.container || this.container.style.display === 'none') {
            return null;
        }

        let rawText = this.textarea ? this.textarea.value : '';

        if (!rawText.trim() && this.isNewBlock && this.currentTag !== 'img') {
            this.hideTextarea();
            return null;
        }

        if (this.editorMode === 'markdown') {
            const compiled = markdownToHtml(rawText);
            const prepared = this.prepareMarkdownCommit(compiled, this.currentTag);
            rawText = prepared.html;
            if (prepared.tag && prepared.tag !== this.currentTag && this.activeElement !== this) {
                this.currentTag = prepared.tag;
                if (this.tagSelector) {
                    this.tagSelector.value = this.currentTag;
                }
            }
        }

        const content = this.applyBlockIndentation(rawText, this._indentState);

        // Commit changes when editing the outermost block-editor itself
        if (this.activeElement === this) {
            this.innerHTML = content;
            const currentNames = Array.from(this.attributes)
                .map(a => a.name)
                .filter(n => n !== 'style' && !n.startsWith('data-woosh') && n !== 'editable');
            currentNames.forEach(n => {
                if (this._editingAttrs && !this._editingAttrs.has(n)) {
                    this.removeAttribute(n);
                }
            });
            if (this._editingAttrs) {
                this._editingAttrs.forEach((val, key) => {
                    this.setAttribute(key, val);
                });
            }
            this.hideTextarea();
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
            return this;
        }

        let newEl;
        if (this.isNewBlock) {
            try {
                newEl = document.createElement(this.currentTag);
            } catch (e) {
                console.warn(`Invalid tag name "${this.currentTag}", falling back to div`, e);
                newEl = document.createElement('div');
            }
            if (this._editingAttrs) {
                this._editingAttrs.forEach((val, key) => {
                    newEl.setAttribute(key, val);
                });
            }
            newEl.innerHTML = content;
            this.editRoot.appendChild(newEl);
        } else if (this.activeElement) {
            const oldTag = this.activeElement.tagName.toLowerCase();
            if (oldTag !== this.currentTag) {
                try {
                    newEl = document.createElement(this.currentTag);
                } catch (e) {
                    console.warn(`Invalid tag name "${this.currentTag}", falling back to div`, e);
                    newEl = document.createElement('div');
                }
                if (this._editingAttrs) {
                    this._editingAttrs.forEach((val, key) => {
                        newEl.setAttribute(key, val);
                    });
                }
                newEl.innerHTML = content;
                if (this.activeElement.classList.contains('woosh-entered')) {
                    newEl.classList.add('woosh-entered');
                }
                this.activeElement.replaceWith(newEl);
            } else {
                newEl = this.activeElement;
                newEl.innerHTML = content;
                const currentNames = Array.from(newEl.attributes)
                    .map(a => a.name)
                    .filter(n => n !== 'style' && !n.startsWith('data-woosh'));
                currentNames.forEach(n => {
                    if (this._editingAttrs && !this._editingAttrs.has(n)) {
                        newEl.removeAttribute(n);
                    }
                });
                if (this._editingAttrs) {
                    this._editingAttrs.forEach((val, key) => {
                        newEl.setAttribute(key, val);
                    });
                }
            }
        } else {
            this.hideTextarea();
            return null;
        }

        newEl.classList.remove('woosh-editing-target');
        if (newEl.classList.length === 0) {
            newEl.removeAttribute('class');
        }

        this.hideTextarea();

        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.pushSnapshot();

        if (startNew) {
            const isLast = !newEl.nextElementSibling;
            if (isLast) {
                this.showTextarea();
            } else {
                newEl.focus();
            }
        }

        return newEl;
    }

    startEditing(el) {
        if (el.tagName.toLowerCase() === 'img') {
            this.activeElement = el;
            this.handleImageAction(el);
        } else {
            this.showTextarea(el.innerHTML, el);
        }
    }

    editAttributes() {
        if (!this.activeElement && !this.isNewBlock) return;
        if (!this._editingAttrs) this._editingAttrs = new Map();

        const renderAttrList = () => {
            const currentAttrs = Array.from(this._editingAttrs.entries());
            this.modalFields.innerHTML = `
                <div id="attr-list-container" style="max-height: 300px; overflow-y: auto; padding-right: 0.5rem;">
                    ${currentAttrs.length === 0 ? '<p style="color: #64748b; text-align: center; margin: 1rem 0;">No attributes set.</p>' : ''}
                    ${currentAttrs.map(([name, val]) => `
                        <div class="attr-row">
                            <input type="text" class="attr-key" value="${escapeHtml(name)}" placeholder="Key">
                            <input type="text" class="attr-val" value="${escapeHtml(val)}" placeholder="Value">
                            <button type="button" class="btn-attr-remove" data-key="${escapeHtml(name)}" style="color: #ef4444; font-weight: bold; border: none; background: none; font-size: 1.25rem; cursor: pointer;" title="Remove Attribute">×</button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" id="btn-add-attr-row" class="btn-secondary" style="width: 100%; margin-top: 1rem;">+ Add Attribute</button>
            `;

            this.modalFields.querySelectorAll('.btn-attr-remove').forEach(btn => {
                btn.onclick = () => {
                    const key = btn.dataset.key;
                    this._editingAttrs.delete(key);
                    renderAttrList();
                };
            });

            this.modalFields.querySelector('#btn-add-attr-row').onclick = () => {
                const key = prompt('Attribute name:');
                if (key) {
                    this._editingAttrs.set(key, '');
                    renderAttrList();
                }
            };
        };

        this.openModal('Block Attributes', [], () => {
            const rows = this.modalFields.querySelectorAll('.attr-row');
            this._editingAttrs.clear();
            rows.forEach(row => {
                const key = row.querySelector('.attr-key').value.trim();
                const val = row.querySelector('.attr-val').value;
                if (key && key !== 'style') {
                    this._editingAttrs.set(key, val);
                }
            });
        });

        renderAttrList();
    }

    // --- Block Actions ---
    copyBlock() {
        let raw = this.textarea ? this.textarea.value : '';
        if (this.editorMode === 'markdown') {
            raw = markdownToHtml(raw);
        }
        const content = this.applyBlockIndentation(raw, this._indentState);
        if (this.isNewBlock) {
            this.clipboard = {
                tag: this.currentTag,
                content: content,
                attrs: new Map(this._editingAttrs || [])
            };
        } else if (this.activeElement) {
            this.clipboard = {
                tag: (this.activeElement === this) ? 'div' : (this.currentTag || this.activeElement.tagName.toLowerCase()),
                content: content,
                attrs: new Map(this._editingAttrs || [])
            };
        }
        console.log('Block copied to clipboard', this.clipboard);
    }

    pasteBlock() {
        if (!this.clipboard) return;

        const newEl = document.createElement(this.clipboard.tag);
        newEl.innerHTML = this.clipboard.content;
        if (this.clipboard.attrs) {
            this.clipboard.attrs.forEach((val, key) => {
                newEl.setAttribute(key, val);
            });
        }

        if (this.isNewBlock || this.activeElement === this) {
            this.editRoot.appendChild(newEl);
        } else if (this.activeElement) {
            this.activeElement.after(newEl);
        }

        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.pushSnapshot();

        this.textarea.focus();
    }

    deleteBlock() {
        if (this.activeElement === this) {
            if (!confirm('Clear all content in this editor?')) return;
            this.innerHTML = '';
            this.textarea.value = '';
            this.hideTextarea();
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
            return;
        }

        if (!confirm('Delete this block?')) return;
        if (this.isNewBlock) {
            this.textarea.value = '';
            this.textarea.focus();
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
        } else if (this.activeElement) {
            const elToDelete = this.activeElement;
            const parent = elToDelete.parentElement || this.editRoot;

            this.hideTextarea();
            elToDelete.remove();

            if (elToDelete.classList.contains('woosh-entered')) {
                if (!this.querySelector('.woosh-entered')) {
                    this.classList.remove('has-entered-element');
                }
                if (parent !== this && !parent.querySelector('.woosh-entered')) {
                    parent.classList.remove('woosh-has-entered-child');
                }
            }

            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();

            this.showTextarea();
        }
    }

    moveUp() {
        if (this.isNewBlock || !this.activeElement || this.activeElement === this) return;

        const parent = this.activeElement.parentElement || this.editRoot;
        const prev = this.activeElement.previousElementSibling;

        if (prev) {
            parent.insertBefore(this.activeElement, prev);
            this.positionEditor(this.activeElement);
            this.activeElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
            this.updateSiblingButtons();
            this.textarea.focus();
        }
    }

    moveDown() {
        if (this.isNewBlock || !this.activeElement || this.activeElement === this) return;

        const parent = this.activeElement.parentElement || this.editRoot;
        const next = this.activeElement.nextElementSibling;

        if (next) {
            parent.insertBefore(next, this.activeElement);
            this.positionEditor(this.activeElement);
            this.activeElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
            this.updateSiblingButtons();
            this.textarea.focus();
        }
    }

    getAppropriateChildTag(parentEl) {
        if (!parentEl || parentEl === this) return 'p';
        const tag = parentEl.tagName ? parentEl.tagName.toLowerCase() : '';
        if (tag.includes('-')) return 'p';
        const inlineOrPhrasingTags = [
            'span', 'a', 'b', 'i', 'strong', 'em', 'small', 'u', 's', 'sub', 'sup',
            'mark', 'code', 'time', 'label', 'cite', 'q', 'abbr', 'dfn', 'kbd',
            'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'
        ];
        if (['ul', 'ol'].includes(tag)) return 'li';
        if (['table', 'tbody', 'thead', 'tfoot'].includes(tag)) return 'tr';
        if (tag === 'tr') return 'td';
        if (tag === 'dl') return 'dd';
        if (inlineOrPhrasingTags.includes(tag)) return 'span';
        return 'p';
    }

    isVoidTag(tagName) {
        return ['img', 'br', 'hr', 'input', 'wbr', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track'].includes((tagName || '').toLowerCase());
    }

    getElementSnippet(el) {
        if (!el) return '';
        if (el === this) return 'Editor Root';
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'img') {
            const alt = el.getAttribute('alt');
            const src = el.getAttribute('src');
            return alt ? `alt: "${alt.slice(0, 20)}"` : (src ? src.split('/').pop() : 'image');
        }
        const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text) {
            const id = el.id ? `#${el.id}` : '';
            const cls = (el.className && typeof el.className === 'string')
                ? `.${el.className.trim().split(/\s+/).filter(c => !c.startsWith('woosh')).join('.')}`
                : '';
            return (id || cls) ? `${id}${cls}` : '(empty)';
        }
        return text.length > 25 ? `${text.slice(0, 25)}…` : text;
    }

    getElementTagAndClass(el) {
        if (!el) return '';
        if (el === this) return 'block-editor';
        const tag = el.tagName ? el.tagName.toLowerCase() : 'element';
        if (el.id) {
            return `${tag}#${el.id}`;
        }
        if (el.className && typeof el.className === 'string') {
            const firstClass = el.className.trim().split(/\s+/).filter(c => !c.startsWith('woosh'))[0];
            if (firstClass) {
                return `${tag}.${firstClass}`;
            }
        }
        return tag;
    }

    updateBreadcrumbs() {
        if (!this.crumbTrail) return;
        this.crumbTrail.innerHTML = '';

        const targetEl = this.activeElement;

        // Ancestors up to block-editor
        const ancestors = [];
        if (targetEl !== this) {
            let curr = targetEl ? targetEl.parentElement : this.editRoot;
            while (curr && curr !== this && this.contains(curr)) {
                ancestors.unshift(curr);
                curr = curr.parentElement;
            }
            ancestors.unshift(this);
        }

        ancestors.forEach((anc) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'crumb-btn';
            btn.textContent = this.getElementTagAndClass(anc);
            btn.title = `Edit parent: ${this.getElementTagAndClass(anc)}`;
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.commitBlock(false);
                if (anc === this) {
                    this.editRoot = this;
                    this.startEditing(this);
                } else {
                    this.startEditing(anc);
                }
            });
            this.crumbTrail.appendChild(btn);

            const sep = document.createElement('span');
            sep.className = 'crumb-separator';
            sep.textContent = '›';
            this.crumbTrail.appendChild(sep);
        });

        // Current element
        const currentSpan = document.createElement('span');
        currentSpan.className = 'crumb-current';
        if (targetEl === this) {
            currentSpan.textContent = 'block-editor';
            currentSpan.title = 'Root block-editor element';
        } else if (targetEl) {
            currentSpan.textContent = this.getElementTagAndClass(targetEl);
            currentSpan.title = 'Current editing element';
        } else {
            currentSpan.textContent = `${this.currentTag} (new)`;
        }
        this.crumbTrail.appendChild(currentSpan);
    }

    updateChildrenDropdown() {
        if (!this.childrenSelector) return;
        this.childrenSelector.innerHTML = '';
        this._childrenMap = new Map();

        const targetEl = this.activeElement;

        const defaultOpt = document.createElement('option');
        defaultOpt.value = '';
        defaultOpt.disabled = true;
        defaultOpt.selected = true;

        if (!targetEl || !targetEl.children) {
            defaultOpt.textContent = 'No children';
            this.childrenSelector.appendChild(defaultOpt);
            this.childrenSelector.disabled = true;
            this.childrenSelector.style.opacity = '0.6';
            this.childrenSelector.style.cursor = 'not-allowed';
            return;
        }

        const validChildren = Array.from(targetEl.children).filter(
            c => c !== this.container && c !== this.modalOverlay
        );

        if (validChildren.length === 0) {
            defaultOpt.textContent = 'No children';
            this.childrenSelector.appendChild(defaultOpt);
            this.childrenSelector.disabled = true;
            this.childrenSelector.style.opacity = '0.6';
            this.childrenSelector.style.cursor = 'not-allowed';
            return;
        }

        this.childrenSelector.disabled = false;
        this.childrenSelector.style.opacity = '1';
        this.childrenSelector.style.cursor = 'pointer';

        defaultOpt.textContent = `Children (${validChildren.length})...`;
        this.childrenSelector.appendChild(defaultOpt);

        validChildren.forEach((child, idx) => {
            const key = `child_${idx}`;
            this._childrenMap.set(key, { element: child, index: idx });
            const opt = document.createElement('option');
            opt.value = key;
            const childTag = child.tagName ? child.tagName.toLowerCase() : 'element';
            const snippet = this.getElementSnippet(child);
            opt.textContent = `▼ ${childTag} - ${snippet}`;
            this.childrenSelector.appendChild(opt);
        });
    }

    getPreviousSiblingElement(el) {
        if (!el) return null;
        let prev = el.previousElementSibling;
        while (prev && (prev === this.container || prev === this.modalOverlay)) {
            prev = prev.previousElementSibling;
        }
        return prev;
    }

    getNextSiblingElement(el) {
        if (!el) return null;
        let next = el.nextElementSibling;
        while (next && (next === this.container || next === this.modalOverlay)) {
            next = next.nextElementSibling;
        }
        return next;
    }

    updateSiblingButtons() {
        if (!this.btnPrevSibling || !this.btnNextSibling) return;
        const targetEl = this.activeElement;

        const hasPrev = !!(targetEl && targetEl !== this && this.getPreviousSiblingElement(targetEl));
        const hasNext = !!(targetEl && targetEl !== this && this.getNextSiblingElement(targetEl));

        this.btnPrevSibling.disabled = !hasPrev;
        this.btnPrevSibling.style.opacity = hasPrev ? '1' : '0.4';
        this.btnPrevSibling.style.cursor = hasPrev ? 'pointer' : 'not-allowed';

        this.btnNextSibling.disabled = !hasNext;
        this.btnNextSibling.style.opacity = hasNext ? '1' : '0.4';
        this.btnNextSibling.style.cursor = hasNext ? 'pointer' : 'not-allowed';
    }

    discardChanges() {
        this.hideTextarea();
    }

    insertAtCursor(text) {
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        this.textarea.value = val.substring(0, start) + text + val.substring(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + text.length;
        this.textarea.focus();
    }

    toggleFormat(tag) {
        let openTag = `<${tag}>`;
        let closeTag = `</${tag}>`;
        if (this.editorMode === 'markdown') {
            if (tag === 'b') {
                openTag = '**';
                closeTag = '**';
            } else if (tag === 'i') {
                openTag = '*';
                closeTag = '*';
            }
        }
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        const selectedText = val.substring(start, end);

        // Case 1: No selection. Insert empty tags and place cursor inside.
        if (start === end) {
            const newText = openTag + closeTag;
            this.textarea.setRangeText(newText, start, end, 'end');
            // Move cursor back to be inside the tags
            this.textarea.selectionStart = start + openTag.length;
            this.textarea.selectionEnd = start + openTag.length;
        }
        // Case 2: Selection IS wrapping tags (e.g. <b>text</b> selected) -> Unwrap
        else if (selectedText.startsWith(openTag) && selectedText.endsWith(closeTag)) {
            const innerText = selectedText.substring(openTag.length, selectedText.length - closeTag.length);
            this.textarea.setRangeText(innerText, start, end, 'select');
        }
        // Case 3: Selection surrounds tags (e.g. tags are OUTSIDE selection: <b>[text]</b>) -> Unwrap surrounding
        else if (
            val.substring(start - openTag.length, start) === openTag &&
            val.substring(end, end + closeTag.length) === closeTag
        ) {
            const innerText = selectedText;
            // Remove the start tag
            this.textarea.setRangeText('', start - openTag.length, start, 'preserve');
            // Remove the end tag (positions shifted by removal of start tag? No, setRangeText handles replacement)
            // Wait, if I do two setRangeText calls, indices shift. Better to do one big replace.

            const before = val.substring(0, start - openTag.length);
            const after = val.substring(end + closeTag.length);
            this.textarea.value = before + innerText + after;

            // Restore selection
            this.textarea.setSelectionRange(start - openTag.length, end - openTag.length);
        }
        // Case 4: Selection is plain text -> Wrap
        else {
            this.textarea.setRangeText(openTag + selectedText + closeTag, start, end, 'select');
        }

        this.textarea.focus();
    }

    // --- Modal Logic ---
    openModal(title, fields, onSave) {
        this.injectEditStyles();
        this.modalTitle.textContent = title;
        this.modalFields.innerHTML = fields.map(f => `
            <div class="modal-field">
                <label>${escapeHtml(f.label)}${f.required ? ' <span style="color:#dc2626">*</span>' : ''}</label>
                <input type="${escapeHtml(f.type || 'text')}" id="modal-input-${escapeHtml(f.id)}" value="${escapeHtml(f.value || '')}"${f.required ? ' required aria-required="true"' : ''}>
                ${f.required ? '<span class="modal-field-error" id="error-' + escapeHtml(f.id) + '" style="color:#dc2626;font-size:0.75rem;display:none" role="alert"></span>' : ''}
            </div>
        `).join('');

        this.modalOverlay.classList.add('open');
        this.onModalSave = onSave;

        const firstInput = this.modalFields.querySelector('input');
        if (firstInput) setTimeout(() => firstInput.focus(), 100);
    }

    saveModal() {
        const fields = Array.from(this.shadowRoot.querySelectorAll('[id^="modal-input-"]'));
        const data = {};
        let hasError = false;

        // Clear previous errors
        this.shadowRoot.querySelectorAll('.modal-field-error').forEach(el => {
            el.style.display = 'none';
            el.textContent = '';
        });

        fields.forEach(f => {
            const id = f.id.replace('modal-input-', '');
            data[id] = f.value;

            // Validate required fields
            if (f.hasAttribute('required') && !f.value.trim()) {
                hasError = true;
                f.style.borderColor = '#dc2626';
                f.style.boxShadow = '0 0 0 4px rgba(220, 38, 38, 0.1)';
                const errorEl = this.shadowRoot.getElementById('error-' + id);
                if (errorEl) {
                    errorEl.textContent = 'This field is required';
                    errorEl.style.display = 'block';
                }
            } else {
                f.style.borderColor = '';
                f.style.boxShadow = '';
            }
        });

        if (hasError) {
            // Focus the first invalid field
            const firstInvalid = fields.find(f => f.hasAttribute('required') && !f.value.trim());
            if (firstInvalid) firstInvalid.focus();
            return;
        }

        if (this.onModalSave) this.onModalSave(data);
        this.closeModal();
    }

    handleLinkAction(existingLink = null) {
        let linkEl = existingLink;
        if (!linkEl && this.activeElement && this.activeElement.tagName.toLowerCase() === 'a') {
            linkEl = this.activeElement;
        }

        const start = this.textarea.selectionStart || 0;
        const end = this.textarea.selectionEnd || 0;
        let selectedText = this.textarea.value ? this.textarea.value.substring(start, end) : '';
        let existingHref = 'https://';
        let existingText = selectedText;

        if (linkEl) {
            existingHref = linkEl.getAttribute('href') || linkEl.href || 'https://';
            existingText = linkEl.textContent || '';
        } else if (this.textarea.value) {
            if (this.editorMode === 'markdown') {
                const mdLinkMatch = this.textarea.value.match(/\[([^\]]+)\]\(([^)]+)\)/);
                if (mdLinkMatch) {
                    existingText = mdLinkMatch[1];
                    existingHref = mdLinkMatch[2];
                }
            } else {
                const linkMatch = this.textarea.value.match(/<a\s+href="([^"]+)"[^>]*>([^<]*)<\/a>/);
                if (linkMatch) {
                    existingHref = linkMatch[1];
                    existingText = linkMatch[2];
                }
            }
        }

        this.openModal(linkEl ? 'Edit Link' : 'Insert Link', [
            { id: 'url', label: 'URL', value: existingHref, required: true },
            { id: 'text', label: 'Text', value: existingText }
        ], (data) => {
            if (linkEl) {
                linkEl.setAttribute('href', data.url);
                if (data.text) linkEl.textContent = data.text;
                if (this.textarea && this.container.style.display !== 'none') {
                    if (this.editorMode === 'markdown' && this.textarea.value.includes('](')) {
                        const oldMdLinkRegex = /\[[^\]]+\]\([^)]+\)/;
                        const newMdLink = `[${data.text || data.url}](${data.url})`;
                        this.textarea.value = this.textarea.value.replace(oldMdLinkRegex, newMdLink);
                    } else if (this.textarea.value.includes('<a')) {
                        const oldLinkRegex = /<a\s+href="[^"]+"[^>]*>[^<]*<\/a>/;
                        const newLink = `<a href="${escapeHtml(data.url)}">${escapeHtml(data.text || data.url)}</a>`;
                        this.textarea.value = this.textarea.value.replace(oldLinkRegex, newLink);
                    }
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else {
                if (this.editorMode === 'markdown') {
                    const mdLink = `[${data.text || data.url}](${data.url})`;
                    this.insertAtCursor(mdLink);
                } else {
                    const html = `<a href="${escapeHtml(data.url)}">${escapeHtml(data.text || data.url)}</a>`;
                    this.insertAtCursor(html);
                }
            }
        });
    }

    handleImageAction(existingImg = null) {
        let imgEl = existingImg;
        if (!imgEl && this.activeElement && this.activeElement.tagName.toLowerCase() === 'img') {
            imgEl = this.activeElement;
        }

        let existingSrc = '';
        let existingAlt = '';
        let existingWidth = '';

        if (imgEl) {
            existingSrc = imgEl.getAttribute('src') || imgEl.src || '';
            existingAlt = imgEl.getAttribute('alt') || imgEl.alt || '';
            existingWidth = imgEl.getAttribute('width') || '';
        } else if (this.textarea.value) {
            if (this.editorMode === 'markdown') {
                const mdImgMatch = this.textarea.value.match(/!\[([^\]]*)\]\(([^)]+)\)/);
                if (mdImgMatch) {
                    existingAlt = mdImgMatch[1];
                    existingSrc = mdImgMatch[2];
                }
            } else {
                const imgMatch = this.textarea.value.match(/<img\s+src="([^"]+)"\s+alt="([^"]*)"(?:\s+width="([^"]+)")?[^>]*>/);
                if (imgMatch) {
                    existingSrc = imgMatch[1];
                    existingAlt = imgMatch[2];
                    existingWidth = imgMatch[3] || '';
                }
            }
        }

        this.openModal(imgEl ? 'Edit Image' : 'Insert Image', [
            { id: 'src', label: 'Image URL', value: existingSrc, required: true },
            { id: 'alt', label: 'Accessible description (required)', value: existingAlt, required: true },
            { id: 'width', label: 'Width (optional)', value: existingWidth }
        ], (data) => {
            if (imgEl) {
                imgEl.src = data.src;
                if (data.alt) imgEl.alt = data.alt; else imgEl.removeAttribute('alt');
                if (data.width) imgEl.setAttribute('width', data.width); else imgEl.removeAttribute('width');
                if (this.textarea && this.container.style.display !== 'none') {
                    if (this.editorMode === 'markdown' && this.textarea.value.includes('![')) {
                        const oldMdImgRegex = /!\[[^\]]*\]\([^)]+\)/;
                        const newMdImg = `![${data.alt || ''}](${data.src})`;
                        this.textarea.value = this.textarea.value.replace(oldMdImgRegex, newMdImg);
                    } else if (this.textarea.value.includes('<img')) {
                        const oldImgRegex = /<img\s+[^>]*>/;
                        const newImg = `<img src="${escapeHtml(data.src)}" alt="${escapeHtml(data.alt || '')}"${data.width ? ` width="${escapeHtml(data.width)}"` : ''}>`;
                        this.textarea.value = this.textarea.value.replace(oldImgRegex, newImg);
                    }
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else {
                if (this.editorMode === 'markdown') {
                    const mdImg = `![${data.alt || ''}](${data.src})`;
                    this.insertAtCursor(mdImg);
                } else {
                    const imgHtml = `<img src="${escapeHtml(data.src)}" alt="${escapeHtml(data.alt)}"${data.width ? ` width="${escapeHtml(data.width)}"` : ''}>`;

                    if (this.currentTag === 'img') {
                        // Block image
                        const newEl = document.createElement('div');
                        newEl.innerHTML = imgHtml;
                        this.editRoot.appendChild(newEl.firstChild);
                        this.showTextarea();
                    } else {
                        // Inline image
                        this.insertAtCursor(imgHtml);
                    }
                }
            }
        });
    }

    async refreshUploadButtonState() {
        const btn = this.btnUploadAsset;
        if (!btn) return;
        try {
            const avail = await detectActiveAssetTargets();
            btn.disabled = !avail.hasAnyActive;
            if (avail.hasAnyActive) {
                const defaultDir = getDefaultAssetDir('block-editor', window.location.pathname);
                btn.title = `Upload Asset to ${defaultDir}`;
            } else {
                btn.title = 'Upload disabled: connect File System API directory, enable Git Worker, or configure Cloudflare Worker API (OPFS is disabled)';
            }
        } catch {
            btn.disabled = true;
        }
    }

    async openAssetUploader() {
        const avail = await detectActiveAssetTargets();
        if (!avail.hasAnyActive) {
            await this.refreshUploadButtonState();
            return;
        }
        const defaultDir = getDefaultAssetDir('block-editor', window.location.pathname);
        emitWooshEvent(WOOSH_EVENTS.OPEN_ASSET_UPLOADER, {
            source: 'block-editor',
            defaultDir,
            currentPath: window.location.pathname,
            blockEditor: this,
        });
    }
}

if (typeof customElements !== 'undefined' && !customElements.get('block-editor')) {
    customElements.define('block-editor', BlockEditor);
}

registerWooshPlugin({
    id: 'cms-block-editor',
    category: 'cms',
    tagName: 'block-editor',
    description: 'In-place block HTML and Markdown editor.',
});
