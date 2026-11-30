/**
 * @file FlashMsg.js
 * @module woosh/plugins/site/FlashMsg
 * @description Vanilla Site Web Component (`<flash-msg>`) displaying one-shot
 * flash notifications read from `sessionStorage` or received via `woosh:flash`.
 *
 * @customElement flash-msg
 * @listens woosh:flash - Updates the displayed flash text when triggered via DOM events.
 * @license AGPL-3.0-only
 */

import { createNSStore } from "../../lib/nsstore.js";
import { onWooshEvent, registerWooshPlugin, WOOSH_EVENTS } from "../../lib/engine.js";

/**
 * Displays one-time flash messages stored in `sessionStorage` or pushed via DOM events.
 * @extends HTMLElement
 */
export class FlashMsg extends HTMLElement {
  #store = createNSStore({ storage: sessionStorage });
  #unsubFlash = null;

  /**
   * Called when the element is inserted into the DOM.
   * Reads and clears `flashmsg` from sessionStorage and subscribes to `woosh:flash`.
   */
  connectedCallback() {
    const flash = this.#store.getItem("flashmsg");
    if (flash) {
      this.textContent = flash;
      this.#store.removeItem("flashmsg");
    }
    this.#unsubFlash = onWooshEvent(WOOSH_EVENTS.FLASH, (ev) => {
      if (ev.detail?.message) {
        this.textContent = String(ev.detail.message);
      }
    });
  }

  /**
   * Unsubscribes from `woosh:flash` when removed from the DOM.
   */
  disconnectedCallback() {
    this.#unsubFlash?.();
    this.#unsubFlash = null;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("flash-msg")) {
  customElements.define("flash-msg", FlashMsg);
}

registerWooshPlugin({
  id: "site-flash-msg",
  category: "site",
  tagName: "flash-msg",
  description: "One-shot sessionStorage and DOM-event flash message display.",
});
