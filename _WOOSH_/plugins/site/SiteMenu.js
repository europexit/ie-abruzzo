/**
 * @file SiteMenu.js
 * @module woosh/plugins/site/SiteMenu
 * @description Vanilla Site Web Component (`<site-menu>`) providing a responsive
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

import { createNSStore } from "../../lib/nsstore.js";
import { registerWooshPlugin } from "../../lib/engine.js";

/**
 * Responsive site navigation wrapper with active link highlighting.
 * @extends HTMLElement
 */
export class SiteMenu extends HTMLElement {
  #store = createNSStore({ storage: sessionStorage });

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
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
    // Inherit text colors and basic fonts but provide reliable positioning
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
        
        /* Mobile styles: collapse into hamburger menu */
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
        
        /* Slotted styling for the links */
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
    const toggleBtn = this.shadowRoot.querySelector('.menu-toggle');
    const navLinks = this.shadowRoot.querySelector('.nav-links');

    toggleBtn.addEventListener('click', () => {
      navLinks.classList.toggle('open');
      const isOpen = navLinks.classList.contains('open');
      toggleBtn.textContent = isOpen ? '✕' : '☰';
      toggleBtn.setAttribute('aria-expanded', isOpen);
    });
  }

  highlightCurrentPage() {
    // Determine current page. Prefer nsstore's value if it's set by a router/smartpage logic,
    // otherwise fallback to the current window location.
    let currentPath = this.#store.getItem("currentPage") || window.location.pathname;

    // Normalize index paths
    if (currentPath.endsWith('/index.html')) {
      currentPath = currentPath.replace('/index.html', '/');
    }

    const slot = this.shadowRoot.querySelector('slot');

    if (!this._updateLinks) {
      this._updateLinks = () => {
        const links = slot.assignedElements({ flatten: true }).filter(el => el.tagName === 'A');

        links.forEach(link => {
          const url = new URL(link.href, window.location.origin);
          let linkPath = url.pathname;

          if (linkPath.endsWith('/index.html')) {
            linkPath = linkPath.replace('/index.html', '/');
          }

          if (linkPath === currentPath) {
            link.classList.add('active');
            link.setAttribute('aria-current', 'page');
          } else {
            link.classList.remove('active');
            link.removeAttribute('aria-current');
          }
        });
      };

      slot.addEventListener('slotchange', this._updateLinks);
    }

    // Defer initial execution to ensure slot population is ready
    requestAnimationFrame(this._updateLinks);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("site-menu")) {
  customElements.define("site-menu", SiteMenu);
}

registerWooshPlugin({
  id: "site-menu",
  category: "site",
  tagName: "site-menu",
  description: "Responsive navigation menu with active route highlighting.",
});
