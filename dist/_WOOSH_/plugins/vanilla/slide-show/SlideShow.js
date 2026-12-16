/**
 * @file SlideShow.js
 * @module woosh/plugins/vanilla/slide-show/SlideShow
 * @description Standalone Vanilla Web Component (`<slide-show>`) providing a responsive,
 * touch-enabled image carousel with 1:1 zoom toggle.
 *
 * @customElement slide-show
 * @license AGPL-3.0-only
 */

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Computes wrapped slide index for cyclic next/previous navigation.
 * @param {number} current
 * @param {number} delta
 * @param {number} total
 * @returns {number}
 */
export function wrapSlideIndex(current, delta, total) {
  if (!total || total <= 0) return 0;
  return (((current + delta) % total) + total) % total;
}

/**
 * Interactive figure/image slideshow component with zoom and swipe gestures.
 * @extends HTMLElement
 */
export class SlideShow extends BaseHTMLElement {
  static get observedAttributes() {
    return ["use-alt-as-caption"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this.figures = [];
    this._listenersBound = false;
    this.currentIndex = 0;
    this.touchStartX = 0;
    this.touchStartY = 0;
    this.touchEndX = 0;
    this.touchEndY = 0;
    this.isZoomed = false;

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          position: relative;
          contain: content;
          user-select: none;
          width: 100%;
          height: 100%;
        }
        .slides-container {
          position: relative;
          width: 100%;
          height: 100%;
          overflow: hidden;
          background-color: #000;
        }
        .slides-container.is-zoomed {
          overflow: auto;
        }
        ::slotted(figure) {
          position: absolute !important;
          top: 0;
          left: 0;
          width: 100% !important;
          height: 100% !important;
          margin: 0 !important;
          padding: 0 !important;
          opacity: 0;
          visibility: hidden;
          transition: opacity 0.4s ease-in-out, visibility 0.4s;
          display: flex !important;
          flex-direction: column !important;
          justify-content: center !important;
          align-items: center !important;
          box-sizing: border-box !important;
        }
        ::slotted(figure.active) {
          opacity: 1;
          visibility: visible;
          z-index: 1;
        }
        ::slotted(figure.is-zoomed) {
          position: relative !important;
          width: auto !important;
          height: auto !important;
          min-width: 100% !important;
          min-height: 100% !important;
          display: flex !important;
        }
        ::slotted(figure) figcaption,
        .dynamic-caption {
          position: absolute;
          bottom: 0;
          left: 0;
          right: 0;
          width: 100%;
          padding: 1.25rem 1rem;
          background: linear-gradient(transparent, rgba(0, 0, 0, 0.9));
          color: #fff;
          font-size: 0.95rem;
          text-align: center;
          box-sizing: border-box;
          z-index: 5;
          transition: opacity 0.3s ease;
        }
        .is-zoomed ::slotted(figure) figcaption,
        .is-zoomed .dynamic-caption {
          opacity: 0;
          pointer-events: none;
        }
        .nav-button {
          position: absolute;
          top: 50%;
          transform: translateY(-50%);
          background: rgba(0, 0, 0, 0.5);
          color: white;
          border: none;
          font-size: 1.5rem;
          padding: 0.75rem 1rem;
          cursor: pointer;
          z-index: 10;
          border-radius: 4px;
          opacity: 0;
          transition: opacity 0.3s ease, background 0.2s ease;
          display: none;
        }
        .slides-container.is-zoomed .nav-button {
          display: none !important;
        }
        .nav-button:hover {
          background: rgba(0, 0, 0, 0.85);
        }
        .prev { left: 10px; }
        .next { right: 10px; }
        @media (hover: hover) and (pointer: fine) {
          .nav-button {
            display: block;
          }
          :host(:hover) .nav-button {
            opacity: 1;
          }
        }
      </style>
      <div class="slides-container">
        <slot></slot>
        <button class="nav-button prev" aria-label="Previous Slide">&#10094;</button>
        <button class="nav-button next" aria-label="Next Slide">&#10095;</button>
      </div>
    `;
  }

  connectedCallback() {
    if (this._listenersBound) return;
    this._listenersBound = true;

    this.slotElement = this.shadowRoot.querySelector("slot");
    this.prevBtn = this.shadowRoot.querySelector(".prev");
    this.nextBtn = this.shadowRoot.querySelector(".next");
    this.container = this.shadowRoot.querySelector(".slides-container");

    this.slotElement.addEventListener("slotchange", () => this.initSlides());

    this.prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.prevSlide();
    });

    this.nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.nextSlide();
    });

    this.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") this.prevSlide();
      if (e.key === "ArrowRight") this.nextSlide();
      if (e.key === "Escape" && this.isZoomed) this.toggleZoom();
    });

    this.container.addEventListener(
      "touchstart",
      (e) => {
        this.touchStartX = e.changedTouches[0].clientX;
        this.touchStartY = e.changedTouches[0].clientY;
      },
      { passive: true }
    );

    this.container.addEventListener(
      "touchend",
      (e) => {
        this.touchEndX = e.changedTouches[0].clientX;
        this.touchEndY = e.changedTouches[0].clientY;
        this.handleTouchEnd(e);
      },
      { passive: true }
    );
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (name === "use-alt-as-caption" && oldValue !== newValue) {
      if (this.figures) this.initSlides();
    }
  }

  get useAltAsCaption() {
    return this.hasAttribute("use-alt-as-caption");
  }

  initSlides() {
    this.figures = Array.from(this.children).filter((child) => child.tagName.toLowerCase() === "figure");
    if (this.figures.length === 0) return;

    this.figures.forEach((figure) => {
      const img = figure.querySelector("img");
      if (img) {
        this.resetImageStyle(img);
        img.onclick = (e) => {
          e.stopPropagation();
          this.toggleZoom(img);
        };
      }

      const existingDynamicCaption = figure.querySelector(".dynamic-caption");
      const figcaption = figure.querySelector("figcaption:not(.dynamic-caption)");

      if (existingDynamicCaption) {
        existingDynamicCaption.remove();
      }

      if (this.useAltAsCaption && !figcaption && img && img.hasAttribute("alt")) {
        const fallbackCaption = document.createElement("figcaption");
        fallbackCaption.className = "dynamic-caption";
        fallbackCaption.textContent = img.getAttribute("alt");
        figure.appendChild(fallbackCaption);
      }
    });

    this.updateSlides();
  }

  resetImageStyle(img) {
    Object.assign(img.style, {
      maxWidth: "100%",
      maxHeight: "80%",
      width: "auto",
      height: "auto",
      objectFit: "contain",
      display: "block",
      cursor: "zoom-in",
      transition: "transform 0.2s ease",
    });
  }

  toggleZoom(imgElement) {
    if (!this.figures || this.figures.length === 0) return;
    const currentFigure = this.figures[this.currentIndex];
    if (!currentFigure) return;
    const img = imgElement || currentFigure.querySelector("img");
    if (!img) return;

    this.isZoomed = !this.isZoomed;

    if (this.isZoomed) {
      this.container.classList.add("is-zoomed");
      currentFigure.classList.add("is-zoomed");
      Object.assign(img.style, {
        maxWidth: "none",
        maxHeight: "none",
        width: "auto",
        height: "auto",
        cursor: "zoom-out",
      });
    } else {
      this.container.classList.remove("is-zoomed");
      currentFigure.classList.remove("is-zoomed");
      this.resetImageStyle(img);
    }
  }

  updateSlides() {
    if (!this.figures || this.figures.length === 0) return;
    if (this.isZoomed) {
      this.toggleZoom();
    }
    this.figures.forEach((figure, index) => {
      figure.classList.toggle("active", index === this.currentIndex);
    });
  }

  nextSlide() {
    if (!this.figures || this.figures.length === 0) return;
    this.currentIndex = wrapSlideIndex(this.currentIndex, 1, this.figures.length);
    this.updateSlides();
  }

  prevSlide() {
    if (!this.figures || this.figures.length === 0) return;
    this.currentIndex = wrapSlideIndex(this.currentIndex, -1, this.figures.length);
    this.updateSlides();
  }

  handleTouchEnd(e) {
    const swipeThreshold = 40;
    const diffX = this.touchEndX - this.touchStartX;
    const diffY = this.touchEndY - this.touchStartY;

    if (Math.abs(diffX) < 10 && Math.abs(diffY) < 10) {
      const targetImg = e.target.closest("img");
      if (targetImg) {
        this.toggleZoom(targetImg);
      }
      return;
    }

    if (!this.isZoomed && Math.abs(diffX) > swipeThreshold) {
      if (diffX < 0) {
        this.nextSlide();
      } else {
        this.prevSlide();
      }
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("slide-show")) {
  customElements.define("slide-show", SlideShow);
}
