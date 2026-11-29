/**
 * @file DoubleTap.js
 * @module woosh/plugins/site/DoubleTap
 * @description Vanilla Site Web Component (`<double-clickable>`) that dispatches
 * `double-tap` on desktop double-click or rapid touch double-tap.
 *
 * @customElement double-clickable
 * @fires double-tap - Dispatched with `{ detail: { target } }` when double-tapped.
 * @license AGPL-3.0-only
 */

import { registerWooshPlugin } from "../../lib/engine.js";

/**
 * Cross-input double-click / double-tap wrapper element.
 * @extends HTMLElement
 */
export class DoubleTap extends HTMLElement {
  /**
   * @param {number} [speed=300] - Maximum time between taps in milliseconds
   */
  constructor(speed = 300) {
    super();
    this.lastTap = 0;
    this.tapThreshold = speed;

    this._onDblClick = this._onDblClick.bind(this);
    this._onTouchEnd = this._onTouchEnd.bind(this);
  }

  connectedCallback() {
    this.style.cursor = "crosshair";
    this.addEventListener("dblclick", this._onDblClick);
    this.addEventListener("touchend", this._onTouchEnd);
  }

  disconnectedCallback() {
    this.removeEventListener("dblclick", this._onDblClick);
    this.removeEventListener("touchend", this._onTouchEnd);
  }

  _onDblClick(event) {
    this._createEvent(event);
  }

  _onTouchEnd(event) {
    const currentTime = new Date().getTime();
    const tapLength = currentTime - this.lastTap;

    if (tapLength < this.tapThreshold && tapLength > 0) {
      this._createEvent(event);
      event.preventDefault();
    }
    this.lastTap = currentTime;
  }

  _createEvent(event) {
    const e = new CustomEvent("double-tap", {
      bubbles: !this.hasAttribute("prevent-bubbles"),
      composed: !this.hasAttribute("prevent-composed"),
      cancelable: !this.hasAttribute("prevent-cancelable"),
      detail: { target: event.target },
    });
    this.dispatchEvent(e);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("double-clickable")) {
  customElements.define("double-clickable", DoubleTap);
}

registerWooshPlugin({
  id: "site-double-tap",
  category: "site",
  tagName: "double-clickable",
  description: "Double-click and touch double-tap event wrapper.",
});
