import { createNSStore } from "../lib/nsstore.js";

/**
 * A web component that displays a flash message from sessionStorage and then removes it.
 * 
 * @example
 * <!-- Basic usage in HTML -->
 * <flash-msg></flash-msg>
 * 
 * @example
 * // Setting a flash message from JavaScript
 * import { createNSStore } from './lib/nsstore.js';
 * const store = createNSStore({ storage: sessionStorage });
 * store.setItem('flashmsg', 'Your message here');
 * 
 * @license AGPL-3.0-only
 * 
 */
export class FlashMsg extends HTMLElement {
  #store = createNSStore({ storage: sessionStorage });
  
  /**
   * Called when the element is added to the DOM.
   * Checks for a flash message in sessionStorage and displays it if found.
   * The message is automatically removed from storage after being displayed.
   */
  connectedCallback() {
    const flash = this.#store.getItem("flashmsg");
    if (flash) {
      this.textContent = flash;
      this.#store.removeItem("flashmsg");
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("flash-msg")) {
  customElements.define("flash-msg", FlashMsg);
}
