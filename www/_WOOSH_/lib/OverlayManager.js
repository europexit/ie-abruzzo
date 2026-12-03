/**
 * @file OverlayManager.js
 * @description Manages the open/close/apply lifecycle of a modal overlay panel.
 * All element lookups use class-based selectors (`.woosh-overlay-apply`, `.woosh-overlay-cancel`)
 * so overlays remain structurally consistent across CMS plugins.
 * @license AGPL-3.0-only
 */
export class OverlayManager {
    constructor(overlayEl, options = {}) {
        this.overlay = overlayEl;
        this.onApply = options.onApply || null;
        this.onOpen = options.onOpen || null;
        this.onCancel = options.onCancel || null;

        this.applyBtn = this.overlay.querySelector(".woosh-overlay-apply");
        this.cancelBtns = this.overlay.querySelectorAll(".woosh-overlay-cancel");
        this.closeOnBackdrop = options.closeOnBackdrop === true;

        this._init();
    }

    _init() {
        this.cancelBtns.forEach((btn) => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.close();
            });
        });

        this.applyBtn?.addEventListener("click", async (e) => {
            e.stopPropagation();
            if (this.applyBtn.disabled) return;
            this.applyBtn.disabled = true;
            try {
                const res = this.onApply ? await this.onApply() : true;
                if (res !== false) {
                    this.close();
                }
            } finally {
                this.applyBtn.disabled = false;
            }
        });

        // Prevent accidental closing when dragging or clicking outside
        // By default, closeOnBackdrop is false.
        if (this.closeOnBackdrop) {
            let mouseDownTarget = null;
            this.overlay.addEventListener("mousedown", (e) => {
                mouseDownTarget = e.target;
            });
            this.overlay.addEventListener("mouseup", (e) => {
                if (mouseDownTarget === this.overlay && e.target === this.overlay) {
                    this.close();
                }
                mouseDownTarget = null;
            });
        }
    }

    open() {
        if (this.onOpen) this.onOpen();
        this.overlay.removeAttribute("hidden");
        this.overlay.classList.add("visible");
    }

    close() {
        if (this.onCancel) this.onCancel();
        this.overlay.setAttribute("hidden", "");
        this.overlay.classList.remove("visible");
    }
}
