/**
 * @file StripeButton.js
 * @module woosh/plugins/site/StripeButton
 * @description Self-contained Vanilla Site Web Component (`<stripe-button>`) for
 * static websites. Works with zero external dependencies using Stripe Payment Links
 * (`payment-link` / `href`), and optionally loads Stripe's official client-only
 * `<stripe-buy-button>` script (`https://js.stripe.com/v3/buy-button.js`) on demand
 * when `buy-button-id` and `publishable-key` are configured.
 *
 * @customElement stripe-button
 * @license AGPL-3.0-only
 *
 * @example <caption>Zero-Dependency Stripe Payment Link</caption>
 * <stripe-button
 *   payment-link="https://buy.stripe.com/test_exampleLink"
 *   item-name="Static Site Pro License"
 *   amount="29.00"
 *   currency="USD"
 *   label="Buy Now"
 * ></stripe-button>
 *
 * @example <caption>Official Stripe Buy Button Embed</caption>
 * <stripe-button
 *   buy-button-id="buy_btn_1ExampleId"
 *   publishable-key="pk_live_1ExampleKey"
 * ></stripe-button>
 *
 * @fires CustomEvent#stripe-click - Cancelable event before opening a Payment Link (`detail: { url, itemName, amount, currency }`).
 * @fires CustomEvent#stripe-ready - Fired when the optional Stripe Buy Button embed finishes loading.
 * @fires CustomEvent#stripe-error - Fired when configuration is invalid, secret key is detected, or script loading fails.
 *
 * @cssproperty [--stripe-btn-bg=#635bff] - Button background color (when `theme="indigo"`).
 * @cssproperty [--stripe-btn-hover=#4f46e5] - Button hover background color.
 * @cssproperty [--stripe-btn-color=#ffffff] - Button text color.
 * @cssproperty [--stripe-btn-radius=8px] - Button corner radius.
 * @cssproperty [--stripe-btn-padding=0.65rem 1.25rem] - Button padding.
 * @cssproperty [--stripe-font-family=var(--font-family, system-ui, sans-serif)] - Component font family.
 */

import { registerWooshPlugin } from "../../lib/engine.js";

const STRIPE_DEFAULT_HOSTS = new Set([
  "buy.stripe.com",
  "donate.stripe.com",
  "checkout.stripe.com",
  "billing.stripe.com",
]);

const STRIPE_BUY_BUTTON_SCRIPT = "https://js.stripe.com/v3/buy-button.js";
let stripeBuyButtonPromise = null;

/**
 * Validates and normalizes an ISO-4217 3-letter currency code.
 * @param {string} rawCurrency
 * @returns {string}
 */
export function normalizeStripeCurrency(rawCurrency) {
  const cleaned = String(rawCurrency || "USD").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : "USD";
}

/**
 * Formats an optional price + interval for product display.
 * @param {string|number} rawAmount
 * @param {string} [currency="USD"]
 * @param {string} [interval=""]
 * @returns {string}
 */
export function formatStripePrice(rawAmount, currency = "USD", interval = "") {
  const str = rawAmount === null || rawAmount === undefined ? "" : String(rawAmount).trim();
  if (!str) return "";
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return "";
  const code = normalizeStripeCurrency(currency);

  let formatted;
  try {
    formatted = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      minimumFractionDigits: code === "JPY" ? 0 : 2,
      maximumFractionDigits: code === "JPY" ? 0 : 2,
    }).format(num);
  } catch {
    formatted = `${code} ${num.toFixed(2)}`;
  }

  const cleanInterval = String(interval || "").trim().toLowerCase();
  if (cleanInterval === "month" || cleanInterval === "mo") return `${formatted}/mo`;
  if (cleanInterval === "year" || cleanInterval === "yr") return `${formatted}/yr`;
  if (cleanInterval === "week" || cleanInterval === "wk") return `${formatted}/wk`;
  return formatted;
}

/**
 * Validates a Stripe Payment Link URL.
 * Strictly requires `https://`, blocks `javascript:` / `data:` / credentials in URL,
 * and allows Stripe checkout hosts (or any valid HTTPS custom checkout domain when enabled).
 *
 * @param {string} rawUrl
 * @param {{ allowCustomDomain?: boolean }} [options]
 * @returns {string|null}
 */
export function sanitizeStripePaymentUrl(rawUrl, { allowCustomDomain = true } = {}) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  if (!allowCustomDomain && !STRIPE_DEFAULT_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  return parsed.toString();
}

/**
 * Validates a Stripe Publishable Key (`pk_live_...` or `pk_test_...`).
 * Explicitly rejects secret or restricted keys (`sk_*`, `rk_*`) to protect static sites.
 *
 * @param {string} rawKey
 * @returns {{ valid: boolean, isSecretKey: boolean, key: string|null, error: string|null }}
 */
export function validateStripePublishableKey(rawKey) {
  const key = String(rawKey || "").trim();
  if (!key) {
    return { valid: false, isSecretKey: false, key: null, error: "publishable-key is required for buy-button-id." };
  }
  if (/^(?:sk|rk)_(?:live|test)_/i.test(key)) {
    return {
      valid: false,
      isSecretKey: true,
      key: null,
      error: "Refusing secret or restricted Stripe key (sk_*/rk_*) in client HTML. Use a pk_* publishable key.",
    };
  }
  if (!/^pk_(?:live|test)_[A-Za-z0-9]{10,128}$/.test(key)) {
    return {
      valid: false,
      isSecretKey: false,
      key: null,
      error: "publishable-key must start with pk_live_ or pk_test_.",
    };
  }
  return { valid: true, isSecretKey: false, key, error: null };
}

/**
 * Validates a Stripe Buy Button identifier (`buy_btn_...`).
 * @param {string} rawId
 * @returns {string|null}
 */
export function validateStripeBuyButtonId(rawId) {
  const cleaned = String(rawId || "").trim();
  return /^buy_btn_[A-Za-z0-9]{6,128}$/.test(cleaned) ? cleaned : null;
}

/**
 * Builds a validated Stripe Payment Link URL with optional Stripe-supported query parameters.
 * Pure function suitable for unit testing without DOM access.
 *
 * @param {Object} config
 * @returns {{ valid: boolean, mode: "payment-link"|"buy-button"|"invalid", url: string|null, buyButtonId: string|null, publishableKey: string|null, errors: string[] }}
 */
export function buildStripeCheckout(config = {}) {
  const errors = [];
  const rawLink = String(config.paymentLink || "").trim();
  const rawBuyBtnId = String(config.buyButtonId || "").trim();
  const rawPubKey = String(config.publishableKey || "").trim();
  const useEmbed = config.useEmbed !== false && config.useEmbed !== "false";

  let checkoutUrl = null;
  if (rawLink) {
    const safeUrl = sanitizeStripePaymentUrl(rawLink, {
      allowCustomDomain: config.allowCustomDomain !== false,
    });
    if (!safeUrl) {
      errors.push("payment-link must be a valid https:// Stripe Payment Link URL.");
    } else {
      const urlObj = new URL(safeUrl);
      const email = String(config.prefilledEmail || "").trim();
      const refId = String(config.clientReferenceId || "").trim();
      const promo = String(config.promoCode || "").trim();
      const locale = String(config.locale || "").trim();

      if (email) urlObj.searchParams.set("prefilled_email", email);
      if (refId) urlObj.searchParams.set("client_reference_id", refId);
      if (promo) urlObj.searchParams.set("prefilled_promo_code", promo);
      if (locale && /^[A-Za-z]{2}(?:-[A-Za-z]{2,4})?$/.test(locale)) {
        urlObj.searchParams.set("locale", locale);
      }
      checkoutUrl = urlObj.toString();
    }
  }

  let validatedBtnId = null;
  let validatedPubKey = null;

  if (rawBuyBtnId || rawPubKey) {
    if (rawBuyBtnId) {
      validatedBtnId = validateStripeBuyButtonId(rawBuyBtnId);
      if (!validatedBtnId) {
        errors.push("buy-button-id must start with buy_btn_.");
      }
    } else if (useEmbed) {
      errors.push("buy-button-id is required alongside publishable-key.");
    }

    const keyCheck = validateStripePublishableKey(rawPubKey);
    if (!keyCheck.valid) {
      errors.push(keyCheck.error);
    } else {
      validatedPubKey = keyCheck.key;
    }

    if (useEmbed && validatedBtnId && validatedPubKey) {
      return {
        valid: errors.length === 0,
        mode: "buy-button",
        url: checkoutUrl,
        buyButtonId: validatedBtnId,
        publishableKey: validatedPubKey,
        errors,
      };
    }
  }

  if (checkoutUrl && errors.length === 0) {
    return {
      valid: true,
      mode: "payment-link",
      url: checkoutUrl,
      buyButtonId: validatedBtnId,
      publishableKey: validatedPubKey,
      errors: [],
    };
  }

  if (!rawLink && !rawBuyBtnId && !rawPubKey) {
    errors.push("Configure payment-link (zero dependencies) or buy-button-id + publishable-key.");
  }

  return {
    valid: false,
    mode: "invalid",
    url: checkoutUrl,
    buyButtonId: validatedBtnId,
    publishableKey: validatedPubKey,
    errors,
  };
}

/**
 * Loads Stripe's official Buy Button client-only script on demand.
 * @returns {Promise<void>}
 */
function loadStripeBuyButtonScript() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Stripe Buy Button requires a browser environment."));
  }
  if (customElements.get("stripe-buy-button")) {
    return Promise.resolve();
  }
  if (stripeBuyButtonPromise) return stripeBuyButtonPromise;

  stripeBuyButtonPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${STRIPE_BUY_BUTTON_SCRIPT}"]`);
    if (existing) {
      customElements.whenDefined("stripe-buy-button").then(resolve).catch(reject);
      return;
    }
    const script = document.createElement("script");
    script.src = STRIPE_BUY_BUTTON_SCRIPT;
    script.async = true;
    script.setAttribute("data-woosh-artifact", "true");
    script.onload = () => {
      if (customElements.get("stripe-buy-button")) {
        resolve();
      } else {
        reject(new Error("Stripe buy-button script loaded without registering <stripe-buy-button>."));
      }
    };
    script.onerror = () => {
      stripeBuyButtonPromise = null;
      reject(new Error("Could not load Stripe Buy Button script."));
    };
    document.head.appendChild(script);
  });

  return stripeBuyButtonPromise;
}

function createStripeMarkSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("sb-mark");

  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", "2.5");
  rect.setAttribute("y", "5");
  rect.setAttribute("width", "19");
  rect.setAttribute("height", "14");
  rect.setAttribute("rx", "2.5");
  rect.setAttribute("fill", "none");
  rect.setAttribute("stroke", "currentColor");
  rect.setAttribute("stroke-width", "1.8");

  const band = document.createElementNS(ns, "line");
  band.setAttribute("x1", "2.5");
  band.setAttribute("y1", "9.5");
  band.setAttribute("x2", "21.5");
  band.setAttribute("y2", "9.5");
  band.setAttribute("stroke", "currentColor");
  band.setAttribute("stroke-width", "1.8");

  const chip = document.createElementNS(ns, "line");
  chip.setAttribute("x1", "6");
  chip.setAttribute("y1", "14.5");
  chip.setAttribute("x2", "11");
  chip.setAttribute("y2", "14.5");
  chip.setAttribute("stroke", "currentColor");
  chip.setAttribute("stroke-width", "1.8");
  chip.setAttribute("stroke-linecap", "round");

  svg.append(rect, band, chip);
  return svg;
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Self-contained Stripe static-site payment button Web Component.
 * @extends HTMLElement
 */
export class StripeButton extends BaseHTMLElement {
  static get observedAttributes() {
    return [
      "payment-link",
      "href",
      "buy-button-id",
      "publishable-key",
      "use-embed",
      "label",
      "item-name",
      "description",
      "amount",
      "currency",
      "interval",
      "prefilled-email",
      "client-reference-id",
      "promo-code",
      "locale",
      "theme",
      "target",
      "allow-custom-domain",
    ];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._embedToken = 0;
  }

  connectedCallback() {
    this.render();
  }

  attributeChangedCallback(_name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (this.isConnected) {
      this.render();
    }
  }

  /**
   * Returns the resolved Stripe Payment Link URL when configured.
   * @returns {string|null}
   */
  getCheckoutUrl() {
    return this._resolveCheckout().url;
  }

  _resolveCheckout() {
    return buildStripeCheckout({
      paymentLink: this.getAttribute("payment-link") || this.getAttribute("href") || "",
      buyButtonId: this.getAttribute("buy-button-id") || "",
      publishableKey: this.getAttribute("publishable-key") || "",
      useEmbed: this.getAttribute("use-embed") !== "false",
      prefilledEmail: this.getAttribute("prefilled-email") || "",
      clientReferenceId: this.getAttribute("client-reference-id") || "",
      promoCode: this.getAttribute("promo-code") || "",
      locale: this.getAttribute("locale") || "",
      allowCustomDomain: this.getAttribute("allow-custom-domain") !== "false",
    });
  }

  _renderStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: inline-block;
        max-width: 100%;
        box-sizing: border-box;
        font-family: var(--stripe-font-family, var(--font-family, system-ui, -apple-system, sans-serif));
        color: var(--text-color, inherit);
        vertical-align: middle;
      }
      .sb-card {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
        max-width: 100%;
        box-sizing: border-box;
      }
      .sb-card.is-boxed {
        background: var(--surface-color, transparent);
        border: 1px solid var(--border-color, rgba(127, 127, 127, 0.25));
        border-radius: var(--stripe-card-radius, 10px);
        padding: 1rem 1.15rem;
      }
      .sb-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 1rem;
        flex-wrap: wrap;
      }
      .sb-title {
        font-size: 0.98rem;
        font-weight: 600;
        color: var(--heading-color, currentColor);
        margin: 0;
      }
      .sb-price {
        font-size: 0.98rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--heading-color, currentColor);
        white-space: nowrap;
      }
      .sb-desc {
        margin: 0;
        font-size: 0.86rem;
        opacity: 0.85;
        line-height: 1.45;
      }
      .sb-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.55rem;
        min-height: 44px;
        padding: var(--stripe-btn-padding, 0.65rem 1.25rem);
        border-radius: var(--stripe-btn-radius, 8px);
        border: 1px solid transparent;
        background: var(--stripe-btn-bg, #635bff);
        color: var(--stripe-btn-color, #ffffff);
        font: inherit;
        font-size: 0.94rem;
        font-weight: 600;
        line-height: 1.2;
        text-decoration: none;
        white-space: nowrap;
        cursor: pointer;
        box-sizing: border-box;
        transition: background-color 0.18s ease, transform 0.16s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.18s ease;
      }
      .sb-cta:hover {
        background: var(--stripe-btn-hover, #4f46e5);
        text-decoration: none;
      }
      .sb-cta:active {
        transform: translateY(1px);
      }
      .sb-cta.theme-dark {
        background: #0a2540;
        color: #ffffff;
      }
      .sb-cta.theme-dark:hover {
        background: #173a5e;
      }
      .sb-cta.theme-outline {
        background: transparent;
        color: var(--heading-color, currentColor);
        border: 1px solid var(--border-color, #635bff);
      }
      .sb-cta.theme-outline:hover {
        border-color: #635bff;
        background: rgba(99, 91, 255, 0.08);
      }
      .sb-cta.theme-site {
        background: var(--btn-bg, #16291f);
        color: var(--bold-color, var(--text-color, #ffffff));
        border: var(--btn-border, 1px solid var(--border-color, #5fe082));
      }
      .sb-cta.theme-site:hover {
        border-color: var(--link-color, #5fe082);
      }
      .sb-cta:focus-visible {
        outline: 2px solid var(--link-color, #635bff);
        outline-offset: 2px;
      }
      .sb-mark {
        flex-shrink: 0;
      }
      .sb-error {
        margin: 0;
        padding: 0.65rem 0.85rem;
        border-radius: 8px;
        border: 1px solid #dc2626;
        background: rgba(220, 38, 38, 0.1);
        color: inherit;
        font-size: 0.85rem;
        line-height: 1.45;
      }
      .sb-embed-mount:empty {
        display: none;
      }
    `;
    return style;
  }

  _buildCtaLink(checkout, itemName, formattedPrice) {
    const theme = String(this.getAttribute("theme") || "indigo").trim().toLowerCase();
    const validTheme = ["indigo", "dark", "outline", "site"].includes(theme) ? theme : "indigo";
    const target = this.getAttribute("target") === "_self" ? "_self" : "_blank";
    const labelText = (this.getAttribute("label") || "").trim() || "Pay with Stripe";

    const cta = document.createElement("a");
    cta.className = `sb-cta theme-${validTheme}`;
    cta.href = checkout.url;
    cta.target = target;
    if (target === "_blank") {
      cta.rel = "noopener noreferrer";
    }
    cta.setAttribute(
      "aria-label",
      formattedPrice ? `${labelText} (${formattedPrice})` : labelText
    );

    const span = document.createElement("span");
    span.textContent = labelText;
    cta.append(createStripeMarkSvg(), span);

    cta.addEventListener("click", (e) => {
      const ev = new CustomEvent("stripe-click", {
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: {
          url: checkout.url,
          itemName,
          amount: this.getAttribute("amount") || null,
          currency: normalizeStripeCurrency(this.getAttribute("currency")),
        },
      });
      if (!this.dispatchEvent(ev)) {
        e.preventDefault();
      }
    });
    return cta;
  }

  render() {
    const checkout = this._resolveCheckout();
    const itemName = (this.getAttribute("item-name") || "").trim();
    const description = (this.getAttribute("description") || "").trim();
    const currency = normalizeStripeCurrency(this.getAttribute("currency"));
    const formattedPrice = formatStripePrice(
      this.getAttribute("amount"),
      currency,
      this.getAttribute("interval") || ""
    );
    const hasCardChrome = Boolean(itemName || description || formattedPrice);

    const card = document.createElement("div");
    card.className = hasCardChrome ? "sb-card is-boxed" : "sb-card";

    if (itemName || formattedPrice) {
      const header = document.createElement("div");
      header.className = "sb-header";

      if (itemName) {
        const titleEl = document.createElement("span");
        titleEl.className = "sb-title";
        titleEl.textContent = itemName;
        header.appendChild(titleEl);
      }

      if (formattedPrice) {
        const priceEl = document.createElement("span");
        priceEl.className = "sb-price";
        priceEl.textContent = formattedPrice;
        header.appendChild(priceEl);
      }

      card.appendChild(header);
    }

    if (description) {
      const descEl = document.createElement("p");
      descEl.className = "sb-desc";
      descEl.textContent = description;
      card.appendChild(descEl);
    }

    if (!checkout.valid) {
      const errEl = document.createElement("p");
      errEl.className = "sb-error";
      errEl.setAttribute("role", "alert");
      errEl.textContent = checkout.errors[0] || "Stripe button configuration is incomplete.";
      card.appendChild(errEl);

      this.shadowRoot.replaceChildren(this._renderStyles(), card);
      this.dispatchEvent(
        new CustomEvent("stripe-error", {
          bubbles: true,
          composed: true,
          detail: { errors: checkout.errors },
        })
      );
      return;
    }

    const embedMount = document.createElement("div");
    embedMount.className = "sb-embed-mount";

    let fallbackCta = null;
    if (checkout.url) {
      fallbackCta = this._buildCtaLink(checkout, itemName, formattedPrice);
      if (checkout.mode === "payment-link") {
        card.appendChild(fallbackCta);
      }
    }

    card.appendChild(embedMount);
    card.appendChild(document.createElement("slot"));

    this.shadowRoot.replaceChildren(this._renderStyles(), card);

    if (checkout.mode === "buy-button") {
      this._mountBuyButtonEmbed(embedMount, card, checkout, fallbackCta);
    }
  }

  async _mountBuyButtonEmbed(container, card, checkout, fallbackCta) {
    const token = ++this._embedToken;
    try {
      await loadStripeBuyButtonScript();
      if (token !== this._embedToken || !this.isConnected) return;

      const el = document.createElement("stripe-buy-button");
      el.setAttribute("buy-button-id", checkout.buyButtonId);
      el.setAttribute("publishable-key", checkout.publishableKey);

      const email = (this.getAttribute("prefilled-email") || "").trim();
      const refId = (this.getAttribute("client-reference-id") || "").trim();
      if (email) el.setAttribute("customer-email", email);
      if (refId) el.setAttribute("client-reference-id", refId);

      container.replaceChildren(el);
      this.dispatchEvent(
        new CustomEvent("stripe-ready", {
          bubbles: true,
          composed: true,
          detail: { buyButtonId: checkout.buyButtonId },
        })
      );
    } catch (err) {
      if (token !== this._embedToken || !this.isConnected) return;
      if (fallbackCta) {
        container.replaceWith(fallbackCta);
      } else {
        const errEl = document.createElement("p");
        errEl.className = "sb-error";
        errEl.setAttribute("role", "alert");
        errEl.textContent = err.message;
        card.appendChild(errEl);
      }
      this.dispatchEvent(
        new CustomEvent("stripe-error", {
          bubbles: true,
          composed: true,
          detail: { errors: [err.message] },
        })
      );
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("stripe-button")) {
  customElements.define("stripe-button", StripeButton);
}

registerWooshPlugin({
  id: "site-stripe-button",
  category: "site",
  tagName: "stripe-button",
  description: "Self-contained static-site Stripe Payment Link and Buy Button component.",
});
