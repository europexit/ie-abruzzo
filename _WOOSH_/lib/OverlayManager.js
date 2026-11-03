// ── OverlayManager ──────────────────────────────────────────────────────────
/**
 * Manages the open/close/apply lifecycle of a modal overlay panel.
 * All element lookups use class-based selectors (.woosh-overlay-apply, .woosh-overlay-cancel)
 * so overlays remain structurally consistent.
 */
export class OverlayManager {
    constructor(overlayEl, options = {}) {
        this.overlay = overlayEl;
        this.onApply = options.onApply || null;
        this.onOpen = options.onOpen || null;
        this.onCancel = options.onCancel || null;

        this.applyBtn = this.overlay.querySelector(".woosh-overlay-apply");
        this.cancelBtn = this.overlay.querySelector(".woosh-overlay-cancel");

        this._init();
    }

    _init() {
        this.cancelBtn?.addEventListener("click", () => this.close());
        this.applyBtn?.addEventListener("click", async () => {
            if (this.onApply) await this.onApply();
            this.close();
        });
        // Close on backdrop click
        this.overlay.addEventListener("click", (e) => {
            if (e.target === this.overlay) this.close();
        });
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
