class BlockEditor extends HTMLElement {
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

        this._onWindowResize = () => {
            if (this.container && this.container.style.display !== 'none') {
                this.positionEditor(this.activeElement);
            }
        };

        // Undo/Redo & Versioning
        this.undoStack = [];
        this.redoStack = [];
        this.maxStackSize = 50;
        this.storageKey = `WooshUndo_${window.location.pathname}`;
        this.versionKey = `WooshVersions_${window.location.pathname}`;

        this.loadHistory();
    }

    get editable() {
        return this._editable;
    }

    set editable(val) {
        const v = val === true || val === 'true' || val === '';
        this._editable = v;
        if (v) {
            if (!this.hasAttribute('editable')) {
                this.setAttribute('editable', '');
            }
            // Inject global styles only when entering edit mode
            this.injectGlobalStyles();
        } else {
            if (this.hasAttribute('editable')) {
                this.removeAttribute('editable');
            }
            // When turning off editing, remove global styles and clean up
            this.removeGlobalStyles();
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
        // Show/hide the "Add New Block" button based on edit mode
        if (this.addBlockBtn) {
            this.addBlockBtn.style.display = v ? 'flex' : 'none';
        }
    }

    attributeChangedCallback(name, oldVal, newVal) {
        if (name === 'editable') {
            this._editable = newVal !== null;
            if (!this._editable) {
                this.removeGlobalStyles();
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
            } else {
                this.injectGlobalStyles();
            }
            // Show/hide the "Add New Block" button based on edit mode
            if (this.addBlockBtn) {
                this.addBlockBtn.style.display = this._editable ? 'flex' : 'none';
            }
        }
    }

    get value() {
        const temp = document.createElement('div');
        Array.from(this.childNodes).forEach(node => {
            if (node !== this.modalOverlay && node !== this.container) {
                temp.appendChild(node.cloneNode(true));
            }
        });

        // Clean up empty style attributes and internal editing classes
        temp.querySelectorAll('*').forEach(el => {
            el.classList.remove('woosh-editing-target', 'woosh-entered', 'woosh-has-entered-child', 'has-entered-element');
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
            localStorage.setItem(this.storageKey, JSON.stringify(this.undoStack));
        } catch (e) {
            console.warn('Failed to save history to localStorage', e);
        }
    }

    loadHistory() {
        try {
            const saved = localStorage.getItem(this.storageKey);
            if (saved) {
                this.undoStack = JSON.parse(saved);
            } else {
                // Initial snapshot without delay
                queueMicrotask(() => {
                    if (this.undoStack.length === 0) this.pushSnapshot();
                });
            }
        } catch (e) {
            console.warn('Failed to load history from localStorage', e);
        }
    }

    showVersions() {
        const versions = JSON.parse(localStorage.getItem(this.versionKey) || '[]');
        this.modalTitle.textContent = 'Version History';
        this.modalFields.innerHTML = versions.length === 0
            ? '<p style="color: #64748b; text-align: center; padding: 2rem;">No versions saved yet.</p>'
            : `<div style="max-height: 400px; overflow-y: auto;">
                ${versions.reverse().map((v, i) => `
                    <div class="version-list-item">
                        <div class="version-info">
                            <span class="version-label">${v.label}</span>
                            <span class="version-date">${new Date(v.timestamp).toLocaleString()}</span>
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
                const versions = JSON.parse(localStorage.getItem(this.versionKey) || '[]');
                if (confirm(`Restore this version? current unsaved changes will be lost.`)) {
                    this.value = versions[idx].html;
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
    }

    saveVersion(label = '') {
        try {
            const versions = JSON.parse(localStorage.getItem(this.versionKey) || '[]');
            versions.push({
                timestamp: Date.now(),
                label: label || `Version ${versions.length + 1}`,
                html: this.value
            });
            localStorage.setItem(this.versionKey, JSON.stringify(versions));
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
        window.addEventListener('resize', this._onWindowResize);
        // Only show initial textarea if editable
        if (this._editable) {
            this.ensureInitialTextarea();
        }
        if (this.addBlockBtn) {
            this.addBlockBtn.style.display = this._editable ? 'flex' : 'none';
        }
        this.injectGlobalStyles();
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

            /* Ensure SmartPage CMS toolbar is always foremost */
            smart-page-ui,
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
        this.removeGlobalStyles();
    }

    render() {
        const style = `
            .textarea-container {
                all: initial;
                display: none;
                position: absolute !important;
                z-index: 3000 !important;
                left: 0 !important;
                right: 0 !important;
                width: 100% !important;
                box-sizing: border-box !important;
                background: #ffffff !important;
                padding: 1.5rem !important;
                border-radius: 1rem !important;
                border: 1px solid #cbd5e1 !important;
                box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.08) !important;
                isolation: isolate !important;
                font-family: 'JetBrains Mono', monospace !important;
                color: #334155 !important;
                line-height: 1.5 !important;
                text-align: left !important;
                --glow: none !important;
                text-shadow: none !important;
                filter: none !important;
                margin: 0 !important;
                animation: fadeIn 0.2s ease-out;
            }
            .textarea-container * {
                --glow: none !important;
                text-shadow: none !important;
                filter: none !important;
                box-sizing: border-box !important;
                font-family: 'JetBrains Mono', monospace;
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
                font-family: 'JetBrains Mono', monospace;
                color: #334155;
                background: white;
                text-shadow: none !important;
            }
            .editor-ui {
                background: #f8fafc !important;
                border: 1px solid #e2e8f0 !important;
                padding: 1rem !important;
                display: flex !important;
                flex-direction: column !important;
                gap: 0.75rem !important;
                border-radius: 1rem !important;
                margin-bottom: 1.5rem !important;
                box-shadow: none !important;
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
                text-shadow: none !important;
            }
            .crumb-label {
                font-weight: 700 !important;
                text-transform: uppercase !important;
                letter-spacing: 0.05em !important;
                font-size: 0.7rem !important;
                color: #94a3b8 !important;
                margin-right: 0.25rem !important;
                user-select: none !important;
                text-shadow: none !important;
            }
            .crumb-trail {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 0.3rem;
            }
            .crumb-btn {
                background: white !important;
                border: 1px solid #cbd5e1 !important;
                border-radius: 0.4rem !important;
                padding: 0.25rem 0.55rem !important;
                font-size: 0.8125rem !important;
                font-weight: 600 !important;
                color: #334155 !important;
                cursor: pointer !important;
                min-height: auto !important;
                min-width: auto !important;
                transition: all 0.15s ease !important;
                display: inline-flex !important;
                align-items: center !important;
                text-shadow: none !important;
                font-family: 'JetBrains Mono', monospace !important;
                box-shadow: none !important;
                text-transform: none !important;
                text-decoration: none !important;
            }
            .crumb-btn:hover {
                background: #eef2ff !important;
                border-color: #6366f1 !important;
                color: #4f46e5 !important;
                transform: translateY(-1px) !important;
                box-shadow: 0 2px 4px rgba(99, 102, 241, 0.15) !important;
            }
            .crumb-separator {
                color: #94a3b8 !important;
                font-weight: 600 !important;
                user-select: none !important;
                margin: 0 0.1rem !important;
                text-shadow: none !important;
            }
            .crumb-current {
                background: #e0e7ff !important;
                border: 1px solid #c7d2fe !important;
                color: #3730a3 !important;
                border-radius: 0.4rem !important;
                padding: 0.25rem 0.55rem !important;
                font-size: 0.8125rem !important;
                font-weight: 700 !important;
                display: inline-flex !important;
                align-items: center !important;
                text-shadow: none !important;
                font-family: 'JetBrains Mono', monospace !important;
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
                font-size: 0.8125rem !important;
                font-weight: 700 !important;
                color: #475569 !important;
                white-space: nowrap !important;
                user-select: none !important;
                margin-right: 0.25rem !important;
                text-shadow: none !important;
                font-family: 'JetBrains Mono', monospace !important;
                letter-spacing: normal !important;
                text-transform: none !important;
            }
            #tag-selector {
                width: 70px !important;
                padding: 0.5rem 0.6rem !important;
                border: 1px solid #cbd5e1 !important;
                border-radius: 0.5rem !important;
                font-size: 0.875rem !important;
                font-weight: 600 !important;
                color: #334155 !important;
                background: white !important;
                box-sizing: border-box !important;
                font-family: 'JetBrains Mono', monospace !important;
                text-shadow: none !important;
                box-shadow: none !important;
            }
            #tag-selector:focus {
                outline: none !important;
                border-color: #6366f1 !important;
                box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15) !important;
            }
            #children-selector {
                max-width: 280px !important;
                min-width: 150px !important;
                padding: 0.5rem 2rem 0.5rem 0.65rem !important;
                border: 1px solid #cbd5e1 !important;
                border-radius: 0.5rem !important;
                font-size: 0.875rem !important;
                font-weight: 600 !important;
                color: #334155 !important;
                background-color: white !important;
                cursor: pointer !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                min-height: 40px !important;
                font-family: 'JetBrains Mono', monospace !important;
                text-shadow: none !important;
                box-shadow: none !important;
            }
            #children-selector:focus {
                outline: none !important;
                border-color: #6366f1 !important;
                box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15) !important;
            }
            #children-selector option {
                font-family: 'JetBrains Mono', monospace !important;
                color: #334155 !important;
                background: white !important;
                text-shadow: none !important;
            }
            button, select {
                padding: 0.75rem 1.25rem !important;
                border: 1px solid #cbd5e1 !important;
                background: white !important;
                border-radius: 0.75rem !important;
                cursor: pointer !important;
                font-size: 0.9375rem !important;
                font-weight: 600 !important;
                font-family: 'JetBrains Mono', monospace !important;
                transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1) !important;
                color: #334155 !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 0.5rem !important;
                min-height: 48px !important;
                min-width: 48px !important;
                text-shadow: none !important;
                box-shadow: none !important;
                text-transform: none !important;
                text-decoration: none !important;
                letter-spacing: normal !important;
                filter: none !important;
            }
            button b, button i, button u {
                color: inherit !important;
                text-shadow: none !important;
                letter-spacing: normal !important;
            }
            button:hover {
                background: #f1f5f9 !important;
                border-color: #cbd5e1 !important;
                transform: translateY(-1px) !important;
                color: #1e293b !important;
            }
            button.btn-danger {
                color: #dc2626 !important;
                border-color: #fecaca !important;
            }
            button.btn-danger:hover {
                background: #fef2f2 !important;
                border-color: #f87171 !important;
                color: #b91c1c !important;
            }
            button.btn-secondary {
                background: #f8fafc !important;
                color: #475569 !important;
            }
            button.btn-secondary:hover {
                background: #f1f5f9 !important;
                color: #1e293b !important;
            }
            button:active {
                transform: translateY(0) !important;
            }
            button.active {
                background: #eef2ff !important;
                border-color: #6366f1 !important;
                color: #4f46e5 !important;
            }
            select {
                appearance: none !important;
                padding-right: 2rem !important;
                background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%23475569'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' stroke-width='2' d='M19 9l-7 7-7-7'%3E%3C/path%3E%3C/svg%3E") !important;
                background-repeat: no-repeat !important;
                background-position: right 0.5rem center !important;
                background-size: 1rem !important;
            }
            textarea {
                width: 100% !important;
                min-height: 150px !important;
                padding: 1rem !important;
                border: 2px solid #6366f1 !important;
                border-radius: 0.75rem !important;
                font-family: 'JetBrains Mono', monospace !important;
                font-size: 1rem !important;
                line-height: 1.6 !important;
                outline: none !important;
                box-sizing: border-box !important;
                box-shadow: 0 4px 6px -1px rgba(99, 102, 241, 0.1) !important;
                margin: 0 !important;
                color: #0f172a !important;
                background: #ffffff !important;
                text-shadow: none !important;
                letter-spacing: normal !important;
                text-transform: none !important;
            }
            .editor-hint {
                font-size: 0.75rem !important;
                color: #94a3b8 !important;
                margin-top: 0.5rem !important;
                font-weight: 500 !important;
                text-shadow: none !important;
                font-family: 'JetBrains Mono', monospace !important;
                letter-spacing: normal !important;
                text-transform: none !important;
                user-select: none !important;
            }
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(10px); }
                to { opacity: 1; transform: translateY(0); }
            }
        `;

        this.shadowRoot.innerHTML = `
            <style>
                :host {
                    display: block !important;
                    position: relative !important;
                    --glow: none !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace;
                }
                :host * {
                    --glow: none !important;
                    text-shadow: none !important;
                    box-sizing: border-box;
                }
                /* UI elements only — no global font bleed */
                .editor-ui, .ui-group, button, select, textarea, input, label, h3, .modal-overlay, .modal, .modal-field, .modal-actions {
                    font-family: 'JetBrains Mono', monospace !important;
                    text-shadow: none !important;
                    --glow: none !important;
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
                    outline: 2px solid #6366f1 !important;
                    outline-offset: 3px !important;
                    border-radius: 4px !important;
                    box-shadow: 0 0 0 5px rgba(99, 102, 241, 0.15) !important;
                    position: relative !important;
                    z-index: 2 !important;
                }

                .btn-add-block {
                    margin: 1.5rem auto !important;
                    width: auto !important;
                    padding: 0.75rem 2rem !important;
                    background: #f8fafc !important;
                    border: 2px dashed #cbd5e1 !important;
                    color: #64748b !important;
                    font-weight: 600 !important;
                    display: none;
                    align-items: center !important;
                    gap: 0.5rem !important;
                    transition: all 0.2s !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                    letter-spacing: normal !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                    position: relative !important;
                    z-index: 2000 !important;
                    isolation: isolate !important;
                    cursor: pointer !important;
                    border-radius: 0.75rem !important;
                }
                :host([editable]) .btn-add-block,
                :host([editable]) #btn-add-block-bottom {
                    display: flex !important;
                }
                :host(:not([editable])) .btn-add-block,
                :host(:not([editable])) #btn-add-block-bottom {
                    display: none !important;
                }
                .btn-add-block:hover {
                    background: #f1f5f9 !important;
                    border-color: #6366f1 !important;
                    color: #4f46e5 !important;
                    transform: translateY(-2px) !important;
                }

                /* Modal Styles */
                .modal-overlay {
                    position: fixed !important;
                    top: 0 !important;
                    left: 0 !important;
                    right: 0 !important;
                    bottom: 0 !important;
                    background: rgba(15, 23, 42, 0.6) !important;
                    backdrop-filter: blur(8px) !important;
                    display: flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    z-index: 4000 !important;
                    isolation: isolate !important;
                    visibility: hidden;
                    opacity: 0;
                    transition: all 0.3s ease !important;
                    --glow: none !important;
                    text-shadow: none !important;
                    filter: none !important;
                }
                .modal-overlay.open { visibility: visible !important; opacity: 1 !important; }
                .modal {
                    background: white !important;
                    padding: 2rem !important;
                    border-radius: 1.5rem !important;
                    width: 90% !important;
                    max-width: 480px !important;
                    box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.3) !important;
                    transform: scale(0.9) translateY(20px);
                    transition: all 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) !important;
                    color: #0f172a !important;
                    text-shadow: none !important;
                    --glow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                    letter-spacing: normal !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                }
                .modal-overlay.open .modal { transform: scale(1) translateY(0) !important; }
                .modal h3 {
                    margin-top: 0 !important;
                    margin-bottom: 1.5rem !important;
                    font-size: 1.5rem !important;
                    font-weight: 800 !important;
                    color: #0f172a !important;
                    letter-spacing: -0.025em !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                }
                .modal-field { margin-bottom: 1.5rem !important; }
                .modal-field label {
                    display: block !important;
                    font-size: 0.875rem !important;
                    font-weight: 600 !important;
                    margin-bottom: 0.5rem !important;
                    color: #475569 !important;
                    text-shadow: none !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                }
                .modal-field input {
                    width: 100% !important;
                    padding: 0.875rem !important;
                    border: 1px solid #e2e8f0 !important;
                    border-radius: 0.75rem !important;
                    box-sizing: border-box !important;
                    font-size: 1rem !important;
                    background: #f8fafc !important;
                    color: #0f172a !important;
                    transition: all 0.2s !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                }
                .modal-field input:focus {
                    outline: none !important;
                    border-color: #6366f1 !important;
                    background: white !important;
                    box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.1) !important;
                }
                .modal-actions {
                    display: flex !important;
                    justify-content: flex-end !important;
                    gap: 1rem !important;
                    margin-top: 2rem !important;
                }
                .btn-primary {
                    background: #6366f1 !important;
                    color: white !important;
                    border: none !important;
                    padding: 0.75rem 1.5rem !important;
                    cursor: pointer !important;
                    border-radius: 0.75rem !important;
                    font-weight: 600 !important;
                    transition: all 0.2s !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                    letter-spacing: normal !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                }
                .btn-primary:hover {
                    background: #4f46e5 !important;
                    transform: translateY(-1px) !important;
                    box-shadow: 0 4px 12px rgba(99, 102, 241, 0.3) !important;
                }
                .btn-secondary {
                    background: #f1f5f9 !important;
                    color: #475569 !important;
                    border: 1px solid #e2e8f0 !important;
                    padding: 0.75rem 1.5rem !important;
                    cursor: pointer !important;
                    border-radius: 0.75rem !important;
                    font-weight: 600 !important;
                    transition: all 0.2s !important;
                    text-shadow: none !important;
                    font-family: 'JetBrains Mono', monospace !important;
                    letter-spacing: normal !important;
                    text-transform: none !important;
                    text-decoration: none !important;
                }
                .btn-secondary:hover {
                    background: #e2e8f0 !important;
                    color: #1e293b !important;
                }
            </style>
            
            <div class="textarea-container" id="textarea-container" data-woosh-artifact="true">
                <style data-woosh-artifact="true">${style}</style>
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
                <div class="editor-hint">Press ENTER to commit block | SHIFT+ENTER for new line</div>
            </div>

            <slot></slot>
            <button type="button" id="btn-add-block-bottom" class="btn-add-block" style="display:none">+ Add New Block</button>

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
    }

    setupEventListeners() {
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
                if (!this.activeElement) return;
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
                if (!this.activeElement) return;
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
            if (e.key === 'Enter' && !e.shiftKey) {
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
        window.addEventListener('keydown', (e) => {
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
        });

        const handleInteraction = (e) => {
            // Guard: only allow editing when editable is true
            if (!this._editable) return;

            const target = e.target;
            if (target === this || this.container.contains(target)) return;

            // Find the closest element that is a direct child of editRoot
            let blockEl = target;
            while (blockEl && blockEl.parentElement !== this.editRoot) {
                blockEl = blockEl.parentElement;
            }

            if (blockEl && blockEl !== this.container && blockEl !== this.modalOverlay) {
                e.preventDefault();
                this.startEditing(blockEl);
            }
        };

        this.addEventListener('click', handleInteraction);

        // Modal actions
        this.shadowRoot.getElementById('modal-cancel').addEventListener('click', () => this.closeModal());
        this.shadowRoot.getElementById('modal-save').addEventListener('click', () => this.saveModal());
    }

    ensureInitialTextarea() {
        if (!this.activeElement) {
            this.showTextarea();
        }
    }

    showTextarea(content = '', targetEl = null) {
        // If we were editing something else, commit it first
        if (this.activeElement && this.activeElement !== targetEl) {
            this.commitBlock(false);
        }

        // Remove old highlight if any
        if (this.activeElement) {
            this.activeElement.classList.remove('woosh-editing-target');
        }

        this.activeElement = targetEl;
        this.isNewBlock = !targetEl;
        this._editingAttrs = new Map();

        if (targetEl) {
            // Keep the active element in view with highlighted active outline
            targetEl.classList.add('woosh-editing-target');

            // In-memory copy: tag, content, attributes
            this.currentTag = targetEl.tagName.toLowerCase();
            this.tagSelector.value = this.currentTag;
            this.textarea.value = targetEl.innerHTML;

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

            this.editRoot = targetEl.parentElement || this;
        } else {
            // New block at the end
            this.textarea.value = '';
            this.defaultTag = this.getAppropriateChildTag(this.editRoot);
            this.tagSelector.value = this.defaultTag;
            this.currentTag = this.defaultTag;
        }

        this.updateBreadcrumbs();
        this.updateChildrenDropdown();
        this.updateSiblingButtons();

        // Reveal container within Shadow DOM and position adjacent to block
        this.container.style.display = 'block';
        this.positionEditor(targetEl);

        setTimeout(() => this.textarea.focus(), 10);
    }

    positionEditor(targetEl = null) {
        if (!this.container) return;

        const hostRect = this.getBoundingClientRect();

        if (!targetEl) {
            // Position for new block at the end of editRoot
            const lastChild = this.editRoot.lastElementChild;
            if (lastChild && lastChild.isConnected) {
                const lastRect = lastChild.getBoundingClientRect();
                const top = Math.max(0, lastRect.bottom - hostRect.top + 10);
                this.container.style.top = `${top}px`;
            } else {
                this.container.style.top = '0px';
            }
            this.container.style.left = '0px';
            this.container.style.width = '100%';
            return;
        }

        const elRect = targetEl.getBoundingClientRect();
        const containerHeight = this.container.offsetHeight || 260;

        const spaceBelowViewport = window.innerHeight - elRect.bottom;
        const spaceAboveViewport = elRect.top;

        let targetTop;
        // Position directly below if there's room, otherwise directly above
        if (spaceBelowViewport >= containerHeight + 20 || spaceBelowViewport >= spaceAboveViewport) {
            targetTop = (elRect.bottom - hostRect.top) + 8;
        } else {
            targetTop = (elRect.top - hostRect.top) - containerHeight - 8;
        }

        this.container.style.top = `${Math.max(0, targetTop)}px`;
        this.container.style.left = '0px';
        this.container.style.width = '100%';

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
    }

    commitBlock(startNew = true) {
        if (!this.container || this.container.style.display === 'none') {
            return null;
        }

        const content = this.textarea ? this.textarea.value.trim() : '';

        if (!content && this.isNewBlock && this.currentTag !== 'img') {
            this.hideTextarea();
            return null;
        }

        let newEl;
        if (this.isNewBlock) {
            newEl = document.createElement(this.currentTag);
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
                newEl = document.createElement(this.currentTag);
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
                    ${currentAttrs.map(([name, val], i) => `
                        <div class="attr-row">
                            <input type="text" class="attr-key" value="${name}" placeholder="Key">
                            <input type="text" class="attr-val" value="${val}" placeholder="Value">
                            <button type="button" class="btn-attr-remove" data-key="${name}" style="color: #ef4444; font-weight: bold; border: none; background: none; font-size: 1.25rem; cursor: pointer;" title="Remove Attribute">×</button>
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
        if (this.isNewBlock) {
            this.clipboard = {
                tag: this.currentTag,
                content: this.textarea.value,
                attrs: new Map(this._editingAttrs || [])
            };
        } else if (this.activeElement) {
            this.clipboard = {
                tag: this.currentTag || this.activeElement.tagName.toLowerCase(),
                content: this.textarea.value,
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

        if (this.isNewBlock) {
            this.editRoot.appendChild(newEl);
        } else if (this.activeElement) {
            this.activeElement.after(newEl);
        }

        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.pushSnapshot();

        this.textarea.focus();
    }

    deleteBlock() {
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
        if (this.isNewBlock || !this.activeElement) return;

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
        if (this.isNewBlock || !this.activeElement) return;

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
        let curr = targetEl ? targetEl.parentElement : this.editRoot;
        while (curr && curr !== this && this.contains(curr)) {
            ancestors.unshift(curr);
            curr = curr.parentElement;
        }
        ancestors.unshift(this);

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
                    this.showTextarea();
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
        if (targetEl) {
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

        const hasPrev = !!(targetEl && this.getPreviousSiblingElement(targetEl));
        const hasNext = !!(targetEl && this.getNextSiblingElement(targetEl));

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
        const openTag = `<${tag}>`;
        const closeTag = `</${tag}>`;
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
        this.modalTitle.textContent = title;
        this.modalFields.innerHTML = fields.map(f => `
            <div class="modal-field">
                <label>${f.label}${f.required ? ' <span style="color:#dc2626">*</span>' : ''}</label>
                <input type="${f.type || 'text'}" id="modal-input-${f.id}" value="${f.value || ''}"${f.required ? ' required aria-required="true"' : ''}>
                ${f.required ? '<span class="modal-field-error" id="error-' + f.id + '" style="color:#dc2626;font-size:0.75rem;display:none" role="alert"></span>' : ''}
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
            const linkMatch = this.textarea.value.match(/<a\s+href="([^"]+)"[^>]*>([^<]*)<\/a>/);
            if (linkMatch) {
                existingHref = linkMatch[1];
                existingText = linkMatch[2];
            }
        }

        this.openModal(linkEl ? 'Edit Link' : 'Insert Link', [
            { id: 'url', label: 'URL', value: existingHref, required: true },
            { id: 'text', label: 'Text', value: existingText }
        ], (data) => {
            if (linkEl) {
                linkEl.setAttribute('href', data.url);
                if (data.text) linkEl.textContent = data.text;
                if (this.textarea && this.container.style.display !== 'none' && this.textarea.value.includes('<a')) {
                    const oldLinkRegex = /<a\s+href="[^"]+"[^>]*>[^<]*<\/a>/;
                    const newLink = `<a href="${data.url}">${data.text || data.url}</a>`;
                    this.textarea.value = this.textarea.value.replace(oldLinkRegex, newLink);
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else {
                const html = `<a href="${data.url}">${data.text || data.url}</a>`;
                this.insertAtCursor(html);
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
            const imgMatch = this.textarea.value.match(/<img\s+src="([^"]+)"\s+alt="([^"]*)"(?:\s+width="([^"]+)")?[^>]*>/);
            if (imgMatch) {
                existingSrc = imgMatch[1];
                existingAlt = imgMatch[2];
                existingWidth = imgMatch[3] || '';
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
                if (this.textarea && this.container.style.display !== 'none' && this.textarea.value.includes('<img')) {
                    const oldImgRegex = /<img\s+[^>]*>/;
                    const newImg = `<img src="${data.src}" alt="${data.alt || ''}"${data.width ? ` width="${data.width}"` : ''}>`;
                    this.textarea.value = this.textarea.value.replace(oldImgRegex, newImg);
                }
                this.dispatchEvent(new Event('input', { bubbles: true }));
                this.pushSnapshot();
            } else {
                const imgHtml = `<img src="${data.src}" alt="${data.alt}"${data.width ? ` width="${data.width}"` : ''}>`;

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
        });
    }
}

customElements.define('block-editor', BlockEditor);
