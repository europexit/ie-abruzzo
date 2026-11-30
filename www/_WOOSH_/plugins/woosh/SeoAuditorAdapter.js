/**
 * @file SeoAuditorAdapter.js
 * @module woosh/plugins/woosh/SeoAuditorAdapter
 * @description WOOSH Adapter Plugin that connects the standalone vanilla
 * `<seo-auditor>` Web Component (`/_WOOSH_/plugins/site/SeoAuditor.js`) to the
 * Woosh Base Engine event bus (`WOOSH_EVENTS`).
 *
 * Demonstrates the canonical adapter pattern for converting generic, framework-free
 * Web Components into event-driven WOOSH plugins:
 * - The vanilla component (`site/SeoAuditor.js`) owns DOM rendering, SEO analysis
 *   (`runSeoAudit`), and public methods/properties (`.active`, `.refreshAudit()`).
 * - This adapter imports the vanilla component and subscribes to Woosh-specific DOM
 *   events (`woosh:edit-mode-change`, `woosh:after-save`) plus `isEditMode()`,
 *   keeping the generic component 100% portable outside Woosh.
 *
 * @customElement woosh-seo-auditor
 * @listens woosh:edit-mode-change - Toggles `<seo-auditor>` visibility when authoring mode changes.
 * @listens woosh:after-save - Refreshes open `<seo-auditor>` diagnostics immediately after save.
 *
 * @example
 * <!-- Woosh-integrated page (or automatically via /_WOOSH_/woosh.js) -->
 * <script type="module" src="/_WOOSH_/plugins/woosh/SeoAuditorAdapter.js"></script>
 * <seo-auditor></seo-auditor>
 *
 * @license AGPL-3.0-only
 */

import {
  SeoAuditor,
  runSeoAudit,
  formatSeoReportMarkdown,
} from "../site/SeoAuditor.js";
import {
  isEditMode,
  onWooshEvent,
  registerWooshPlugin,
  WOOSH_EVENTS,
} from "../../lib/engine.js";

export { SeoAuditor, runSeoAudit, formatSeoReportMarkdown };

const ADAPTER_STATE_KEY = "__wooshSeoAuditorAdapterState";

/**
 * Checks whether `?edit=true` is present in the page URL query string.
 * @returns {boolean}
 */
function hasEditQueryParam() {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("edit") === "true";
  } catch {
    return false;
  }
}

/**
 * Computes whether Woosh authoring context should activate `<seo-auditor>` visibility.
 * @returns {boolean}
 */
export function isWooshAuditorActive() {
  return isEditMode() || hasEditQueryParam();
}

/**
 * Synchronizes `.active` state across all `<seo-auditor>` elements in `root`.
 *
 * @param {ParentNode} [root=document]
 */
export function syncSeoAuditorInstances(root = typeof document !== "undefined" ? document : null) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const active = isWooshAuditorActive();
  root.querySelectorAll("seo-auditor").forEach((el) => {
    if ("active" in el) {
      el.active = active;
    }
  });
}

/**
 * Optional Woosh-aware subclass of {@link SeoAuditor} (`<woosh-seo-auditor>`)
 * that manages its own `woosh:edit-mode-change` and `woosh:after-save` bindings
 * when used directly instead of adapting plain `<seo-auditor>` tags.
 *
 * @extends SeoAuditor
 */
export class WooshSeoAuditor extends SeoAuditor {
  constructor() {
    super();
    this._wooshUnsubs = [];
  }

  connectedCallback() {
    this.active = isWooshAuditorActive();
    super.connectedCallback();
    if (this._wooshUnsubs.length === 0) {
      this._wooshUnsubs.push(
        onWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, () => {
          this.active = isWooshAuditorActive();
        }),
        onWooshEvent(WOOSH_EVENTS.AFTER_SAVE, () => {
          this.refreshAudit();
        })
      );
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._wooshUnsubs.forEach((fn) => fn());
    this._wooshUnsubs = [];
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-seo-auditor")) {
  customElements.define("woosh-seo-auditor", WooshSeoAuditor);
}

/**
 * Attaches the global Woosh DOM event bridge (`woosh:edit-mode-change` and
 * `woosh:after-save`) to every vanilla `<seo-auditor>` instance on the page.
 * Safe to invoke multiple times (idempotent).
 *
 * @returns {() => void} Cleanup function detaching adapter listeners and observer.
 */
export function attachSeoAuditorAdapter() {
  if (typeof document === "undefined") return () => {};
  const host = typeof globalThis !== "undefined" ? globalThis : window;

  if (host[ADAPTER_STATE_KEY]?.cleanup) {
    syncSeoAuditorInstances(document);
    return host[ADAPTER_STATE_KEY].cleanup;
  }

  syncSeoAuditorInstances(document);

  const unsubEditMode = onWooshEvent(WOOSH_EVENTS.EDIT_MODE_CHANGE, () => {
    syncSeoAuditorInstances(document);
  });

  const unsubAfterSave = onWooshEvent(WOOSH_EVENTS.AFTER_SAVE, () => {
    document.querySelectorAll("seo-auditor").forEach((el) => {
      if (typeof el.refreshAudit === "function") {
        el.refreshAudit();
      }
    });
  });

  const onDomReady = () => syncSeoAuditorInstances(document);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
  }

  let observer = null;
  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof Element) {
            if (node.tagName.toLowerCase() === "seo-auditor") {
              node.active = isWooshAuditorActive();
            } else if (node.querySelector("seo-auditor")) {
              syncSeoAuditorInstances(node);
            }
          }
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  const cleanup = () => {
    unsubEditMode();
    unsubAfterSave();
    document.removeEventListener("DOMContentLoaded", onDomReady);
    observer?.disconnect();
    delete host[ADAPTER_STATE_KEY];
  };

  host[ADAPTER_STATE_KEY] = { cleanup };
  return cleanup;
}

attachSeoAuditorAdapter();

registerWooshPlugin({
  id: "woosh-seo-auditor",
  category: "woosh",
  tagName: "seo-auditor",
  description: "WOOSH adapter binding vanilla <seo-auditor> to edit-mode and save events.",
});
