/**
 * @file SiteMenu.js
 * @module woosh/plugins/vanilla/site-menu/SiteMenu
 * @description Standalone Vanilla Web Component (`<site-menu>`) providing a responsive
 * hamburger navigation bar that highlights the active page.
 *
 * @customElement site-menu
 * @example
 * <site-menu>
 *   <a href="/">Home</a>
 *   <a href="/about.html">About</a>
 * </site-menu>
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Normalizes a route pathname by folding trailing `/index.html` into `/`.
 * @param {string} pathname
 * @returns {string}
 */
export function normalizeMenuPath(pathname) {
  const raw = String(pathname || "/").split("?")[0].split("#")[0];
  if (raw.endsWith("/index.html")) {
    return raw.slice(0, -"/index.html".length) + "/";
  }
  return raw || "/";
}

/**
 * Reads an optional `currentPage` override from `sessionStorage` (direct key or `nsstore` envelope).
 * @param {Pick<Storage, "getItem">|null} [storage]
 * @returns {string|null}
 */
export function readStoredCurrentPage(
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null
) {
  if (!storage) return null;
  try {
    const direct = storage.getItem("currentPage");
    if (direct) {
      if (direct.startsWith('"')) {
        try {
          return String(JSON.parse(direct));
        } catch {}
      }
      return String(direct);
    }
    const nsRaw = storage.getItem("nsstore");
    if (nsRaw) {
      const parsed = JSON.parse(nsRaw);
      if (parsed && typeof parsed === "object" && parsed.currentPage) {
        return String(parsed.currentPage);
      }
    }
  } catch {}
  return null;
}

/**
 * Responsive site navigation wrapper with active link highlighting.
 * @extends HTMLElement
 */
export class SiteMenu extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._initialized = false;
    this._updateLinks = null;
  }

  connectedCallback() {
    if (!this._initialized) {
      this.render();
      this.setupListeners();
      this._initialized = true;
    }
    this.highlightCurrentPage();
  }

  render() {
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          position: relative;
        }
        .menu-container {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .menu-toggle {
          display: none;
          background: none;
          border: none;
          cursor: pointer;
          padding: 0.5rem;
          font-size: 1.5rem;
          color: inherit;
          line-height: 1;
        }
        .nav-links {
          display: flex;
          gap: 1rem;
          align-items: center;
        }
        @media (max-width: 768px) {
          .menu-toggle {
            display: block;
          }
          .nav-links {
            display: none;
            flex-direction: column;
            width: 100%;
            position: absolute;
            top: 100%;
            left: 0;
            background: var(--bg-color, #ffffff);
            color: var(--text-color, inherit);
            padding: 1rem;
            box-shadow: 0 4px 6px rgba(0,0,0,0.1);
            z-index: 1000;
          }
          .nav-links.open {
            display: flex;
          }
        }
        ::slotted(a) {
          text-decoration: none;
          color: inherit;
          padding: 0.5rem;
          transition: opacity 0.2s ease;
        }
        ::slotted(a:hover) {
          opacity: 0.7;
        }
        ::slotted(a.active) {
          font-weight: bold;
          pointer-events: none;
          text-decoration: underline;
          opacity: 1;
        }
      </style>
      <div class="menu-container">
        <button class="menu-toggle" aria-label="Toggle Menu" aria-expanded="false">
          ☰
        </button>
        <nav class="nav-links">
          <slot></slot>
        </nav>
      </div>
    `;
  }

  setupListeners() {
    const toggleBtn = this.shadowRoot.querySelector(".menu-toggle");
    const navLinks = this.shadowRoot.querySelector(".nav-links");

    toggleBtn.addEventListener("click", () => {
      navLinks.classList.toggle("open");
      const isOpen = navLinks.classList.contains("open");
      toggleBtn.textContent = isOpen ? "✕" : "☰";
      toggleBtn.setAttribute("aria-expanded", String(isOpen));
    });
  }

  highlightCurrentPage() {
    if (typeof window === "undefined") return;
    const currentPath = normalizeMenuPath(readStoredCurrentPage() || window.location.pathname);
    const slot = this.shadowRoot.querySelector("slot");

    if (!this._updateLinks) {
      this._updateLinks = () => {
        const links = slot.assignedElements({ flatten: true }).filter((el) => el.tagName === "A");

        links.forEach((link) => {
          const url = new URL(link.href, window.location.origin);
          const linkPath = normalizeMenuPath(url.pathname);

          if (linkPath === currentPath) {
            link.classList.add("active");
            link.setAttribute("aria-current", "page");
          } else {
            link.classList.remove("active");
            link.removeAttribute("aria-current");
          }
        });
      };

      slot.addEventListener("slotchange", this._updateLinks);
    }

    requestAnimationFrame(this._updateLinks);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("site-menu")) {
  customElements.define("site-menu", SiteMenu);
}
