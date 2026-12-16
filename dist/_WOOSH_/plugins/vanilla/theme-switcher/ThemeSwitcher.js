/**
 * @file ThemeSwitcher.js
 * @module woosh/plugins/vanilla/theme-switcher/ThemeSwitcher
 * @description Standalone Vanilla Web Component (`<theme-switcher>`) that toggles between
 * dark and light themes. Modifies `document.documentElement.dataset.theme` and persists
 * preference under `localStorage["site-theme"]` JSON `{ theme }` with zero dependencies.
 *
 * @customElement theme-switcher
 * @fires theme-change - Optional custom event fired when `theme-change-event` attribute is present.
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export const THEME_STORAGE_KEY = "site-theme";

/**
 * Reads the persisted theme (`"light"` | `"dark"`) from `localStorage["site-theme"]`.
 * @param {Pick<Storage, "getItem">|null} [storage]
 * @returns {"light"|"dark"|null}
 */
export function readStoredTheme(
  storage = typeof localStorage !== "undefined" ? localStorage : null
) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const val = parsed?.theme;
    return val === "light" || val === "dark" ? val : null;
  } catch {
    return null;
  }
}

/**
 * Persists the active theme into `localStorage["site-theme"]` JSON envelope `{ theme }`.
 * @param {"light"|"dark"} theme
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storage]
 */
export function writeStoredTheme(
  theme,
  storage = typeof localStorage !== "undefined" ? localStorage : null
) {
  if (!storage || (theme !== "light" && theme !== "dark")) return;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    const prev = raw ? JSON.parse(raw) : {};
    const next = prev && typeof prev === "object" ? { ...prev, theme } : { theme };
    storage.setItem(THEME_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

/**
 * Interactive dark/light theme toggle control.
 * @extends HTMLElement
 */
export class ThemeSwitcher extends BaseHTMLElement {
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

    const currentTheme = document.documentElement.dataset.theme || readStoredTheme() || "dark";
    this.updateLabels(currentTheme);
  }

  toggleTheme() {
    const currentTheme = document.documentElement.dataset.theme || "dark";
    const nextTheme = currentTheme === "dark" ? "light" : "dark";

    document.documentElement.dataset.theme = nextTheme;
    writeStoredTheme(nextTheme);
    this.updateLabels(nextTheme);

    const changeEvent = this.getAttribute("theme-change-event");
    if (changeEvent !== null && typeof document !== "undefined") {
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

if (typeof customElements !== "undefined" && !customElements.get("theme-switcher")) {
  customElements.define("theme-switcher", ThemeSwitcher);
}
