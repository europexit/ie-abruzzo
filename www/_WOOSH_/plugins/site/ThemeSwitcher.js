/**
 * @file ThemeSwitcher.js
 * @module woosh/plugins/site/ThemeSwitcher
 * @description Vanilla Site Web Component (`<theme-switcher>`) that toggles between
 * dark and light themes. Modifies `document.documentElement.dataset.theme` and persists
 * preference via `nsstore` with zero dependency on CMS internals.
 *
 * @customElement theme-switcher
 * @fires theme-change - Optional custom event fired when `theme-change-event` attribute is present.
 * @license AGPL-3.0-only
 */

import { createNSStore } from "../../lib/nsstore.js";
import { registerWooshPlugin } from "../../lib/engine.js";

const themeStore = createNSStore({ storage: localStorage, namespace: "site-theme" });

/**
 * Interactive dark/light theme toggle control.
 * @extends HTMLElement
 */
export class ThemeSwitcher extends HTMLElement {
  static switchIcon = `<svg
      style="display: inline-block; vertical-align: middle; width: 1.15rem; height: 1.15rem;"
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Theme switch icon"
  >
      <circle cx="50" cy="50" r="40" stroke-width="6" />
      <path d="M 50 10 A 40 40 0 1 1 50 90 Z" />
      <style>
          circle {
              stroke: var(--text-color, currentColor);
              fill: transparent;
          }
          path {
              fill: var(--text-color, currentColor);
          }
      </style>
  </svg>`;

  constructor() {
    super();
    this.setAttribute("role", "button");
    this.setAttribute("tabindex", "0");
    this.style.cursor = "pointer";

    this.addEventListener("click", () => this.toggleTheme());
    this.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.toggleTheme();
      }
    });
  }

  connectedCallback() {
    if (!this.innerHTML.trim() || this.hasAttribute("default-icon")) {
      if (!this.querySelector("svg")) {
        this.innerHTML = this.constructor.switchIcon + this.innerHTML;
      }
    }

    const currentTheme = document.documentElement.dataset.theme || themeStore.getItem("theme") || "dark";
    this.updateLabels(currentTheme);
  }

  toggleTheme() {
    const currentTheme = document.documentElement.dataset.theme || "dark";
    const nextTheme = currentTheme === "dark" ? "light" : "dark";

    document.documentElement.dataset.theme = nextTheme;
    try {
      themeStore.setItem("theme", nextTheme);
    } catch (e) {}

    this.updateLabels(nextTheme);

    const changeEvent = this.getAttribute("theme-change-event");
    if (changeEvent !== null) {
      document.dispatchEvent(
        new CustomEvent(changeEvent || "theme-change", {
          bubbles: true,
          composed: true,
          detail: { theme: nextTheme },
        })
      );
    }
  }

  updateLabels(theme) {
    const label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    this.setAttribute("aria-label", label);
    this.setAttribute("title", label);
  }
}

if (!customElements.get("theme-switcher")) {
  customElements.define("theme-switcher", ThemeSwitcher);
}

registerWooshPlugin({
  id: "site-theme-switcher",
  category: "site",
  tagName: "theme-switcher",
  description: "Dark/light theme toggle button.",
});
