/**
 * A custom element that displays text in a read-only textarea with a copy button.
 * Automatically adjusts its height to fit content and provides visual feedback when copied.
 * 
 * @example
 * <!-- Basic usage -->
 * <copyable-field>Text to be copied</copyable-field>
 * 
 * @example
 * <!-- With custom styles -->
 * <style>
 *   copyable-field {
 *     --background: #f5f5f5;
 *     --border: 1px solid #ddd;
 *   }
 * </style>
 * <copyable-field>Custom styled text</copyable-field>
 * 
 * @cssproperty [--background=#f9f9f9] - Background color of the read-only textarea
 * @cssproperty [--border=1px solid #ccc] - Border of the read-only textarea
 */
export class CopyableField extends HTMLElement {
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
          background-color: #f9f9f9; //todo: use css variables
          border: 1px solid #ccc;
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

    this.button.addEventListener("pointerdown", (e) => {
      // Check if the pointer is a touch (e.g., mobile device)
      if (e.pointerType === "touch") {
        // For touch devices, simulate a click immediately
        this.copyText();
      } else {
        // For mice, use a short delay to simulate a click
        const clickTimeout = setTimeout(() => {
          this.copyText();
        }, 300); // Match browser's default click timing

        // Cancel the timeout if the user moves the pointer
        this.button.addEventListener("pointermove", () => {
          clearTimeout(clickTimeout);
        });
      }
    });

    this.shadowRoot.append(style, this.textarea, this.button);
  }

  /**
   * Called when the element is added to the DOM.
   * Initializes the textarea with the element's text content and adjusts its height.
   */
  connectedCallback() {
    this.textarea.value = this.textContent.trim();
    this.textarea.style.height = "auto"; // TODO: needed?
    this.textarea.style.height = this.textarea.scrollHeight + 5 + "px"; // + space to avoid scrollbars
  }

  /**
   * Copies the text content to the clipboard.
   * Provides visual feedback on success and logs errors to the console.
   * @private
   */
  copyText() {
    navigator.clipboard
      .writeText(this.textarea.value)
      .then(() => {
        const originalHtml = this.button.innerHTML;
        this.button.textContent = "Copied!";
        setTimeout(() => {
          this.button.innerHTML = originalHtml;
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
