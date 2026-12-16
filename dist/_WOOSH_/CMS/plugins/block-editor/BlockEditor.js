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

import { markdownToHtml, htmlToMarkdown } from '../../lib/markdown.js';
import { escapeHtml } from '../../../lib/utils.js';
import {
    stripBlockIndentation,
    applyBlockIndentation,
    inferParentIndentContext,
    applyTabIndent,
    applyNewlineAutoIndent,
    findEditableLink,
    buildLinkMarkup,
    findEditableImage,
    buildImageMarkup,
} from '../../lib/blockEditorCore.js';
import {
    emitWooshEvent,
    onWooshEvent,
    registerWooshPlugin,
    WOOSH_EVENTS,
    isSocialMode,
} from '../../../engine/WooshBaseEngine.js';
import { detectActiveAssetTargets, getDefaultAssetDir } from '../../lib/assetUploaderCore.js';
import { loadSiteConfig } from '../../../lib/siteConfigStore.js';
import { readPageMeta, applyPageMeta } from '../../lib/syncMetadata.js';
import {
    appendCurrentPageCrumb,
    normalizeBreadcrumbItems,
    resolveBreadcrumbListFromRelUp,
    resolvePageItemUrl,
} from '../../lib/breadcrumbJsonLd.js';
import {
    parseSocialPostHtml,
    buildSocialPostHtml,
    deriveSocialMetaDefaults,
    isSocialImageAsset,
    deriveFileLabel,
} from '../../lib/socialPostCore.js';
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from '../../lib/cmsI18n.js';
import { attachCmsThemeSync } from '../../lib/cmsTheme.js';
import {
    getIdbPageHistory,
    saveIdbPageHistory,
    normalizeUndoPageKey,
} from '../../../lib/idbStore.js';

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class BlockEditor extends BaseHTMLElement {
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
        this._contextIndent = null; // Inferred surrounding indentation for new/expanded blocks
        this.editorMode = 'html'; // Current mode: 'html' or 'markdown'
        this.onModalSave = null;
        this.onModalSecondary = null;
        this._modalTriggerEl = null;

        this._hostClickListenerBound = false;
        this._onWindowKeydown = null;
        this._onWindowResize = () => {
            if (this.container && this.container.style.display !== 'none') {
                this.positionEditor(this.activeElement);
            }
        };

        // Social Mode Composer State
        this._socialModel = {
            topImage: null,
            bodyText: '',
            bottomImages: [],
            bottomFiles: [],
        };
        this._socialMetaEdited = {
            title: false,
            desc: false,
            authorName: false,
            date: false,
        };
        this._socialSiteConfig = null;
        this._socialBreadcrumbList = [];
        this._socialBreadcrumbWarning = '';
        this._socialSyncingDom = false;
        this._socialSnapshotTimer = null;
        this._socialPendingUploadRequest = null;
        this._socialUploadHasTargets = false;

        // Undo/Redo & Versioning (IndexedDB per-page across reloads)
        this.undoStack = [];
        this.redoStack = [];
        this._versionsCache = [];
        this._historyLoaded = false;
        this.maxStackSize = 50;
        this.storageKey = normalizeUndoPageKey(
            typeof window !== 'undefined' ? window.location.pathname : '/'
        );
        this.versionKey = this.storageKey;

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

    _isSocialEditActive() {
        return Boolean(this._editable && isSocialMode());
    }

    _setEditableState(isEditable) {
        const wasSocialActive = Boolean(this.socialPanel && !this.socialPanel.hidden);
        this._editable = Boolean(isEditable);
        const socialActive = this._isSocialEditActive();

        if (this._editable) {
            this.injectEditStyles();
            if (socialActive) {
                this.removeGlobalStyles();
                if (this.container && this.container.style.display !== 'none') {
                    this.hideTextarea();
                }
                this._enterSocialEditMode();
            } else {
                this._exitSocialEditMode(false);
                this.injectGlobalStyles();
            }
        } else {
            if (wasSocialActive) {
                this._exitSocialEditMode(true);
            } else {
                this._exitSocialEditMode(false);
            }
            this.removeGlobalStyles();
            if (this.modalOverlay?.classList.contains('open')) {
                this.closeModal();
            }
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
            this.addBlockBtn.style.display = this._editable && !socialActive ? 'flex' : 'none';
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

    getHistoryState() {
        return {
            path: this.storageKey,
            canUndo: this.undoStack.length > 1,
            canRedo: this.redoStack.length > 0,
            undoCount: this.undoStack.length,
            redoCount: this.redoStack.length,
        };
    }

    _emitHistoryState() {
        if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
            document.dispatchEvent(
                new CustomEvent('woosh:undo-state-changed', {
                    bubbles: true,
                    composed: true,
                    detail: this.getHistoryState(),
                })
            );
        }
    }

    _applyHtmlState(v) {
        this.editRoot = this;
        this.innerHTML = v || '';
        if (!this._socialSyncingDom && this._isSocialEditActive()) {
            this._hydrateSocialPanelFromDom();
        }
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
        this._emitHistoryState();
    }

    undo() {
        this._flushSocialSnapshot();
        if (this.undoStack.length <= 1) return; // Keep at least one (current)

        const current = this.undoStack.pop();
        this.redoStack.push(current);

        const previous = this.undoStack[this.undoStack.length - 1];
        this._applyHtmlState(previous.html);
        this.saveHistory();
        this._emitHistoryState();
        this.dispatchEvent(new Event('input', { bubbles: true }));
    }

    redo() {
        this._flushSocialSnapshot();
        if (this.redoStack.length === 0) return;

        const next = this.redoStack.pop();
        this.undoStack.push(next);

        this._applyHtmlState(next.html);
        this.saveHistory();
        this._emitHistoryState();
        this.dispatchEvent(new Event('input', { bubbles: true }));
    }

    saveHistory() {
        saveIdbPageHistory(this.storageKey, {
            undoStack: this.undoStack,
            redoStack: this.redoStack,
            versions: this._versionsCache,
        }).catch((e) => {
            console.warn('Failed to save history to IndexedDB', e);
        });
    }

    async loadHistory() {
        try {
            const idbRecord = await getIdbPageHistory(this.storageKey).catch(() => null);
            const resolvedUndo = Array.isArray(idbRecord?.undoStack) && idbRecord.undoStack.length > 0
                ? idbRecord.undoStack
                : null;
            const resolvedRedo = Array.isArray(idbRecord?.redoStack) ? idbRecord.redoStack : [];
            const resolvedVersions = Array.isArray(idbRecord?.versions) && idbRecord.versions.length > 0
                ? idbRecord.versions
                : [];

            this._versionsCache = resolvedVersions;

            if (resolvedUndo && resolvedUndo.length > 0) {
                const liveBeforeLoad = this.undoStack.slice(1);
                this.undoStack = resolvedUndo.slice(-this.maxStackSize);
                if (liveBeforeLoad.length > 0) {
                    for (const snap of liveBeforeLoad) {
                        const tail = this.undoStack[this.undoStack.length - 1];
                        if (!tail || tail.html !== snap.html) {
                            this.undoStack.push(snap);
                        }
                    }
                    this.redoStack = [];
                } else {
                    this.redoStack = resolvedRedo;
                    // If DOM already matches top or user navigated cleanly after reload, keep baseline current DOM aligned
                    const currentHtml = this.value;
                    const top = this.undoStack[this.undoStack.length - 1];
                    if (top && top.html !== currentHtml) {
                        this.undoStack.push({ timestamp: Date.now(), html: currentHtml });
                        if (this.undoStack.length > this.maxStackSize) {
                            this.undoStack.shift();
                        }
                    }
                }
            } else {
                queueMicrotask(() => {
                    if (this.undoStack.length === 0) this.pushSnapshot();
                });
            }
            this._historyLoaded = true;
            this._emitHistoryState();
        } catch (e) {
            console.warn('Failed to load history from IndexedDB', e);
            this._emitHistoryState();
        }
    }

    getVersions() {
        return Array.isArray(this._versionsCache) ? this._versionsCache : [];
    }

    showVersions() {
        this.injectEditStyles();
        const versions = [...this.getVersions()];
        this.modalTitle.textContent = 'Version History';
        this.modalFields.innerHTML = versions.length === 0
            ? '<p style="color: var(--be-muted, #3b5946); text-align: center; padding: 2rem;">No versions saved yet.</p>'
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

        this._modalTriggerEl = this.shadowRoot?.activeElement || document.activeElement || null;
        if (this.modalSecondary) {
            this.modalSecondary.hidden = true;
            this.modalSecondary.textContent = '';
            this.onModalSecondary = null;
        }
        this.modalOverlay.setAttribute('aria-hidden', 'false');
        this.modalOverlay.classList.add('open');

        // Hide standard save button in modal when viewing history
        const saveBtn = this.shadowRoot.getElementById('modal-save');
        saveBtn.style.display = 'none';

        // Add restore event listeners (undoable via Undo)
        this.modalFields.querySelectorAll('.restore-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const idx = parseInt(btn.dataset.index, 10);
                const currentVersions = this.getVersions();
                const picked = currentVersions[idx];
                if (!picked) return;
                this.pushSnapshot();
                this.value = picked.html;
                this.closeModal();
                this.dispatchEvent(new Event('input', { bubbles: true }));
            });
        });
    }

    closeModal() {
        if (!this.modalOverlay) return;
        this.modalOverlay.classList.remove('open');
        this.modalOverlay.setAttribute('aria-hidden', 'true');
        const saveBtn = this.shadowRoot.getElementById('modal-save');
        if (saveBtn) {
            saveBtn.style.display = '';
            saveBtn.textContent = 'Save Changes';
        }
        if (this.modalSecondary) {
            this.modalSecondary.hidden = true;
            this.modalSecondary.textContent = '';
        }
        this.onModalSave = null;
        this.onModalSecondary = null;
        if (!this._editable) {
            this.removeEditStyles();
        } else if (this.container && this.container.style.display !== 'none' && this.textarea) {
            setTimeout(() => this.textarea.focus(), 10);
        } else if (this._modalTriggerEl && this._modalTriggerEl.isConnected) {
            setTimeout(() => this._modalTriggerEl.focus(), 10);
        }
        this._modalTriggerEl = null;
    }

    saveVersion(label = '') {
        try {
            const versions = [...this.getVersions()];
            versions.push({
                timestamp: Date.now(),
                label: label || `Version ${versions.length + 1}`,
                html: this.value
            });
            this._versionsCache = versions;
            this.saveHistory();
        } catch (e) {
            console.warn('Failed to save version', e);
        }
    }

    set value(v) {
        this._applyHtmlState(v);
        this.pushSnapshot();
    }

    connectedCallback() {
        this.render();
        this._themeUnsub?.();
        this._themeUnsub = attachCmsThemeSync(this);
        this.setupEventListeners();
        window.removeEventListener('resize', this._onWindowResize);
        window.addEventListener('resize', this._onWindowResize);
        // Only show initial textarea and inject edit styles if editable
        const socialActive = this._isSocialEditActive();
        if (this._editable) {
            this.injectEditStyles();
            if (socialActive) {
                this._enterSocialEditMode();
            } else {
                this.ensureInitialTextarea();
                this.injectGlobalStyles();
            }
        }
        if (this.addBlockBtn) {
            this.addBlockBtn.style.display = this._editable && !socialActive ? 'flex' : 'none';
        }
        this._unsubEditMode?.();
        this._unsubEditMode = onWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, (e) => {
            if (e.detail && typeof e.detail.isEditing === 'boolean') {
                if (this._editable !== e.detail.isEditing) {
                    this.editable = e.detail.isEditing;
                }
            }
        });
        this._unsubEditRole?.();
        this._unsubEditRole = onWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, () => {
            this._setEditableState(this._editable);
            if (this._editable && !this._isSocialEditActive()) {
                this.ensureInitialTextarea();
            }
        });
        this._unsubAfterImport?.();
        this._unsubAfterImport = onWooshEvent(WOOSH_EVENTS.AFTER_IMPORT, () => {
            if (isSocialMode()) {
                this._socialMetaEdited = {
                    title: false,
                    desc: false,
                    authorName: false,
                    date: false,
                };
            }
            if (this._isSocialEditActive()) {
                this._hydrateSocialPanelFromDom({ forceMetaAutofill: true });
            }
        });
        this._unsubBeforeSave?.();
        this._unsubBeforeSave = onWooshEvent(WOOSH_EVENTS.BEFORE_SAVE, () => {
            if (this._isSocialEditActive()) {
                this._flushSocialSnapshot();
                this._syncSocialToLightDom({ emitDirty: false });
                this._applySocialHeadMeta();
            }
        });
        this._unsubAssetUploaded?.();
        this._unsubAssetUploaded = onWooshEvent(WOOSH_EVENTS.ASSET_UPLOADED, (e) => {
            this._handleSocialAssetUploaded(e.detail || {});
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
        this._unsubCmsLocale?.();
        this._unsubCmsLocale = onCmsLocaleChange(() => {
            this._applySocialTranslations();
        });
        this._applySocialTranslations();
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
                box-shadow: 0 0 0 2px rgba(27, 122, 67, 0.35), 0 10px 15px -3px rgba(0, 0, 0, 0.12);
                border-radius: 0.5rem;
            }

            /* Active element highlight: non-destructive outline while copy is being edited in Shadow DOM */
            .woosh-editing-target {
                outline: 2px solid #1b7a43 !important;
                outline-offset: 3px !important;
                border-radius: 4px !important;
                box-shadow: 0 0 0 5px rgba(27, 122, 67, 0.18) !important;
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
        if (this._socialSnapshotTimer) {
            clearTimeout(this._socialSnapshotTimer);
            this._socialSnapshotTimer = null;
        }
        this._unsubEditMode?.();
        this._unsubEditRole?.();
        this._unsubAfterImport?.();
        this._unsubBeforeSave?.();
        this._unsubAssetUploaded?.();
        this._unsubInputDirty?.();
        this._unsubUploadKeypair?.();
        this._unsubUploadCmsReady?.();
        this._unsubCmsLocale?.();
        this._unsubCmsLocale = null;
        this._themeUnsub?.();
        this._themeUnsub = null;
        this.removeGlobalStyles();
        this.removeEditStyles();
    }

    getEditStylesCss() {
        return `
            :host {
                --be-slot-accent: #1b7a43;
                --be-slot-accent-soft: rgba(27, 122, 67, 0.1);
                --be-slot-accent-glow: rgba(27, 122, 67, 0.2);
            }
            :host([data-woosh-theme="dark"]) {
                --be-slot-accent: #5fe082;
                --be-slot-accent-soft: rgba(95, 224, 130, 0.14);
                --be-slot-accent-glow: rgba(95, 224, 130, 0.22);
            }
            @media (prefers-color-scheme: dark) {
                :host(:not([data-woosh-theme="light"])) {
                    --be-slot-accent: #5fe082;
                    --be-slot-accent-soft: rgba(95, 224, 130, 0.14);
                    --be-slot-accent-glow: rgba(95, 224, 130, 0.22);
                }
            }
            :host([editable]) {
                position: relative;
            }
            /* Editing Feedback (Slotted elements) */
            :host([editable]) ::slotted(*:not(style)) {
                cursor: pointer;
                transition: background-color 0.2s, box-shadow 0.2s;
            }
            :host([editable]) ::slotted(*:not(style):hover) {
                background-color: var(--be-slot-accent-soft);
                box-shadow: 0 0 0 2px var(--be-slot-accent-glow);
            }
            :host([editable]) ::slotted(.woosh-editing-target) {
                outline: 2px solid var(--be-slot-accent);
                outline-offset: 3px;
                border-radius: 4px;
                box-shadow: 0 0 0 5px var(--be-slot-accent-glow);
                position: relative;
                z-index: 2;
            }

            .textarea-container,
            .btn-add-block,
            .modal-overlay {
                --be-bg: #f4f8f5;
                --be-surface: #ffffff;
                --be-surface-alt: #eaf3ed;
                --be-border: #cde2d3;
                --be-border-soft: #dcebe0;
                --be-text: #23382b;
                --be-heading: #122218;
                --be-muted: #3b5946;
                --be-accent: #1b7a43;
                --be-accent-hover: #156235;
                --be-accent-contrast: #ffffff;
                --be-accent-soft: rgba(27, 122, 67, 0.1);
                --be-accent-glow: rgba(27, 122, 67, 0.2);
                --be-danger: #b91c1c;
                --be-danger-bg: #fef2f2;
                --be-danger-border: #fca5a5;
                --be-backdrop: rgba(11, 20, 16, 0.68);
                --be-font: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                color-scheme: light;
            }

            :host([data-woosh-theme="dark"]) .textarea-container,
            :host([data-woosh-theme="dark"]) .btn-add-block,
            :host([data-woosh-theme="dark"]) .modal-overlay,
            .textarea-container[data-woosh-theme="dark"],
            .btn-add-block[data-woosh-theme="dark"],
            .modal-overlay[data-woosh-theme="dark"] {
                --be-bg: #0b1410;
                --be-surface: #122019;
                --be-surface-alt: #16291f;
                --be-border: #1e3629;
                --be-border-soft: #1a3024;
                --be-text: #c8ebd0;
                --be-heading: #e2f8e8;
                --be-muted: #8fb89b;
                --be-accent: #5fe082;
                --be-accent-hover: #7ae898;
                --be-accent-contrast: #0b1410;
                --be-accent-soft: rgba(95, 224, 130, 0.14);
                --be-accent-glow: rgba(95, 224, 130, 0.22);
                --be-danger: #f87171;
                --be-danger-bg: rgba(185, 28, 28, 0.16);
                --be-danger-border: rgba(248, 113, 113, 0.45);
                --be-backdrop: rgba(5, 10, 8, 0.78);
                color-scheme: dark;
            }

            @media (prefers-color-scheme: dark) {
                :host(:not([data-woosh-theme="light"])) .textarea-container,
                :host(:not([data-woosh-theme="light"])) .btn-add-block,
                :host(:not([data-woosh-theme="light"])) .modal-overlay {
                    --be-bg: #0b1410;
                    --be-surface: #122019;
                    --be-surface-alt: #16291f;
                    --be-border: #1e3629;
                    --be-border-soft: #1a3024;
                    --be-text: #c8ebd0;
                    --be-heading: #e2f8e8;
                    --be-muted: #8fb89b;
                    --be-accent: #5fe082;
                    --be-accent-hover: #7ae898;
                    --be-accent-contrast: #0b1410;
                    --be-accent-soft: rgba(95, 224, 130, 0.14);
                    --be-accent-glow: rgba(95, 224, 130, 0.22);
                    --be-danger: #f87171;
                    --be-danger-bg: rgba(185, 28, 28, 0.16);
                    --be-danger-border: rgba(248, 113, 113, 0.45);
                    --be-backdrop: rgba(5, 10, 8, 0.78);
                    color-scheme: dark;
                }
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
                background: var(--be-surface);
                padding: 0.55rem 0.7rem;
                border-radius: 0.75rem;
                border: 1px solid var(--be-border);
                box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.18), 0 8px 10px -6px rgba(0, 0, 0, 0.12);
                isolation: isolate;
                font-family: var(--be-font);
                font-size: 13px;
                font-weight: 400;
                font-style: normal;
                color: var(--be-text);
                line-height: 1.4;
                letter-spacing: normal;
                word-spacing: normal;
                text-transform: none;
                text-align: left;
                --glow: none;
                text-shadow: none;
                filter: none;
                margin: 0;
                animation: fadeIn 0.2s ease-out;
                -webkit-font-smoothing: antialiased;
            }
            .textarea-container *,
            .modal-overlay *,
            .btn-add-block * {
                --glow: none;
                text-shadow: none;
                filter: none;
                box-sizing: border-box;
                font-family: var(--be-font);
                letter-spacing: normal;
                word-spacing: normal;
            }
            .version-list-item {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 0.65rem 0.8rem;
                border-bottom: 1px solid var(--be-border-soft);
                transition: background 0.2s;
            }
            .version-list-item:hover {
                background: var(--be-surface-alt);
            }
            .version-info {
                display: flex;
                flex-direction: column;
                gap: 0.2rem;
            }
            .version-label {
                font-weight: 700;
                color: var(--be-heading);
            }
            .version-date {
                font-size: 0.75rem;
                color: var(--be-muted);
            }
            .attr-row {
                display: flex;
                gap: 0.4rem;
                margin-bottom: 0.4rem;
                align-items: center;
            }
            .attr-row input {
                flex: 1;
                padding: 0.35rem 0.5rem;
                border: 1px solid var(--be-border);
                border-radius: 0.4rem;
                font-size: 0.85rem;
                font-family: var(--be-font);
                color: var(--be-text);
                background: var(--be-bg);
                text-shadow: none;
            }
            .editor-ui {
                background: var(--be-bg);
                border: 1px solid var(--be-border);
                padding: 0.4rem 0.55rem;
                display: flex;
                flex-direction: column;
                gap: 0.35rem;
                border-radius: 0.65rem;
                margin-bottom: 0.45rem;
                box-shadow: none;
            }
            .editor-breadcrumbs {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 0.25rem;
                padding-bottom: 0.3rem;
                border-bottom: 1px solid var(--be-border);
                font-size: 0.75rem;
                color: var(--be-muted);
                line-height: 1.25;
                text-shadow: none;
            }
            .crumb-label {
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.04em;
                font-size: 0.68rem;
                color: var(--be-muted);
                margin-right: 0.2rem;
                user-select: none;
                text-shadow: none;
            }
            .crumb-trail {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 0.25rem;
            }
            .crumb-separator {
                color: var(--be-muted);
                font-weight: 600;
                user-select: none;
                margin: 0 0.08rem;
                text-shadow: none;
            }
            .crumb-current {
                background: var(--be-accent-soft);
                border: 1px solid var(--be-accent);
                color: var(--be-accent);
                border-radius: 0.35rem;
                padding: 0.12rem 0.4rem;
                font-size: 0.74rem;
                line-height: 1.2;
                font-weight: 700;
                display: inline-flex;
                align-items: center;
                text-shadow: none;
                font-family: var(--be-font);
            }
            .toolbar-main-row {
                display: flex;
                flex-wrap: wrap;
                gap: 0.3rem 0.45rem;
                align-items: center;
                width: 100%;
            }
            .ui-group {
                display: flex;
                gap: 0.25rem;
                border-right: 1px solid var(--be-border-soft);
                padding-right: 0.45rem;
                margin-right: 0.1rem;
                align-items: center;
                flex-wrap: wrap;
            }
            .ui-group:last-child {
                border-right: none;
                padding-right: 0;
                margin-right: 0;
            }
            .ui-label {
                font-size: 0.75rem;
                font-weight: 700;
                color: var(--be-muted);
                white-space: nowrap;
                user-select: none;
                margin-right: 0.15rem;
                text-shadow: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                text-transform: none;
            }
            #tag-selector {
                width: 76px;
                min-height: 26px;
                padding: 0.2rem 0.45rem;
                border: 1px solid var(--be-border);
                border-radius: 0.4rem;
                font-size: 0.78rem;
                line-height: 1.2;
                font-weight: 600;
                color: var(--be-text);
                background: var(--be-surface);
                box-sizing: border-box;
                font-family: var(--be-font);
                text-shadow: none;
                box-shadow: none;
            }
            #tag-selector:focus {
                outline: none;
                border-color: var(--be-accent);
                box-shadow: 0 0 0 2px var(--be-accent-glow);
            }
            #tag-selector:disabled {
                background: var(--be-surface-alt);
                color: var(--be-muted);
                cursor: not-allowed;
                border-color: var(--be-border-soft);
            }
            #children-selector {
                max-width: 240px;
                min-width: 120px;
                min-height: 26px;
                padding: 0.2rem 1.65rem 0.2rem 0.45rem;
                border: 1px solid var(--be-border);
                border-radius: 0.4rem;
                font-size: 0.78rem;
                line-height: 1.2;
                font-weight: 600;
                color: var(--be-text);
                background-color: var(--be-surface);
                cursor: pointer;
                text-overflow: ellipsis;
                white-space: nowrap;
                overflow: hidden;
                font-family: var(--be-font);
                text-shadow: none;
                box-shadow: none;
            }
            #children-selector:focus {
                outline: none;
                border-color: var(--be-accent);
                box-shadow: 0 0 0 2px var(--be-accent-glow);
            }
            #children-selector option {
                font-family: var(--be-font);
                color: var(--be-text);
                background: var(--be-surface);
                text-shadow: none;
            }
            .textarea-container button,
            .textarea-container select {
                padding: 0.2rem 0.5rem;
                border: 1px solid var(--be-border);
                background: var(--be-surface);
                border-radius: 0.4rem;
                cursor: pointer;
                font-size: 0.78rem;
                line-height: 1.2;
                font-weight: 600;
                font-family: var(--be-font);
                transition: all 0.16s cubic-bezier(0.4, 0, 0.2, 1);
                color: var(--be-text);
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 0.3rem;
                min-height: 26px;
                min-width: 26px;
                text-shadow: none;
                box-shadow: none;
                text-transform: none;
                text-decoration: none;
                letter-spacing: normal;
                filter: none;
                margin: 0;
            }
            .textarea-container button.crumb-btn {
                background: var(--be-surface);
                border: 1px solid var(--be-border);
                border-radius: 0.35rem;
                padding: 0.12rem 0.4rem;
                font-size: 0.74rem;
                line-height: 1.2;
                font-weight: 600;
                color: var(--be-text);
                min-height: 22px;
                min-width: auto;
            }
            .textarea-container button.crumb-btn:hover {
                background: var(--be-accent-soft);
                border-color: var(--be-accent);
                color: var(--be-accent);
                transform: translateY(-1px);
                box-shadow: 0 2px 4px var(--be-accent-glow);
            }
            .textarea-container button b,
            .textarea-container button i,
            .textarea-container button u {
                color: inherit;
                text-shadow: none;
                letter-spacing: normal;
            }
            .textarea-container button:hover {
                background: var(--be-surface-alt);
                border-color: var(--be-accent);
                transform: translateY(-1px);
                color: var(--be-heading);
            }
            .textarea-container button:disabled {
                opacity: 0.48;
                cursor: not-allowed;
                background: var(--be-bg);
                color: var(--be-muted);
                border-color: var(--be-border-soft);
                transform: none;
            }
            .textarea-container button:disabled:hover {
                background: var(--be-bg);
                color: var(--be-muted);
                border-color: var(--be-border-soft);
                transform: none;
            }
            .textarea-container button.btn-danger {
                color: var(--be-danger);
                border-color: var(--be-danger-border);
            }
            .textarea-container button.btn-danger:hover {
                background: var(--be-danger-bg);
                border-color: var(--be-danger);
                color: var(--be-danger);
            }
            .textarea-container button.btn-secondary {
                background: var(--be-surface-alt);
                color: var(--be-muted);
            }
            .textarea-container button.btn-secondary:hover {
                background: var(--be-bg);
                color: var(--be-heading);
            }
            .textarea-container button:active {
                transform: translateY(0);
            }
            .textarea-container button.active {
                background: var(--be-accent-soft);
                border-color: var(--be-accent);
                color: var(--be-accent);
            }
            .textarea-container button.mode-active {
                background: var(--be-accent);
                border-color: var(--be-accent);
                color: var(--be-accent-contrast);
                font-weight: 700;
            }
            .textarea-container button.mode-active:hover {
                background: var(--be-accent-hover);
                border-color: var(--be-accent-hover);
                color: var(--be-accent-contrast);
            }
            .textarea-container select {
                appearance: none;
                padding-right: 1.65rem;
                background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%233b5946'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='M19 9l-7 7-7-7'%3E%3C/path%3E%3C/svg%3E");
                background-repeat: no-repeat;
                background-position: right 0.4rem center;
                background-size: 0.9rem;
            }
            :host([data-woosh-theme="dark"]) .textarea-container select,
            .textarea-container[data-woosh-theme="dark"] select {
                background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%238fb89b'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='M19 9l-7 7-7-7'%3E%3C/path%3E%3C/svg%3E");
            }
            textarea {
                width: 100%;
                min-height: 115px;
                padding: 0.55rem 0.7rem;
                border: 1.5px solid var(--be-accent);
                border-radius: 0.55rem;
                font-family: var(--be-font);
                font-size: 0.9rem;
                line-height: 1.45;
                outline: none;
                box-sizing: border-box;
                box-shadow: 0 3px 6px -1px var(--be-accent-glow);
                margin: 0;
                color: var(--be-heading);
                background: var(--be-surface);
                text-shadow: none;
                letter-spacing: normal;
                text-transform: none;
            }
            .editor-hint {
                font-size: 0.72rem;
                color: var(--be-muted);
                margin-top: 0.3rem;
                font-weight: 500;
                text-shadow: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                text-transform: none;
                user-select: none;
            }
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(8px); }
                to { opacity: 1; transform: translateY(0); }
            }

            .btn-add-block {
                all: initial;
                margin: 0.55rem auto;
                width: auto;
                min-height: 28px;
                padding: 0.3rem 1rem;
                background: var(--be-bg);
                border: 1.5px dashed var(--be-border);
                color: var(--be-muted);
                font-weight: 600;
                font-size: 0.8rem;
                line-height: 1.25;
                display: none;
                align-items: center;
                justify-content: center;
                gap: 0.4rem;
                transition: all 0.18s ease;
                --glow: none;
                text-shadow: none;
                filter: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                word-spacing: normal;
                text-transform: none;
                text-decoration: none;
                position: relative;
                z-index: 2000;
                isolation: isolate;
                cursor: pointer;
                border-radius: 0.55rem;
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
                background: var(--be-surface-alt);
                border-color: var(--be-accent);
                color: var(--be-accent);
                transform: translateY(-1px);
            }

            /* Modal Styles */
            .modal-overlay {
                all: initial;
                position: fixed;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                background: var(--be-backdrop);
                backdrop-filter: blur(8px);
                display: none;
                align-items: center;
                justify-content: center;
                z-index: 10050;
                isolation: isolate;
                visibility: hidden;
                opacity: 0;
                overscroll-behavior: contain;
                transition: opacity 0.18s ease;
                --glow: none;
                text-shadow: none;
                filter: none;
                font-family: var(--be-font);
                font-size: 13px;
                line-height: 1.4;
                letter-spacing: normal;
                word-spacing: normal;
                text-transform: none;
                text-align: left;
                color: var(--be-text);
            }
            .modal-overlay.open {
                display: flex;
                visibility: visible;
                opacity: 1;
            }
            .modal {
                background: var(--be-surface);
                border: 1px solid var(--be-border);
                padding: 1.2rem 1.4rem;
                border-radius: 1rem;
                width: 90%;
                max-width: 480px;
                max-height: 88vh;
                overflow-y: auto;
                overscroll-behavior: contain;
                box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.35);
                transform: scale(0.95) translateY(14px);
                transition: all 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
                color: var(--be-text);
                text-shadow: none;
                --glow: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
            }
            .modal-overlay.open .modal { transform: scale(1) translateY(0); }
            .modal h3 {
                margin-top: 0;
                margin-bottom: 0.85rem;
                font-size: 1.15rem;
                font-weight: 800;
                color: var(--be-heading);
                letter-spacing: -0.02em;
                text-shadow: none;
                font-family: var(--be-font);
                text-transform: none;
                text-decoration: none;
            }
            .modal-field { margin-bottom: 0.85rem; }
            .modal-field label {
                display: block;
                font-size: 0.8rem;
                font-weight: 600;
                margin-bottom: 0.3rem;
                color: var(--be-muted);
                text-shadow: none;
                text-transform: none;
                text-decoration: none;
            }
            .modal-field input {
                width: 100%;
                padding: 0.5rem 0.7rem;
                border: 1px solid var(--be-border);
                border-radius: 0.5rem;
                box-sizing: border-box;
                font-size: 0.88rem;
                background: var(--be-bg);
                color: var(--be-heading);
                transition: all 0.18s;
                text-shadow: none;
                font-family: var(--be-font);
            }
            .modal-field input:focus {
                outline: none;
                border-color: var(--be-accent);
                background: var(--be-surface);
                box-shadow: 0 0 0 3px var(--be-accent-glow);
            }
            .modal-message {
                margin: 0 0 0.75rem;
                font-size: 0.85rem;
                line-height: 1.5;
                color: var(--be-text);
            }
            .modal-message code {
                font-family: var(--be-font);
                font-weight: 700;
                color: var(--be-heading);
                background: var(--be-surface-alt);
                padding: 0.08rem 0.35rem;
                border-radius: 0.3rem;
                border: 1px solid var(--be-border-soft);
            }
            .modal-warning-note {
                margin: 0;
                padding: 0.65rem 0.8rem;
                border-radius: 0.5rem;
                border: 1px solid var(--be-border);
                background: var(--be-surface-alt);
                font-size: 0.8rem;
                line-height: 1.45;
                color: var(--be-muted);
            }
            .modal-actions {
                display: flex;
                flex-wrap: wrap;
                justify-content: flex-end;
                gap: 0.65rem;
                margin-top: 1.1rem;
            }
            .modal .btn-primary {
                background: var(--be-accent);
                color: var(--be-accent-contrast);
                border: none;
                padding: 0.4rem 0.9rem;
                min-height: 28px;
                cursor: pointer;
                border-radius: 0.5rem;
                font-weight: 600;
                font-size: 0.82rem;
                line-height: 1.2;
                transition: all 0.18s;
                text-shadow: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
                white-space: nowrap;
                flex-shrink: 0;
            }
            .modal .btn-primary:hover {
                background: var(--be-accent-hover);
                transform: translateY(-1px);
                box-shadow: 0 4px 12px var(--be-accent-glow);
            }
            .modal .btn-secondary {
                background: var(--be-surface-alt);
                color: var(--be-text);
                border: 1px solid var(--be-border);
                padding: 0.4rem 0.9rem;
                min-height: 28px;
                cursor: pointer;
                border-radius: 0.5rem;
                font-weight: 600;
                font-size: 0.82rem;
                line-height: 1.2;
                transition: all 0.18s;
                text-shadow: none;
                font-family: var(--be-font);
                letter-spacing: normal;
                text-transform: none;
                text-decoration: none;
                white-space: nowrap;
                flex-shrink: 0;
            }
            .modal .btn-secondary:hover {
                background: var(--be-bg);
                border-color: var(--be-accent);
                color: var(--be-heading);
            }

            /* ── Social Edit Panel (Shadow DOM) ─────────────────────────── */
            .social-edit-panel {
                --sp-bg: #ffffff;
                --sp-surface: #f4f8f5;
                --sp-border: #cde2d3;
                --sp-border-soft: #dcebe0;
                --sp-text: #23382b;
                --sp-muted: #3b5946;
                --sp-accent: #1b7a43;
                --sp-accent-hover: #156235;
                --sp-accent-contrast: #ffffff;
                --sp-accent-glow: rgba(27, 122, 67, 0.2);
                --sp-danger: #b91c1c;
                --sp-danger-bg: #fef2f2;
                --sp-font: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                all: initial;
                display: block;
                box-sizing: border-box;
                width: 100%;
                max-width: 820px;
                margin: 0.65rem auto;
                padding: 1rem 1.15rem;
                background: var(--sp-bg);
                color: var(--sp-text);
                border: 1px solid var(--sp-border);
                border-radius: 12px;
                box-shadow: 0 12px 32px rgba(11, 20, 16, 0.12);
                font-family: var(--sp-font);
                font-size: 13px;
                line-height: 1.4;
                letter-spacing: normal;
                word-spacing: normal;
                text-transform: none;
                text-align: left;
                isolation: isolate;
                position: relative;
                z-index: 2500;
                color-scheme: light;
            }
            :host([data-woosh-theme="dark"]) .social-edit-panel,
            .social-edit-panel[data-woosh-theme="dark"] {
                --sp-bg: #122019;
                --sp-surface: #0b1410;
                --sp-border: #1e3629;
                --sp-border-soft: #1a3024;
                --sp-text: #c8ebd0;
                --sp-muted: #8fb89b;
                --sp-accent: #5fe082;
                --sp-accent-hover: #7ae898;
                --sp-accent-contrast: #0b1410;
                --sp-accent-glow: rgba(95, 224, 130, 0.22);
                --sp-danger: #f87171;
                --sp-danger-bg: rgba(185, 28, 28, 0.16);
                box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
                color-scheme: dark;
            }
            @media (prefers-color-scheme: dark) {
                :host(:not([data-woosh-theme="light"])) .social-edit-panel {
                    --sp-bg: #122019;
                    --sp-surface: #0b1410;
                    --sp-border: #1e3629;
                    --sp-border-soft: #1a3024;
                    --sp-text: #c8ebd0;
                    --sp-muted: #8fb89b;
                    --sp-accent: #5fe082;
                    --sp-accent-hover: #7ae898;
                    --sp-accent-contrast: #0b1410;
                    --sp-accent-glow: rgba(95, 224, 130, 0.22);
                    --sp-danger: #f87171;
                    --sp-danger-bg: rgba(185, 28, 28, 0.16);
                    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
                    color-scheme: dark;
                }
            }
            .social-edit-panel[hidden],
            .slot-wrapper[hidden] {
                display: none !important;
            }
            .social-edit-panel *,
            .social-edit-panel *::before,
            .social-edit-panel *::after {
                box-sizing: border-box;
                font-family: var(--sp-font);
                letter-spacing: normal;
                text-shadow: none;
            }
            .social-panel-header {
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 0.75rem;
                flex-wrap: wrap;
                padding-bottom: 0.65rem;
                margin-bottom: 0.75rem;
                border-bottom: 1px solid var(--sp-border-soft);
            }
            .social-panel-title {
                margin: 0;
                font-size: 1.1rem;
                font-weight: 800;
                color: var(--sp-text);
                letter-spacing: -0.02em;
            }
            .social-panel-subtitle {
                margin: 0.2rem 0 0;
                font-size: 0.78rem;
                color: var(--sp-muted);
            }
            .social-section {
                background: var(--sp-surface);
                border: 1px solid var(--sp-border-soft);
                border-radius: 9px;
                padding: 0.65rem 0.8rem;
                margin-bottom: 0.65rem;
            }
            .social-section-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 0.6rem;
                flex-wrap: wrap;
                margin-bottom: 0.5rem;
            }
            .social-section-title {
                margin: 0;
                font-size: 0.8rem;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.04em;
                color: var(--sp-text);
            }
            .social-meta-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 0.55rem;
            }
            .social-meta-span-2 {
                grid-column: span 2;
            }
            .social-field label {
                display: block;
                font-size: 0.75rem;
                font-weight: 700;
                color: var(--sp-muted);
                margin-bottom: 0.2rem;
            }
            .social-input,
            .social-body-textarea {
                width: 100%;
                padding: 0.42rem 0.6rem;
                border: 1px solid var(--sp-border);
                border-radius: 6px;
                background: var(--sp-bg);
                color: var(--sp-text);
                font-size: 0.85rem;
                line-height: 1.4;
                transition: border-color 150ms ease, box-shadow 150ms ease;
            }
            .social-body-textarea {
                min-height: 170px;
                resize: vertical;
                white-space: pre-wrap;
                line-height: 1.5;
                font-size: 0.9rem;
            }
            .social-input:focus-visible,
            .social-body-textarea:focus-visible,
            .social-btn:focus-visible {
                outline: 2px solid var(--sp-accent);
                outline-offset: 2px;
                border-color: var(--sp-accent);
            }
            .social-row {
                display: flex;
                align-items: center;
                gap: 0.5rem;
                flex-wrap: wrap;
            }
            .social-row .social-input {
                flex: 1;
                min-width: 160px;
            }
            .social-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 0.35rem;
                min-height: 28px;
                padding: 0.25rem 0.65rem;
                border: 1px solid var(--sp-border);
                border-radius: 6px;
                background: var(--sp-bg);
                color: var(--sp-text);
                font-size: 0.8rem;
                line-height: 1.2;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
                transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
            }
            .social-btn:hover {
                border-color: var(--sp-accent);
                color: var(--sp-accent);
            }
            .social-btn-primary {
                background: var(--sp-accent);
                border-color: var(--sp-accent);
                color: var(--sp-accent-contrast);
            }
            .social-btn-primary:hover {
                background: var(--sp-accent-hover);
                border-color: var(--sp-accent-hover);
                color: var(--sp-accent-contrast);
            }
            .social-btn-danger {
                color: var(--sp-danger);
                border-color: var(--sp-danger);
                background: transparent;
            }
            .social-btn-danger:hover {
                background: var(--sp-danger-bg);
                color: var(--sp-danger);
                border-color: var(--sp-danger);
            }
            .social-btn-sm {
                min-height: 24px;
                padding: 0.18rem 0.5rem;
                font-size: 0.76rem;
            }
            .social-hint {
                margin: 0.35rem 0 0;
                font-size: 0.75rem;
                color: var(--sp-muted);
            }
            .social-top-preview {
                margin-top: 0.55rem;
                padding: 0.55rem;
                border: 1px solid var(--sp-border-soft);
                border-radius: 8px;
                background: var(--sp-bg);
                display: grid;
                grid-template-columns: 110px minmax(0, 1fr);
                gap: 0.7rem;
                align-items: center;
            }
            .social-top-preview[hidden] {
                display: none !important;
            }
            .social-top-preview img {
                width: 110px;
                height: 76px;
                object-fit: cover;
                border-radius: 6px;
                border: 1px solid var(--sp-border-soft);
                display: block;
            }
            .social-attachments-group {
                margin-top: 0.6rem;
            }
            .social-attachments-group[hidden] {
                display: none !important;
            }
            .social-attachments-label {
                font-size: 0.75rem;
                font-weight: 700;
                color: var(--sp-muted);
                margin-bottom: 0.35rem;
            }
            .social-image-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));
                gap: 0.6rem;
            }
            .social-image-card {
                border: 1px solid var(--sp-border-soft);
                border-radius: 8px;
                background: var(--sp-bg);
                padding: 0.45rem;
                display: flex;
                flex-direction: column;
                gap: 0.35rem;
            }
            .social-image-card img {
                width: 100%;
                height: 100px;
                object-fit: cover;
                border-radius: 6px;
                border: 1px solid var(--sp-border-soft);
                display: block;
            }
            .social-file-list {
                display: flex;
                flex-direction: column;
                gap: 0.4rem;
            }
            .social-file-row {
                display: flex;
                align-items: center;
                gap: 0.45rem;
                flex-wrap: wrap;
                padding: 0.4rem 0.55rem;
                border: 1px solid var(--sp-border-soft);
                border-radius: 6px;
                background: var(--sp-bg);
            }
            .social-file-link {
                font-size: 0.8rem;
                font-weight: 700;
                color: var(--sp-accent);
                max-width: 220px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                text-decoration: underline;
            }
            .social-file-row .social-input {
                flex: 1;
                min-width: 130px;
                padding: 0.3rem 0.5rem;
                font-size: 0.8rem;
            }
            .social-breadcrumb-box {
                margin-top: 0.55rem;
                padding: 0.5rem 0.65rem;
                border: 1px solid var(--sp-border-soft);
                border-radius: 8px;
                background: var(--sp-bg);
                display: flex;
                flex-direction: column;
                gap: 0.3rem;
            }
            .social-breadcrumb-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 0.45rem;
                flex-wrap: wrap;
            }
            .social-breadcrumb-trail {
                font-size: 0.78rem;
                color: var(--sp-muted);
                word-break: break-word;
            }
            .social-breadcrumb-warning {
                font-size: 0.76rem;
                padding: 0.35rem 0.5rem;
                border-radius: 6px;
                border: 1px solid #b45309;
                background: rgba(245, 158, 11, 0.12);
                color: var(--sp-text);
            }
            @media (max-width: 640px) {
                .social-edit-panel {
                    padding: 0.75rem;
                }
                .social-meta-grid {
                    grid-template-columns: 1fr;
                }
                .social-meta-span-2 {
                    grid-column: span 1;
                }
                .social-top-preview {
                    grid-template-columns: 1fr;
                }
                .social-top-preview img {
                    width: 100%;
                    height: 140px;
                }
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
                .modal-overlay:not(.open),
                .social-edit-panel[hidden],
                .slot-wrapper[hidden] {
                    display: none;
                }
            </style>

            <section class="social-edit-panel" id="social-edit-panel" data-woosh-artifact="true" aria-label="Social Post Composer" data-cms-i18n-aria-label="social.ariaLabel" hidden>
                <div class="social-panel-header">
                    <div>
                        <h2 class="social-panel-title" data-cms-i18n="social.title">Social Post</h2>
                        <p class="social-panel-subtitle" data-cms-i18n="social.subtitle">Single &lt;pre&gt; post · metadata syncs into &lt;head&gt; automatically</p>
                    </div>
                    <button type="button" class="social-btn" id="social-done-btn" data-cms-i18n="social.doneBtn">Done Editing</button>
                </div>

                <div class="social-section">
                    <div class="social-section-head">
                        <h3 class="social-section-title" data-cms-i18n="social.meta.heading">Basic Metadata (&lt;head&gt;)</h3>
                        <button type="button" class="social-btn social-btn-sm" id="social-meta-reset-btn" data-cms-i18n="social.meta.resetBtn">Auto-fill from post</button>
                    </div>
                    <div class="social-meta-grid">
                        <div class="social-field social-meta-span-2">
                            <label for="social-meta-title" data-cms-i18n="social.meta.titleLabel">Title</label>
                            <input type="text" id="social-meta-title" class="social-input" placeholder="Auto-filled from first line of post..." data-cms-i18n-placeholder="social.meta.titlePlaceholder">
                        </div>
                        <div class="social-field social-meta-span-2">
                            <label for="social-meta-desc" data-cms-i18n="social.meta.descLabel">Description</label>
                            <input type="text" id="social-meta-desc" class="social-input" placeholder="Auto-filled from post content..." data-cms-i18n-placeholder="social.meta.descPlaceholder">
                        </div>
                        <div class="social-field">
                            <label for="social-meta-author" data-cms-i18n="social.meta.authorLabel">Author</label>
                            <input type="text" id="social-meta-author" class="social-input" placeholder="Auto-filled from site configuration..." data-cms-i18n-placeholder="social.meta.authorPlaceholder">
                        </div>
                        <div class="social-field">
                            <label for="social-meta-date" data-cms-i18n="social.meta.dateLabel">Date</label>
                            <input type="date" id="social-meta-date" class="social-input">
                        </div>
                    </div>
                    <div class="social-breadcrumb-box">
                        <div class="social-breadcrumb-row">
                            <span class="social-breadcrumb-trail"><strong data-cms-i18n="social.meta.breadcrumbLabel">BreadcrumbList (JSON-LD)</strong>: <span id="social-breadcrumb-trail"></span></span>
                            <button type="button" class="social-btn social-btn-sm" id="social-breadcrumb-sync-btn" data-cms-i18n="social.meta.breadcrumbSyncBtn">Sync from rel="up"</button>
                        </div>
                        <div class="social-breadcrumb-warning" id="social-breadcrumb-warning" hidden></div>
                    </div>
                </div>

                <div class="social-section">
                    <div class="social-section-head">
                        <h3 class="social-section-title" data-cms-i18n="social.top.heading">Top Image (Max 1)</h3>
                        <button type="button" class="social-btn social-btn-primary social-btn-sm" id="social-top-upload-btn" data-cms-i18n="social.top.uploadBtn">Upload Image</button>
                    </div>
                    <div class="social-row">
                        <input type="text" id="social-top-url-input" class="social-input" placeholder="Image URL or /path/to/image.jpg" aria-label="Top image URL" data-cms-i18n-placeholder="social.top.urlPlaceholder" data-cms-i18n-aria-label="social.top.urlAria">
                        <button type="button" class="social-btn social-btn-sm" id="social-top-set-btn" data-cms-i18n="social.top.setBtn">Set</button>
                    </div>
                    <p class="social-hint" id="social-upload-hint" data-cms-i18n="social.top.uploadHint" hidden>No upload targets active. Connect a Master Directory, Git Worker, or Cloudflare Worker in CMS Config to upload files, or paste a URL above.</p>
                    <div class="social-top-preview" id="social-top-preview" hidden>
                        <img id="social-top-preview-img" src="" alt="">
                        <div style="display:flex;flex-direction:column;gap:0.5rem;">
                            <div class="social-field">
                                <label for="social-top-alt-input" data-cms-i18n="social.top.altLabel">Alt text</label>
                                <input type="text" id="social-top-alt-input" class="social-input" placeholder="Describe this image..." data-cms-i18n-placeholder="social.top.altPlaceholder">
                            </div>
                            <div class="social-row">
                                <button type="button" class="social-btn social-btn-danger social-btn-sm" id="social-top-remove-btn" data-cms-i18n="social.top.removeBtn">Remove Top Image</button>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="social-section">
                    <div class="social-section-head">
                        <h3 class="social-section-title" data-cms-i18n="social.body.heading">Post Content (&lt;pre&gt;)</h3>
                    </div>
                    <textarea id="social-body-textarea" class="social-body-textarea" rows="10" placeholder="Write your post... Press Enter for a new line." data-cms-i18n-placeholder="social.body.placeholder"></textarea>
                    <p class="social-hint" data-cms-i18n="social.body.hint">Press Enter for a line break (CR). Metadata auto-fills as you type.</p>
                </div>

                <div class="social-section" style="margin-bottom:0;">
                    <div class="social-section-head">
                        <h3 class="social-section-title" data-cms-i18n="social.attach.heading">Bottom Attachments</h3>
                        <button type="button" class="social-btn social-btn-primary social-btn-sm" id="social-attach-upload-btn" data-cms-i18n="social.attach.uploadBtn">Upload &amp; Attach</button>
                    </div>
                    <div class="social-row">
                        <input type="text" id="social-attach-url-input" class="social-input" placeholder="Attachment URL (images show inline, files link)" aria-label="Attachment URL" data-cms-i18n-placeholder="social.attach.urlPlaceholder" data-cms-i18n-aria-label="social.attach.urlAria">
                        <input type="text" id="social-attach-label-input" class="social-input" placeholder="Optional alt / link label" aria-label="Attachment label" data-cms-i18n-placeholder="social.attach.labelPlaceholder" data-cms-i18n-aria-label="social.attach.labelAria">
                        <button type="button" class="social-btn social-btn-sm" id="social-attach-add-btn" data-cms-i18n="social.attach.addBtn">Attach</button>
                    </div>

                    <div class="social-attachments-group" id="social-bottom-images-group" hidden>
                        <div class="social-attachments-label" data-cms-i18n="social.attach.imagesLabel">Inline Images</div>
                        <div class="social-image-grid" id="social-bottom-images-list"></div>
                    </div>

                    <div class="social-attachments-group" id="social-bottom-files-group" hidden>
                        <div class="social-attachments-label" data-cms-i18n="social.attach.filesLabel">Linked Files</div>
                        <div class="social-file-list" id="social-bottom-files-list"></div>
                    </div>
                </div>
            </section>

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
                <div class="editor-hint" id="editor-hint">Press ENTER to commit block | SHIFT+ENTER for new line | TAB to indent</div>
            </div>

            <div class="slot-wrapper" id="slot-wrapper"><slot></slot></div>
            <button type="button" id="btn-add-block-bottom" class="btn-add-block">+ Add New Block</button>

            <div class="modal-overlay" id="modal-overlay" data-woosh-artifact="true" aria-hidden="true">
                <div class="modal" id="modal-content" role="dialog" aria-modal="true" aria-labelledby="modal-title">
                    <h3 id="modal-title">Edit</h3>
                    <div id="modal-fields"></div>
                    <div class="modal-actions">
                        <button type="button" id="modal-cancel" class="btn-secondary">Cancel</button>
                        <button type="button" id="modal-secondary" class="btn-secondary" hidden></button>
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
        this.modalSecondary = this.shadowRoot.getElementById('modal-secondary');
        this.addBlockBtn = this.shadowRoot.getElementById('btn-add-block-bottom');
        this.btnModeToggle = this.shadowRoot.getElementById('btn-mode-toggle');
        this.btnFormEditor = this.shadowRoot.getElementById('btn-form-editor');
        this.btnUploadAsset = this.shadowRoot.getElementById('btn-upload-asset');
        this.editorHint = this.shadowRoot.getElementById('editor-hint');

        this.slotWrapper = this.shadowRoot.getElementById('slot-wrapper');
        this.socialPanel = this.shadowRoot.getElementById('social-edit-panel');
        this.socialDoneBtn = this.shadowRoot.getElementById('social-done-btn');
        this.socialMetaTitle = this.shadowRoot.getElementById('social-meta-title');
        this.socialMetaDesc = this.shadowRoot.getElementById('social-meta-desc');
        this.socialMetaAuthor = this.shadowRoot.getElementById('social-meta-author');
        this.socialMetaDate = this.shadowRoot.getElementById('social-meta-date');
        this.socialMetaResetBtn = this.shadowRoot.getElementById('social-meta-reset-btn');
        this.socialBreadcrumbTrail = this.shadowRoot.getElementById('social-breadcrumb-trail');
        this.socialBreadcrumbWarning = this.shadowRoot.getElementById('social-breadcrumb-warning');
        this.socialBreadcrumbSyncBtn = this.shadowRoot.getElementById('social-breadcrumb-sync-btn');
        this.socialTopUploadBtn = this.shadowRoot.getElementById('social-top-upload-btn');
        this.socialTopUrlInput = this.shadowRoot.getElementById('social-top-url-input');
        this.socialTopSetBtn = this.shadowRoot.getElementById('social-top-set-btn');
        this.socialTopPreview = this.shadowRoot.getElementById('social-top-preview');
        this.socialTopPreviewImg = this.shadowRoot.getElementById('social-top-preview-img');
        this.socialTopAltInput = this.shadowRoot.getElementById('social-top-alt-input');
        this.socialTopRemoveBtn = this.shadowRoot.getElementById('social-top-remove-btn');
        this.socialUploadHint = this.shadowRoot.getElementById('social-upload-hint');
        this.socialBodyTextarea = this.shadowRoot.getElementById('social-body-textarea');
        this.socialAttachUploadBtn = this.shadowRoot.getElementById('social-attach-upload-btn');
        this.socialAttachUrlInput = this.shadowRoot.getElementById('social-attach-url-input');
        this.socialAttachLabelInput = this.shadowRoot.getElementById('social-attach-label-input');
        this.socialAttachAddBtn = this.shadowRoot.getElementById('social-attach-add-btn');
        this.socialBottomImagesGroup = this.shadowRoot.getElementById('social-bottom-images-group');
        this.socialBottomImagesList = this.shadowRoot.getElementById('social-bottom-images-list');
        this.socialBottomFilesGroup = this.shadowRoot.getElementById('social-bottom-files-group');
        this.socialBottomFilesList = this.shadowRoot.getElementById('social-bottom-files-list');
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

        // Textarea COMMIT (CR), INDENT (Tab / Shift+Tab / Shift+Enter), and CANCEL (ESC)
        this.textarea.addEventListener('keydown', (e) => {
            if (this.modalOverlay?.classList.contains('open')) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.closeModal();
                }
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                this.commitBlock();
            } else if (e.key === 'Tab') {
                e.preventDefault();
                e.stopPropagation();
                const res = applyTabIndent(
                    this.textarea.value,
                    this.textarea.selectionStart,
                    this.textarea.selectionEnd,
                    this._getActiveIndentUnit(),
                    e.shiftKey
                );
                this.textarea.value = res.value;
                this.textarea.setSelectionRange(res.selectionStart, res.selectionEnd);
            } else if (this.editorMode !== 'markdown' && e.key === 'Enter' && !e.shiftKey) {
                // Plain Enter in HTML mode commits & closes the block
                e.preventDefault();
                e.stopPropagation();
                this.commitBlock();
            } else if (
                e.key === 'Enter' &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                ((this.editorMode !== 'markdown' && e.shiftKey) || (this.editorMode === 'markdown' && !e.shiftKey))
            ) {
                e.preventDefault();
                e.stopPropagation();
                const res = applyNewlineAutoIndent(
                    this.textarea.value,
                    this.textarea.selectionStart,
                    this.textarea.selectionEnd
                );
                this.textarea.value = res.value;
                this.textarea.setSelectionRange(res.selectionStart, res.selectionEnd);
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
            if (this.modalOverlay?.classList.contains('open')) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.closeModal();
                }
                return;
            }
            const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
            const insideControl = path.some(
                (el) => el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)
            );
            if (insideControl) return;

            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) {
                    this.redo();
                } else {
                    this.undo();
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                this.redo();
            }
        };
        window.addEventListener('keydown', this._onWindowKeydown);

        if (!this._hostClickListenerBound) {
            this._hostClickListenerBound = true;
            this.addEventListener('click', (e) => {
                // Guard: only allow editing when editable is true and not in Social edit mode
                if (!this._editable || this._isSocialEditActive()) return;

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
        this.modalSecondary?.addEventListener('click', () => {
            const handler = this.onModalSecondary;
            this.closeModal();
            if (handler) handler();
        });
        this.shadowRoot.getElementById('modal-save').addEventListener('click', () => this.saveModal());
        this.modalOverlay?.addEventListener('click', (e) => {
            if (e.target === this.modalOverlay) {
                this.closeModal();
            }
        });
        this.modalOverlay?.addEventListener('keydown', (e) => {
            if (!this.modalOverlay.classList.contains('open')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.closeModal();
            } else if (e.key === 'Enter' && e.target?.tagName === 'INPUT') {
                const saveBtn = this.shadowRoot.getElementById('modal-save');
                if (saveBtn && saveBtn.style.display !== 'none') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.saveModal();
                }
            }
        });

        this._setupSocialEventListeners();
    }

    _setupSocialEventListeners() {
        this.socialDoneBtn?.addEventListener('click', () => {
            const wooshUi = document.querySelector('woosh-ui');
            const editBtn = wooshUi?.shadowRoot?.getElementById('woosh-edit-btn');
            if (editBtn) {
                editBtn.click();
            } else {
                this.editable = false;
            }
        });

        const bindMetaInput = (inputEl, key) => {
            if (!inputEl) return;
            inputEl.addEventListener('input', () => {
                this._socialMetaEdited[key] = true;
                this._applySocialHeadMeta();
                this.dispatchEvent(new Event('input', { bubbles: true }));
            });
        };
        bindMetaInput(this.socialMetaTitle, 'title');
        bindMetaInput(this.socialMetaDesc, 'desc');
        bindMetaInput(this.socialMetaAuthor, 'authorName');
        bindMetaInput(this.socialMetaDate, 'date');

        this.socialMetaResetBtn?.addEventListener('click', async () => {
            this._socialMetaEdited = {
                title: false,
                desc: false,
                authorName: false,
                date: false,
            };
            this._refreshSocialMetaInputs({ forceAutofill: true });
            await this._resolveSocialBreadcrumbs({ forceRelUp: true });
            this._applySocialHeadMeta();
            this.dispatchEvent(new Event('input', { bubbles: true }));
        });

        this.socialBreadcrumbSyncBtn?.addEventListener('click', async () => {
            await this._resolveSocialBreadcrumbs({ forceRelUp: true });
            this._applySocialHeadMeta();
            this.dispatchEvent(new Event('input', { bubbles: true }));
        });

        // Body <pre> textarea: allow Enter/Return to insert CR normally (no block submission)
        this.socialBodyTextarea?.addEventListener('input', () => {
            this._socialModel.bodyText = this.socialBodyTextarea.value;
            this._refreshSocialMetaInputs();
            this._applySocialHeadMeta();
            this._syncSocialToLightDom({ emitDirty: true, scheduleSnapshot: true });
        });

        // Top image upload & URL controls
        this.socialTopUploadBtn?.addEventListener('click', () => {
            this._openSocialUploader({ kind: 'top', accept: 'image/*' });
        });

        const commitTopUrl = () => {
            const rawUrl = (this.socialTopUrlInput?.value || '').trim();
            if (!rawUrl) {
                this._socialModel.topImage = null;
            } else {
                this._socialModel.topImage = {
                    src: rawUrl,
                    alt: (this.socialTopAltInput?.value || '').trim(),
                };
            }
            this._renderSocialMediaSections();
            this._refreshSocialMetaInputs();
            this._applySocialHeadMeta();
            this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
        };

        this.socialTopSetBtn?.addEventListener('click', commitTopUrl);
        this.socialTopUrlInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitTopUrl();
            }
        });
        this.socialTopAltInput?.addEventListener('input', () => {
            if (this._socialModel.topImage) {
                this._socialModel.topImage.alt = this.socialTopAltInput.value;
                this._syncSocialToLightDom({ emitDirty: true, scheduleSnapshot: true });
            }
        });
        this.socialTopRemoveBtn?.addEventListener('click', () => {
            this._socialModel.topImage = null;
            if (this.socialTopUrlInput) this.socialTopUrlInput.value = '';
            if (this.socialTopAltInput) this.socialTopAltInput.value = '';
            this._renderSocialMediaSections();
            this._refreshSocialMetaInputs();
            this._applySocialHeadMeta();
            this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
        });

        // Bottom attachments upload & URL controls
        this.socialAttachUploadBtn?.addEventListener('click', () => {
            this._openSocialUploader({ kind: 'attachment', accept: '' });
        });

        const addBottomUrlAttachment = () => {
            const url = (this.socialAttachUrlInput?.value || '').trim();
            if (!url) return;
            const customLabel = (this.socialAttachLabelInput?.value || '').trim();
            if (isSocialImageAsset(url)) {
                this._socialModel.bottomImages.push({
                    src: url,
                    alt: customLabel || deriveFileLabel(url),
                });
            } else {
                this._socialModel.bottomFiles.push({
                    href: url,
                    label: customLabel || deriveFileLabel(url),
                });
            }
            if (this.socialAttachUrlInput) this.socialAttachUrlInput.value = '';
            if (this.socialAttachLabelInput) this.socialAttachLabelInput.value = '';
            this._renderSocialMediaSections();
            this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
        };

        this.socialAttachAddBtn?.addEventListener('click', addBottomUrlAttachment);
        this.socialAttachUrlInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                addBottomUrlAttachment();
            }
        });
        this.socialAttachLabelInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                addBottomUrlAttachment();
            }
        });
    }

    async _enterSocialEditMode() {
        if (!this.socialPanel || !this.slotWrapper) return;
        this.slotWrapper.setAttribute('hidden', '');
        this.socialPanel.removeAttribute('hidden');
        this._hydrateSocialPanelFromDom();
        await this.refreshUploadButtonState();
        try {
            this._socialSiteConfig = await loadSiteConfig();
            this._refreshSocialMetaInputs();
            await this._resolveSocialBreadcrumbs({ forceRelUp: false });
            this._applySocialHeadMeta();
        } catch {}
    }

    _exitSocialEditMode(commit = true) {
        if (commit) {
            this._flushSocialSnapshot();
            this._syncSocialToLightDom({ emitDirty: false });
            this._applySocialHeadMeta();
        }
        if (this.socialPanel) {
            this.socialPanel.setAttribute('hidden', '');
        }
        if (this.slotWrapper) {
            this.slotWrapper.removeAttribute('hidden');
        }
    }

    _renderSocialBreadcrumbStatus() {
        if (this.socialBreadcrumbTrail) {
            const items = normalizeBreadcrumbItems(this._socialBreadcrumbList);
            this.socialBreadcrumbTrail.textContent = items.length > 0
                ? items.map((x) => x.name).join(' › ')
                : cmt('social.meta.breadcrumbEmpty');
        }
        if (this.socialBreadcrumbWarning) {
            if (this._socialBreadcrumbWarning) {
                this.socialBreadcrumbWarning.textContent = `⚠️ ${this._socialBreadcrumbWarning}`;
                this.socialBreadcrumbWarning.removeAttribute('hidden');
            } else {
                this.socialBreadcrumbWarning.textContent = '';
                this.socialBreadcrumbWarning.setAttribute('hidden', '');
            }
        }
    }

    async _resolveSocialBreadcrumbs({ forceRelUp = false } = {}) {
        const pageMeta = readPageMeta();
        const existing = normalizeBreadcrumbItems(pageMeta.breadcrumbList || []);
        const currentTitle = (this.socialMetaTitle?.value || pageMeta.title || document.title || '').trim();
        const currentUrl = resolvePageItemUrl({
            canonical: pageMeta.canonical,
            siteConfig: this._socialSiteConfig,
            pathname: window.location.pathname,
        });

        if (!forceRelUp && existing.length > 0) {
            this._socialBreadcrumbList = appendCurrentPageCrumb(existing, {
                currentTitle: currentTitle || existing[existing.length - 1].name,
                currentUrl,
                currentOrigin: window.location.origin,
            });
            this._socialBreadcrumbWarning = '';
            this._renderSocialBreadcrumbStatus();
            return;
        }

        if (!pageMeta.up) {
            this._socialBreadcrumbList = existing;
            this._socialBreadcrumbWarning = existing.length === 0
                ? 'No <link rel="up"> is set on this page; BreadcrumbList was not auto-populated.'
                : '';
            this._renderSocialBreadcrumbStatus();
            return;
        }

        const res = await resolveBreadcrumbListFromRelUp({
            upHref: pageMeta.up,
            upTitle: pageMeta.upTitle,
            currentTitle,
            currentUrl,
            currentPathname: window.location.pathname,
            currentOrigin: window.location.origin,
        });

        if (res.ok) {
            this._socialBreadcrumbList = normalizeBreadcrumbItems(res.items);
        } else {
            this._socialBreadcrumbList = existing;
        }
        this._socialBreadcrumbWarning = res.warning || '';
        this._renderSocialBreadcrumbStatus();
    }

    _hydrateSocialPanelFromDom({ forceMetaAutofill = false } = {}) {
        const parsed = parseSocialPostHtml(this.innerHTML);
        this._socialModel = {
            topImage: parsed.topImage ? { ...parsed.topImage } : null,
            bodyText: parsed.bodyText || '',
            bottomImages: parsed.bottomImages.map((img) => ({ ...img })),
            bottomFiles: parsed.bottomFiles.map((f) => ({ ...f })),
        };

        if (this.socialBodyTextarea && this.socialBodyTextarea.value !== this._socialModel.bodyText) {
            this.socialBodyTextarea.value = this._socialModel.bodyText;
        }
        if (this.socialTopUrlInput) {
            this.socialTopUrlInput.value = this._socialModel.topImage?.src || '';
        }
        if (this.socialTopAltInput) {
            this.socialTopAltInput.value = this._socialModel.topImage?.alt || '';
        }

        const pageMeta = readPageMeta();
        if (forceMetaAutofill) {
            this._socialMetaEdited = {
                title: false,
                desc: false,
                authorName: false,
                date: false,
            };
        } else {
            this._socialMetaEdited = {
                title: Boolean(pageMeta.title && pageMeta.title.trim()),
                desc: Boolean(pageMeta.desc && pageMeta.desc.trim()),
                authorName: Boolean(pageMeta.authorName && pageMeta.authorName.trim()),
                date: Boolean(pageMeta.date && pageMeta.date.trim()),
            };
        }

        if (this.socialMetaTitle) this.socialMetaTitle.value = pageMeta.title || '';
        if (this.socialMetaDesc) this.socialMetaDesc.value = pageMeta.desc || '';
        if (this.socialMetaAuthor) this.socialMetaAuthor.value = pageMeta.authorName || '';
        if (this.socialMetaDate) this.socialMetaDate.value = pageMeta.date || '';

        this._socialBreadcrumbList = normalizeBreadcrumbItems(pageMeta.breadcrumbList || []);
        this._socialBreadcrumbWarning = '';
        this._renderSocialMediaSections();
        this._refreshSocialMetaInputs({ forceAutofill: forceMetaAutofill });
        this._renderSocialBreadcrumbStatus();
        this._applySocialHeadMeta();
    }

    _refreshSocialMetaInputs({ forceAutofill = false } = {}) {
        const pageMeta = readPageMeta();
        const editedFlags = forceMetaAutofill
            ? { title: false, desc: false, authorName: false, date: false }
            : this._socialMetaEdited;

        const currentMeta = {
            ...pageMeta,
            title: this.socialMetaTitle ? this.socialMetaTitle.value : pageMeta.title,
            desc: this.socialMetaDesc ? this.socialMetaDesc.value : pageMeta.desc,
            authorName: this.socialMetaAuthor ? this.socialMetaAuthor.value : pageMeta.authorName,
            date: this.socialMetaDate ? this.socialMetaDate.value : pageMeta.date,
        };

        const derived = deriveSocialMetaDefaults({
            bodyText: this._socialModel.bodyText,
            topImageSrc: this._socialModel.topImage?.src || '',
            currentMeta,
            siteConfig: this._socialSiteConfig,
            pathname: window.location.pathname,
            edited: editedFlags,
        });

        if (this.socialMetaTitle && !editedFlags.title) {
            this.socialMetaTitle.value = derived.title || '';
        }
        if (this.socialMetaDesc && !editedFlags.desc) {
            this.socialMetaDesc.value = derived.desc || '';
        }
        if (this.socialMetaAuthor && !editedFlags.authorName) {
            this.socialMetaAuthor.value = derived.authorName || '';
        }
        if (this.socialMetaDate && !editedFlags.date) {
            this.socialMetaDate.value = derived.date || '';
        }
        return derived;
    }

    _applySocialHeadMeta() {
        const pageMeta = readPageMeta();
        const topSrc = this._socialModel.topImage?.src?.trim() || '';
        const nextValues = deriveSocialMetaDefaults({
            bodyText: this._socialModel.bodyText,
            topImageSrc: topSrc,
            currentMeta: {
                ...pageMeta,
                title: this.socialMetaTitle ? this.socialMetaTitle.value : pageMeta.title,
                desc: this.socialMetaDesc ? this.socialMetaDesc.value : pageMeta.desc,
                authorName: this.socialMetaAuthor ? this.socialMetaAuthor.value : pageMeta.authorName,
                date: this.socialMetaDate ? this.socialMetaDate.value : pageMeta.date,
                image: topSrc,
                ogImage: topSrc,
            },
            siteConfig: this._socialSiteConfig,
            pathname: window.location.pathname,
            edited: {
                title: true,
                desc: true,
                authorName: true,
                date: true,
            },
        });
        nextValues.image = topSrc;
        nextValues.ogImage = topSrc;
        nextValues.twCard = topSrc ? 'summary_large_image' : 'summary';

        const activeBreadcrumbs =
            this._socialBreadcrumbList && this._socialBreadcrumbList.length > 0
                ? this._socialBreadcrumbList
                : pageMeta.breadcrumbList || [];
        if (activeBreadcrumbs.length > 0) {
            const resolvedUrl = resolvePageItemUrl({
                canonical: nextValues.canonical || pageMeta.canonical,
                siteConfig: this._socialSiteConfig,
                pathname: window.location.pathname,
            });
            this._socialBreadcrumbList = appendCurrentPageCrumb(activeBreadcrumbs, {
                currentTitle: nextValues.title || activeBreadcrumbs[activeBreadcrumbs.length - 1].name,
                currentUrl: resolvedUrl,
                currentOrigin: window.location.origin,
            });
            nextValues.breadcrumbList = this._socialBreadcrumbList;
        }
        this._renderSocialBreadcrumbStatus();
        applyPageMeta(nextValues, this._socialSiteConfig);
    }

    _renderSocialMediaSections() {
        // Top Image Preview
        if (this.socialTopPreview && this.socialTopPreviewImg) {
            const top = this._socialModel.topImage;
            if (top && top.src) {
                this.socialTopPreviewImg.src = top.src;
                this.socialTopPreviewImg.alt = top.alt || '';
                if (this.socialTopAltInput && document.activeElement !== this.socialTopAltInput) {
                    this.socialTopAltInput.value = top.alt || '';
                }
                if (this.socialTopUrlInput && document.activeElement !== this.socialTopUrlInput) {
                    this.socialTopUrlInput.value = top.src;
                }
                this.socialTopPreview.removeAttribute('hidden');
            } else {
                this.socialTopPreviewImg.removeAttribute('src');
                this.socialTopPreview.setAttribute('hidden', '');
            }
        }

        // Bottom Inline Images
        if (this.socialBottomImagesGroup && this.socialBottomImagesList) {
            const imgs = this._socialModel.bottomImages;
            this.socialBottomImagesList.innerHTML = '';
            if (imgs.length === 0) {
                this.socialBottomImagesGroup.setAttribute('hidden', '');
            } else {
                this.socialBottomImagesGroup.removeAttribute('hidden');
                imgs.forEach((img, idx) => {
                    const card = document.createElement('div');
                    card.className = 'social-image-card';

                    const thumb = document.createElement('img');
                    thumb.src = img.src;
                    thumb.alt = img.alt || '';
                    card.appendChild(thumb);

                    const altInput = document.createElement('input');
                    altInput.type = 'text';
                    altInput.className = 'social-input';
                    altInput.placeholder = cmt('social.attach.imgAltPlaceholder');
                    altInput.value = img.alt || '';
                    altInput.setAttribute('aria-label', cmt('social.attach.imgAltAria', { num: idx + 1 }));
                    altInput.addEventListener('input', () => {
                        this._socialModel.bottomImages[idx].alt = altInput.value;
                        this._syncSocialToLightDom({ emitDirty: true, scheduleSnapshot: true });
                    });
                    card.appendChild(altInput);

                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'social-btn social-btn-danger social-btn-sm';
                    removeBtn.textContent = cmt('social.attach.removeBtn');
                    removeBtn.addEventListener('click', () => {
                        this._socialModel.bottomImages.splice(idx, 1);
                        this._renderSocialMediaSections();
                        this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
                    });
                    card.appendChild(removeBtn);

                    this.socialBottomImagesList.appendChild(card);
                });
            }
        }

        // Bottom Linked Files
        if (this.socialBottomFilesGroup && this.socialBottomFilesList) {
            const files = this._socialModel.bottomFiles;
            this.socialBottomFilesList.innerHTML = '';
            if (files.length === 0) {
                this.socialBottomFilesGroup.setAttribute('hidden', '');
            } else {
                this.socialBottomFilesGroup.removeAttribute('hidden');
                files.forEach((file, idx) => {
                    const row = document.createElement('div');
                    row.className = 'social-file-row';

                    const link = document.createElement('a');
                    link.className = 'social-file-link';
                    link.href = file.href;
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = file.href;
                    link.title = file.href;
                    row.appendChild(link);

                    const labelInput = document.createElement('input');
                    labelInput.type = 'text';
                    labelInput.className = 'social-input';
                    labelInput.placeholder = cmt('social.attach.fileLabelPlaceholder');
                    labelInput.value = file.label || deriveFileLabel(file.href);
                    labelInput.setAttribute('aria-label', cmt('social.attach.fileLabelAria', { num: idx + 1 }));
                    labelInput.addEventListener('input', () => {
                        this._socialModel.bottomFiles[idx].label = labelInput.value;
                        this._syncSocialToLightDom({ emitDirty: true, scheduleSnapshot: true });
                    });
                    row.appendChild(labelInput);

                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'social-btn social-btn-danger social-btn-sm';
                    removeBtn.textContent = cmt('social.attach.removeBtn');
                    removeBtn.addEventListener('click', () => {
                        this._socialModel.bottomFiles.splice(idx, 1);
                        this._renderSocialMediaSections();
                        this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
                    });
                    row.appendChild(removeBtn);

                    this.socialBottomFilesList.appendChild(row);
                });
            }
        }
    }

    _applySocialTranslations() {
        if (this.socialPanel) {
            applyCmsTranslationsToRoot(this.socialPanel);
        }
        if (this._isSocialEditActive()) {
            this._renderSocialMediaSections();
        }
    }

    _syncSocialToLightDom({
        emitDirty = true,
        scheduleSnapshot = false,
        pushImmediateSnapshot = false,
    } = {}) {
        const nextHtml = buildSocialPostHtml(this._socialModel);
        this._socialSyncingDom = true;
        try {
            if (this.innerHTML !== nextHtml) {
                this.innerHTML = nextHtml;
            }
        } finally {
            this._socialSyncingDom = false;
        }
        if (emitDirty) {
            this.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (pushImmediateSnapshot) {
            if (this._socialSnapshotTimer) {
                clearTimeout(this._socialSnapshotTimer);
                this._socialSnapshotTimer = null;
            }
            this.pushSnapshot();
        } else if (scheduleSnapshot) {
            this._scheduleSocialSnapshot();
        }
    }

    _scheduleSocialSnapshot() {
        if (this._socialSnapshotTimer) {
            clearTimeout(this._socialSnapshotTimer);
        }
        this._socialSnapshotTimer = setTimeout(() => {
            this._socialSnapshotTimer = null;
            this.pushSnapshot();
        }, 400);
    }

    _flushSocialSnapshot() {
        if (this._socialSnapshotTimer) {
            clearTimeout(this._socialSnapshotTimer);
            this._socialSnapshotTimer = null;
            this.pushSnapshot();
        }
    }

    async _openSocialUploader({ kind, accept = '' }) {
        const requestId = `social-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        this._socialPendingUploadRequest = { id: requestId, kind };
        const defaultDir = getDefaultAssetDir('block-editor', window.location.pathname);
        emitWooshEvent(WOOSH_EVENTS.OPEN_ASSET_UPLOADER, {
            source: 'block-editor',
            defaultDir,
            currentPath: window.location.pathname,
            blockEditor: this,
            requestId,
            accept,
            autoCloseOnUpload: true,
        });
    }

    _handleSocialAssetUploaded(detail = {}) {
        if (!this._socialPendingUploadRequest) return;
        if (!detail.requestId || detail.requestId !== this._socialPendingUploadRequest.id) return;
        const { kind } = this._socialPendingUploadRequest;
        this._socialPendingUploadRequest = null;

        const uri = String(detail.uri || '').trim();
        if (!uri) return;
        const label = String(detail.filename || '').trim() || deriveFileLabel(uri);
        const isImg = typeof detail.isImage === 'boolean'
            ? detail.isImage
            : isSocialImageAsset(uri, detail.mimeType || '');

        if (kind === 'top') {
            this._socialModel.topImage = {
                src: uri,
                alt: this._socialModel.topImage?.alt || label,
            };
            if (this.socialTopUrlInput) this.socialTopUrlInput.value = uri;
            if (this.socialTopAltInput && !this.socialTopAltInput.value) {
                this.socialTopAltInput.value = label;
            }
        } else if (isImg) {
            this._socialModel.bottomImages.push({ src: uri, alt: label });
        } else {
            this._socialModel.bottomFiles.push({ href: uri, label });
        }

        this._renderSocialMediaSections();
        this._refreshSocialMetaInputs();
        this._applySocialHeadMeta();
        this._syncSocialToLightDom({ emitDirty: true, pushImmediateSnapshot: true });
    }

    ensureInitialTextarea() {
        if (this._isSocialEditActive()) return;
        if (!this.activeElement) {
            this.showTextarea();
        }
    }

    _getActiveIndentUnit() {
        return this._indentState?.indentUnit || this._contextIndent?.indentUnit || '    ';
    }

    stripBlockIndentation(rawHtml) {
        return stripBlockIndentation(rawHtml);
    }

    applyBlockIndentation(text, indentState, contextIndent = this._contextIndent) {
        return applyBlockIndentation(text, indentState, contextIndent);
    }

    toggleEditorMode() {
        if (!this.textarea) return;

        if (this.editorMode === 'html' && this.activeElement !== this) {
            const scopeLabel = this.isNewBlock
                ? `new &lt;${escapeHtml(this.currentTag)}&gt; block`
                : `&lt;${escapeHtml(this.getElementTagAndClass(this.activeElement))}&gt;`;
            this.openConfirmModal({
                title: 'Switch Sub-Block to Markdown?',
                messageHtml: `
                    <p class="modal-message">You are currently editing <code>${scopeLabel}</code> rather than the entire <code>&lt;block-editor&gt;</code> contents.</p>
                    <p class="modal-warning-note">Converting a sub-block to Markdown can flatten nested HTML structure or drop element attributes on commit. Switch to the whole block-editor root or confirm converting only this sub-block.</p>
                `,
                confirmLabel: 'Convert Sub-Block',
                secondaryLabel: 'Edit Whole Block',
                onSecondary: () => {
                    if (this.isNewBlock && !this.textarea.value.trim()) {
                        this.hideTextarea();
                    } else {
                        this.commitBlock(false);
                    }
                    this.editRoot = this;
                    this.startEditing(this);
                    this._performToggleEditorMode();
                },
                onConfirm: () => {
                    this._performToggleEditorMode();
                },
            });
            return;
        }

        this._performToggleEditorMode();
    }

    _performToggleEditorMode() {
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
                this.editorHint.textContent = 'Press CTRL+ENTER to commit Markdown | ENTER for new line | TAB to indent';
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
                this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line | TAB to indent';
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
            this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line | TAB to indent';
        }

        this.activeElement = targetEl;
        this.isNewBlock = !targetEl;
        this._editingAttrs = new Map();
        this._contextIndent = inferParentIndentContext(targetEl, this.editRoot, this);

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
                if (this._contextIndent.isRawElement) {
                    this.textarea.value = targetEl.innerHTML;
                    this._indentState = null;
                } else {
                    const { text, indentState } = this.stripBlockIndentation(targetEl.innerHTML);
                    this.textarea.value = text;
                    this._indentState = indentState;
                }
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
        this._contextIndent = null;
        this.editorMode = 'html';
        if (this.btnModeToggle) {
            this.btnModeToggle.textContent = 'MD';
            this.btnModeToggle.title = 'Switch to Markdown editor';
            this.btnModeToggle.classList.remove('mode-active');
        }
        if (this.editorHint) {
            this.editorHint.textContent = 'Press ENTER to commit block | SHIFT+ENTER for new line | TAB to indent';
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
                    <p id="attr-empty-msg" style="color: var(--be-muted, #3b5946); text-align: center; margin: 1rem 0;${currentAttrs.length > 0 ? ' display: none;' : ''}">No attributes set.</p>
                </div>
                <p style="font-size: 0.75rem; color: var(--be-muted, #3b5946); margin: 0.45rem 0 0;">Inline <code>style</code> attributes are reserved and ignored on save.</p>
                <button type="button" id="btn-add-attr-row" class="btn-secondary" style="width: 100%; margin-top: 0.75rem;">+ Add Attribute</button>
            `;

            const listContainer = this.modalFields.querySelector('#attr-list-container');
            const emptyMsg = this.modalFields.querySelector('#attr-empty-msg');

            const syncEmptyState = () => {
                if (!emptyMsg || !listContainer) return;
                const hasRows = listContainer.querySelectorAll('.attr-row').length > 0;
                emptyMsg.style.display = hasRows ? 'none' : 'block';
            };

            const createAttrRowEl = (name = '', val = '') => {
                const row = document.createElement('div');
                row.className = 'attr-row';
                row.innerHTML = `
                    <input type="text" class="attr-key" value="${escapeHtml(name)}" placeholder="Attribute name (e.g. data-id)" aria-label="Attribute name">
                    <input type="text" class="attr-val" value="${escapeHtml(val)}" placeholder="Value" aria-label="Attribute value">
                    <button type="button" class="btn-attr-remove" data-key="${escapeHtml(name)}" style="color: var(--be-danger, #ef4444); font-weight: bold; border: none; background: none; font-size: 1.25rem; cursor: pointer;" title="Remove Attribute" aria-label="Remove Attribute">×</button>
                `;
                row.querySelector('.btn-attr-remove').onclick = () => {
                    row.remove();
                    syncEmptyState();
                };
                return row;
            };

            currentAttrs.forEach(([name, val]) => {
                listContainer.appendChild(createAttrRowEl(name, val));
            });
            syncEmptyState();

            this.modalFields.querySelector('#btn-add-attr-row').onclick = () => {
                const newRow = createAttrRowEl('', '');
                listContainer.appendChild(newRow);
                syncEmptyState();
                listContainer.scrollTop = listContainer.scrollHeight;
                newRow.querySelector('.attr-key')?.focus();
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
            this.pushSnapshot();
            this.innerHTML = '';
            this.textarea.value = '';
            this.hideTextarea();
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.pushSnapshot();
            return;
        }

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
    openModal(title, fields, onSave, options = {}) {
        this._modalTriggerEl = this.shadowRoot?.activeElement || document.activeElement || null;
        this.injectEditStyles();
        this.modalTitle.textContent = title;
        this.modalFields.innerHTML = fields.map(f => `
            <div class="modal-field">
                <label for="modal-input-${escapeHtml(f.id)}">${escapeHtml(f.label)}${f.required ? ' <span style="color:#dc2626">*</span>' : ''}</label>
                <input type="${escapeHtml(f.type || 'text')}" id="modal-input-${escapeHtml(f.id)}" value="${escapeHtml(f.value || '')}"${f.required ? ' required aria-required="true"' : ''}>
                ${f.required ? '<span class="modal-field-error" id="error-' + escapeHtml(f.id) + '" style="color:#dc2626;font-size:0.75rem;display:none" role="alert"></span>' : ''}
            </div>
        `).join('');

        const saveBtn = this.shadowRoot.getElementById('modal-save');
        if (saveBtn) {
            saveBtn.style.display = '';
            saveBtn.textContent = options.confirmLabel || 'Save Changes';
        }
        if (this.modalSecondary) {
            if (options.secondaryLabel && typeof options.onSecondary === 'function') {
                this.modalSecondary.hidden = false;
                this.modalSecondary.textContent = options.secondaryLabel;
                this.onModalSecondary = options.onSecondary;
            } else {
                this.modalSecondary.hidden = true;
                this.modalSecondary.textContent = '';
                this.onModalSecondary = null;
            }
        }

        this.modalOverlay.setAttribute('aria-hidden', 'false');
        this.modalOverlay.classList.add('open');
        this.onModalSave = onSave;

        const firstInput = this.modalFields.querySelector('input');
        const focusTarget = firstInput || saveBtn;
        if (focusTarget) setTimeout(() => focusTarget.focus(), 50);
    }

    openConfirmModal({ title, messageHtml, confirmLabel = 'Confirm', secondaryLabel = '', onConfirm, onSecondary = null }) {
        this.openModal(title, [], () => {
            if (onConfirm) onConfirm();
        }, {
            confirmLabel,
            secondaryLabel,
            onSecondary,
        });
        this.modalFields.innerHTML = messageHtml;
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
            const firstInvalid = fields.find(f => f.hasAttribute('required') && !f.value.trim());
            if (firstInvalid) firstInvalid.focus();
            return;
        }

        const saveHandler = this.onModalSave;
        this.closeModal();
        if (saveHandler) saveHandler(data);
    }

    handleLinkAction(existingLink = null) {
        let linkEl = existingLink;
        if (!linkEl && this.activeElement && this.activeElement.tagName?.toLowerCase() === 'a') {
            linkEl = this.activeElement;
        }

        const start = this.textarea?.selectionStart || 0;
        const end = this.textarea?.selectionEnd || 0;
        const val = this.textarea?.value || '';
        const selectedText = val ? val.substring(start, end) : '';
        const matchedLink = (!linkEl && val)
            ? findEditableLink(val, this.editorMode, start, end)
            : null;

        let existingHref = 'https://';
        let existingText = selectedText;

        if (linkEl) {
            existingHref = linkEl.getAttribute('href') || linkEl.href || 'https://';
            existingText = linkEl.textContent || '';
        } else if (matchedLink) {
            existingHref = matchedLink.href || 'https://';
            existingText = matchedLink.text || '';
        }

        this.openModal(linkEl || matchedLink ? 'Edit Link' : 'Insert Link', [
            { id: 'url', label: 'URL', value: existingHref, required: true },
            { id: 'text', label: 'Text', value: existingText }
        ], (data) => {
            if (linkEl) {
                linkEl.setAttribute('href', data.url);
                if (data.text) {
                    linkEl.textContent = data.text;
                } else if (!linkEl.textContent.trim()) {
                    linkEl.textContent = data.url;
                }
                if (this.textarea && this.container.style.display !== 'none') {
                    const liveMatch = findEditableLink(this.textarea.value, this.editorMode, start, end);
                    if (liveMatch) {
                        const replacement = buildLinkMarkup(liveMatch, data, this.editorMode);
                        this.textarea.value =
                            this.textarea.value.slice(0, liveMatch.start) +
                            replacement +
                            this.textarea.value.slice(liveMatch.end);
                    }
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else if (matchedLink) {
                const replacement = buildLinkMarkup(matchedLink, data, this.editorMode);
                const cur = this.textarea.value;
                this.textarea.value = cur.slice(0, matchedLink.start) + replacement + cur.slice(matchedLink.end);
                const caret = matchedLink.start + replacement.length;
                this.textarea.setSelectionRange(caret, caret);
                this.textarea.focus();
            } else {
                const markup = buildLinkMarkup(null, data, this.editorMode);
                this.insertAtCursor(markup);
            }
        });
    }

    handleImageAction(existingImg = null) {
        let imgEl = existingImg;
        if (!imgEl && this.activeElement && this.activeElement.tagName?.toLowerCase() === 'img') {
            imgEl = this.activeElement;
        }

        const start = this.textarea?.selectionStart || 0;
        const end = this.textarea?.selectionEnd || 0;
        const val = this.textarea?.value || '';
        const matchedImg = (!imgEl && val)
            ? findEditableImage(val, this.editorMode, start, end)
            : null;

        let existingSrc = '';
        let existingAlt = '';
        let existingWidth = '';

        if (imgEl) {
            existingSrc = imgEl.getAttribute('src') || imgEl.src || '';
            existingAlt = imgEl.getAttribute('alt') || imgEl.alt || '';
            existingWidth = imgEl.getAttribute('width') || '';
        } else if (matchedImg) {
            existingSrc = matchedImg.src || '';
            existingAlt = matchedImg.alt || '';
            existingWidth = matchedImg.width || '';
        }

        this.openModal(imgEl || matchedImg ? 'Edit Image' : 'Insert Image', [
            { id: 'src', label: 'Image URL', value: existingSrc, required: true },
            { id: 'alt', label: 'Accessible description (required)', value: existingAlt, required: true },
            { id: 'width', label: 'Width (optional)', value: existingWidth }
        ], (data) => {
            if (imgEl) {
                imgEl.setAttribute('src', data.src);
                if (data.alt) imgEl.setAttribute('alt', data.alt); else imgEl.removeAttribute('alt');
                if (data.width) imgEl.setAttribute('width', data.width); else imgEl.removeAttribute('width');
                if (this.textarea && this.container.style.display !== 'none') {
                    const liveMatch = findEditableImage(this.textarea.value, this.editorMode, start, end);
                    if (liveMatch) {
                        const replacement = buildImageMarkup(liveMatch, data, this.editorMode);
                        this.textarea.value =
                            this.textarea.value.slice(0, liveMatch.start) +
                            replacement +
                            this.textarea.value.slice(liveMatch.end);
                    }
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else if (matchedImg) {
                const replacement = buildImageMarkup(matchedImg, data, this.editorMode);
                const cur = this.textarea.value;
                this.textarea.value = cur.slice(0, matchedImg.start) + replacement + cur.slice(matchedImg.end);
                const caret = matchedImg.start + replacement.length;
                this.textarea.setSelectionRange(caret, caret);
                this.textarea.focus();
            } else if (this.editorMode === 'html' && this.currentTag === 'img') {
                const imgHtml = buildImageMarkup(null, data, 'html');
                const wrapper = document.createElement('div');
                wrapper.innerHTML = imgHtml;
                const newImgEl = wrapper.firstElementChild;
                if (newImgEl) {
                    if (!this.isNewBlock && this.activeElement && this.activeElement !== this) {
                        this.activeElement.replaceWith(newImgEl);
                        this.hideTextarea();
                    } else {
                        this.editRoot.appendChild(newImgEl);
                        this.showTextarea();
                    }
                    this.dispatchEvent(new Event('input', { bubbles: true }));
                    this.pushSnapshot();
                }
            } else {
                const markup = buildImageMarkup(null, data, this.editorMode);
                this.insertAtCursor(markup);
            }
        });
    }

    async refreshUploadButtonState() {
        const btn = this.btnUploadAsset;
        try {
            const avail = await detectActiveAssetTargets();
            this._socialUploadHasTargets = Boolean(avail.hasAnyActive);
            const defaultDir = getDefaultAssetDir('block-editor', window.location.pathname);

            if (btn) {
                btn.disabled = !avail.hasAnyActive;
                btn.title = avail.hasAnyActive
                    ? `Upload Asset to ${defaultDir}`
                    : 'Upload disabled: connect File System API directory, enable Git Worker, or configure Cloudflare Worker API (OPFS is disabled)';
            }

            if (this.socialUploadHint) {
                if (avail.hasAnyActive) {
                    this.socialUploadHint.setAttribute('hidden', '');
                } else {
                    this.socialUploadHint.removeAttribute('hidden');
                }
            }
        } catch {
            this._socialUploadHasTargets = false;
            if (btn) btn.disabled = true;
            this.socialUploadHint?.removeAttribute('hidden');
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
