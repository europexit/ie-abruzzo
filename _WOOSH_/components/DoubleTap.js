/**
 * A custom HTML element that triggers a callback function when double-clicked or tapped.
 *
 * @example
 * <double-clickable id="detector" prevent-cancelable prevent-bubbles prevent-composed>
 *   <button>Click me twice or double tap me</button>
 * </double-clickable>
 *
 * <script>
 *   const detector = document.getElementById('detector');
 *   detector.onDoubleTapClick = event => {
 * alert('Custom handler: double clicked/tapped on ' + event.target.tagName);
 * };
 * </script>
 */
class DoubleTap extends HTMLElement {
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

customElements.define("double-clickable", DoubleTap);
