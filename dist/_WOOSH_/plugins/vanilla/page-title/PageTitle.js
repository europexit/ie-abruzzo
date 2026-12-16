/**
 * @file PageTitle.js
 * @module woosh/plugins/vanilla/page-title/PageTitle
 * @description Standalone Vanilla Web Component (`<auto-page-title>`) that dynamically
 * renders an `<h1>` synchronized with `document.title`.
 *
 * @license AGPL-3.0-only
 * @customElement auto-page-title
 *
 * @example
 * <auto-page-title></auto-page-title>
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Normalizes a page title string with fallback for empty titles.
 * @param {string} raw
 * @param {string} [fallback="Untitled Page"]
 * @returns {string}
 */
export function resolvePageTitleText(raw, fallback = "Untitled Page") {
  const clean = String(raw ?? "").trim();
  return clean || fallback;
}

/**
 * Dynamic H1 heading synced to `<title>`.
 * @extends HTMLElement
 */
export class PageTitle extends BaseHTMLElement {
  constructor() {
    super();
    this._observer = null;
  }

  connectedCallback() {
    this.render();
    this._setupObserver();
  }

  disconnectedCallback() {
    if (this._observer) {
      this._observer.disconnect();
    }
  }

  _setupObserver() {
    if (typeof document === "undefined" || !document.head || typeof MutationObserver === "undefined") return;
    if (this._observer) {
      this._observer.disconnect();
    }
    this._observer = new MutationObserver((mutations) => {
      let shouldUpdate = false;
      for (const mutation of mutations) {
        const target = mutation.target;

        if (mutation.type === "characterData") {
          if (target.parentElement?.nodeName === "TITLE") {
            shouldUpdate = true;
            break;
          }
        }

        if (mutation.type === "childList") {
          for (const node of mutation.addedNodes) {
            if (node.nodeName === "TITLE") {
              shouldUpdate = true;
              break;
            }
          }
          if (shouldUpdate) break;
        }

        if (target.nodeName === "TITLE") {
          shouldUpdate = true;
          break;
        }
      }

      if (shouldUpdate) {
        this.render();
      }
    });

    this._observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  render() {
    if (typeof document === "undefined") return;
    const title = resolvePageTitleText(document.title);

    let h1 = this.querySelector("h1");
    if (!h1) {
      h1 = document.createElement("h1");
      h1.classList.add("auto-title");
      this.innerHTML = "";
      this.appendChild(h1);
    }

    if (h1.textContent !== title) {
      h1.textContent = title;
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("auto-page-title")) {
  customElements.define("auto-page-title", PageTitle);
}
