/**
 * @file topPanelDock.js
 * @module woosh/cms/lib/topPanelDock
 * @description Single-active-panel top dock orchestrator (`<woosh-top-dock>`).
 * Renders active CMS editor panels in normal document flow at the top of `<body>`
 * on the same z-index plane as page content, smoothly pushing page content down
 * instead of stacking competing `position: fixed` full-screen backdrop overlays.
 *
 * @license AGPL-3.0-only
 */

import { attachCmsThemeSync } from "./cmsTheme.js";

export const TOP_PANEL_CHANGE_EVENT = "woosh:top-panel-change";

const DOCK_TRANSITION_MS = 190;
const DOCK_FALLBACK_MS = 230;
const SCROLL_RESTORE_TOLERANCE_PX = 140;

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

const DOCK_STYLE = `
:host {
  all: initial;
  display: block;
  position: relative;
  z-index: auto;
  width: 100%;
  box-sizing: border-box;
  font-family: 'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: #23382b;
}

:host([data-woosh-theme="dark"]) {
  color: #c8ebd0;
}

.wtd-shell {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transform: translateY(-6px);
  transition:
    grid-template-rows ${DOCK_TRANSITION_MS}ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 150ms cubic-bezier(0.16, 1, 0.3, 1),
    transform ${DOCK_TRANSITION_MS}ms cubic-bezier(0.16, 1, 0.3, 1);
  will-change: grid-template-rows, opacity, transform;
}

.wtd-shell[data-open="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
  transform: translateY(0);
}

.wtd-inner {
  min-height: 0;
  overflow: hidden;
  border-bottom: 0 solid transparent;
}

.wtd-shell[data-open="true"] .wtd-inner {
  border-bottom: 2px solid var(--border, #cde2d3);
  box-shadow: 0 10px 26px rgba(11, 20, 16, 0.12);
}

:host([data-woosh-theme="dark"]) .wtd-shell[data-open="true"] .wtd-inner {
  border-bottom-color: #1e3629;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.42);
}

.wtd-shell[data-open="true"][data-settled="true"] .wtd-inner {
  overflow: visible;
}

@media (prefers-reduced-motion: reduce) {
  .wtd-shell {
    transition: none !important;
    transform: none !important;
  }
}

@media print {
  :host {
    display: none !important;
  }
}
`;

export class WooshTopDock extends BaseHTMLElement {
  constructor() {
    super();
    this._shell = null;
    this._inner = null;
    this._themeUnsub = null;
    this._settleTimer = null;
    if (typeof this.attachShadow === "function") {
      this.attachShadow({ mode: "open" });
    }
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    if (!this.shadowRoot) return;
    if (!this._shell) {
      const style = document.createElement("style");
      style.textContent = DOCK_STYLE;

      const shell = document.createElement("div");
      shell.className = "wtd-shell";
      shell.setAttribute("data-open", "false");
      shell.setAttribute("data-settled", "false");

      const inner = document.createElement("div");
      inner.className = "wtd-inner";

      const slot = document.createElement("slot");
      inner.appendChild(slot);
      shell.appendChild(inner);

      this.shadowRoot.innerHTML = "";
      this.shadowRoot.append(style, shell);
      this._shell = shell;
      this._inner = inner;

      shell.addEventListener("transitionend", (e) => {
        if (e.target !== shell || e.propertyName !== "grid-template-rows") return;
        if (shell.getAttribute("data-open") === "true") {
          shell.setAttribute("data-settled", "true");
        } else {
          shell.setAttribute("data-settled", "false");
        }
      });
    }

    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
  }

  disconnectedCallback() {
    this._themeUnsub?.();
    this._themeUnsub = null;
    if (this._settleTimer) {
      clearTimeout(this._settleTimer);
      this._settleTimer = null;
    }
  }

  setOpen(open) {
    if (!this._shell) return;
    if (this._settleTimer) {
      clearTimeout(this._settleTimer);
      this._settleTimer = null;
    }

    const nextOpen = Boolean(open);
    this._shell.setAttribute("data-settled", "false");
    this.setAttribute("data-open", nextOpen ? "true" : "false");

    if (nextOpen) {
      // Force initial 0fr layout read when transitioning from closed so the browser animates cleanly.
      try {
        void this._shell.offsetHeight;
      } catch {}
      this._shell.setAttribute("data-open", "true");
      if (prefersReducedMotion()) {
        this._shell.setAttribute("data-settled", "true");
      } else {
        this._settleTimer = setTimeout(() => {
          this._settleTimer = null;
          if (this._shell?.getAttribute("data-open") === "true") {
            this._shell.setAttribute("data-settled", "true");
          }
        }, DOCK_FALLBACK_MS);
      }
    } else {
      this._shell.setAttribute("data-open", "false");
    }
  }

  getMeasuredHeight() {
    try {
      return this._shell?.getBoundingClientRect?.().height || 0;
    } catch {
      return 0;
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-top-dock")) {
  customElements.define("woosh-top-dock", WooshTopDock);
}

let activePanel = null;
let savedScrollY = 0;
let pendingFinalizes = [];

function prefersReducedMotion() {
  try {
    return Boolean(
      typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    );
  } catch {
    return false;
  }
}

function getWindowScrollY() {
  try {
    if (typeof window === "undefined") return 0;
    return Number(window.scrollY ?? window.pageYOffset ?? 0) || 0;
  } catch {
    return 0;
  }
}

function scrollViewportTo(top) {
  try {
    if (typeof window === "undefined" || typeof window.scrollTo !== "function") return;
    window.scrollTo({
      top: Math.max(0, Math.round(top)),
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  } catch {
    try {
      window.scrollTo(0, Math.max(0, Math.round(top)));
    } catch {}
  }
}

function emitTopPanelChange(detail) {
  if (typeof document === "undefined" || typeof CustomEvent === "undefined") return;
  try {
    document.dispatchEvent(
      new CustomEvent(TOP_PANEL_CHANGE_EVENT, {
        bubbles: true,
        composed: true,
        detail,
      })
    );
  } catch {}
}

function flushPendingFinalizes({ exceptId = null } = {}) {
  const remaining = [];
  for (const entry of pendingFinalizes) {
    clearTimeout(entry.timer);
    if (entry.id && entry.id === exceptId) {
      // Re-opening the same panel cancels its pending collapse hide.
      continue;
    }
    try {
      entry.fn?.();
    } catch {}
  }
  pendingFinalizes = remaining;
}

/**
 * Ensures `<woosh-top-dock data-woosh-artifact="true">` is mounted at the top
 * of `document.body` (right after `.skip-link` if present) and returns it.
 *
 * @returns {HTMLElement|null}
 */
export function getTopPanelDock() {
  if (typeof document === "undefined" || !document.body) return null;
  let dock = document.body.querySelector(":scope > woosh-top-dock") || document.querySelector("woosh-top-dock");
  if (!dock) {
    dock = document.createElement("woosh-top-dock");
    dock.setAttribute("data-woosh-artifact", "true");
    const skipLink = document.body.querySelector(":scope > .skip-link");
    if (skipLink && skipLink.parentNode === document.body) {
      document.body.insertBefore(dock, skipLink.nextSibling);
    } else if (document.body.firstChild) {
      document.body.insertBefore(dock, document.body.firstChild);
    } else {
      document.body.appendChild(dock);
    }
  }
  return dock;
}

/**
 * Appends a CMS panel element into `<woosh-top-dock>` when not already mounted inside it.
 * Call before or upon creation so custom element `connectedCallback` runs once cleanly.
 *
 * @param {HTMLElement} el
 * @returns {HTMLElement|null}
 */
export function mountInTopDock(el) {
  if (!el || typeof document === "undefined") return null;
  const dock = getTopPanelDock();
  if (!dock) return null;
  if (el.parentNode !== dock) {
    dock.appendChild(el);
  }
  return dock;
}

/**
 * Opens or switches to a single active top-docked CMS panel.
 * Closes any other active panel synchronously without collapsing the dock,
 * reveals the dock smoothly, and optionally scrolls viewport to top.
 *
 * @param {Object} opts
 * @param {string} opts.id
 * @param {Function} [opts.onClose]
 * @param {Function} [opts.onFinalizeHide]
 * @param {boolean} [opts.scrollToTop=true]
 * @param {boolean} [opts.restoreScroll=true]
 * @returns {{ prevId: string|null }}
 */
export function requestTopPanelOpen({
  id,
  onClose = null,
  onFinalizeHide = null,
  scrollToTop = true,
  restoreScroll = true,
} = {}) {
  const panelId = String(id || "").trim() || "panel";
  const dock = getTopPanelDock();

  // Cancel any pending hide on the same panel, and flush any other panel's pending hide immediately.
  flushPendingFinalizes({ exceptId: panelId });

  const prev = activePanel;
  const prevId = prev ? prev.id : null;

  if (prev && prev.id !== panelId) {
    activePanel = null;
    try {
      prev.onClose?.({ immediate: true, skipScrollRestore: true });
    } catch {}
    try {
      prev.onFinalizeHide?.();
    } catch {}
  }

  if (!prev) {
    savedScrollY = getWindowScrollY();
  }

  activePanel = {
    id: panelId,
    onClose,
    onFinalizeHide,
    restoreScroll,
  };

  if (dock && typeof dock.setOpen === "function") {
    dock.setOpen(true);
  }

  if (scrollToTop) {
    scrollViewportTo(0);
  }

  emitTopPanelChange({
    isOpen: true,
    id: panelId,
    prevId,
  });

  return { prevId };
}

/**
 * Closes the active top-docked panel (or only when `id` matches, if provided).
 * Collapses the dock cleanly before running `onFinalizeHide` unless `immediate` is set
 * or reduced motion is preferred.
 *
 * @param {string} [id]
 * @param {Object} [opts]
 * @param {boolean} [opts.immediate=false]
 * @param {boolean} [opts.restoreScroll]
 * @param {Function} [opts.onFinalizeHide]
 * @returns {{ closed: boolean }}
 */
export function closeTopPanel(id = null, { immediate = false, restoreScroll, onFinalizeHide = null } = {}) {
  if (!activePanel || (id && activePanel.id !== id)) {
    if (typeof onFinalizeHide === "function") {
      try {
        onFinalizeHide();
      } catch {}
    }
    return { closed: false };
  }

  const closing = activePanel;
  activePanel = null;

  const finalize = () => {
    try {
      (onFinalizeHide || closing.onFinalizeHide)?.();
    } catch {}
  };

  const dock = getTopPanelDock();
  const dockHeight = dock && typeof dock.getMeasuredHeight === "function" ? dock.getMeasuredHeight() : 0;

  if (dock && typeof dock.setOpen === "function") {
    dock.setOpen(false);
  }

  const shouldImmediate =
    Boolean(immediate) ||
    !dock ||
    !dock.isConnected ||
    prefersReducedMotion();

  if (shouldImmediate) {
    finalize();
  } else {
    const timer = setTimeout(() => {
      pendingFinalizes = pendingFinalizes.filter((item) => item.id !== closing.id);
      finalize();
    }, DOCK_FALLBACK_MS);
    pendingFinalizes.push({ id: closing.id, fn: finalize, timer });
  }

  const shouldRestore =
    restoreScroll !== undefined ? Boolean(restoreScroll) : Boolean(closing.restoreScroll);

  if (shouldRestore && savedScrollY > 0) {
    const currentY = getWindowScrollY();
    if (currentY <= Math.max(0, dockHeight) + SCROLL_RESTORE_TOLERANCE_PX) {
      scrollViewportTo(savedScrollY);
    }
  }
  savedScrollY = 0;

  emitTopPanelChange({
    isOpen: false,
    id: null,
    closedId: closing.id,
  });

  return { closed: true };
}

/**
 * Returns whether a top-docked CMS panel is currently open, optionally checking a specific `id`.
 *
 * @param {string} [id]
 * @returns {boolean}
 */
export function isTopPanelOpen(id = null) {
  if (!activePanel) return false;
  return id ? activePanel.id === id : true;
}

/**
 * Returns the active top-docked panel id, or `null`.
 * @returns {string|null}
 */
export function getActiveTopPanelId() {
  return activePanel ? activePanel.id : null;
}

/**
 * Resets internal coordinator state (primarily for unit testing).
 */
export function resetTopPanelDockState() {
  flushPendingFinalizes();
  activePanel = null;
  savedScrollY = 0;
}
