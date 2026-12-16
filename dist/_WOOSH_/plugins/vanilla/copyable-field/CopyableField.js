/**
 * @file CopyableField.js
 * @module woosh/plugins/vanilla/copyable-field/CopyableField
 * @description Standalone Vanilla Web Component (`<copyable-field>`) that renders read-only
 * text with one-click clipboard copy feedback.
 *
 * @customElement copyable-field
 * @example
 * <copyable-field>Text to be copied</copyable-field>
 *
 * @fires CustomEvent#copyable-field:copied - Fired after copying text (`detail: { text }`).
 * @cssproperty [--background=#f9f9f9] - Background color of the read-only textarea
 * @cssproperty [--border=1px solid #ccc] - Border of the read-only textarea
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Formats and normalizes copyable text content.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeCopyableText(raw) {
  return String(raw ?? "").trim();
}

/**
 * Read-only copy-to-clipboard text container.
 * @extends HTMLElement
 */
export class CopyableField extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
        textarea {
          width: 100%;
          box-sizing: border-box;
          resize: vertical;
          font-family: inherit;
          font-size: 150%;
          white-space: pre-wrap;
          overflow-wrap: break-word;
        }
        textarea[readonly] {
          background-color: var(--background, #f9f9f9);
          border: var(--border, 1px solid #ccc);
          cursor: default;
        }
        button {
          margin-top: 0.5em;
          cursor: pointer;
          font: inherit;
          color: inherit;
          background: none;
          border: none;
          display: inline-flex;
          align-items: center;
          gap: 0.3em;
          padding: 0;
        }
        button:hover svg path {
          fill: #000;
        }
        svg {
          width: 1em;
          height: 1em;
          fill: currentColor;
        }
      `;

    this.textarea = document.createElement("textarea");
    this.textarea.setAttribute("readonly", "");
    this.textarea.setAttribute("aria-label", "Copyable text");

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.setAttribute("aria-label", "Copy text");
    this.button.innerHTML = `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/>
        </svg>
        Copia
      `;

    this._originalButtonHtml = this.button.innerHTML;
    this._copyTimeout = null;

    this.button.addEventListener("click", () => {
      this.copyText();
    });

    this.shadowRoot.append(style, this.textarea, this.button);
  }

  connectedCallback() {
    this.textarea.value = normalizeCopyableText(this.textContent);
    this.textarea.style.height = "auto";
    this.textarea.style.height = this.textarea.scrollHeight + 5 + "px";
  }

  copyText() {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(this.textarea.value)
      .then(() => {
        clearTimeout(this._copyTimeout);
        this.button.textContent = "Copied!";
        this.dispatchEvent(
          new CustomEvent("copyable-field:copied", {
            bubbles: true,
            composed: true,
            detail: { text: this.textarea.value },
          })
        );
        this._copyTimeout = setTimeout(() => {
          this.button.innerHTML = this._originalButtonHtml;
        }, 1500);
      })
      .catch((err) => {
        console.error("Failed to copy text: ", err);
      });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("copyable-field")) {
  customElements.define("copyable-field", CopyableField);
}
