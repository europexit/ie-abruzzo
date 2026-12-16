/**
 * @file FlashMsg.js
 * @module woosh/plugins/vanilla/flash-msg/FlashMsg
 * @description Standalone Vanilla Web Component (`<flash-msg>`) displaying one-shot
 * flash notifications read from `sessionStorage` or pushed via `.show(msg)` / `flash-msg` DOM events.
 *
 * @customElement flash-msg
 * @listens flash-msg - Updates displayed text when triggered via `CustomEvent("flash-msg", { detail: { message } })`.
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Reads and consumes a one-shot `flashmsg` value from Web Storage, supporting
 * both plain `"flashmsg"` keys and legacy namespaced `nsstore` JSON envelopes.
 *
 * @param {Pick<Storage, "getItem"|"setItem"|"removeItem">|null} [storage]
 * @returns {string|null}
 */
export function consumeFlashMessage(
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null
) {
  if (!storage) return null;
  try {
    const direct = storage.getItem("flashmsg");
    if (direct) {
      if (typeof storage.removeItem === "function") storage.removeItem("flashmsg");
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
      if (parsed && typeof parsed === "object" && parsed.flashmsg) {
        const msg = String(parsed.flashmsg);
        delete parsed.flashmsg;
        if (typeof storage.setItem === "function") {
          storage.setItem("nsstore", JSON.stringify(parsed));
        }
        return msg;
      }
    }
  } catch {}
  return null;
}

/**
 * Displays one-time flash messages stored in `sessionStorage` or pushed via DOM events.
 * @extends HTMLElement
 */
export class FlashMsg extends BaseHTMLElement {
  #onFlashEvent = null;

  show(message) {
    if (message !== undefined && message !== null && String(message).trim() !== "") {
      this.textContent = String(message);
    }
  }

  connectedCallback() {
    const flash = consumeFlashMessage();
    if (flash) {
      this.show(flash);
    }
    if (typeof document !== "undefined") {
      this.#onFlashEvent = (ev) => {
        if (ev?.detail?.message) {
          this.show(ev.detail.message);
        }
      };
      document.addEventListener("flash-msg", this.#onFlashEvent);
    }
  }

  disconnectedCallback() {
    if (this.#onFlashEvent && typeof document !== "undefined") {
      document.removeEventListener("flash-msg", this.#onFlashEvent);
    }
    this.#onFlashEvent = null;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("flash-msg")) {
  customElements.define("flash-msg", FlashMsg);
}
