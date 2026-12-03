/**
 * @file PayPalButton.js
 * @module woosh/plugins/site/PayPalButton
 * @description Self-contained Vanilla Site Web Component (`<paypal-button>`) for
 * static websites. Works with zero external dependencies using PayPal Hosted Links,
 * PayPal.Me handles, Hosted Button IDs, or Standard PayPal HTML Checkout URLs, and
 * optionally loads the official PayPal JS SDK when both `client-id` and `use-sdk`
 * attributes are provided.
 *
 * @customElement paypal-button
 * @license AGPL-3.0-only
 *
 * @example <caption>Zero-Dependency PayPal.Me / Donate Button</caption>
 * <paypal-button
 *   mode="donate"
 *   paypal-me="myhandle"
 *   amounts="5,15,30"
 *   allow-custom-amount
 *   currency="USD"
 *   item-name="Support This Project"
 * ></paypal-button>
 *
 * @example <caption>Zero-Dependency PayPal Hosted Link</caption>
 * <paypal-button
 *   payment-link="https://www.paypal.com/ncp/payment/EXAMPLEBUTTONID"
 *   item-name="Digital Handbook"
 *   amount="19.00"
 *   currency="USD"
 * ></paypal-button>
 *
 * @fires CustomEvent#paypal-click - Cancelable event before opening checkout (`detail: { url, mode, amount, currency, itemName }`).
 * @fires CustomEvent#paypal-amount-change - Fired when a preset or custom amount changes (`detail: { amount, currency }`).
 * @fires CustomEvent#paypal-ready - Fired when the optional PayPal JS SDK renders.
 * @fires CustomEvent#paypal-error - Fired when configuration is invalid or SDK loading fails.
 *
 * @cssproperty [--paypal-btn-bg=#ffc439] - Button background color (when `theme="gold"`).
 * @cssproperty [--paypal-btn-hover=#f4b41a] - Button hover background color.
 * @cssproperty [--paypal-btn-color=#003087] - Button text color.
 * @cssproperty [--paypal-btn-radius=8px] - Button corner radius.
 * @cssproperty [--paypal-btn-padding=0.65rem 1.25rem] - Button padding.
 * @cssproperty [--paypal-font-family=var(--font-family, system-ui, sans-serif)] - Component font family.
 */

import { registerWooshPlugin } from "../../lib/engine.js";

const PAYPAL_ALLOWED_HOSTS = new Set([
  "paypal.com",
  "www.paypal.com",
  "paypal.me",
  "www.paypal.me",
  "sandbox.paypal.com",
  "www.sandbox.paypal.com",
]);

const DEFAULT_CURRENCY_SYMBOLS = {
  USD: "$",
  EUR: "\u20ac",
  GBP: "\u00a3",
  CAD: "CA$",
  AUD: "A$",
  JPY: "\u00a5",
  CHF: "CHF ",
};

const VALID_PERIODS = new Set(["D", "W", "M", "Y"]);
const VALID_MODES = new Set(["buy", "donate", "subscribe", "cart", "link"]);
const sdkLoadPromises = new Map();

/**
 * Validates and normalizes an ISO-4217 3-letter currency code.
 * @param {string} rawCurrency
 * @returns {string}
 */
export function normalizeCurrency(rawCurrency) {
  const cleaned = String(rawCurrency || "USD").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : "USD";
}

/**
 * Normalizes a positive monetary amount to a 2-decimal string (or 0-decimal for JPY).
 * Returns `null` when empty or invalid.
 * @param {string|number} rawAmount
 * @param {string} [currency="USD"]
 * @returns {string|null}
 */
export function normalizeAmount(rawAmount, currency = "USD") {
  if (rawAmount === null || rawAmount === undefined) return null;
  const str = String(rawAmount).trim();
  if (!str) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return null;
  const code = normalizeCurrency(currency);
  return code === "JPY" ? String(Math.round(num)) : num.toFixed(2);
}

/**
 * Formats an amount + currency for human display.
 * @param {string|number|null} amount
 * @param {string} [currency="USD"]
 * @param {string} [locale]
 * @returns {string}
 */
export function formatPayPalAmount(amount, currency = "USD", locale = undefined) {
  const code = normalizeCurrency(currency);
  const normalized = normalizeAmount(amount, code);
  if (!normalized) return "";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: code === "JPY" ? 0 : 2,
      maximumFractionDigits: code === "JPY" ? 0 : 2,
    }).format(Number(normalized));
  } catch {
    const sym = DEFAULT_CURRENCY_SYMBOLS[code] || `${code} `;
    return `${sym}${normalized}`;
  }
}

/**
 * Parses a comma-separated list of preset amounts into normalized amount strings.
 * @param {string} rawPresets
 * @param {string} [currency="USD"]
 * @returns {string[]}
 */
export function parsePresetAmounts(rawPresets, currency = "USD") {
  if (!rawPresets) return [];
  const seen = new Set();
  const out = [];
  for (const part of String(rawPresets).split(",")) {
    const norm = normalizeAmount(part, currency);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/**
 * Sanitizes a user-supplied URL, strictly blocking unsafe schemes (`javascript:`, `data:`, etc.).
 * @param {string} rawUrl
 * @param {{ allowedHosts?: Set<string>|null, allowRelative?: boolean }} [options]
 * @returns {string|null}
 */
export function sanitizePayPalUrl(rawUrl, { allowedHosts = null, allowRelative = false } = {}) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;

  if (allowRelative && trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  if (allowedHosts && allowedHosts.size > 0) {
    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.has(host)) {
      return null;
    }
  }

  return parsed.toString();
}

/**
 * Sanitizes a PayPal.Me handle (allows only `[A-Za-z0-9._-]`).
 * @param {string} rawHandle
 * @returns {string|null}
 */
export function sanitizePayPalMeHandle(rawHandle) {
  const cleaned = String(rawHandle || "").trim().replace(/^@+/, "").replace(/^\/+|\/+$/g, "");
  if (!cleaned || !/^[A-Za-z0-9._-]{2,64}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Validates and builds a static PayPal checkout, donation, subscription, or PayPal.Me URL.
 * Pure function suitable for unit testing without a DOM.
 *
 * @param {Object} config
 * @returns {{ valid: boolean, url: string|null, mode: string, amount: string|null, currency: string, errors: string[], usesSdk: boolean }}
 */
export function buildPayPalCheckout(config = {}) {
  const errors = [];
  const rawMode = String(config.mode || "buy").trim().toLowerCase();
  const mode = VALID_MODES.has(rawMode) ? rawMode : "buy";
  const currency = normalizeCurrency(config.currency);
  const amount = config.amount !== undefined && config.amount !== null && String(config.amount).trim() !== ""
    ? normalizeAmount(config.amount, currency)
    : null;

  if (config.amount !== undefined && config.amount !== null && String(config.amount).trim() !== "" && !amount) {
    errors.push("Amount must be a valid positive number.");
  }

  const sandbox = Boolean(config.sandbox);
  const host = sandbox ? "www.sandbox.paypal.com" : "www.paypal.com";
  const clientId = String(config.clientId || "").trim();
  const useSdk = Boolean(config.useSdk && clientId);

  if (config.useSdk && !clientId) {
    errors.push("client-id is required when use-sdk is enabled.");
  }
  if (clientId && !/^[A-Za-z0-9_-]{10,128}$/.test(clientId)) {
    errors.push("Invalid PayPal client-id format.");
  }

  const rawPaymentLink = String(config.paymentLink || "").trim();
  if (rawPaymentLink) {
    const allowedHosts = config.allowCustomDomain ? null : PAYPAL_ALLOWED_HOSTS;
    const safeUrl = sanitizePayPalUrl(rawPaymentLink, { allowedHosts });
    if (!safeUrl) {
      errors.push("payment-link must be a valid https:// PayPal URL.");
      return { valid: false, url: null, mode: "link", amount, currency, errors, usesSdk: useSdk };
    }
    return {
      valid: errors.length === 0,
      url: safeUrl,
      mode: "link",
      amount,
      currency,
      errors,
      usesSdk: useSdk,
    };
  }

  const rawPayPalMe = String(config.paypalMe || "").trim();
  if (rawPayPalMe) {
    const handle = sanitizePayPalMeHandle(rawPayPalMe);
    if (!handle) {
      errors.push("Invalid paypal-me handle.");
      return { valid: false, url: null, mode, amount, currency, errors, usesSdk: useSdk };
    }
    const base = sandbox ? "https://www.sandbox.paypal.com/paypalme" : "https://www.paypal.com/paypalme";
    const suffix = amount ? `/${encodeURIComponent(handle)}/${amount}${currency}` : `/${encodeURIComponent(handle)}`;
    return {
      valid: errors.length === 0,
      url: `${base}${suffix}`,
      mode,
      amount,
      currency,
      errors,
      usesSdk: useSdk,
    };
  }

  const hostedButtonId = String(config.hostedButtonId || "").trim();
  if (hostedButtonId) {
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(hostedButtonId)) {
      errors.push("Invalid hosted-button-id format.");
      return { valid: false, url: null, mode, amount, currency, errors, usesSdk: useSdk };
    }
    const url = new URL(
      mode === "donate" ? `https://${host}/donate/` : `https://${host}/cgi-bin/webscr`
    );
    if (mode !== "donate") {
      url.searchParams.set("cmd", "_s-xclick");
    }
    url.searchParams.set("hosted_button_id", hostedButtonId);
    if (amount) url.searchParams.set("amount", amount);
    if (currency) url.searchParams.set("currency_code", currency);
    return {
      valid: errors.length === 0,
      url: url.toString(),
      mode,
      amount,
      currency,
      errors,
      usesSdk: useSdk,
    };
  }

  const business = String(config.business || "").trim();
  if (business) {
    const url = new URL(`https://${host}/cgi-bin/webscr`);
    let cmd = "_xclick";
    if (mode === "donate") cmd = "_donations";
    else if (mode === "subscribe") cmd = "_xclick-subscriptions";
    else if (mode === "cart") cmd = "_cart";

    url.searchParams.set("cmd", cmd);
    url.searchParams.set("business", business);
    url.searchParams.set("currency_code", currency);

    if (mode === "cart") {
      url.searchParams.set("add", "1");
    }

    const itemName = String(config.itemName || "").trim();
    if (itemName) url.searchParams.set("item_name", itemName);

    if (mode === "subscribe") {
      const period = String(config.period || "M").trim().toUpperCase();
      const validPeriod = VALID_PERIODS.has(period) ? period : "M";
      const frequencyNum = Math.max(1, Math.min(52, parseInt(config.frequency || "1", 10) || 1));
      if (!amount) {
        errors.push("Subscription mode requires a positive amount.");
      } else {
        url.searchParams.set("a3", amount);
      }
      url.searchParams.set("p3", String(frequencyNum));
      url.searchParams.set("t3", validPeriod);
      url.searchParams.set("src", "1");
    } else if (amount) {
      url.searchParams.set("amount", amount);
    }

    const safeReturn = sanitizePayPalUrl(config.returnUrl, { allowRelative: false });
    if (config.returnUrl && !safeReturn) {
      errors.push("return-url must be a valid https:// URL.");
    } else if (safeReturn) {
      url.searchParams.set("return", safeReturn);
    }

    const safeCancel = sanitizePayPalUrl(config.cancelUrl, { allowRelative: false });
    if (config.cancelUrl && !safeCancel) {
      errors.push("cancel-url must be a valid https:// URL.");
    } else if (safeCancel) {
      url.searchParams.set("cancel_return", safeCancel);
    }

    const locale = String(config.locale || "").trim();
    if (locale && /^[A-Za-z]{2}(?:_[A-Za-z]{2})?$/.test(locale)) {
      url.searchParams.set("lc", locale);
    }

    return {
      valid: errors.length === 0,
      url: errors.length === 0 ? url.toString() : null,
      mode,
      amount,
      currency,
      errors,
      usesSdk: useSdk,
    };
  }

  if (useSdk) {
    return {
      valid: errors.length === 0,
      url: null,
      mode,
      amount,
      currency,
      errors,
      usesSdk: true,
    };
  }

  errors.push("Configure payment-link, paypal-me, hosted-button-id, or business.");
  return {
    valid: false,
    url: null,
    mode,
    amount,
    currency,
    errors,
    usesSdk: false,
  };
}

/**
 * Loads the official PayPal JS SDK on demand (only when `use-sdk` + `client-id` are set).
 * @param {string} clientId
 * @param {string} currency
 * @param {string} mode
 * @returns {Promise<any>}
 */
function loadPayPalSdk(clientId, currency, mode) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("PayPal SDK requires a browser environment."));
  }
  if (window.paypal && typeof window.paypal.Buttons === "function") {
    return Promise.resolve(window.paypal);
  }
  const intent = mode === "subscribe" ? "subscription" : "capture";
  const cacheKey = `${clientId}|${currency}|${intent}`;
  if (sdkLoadPromises.has(cacheKey)) {
    return sdkLoadPromises.get(cacheKey);
  }

  const srcUrl = new URL("https://www.paypal.com/sdk/js");
  srcUrl.searchParams.set("client-id", clientId);
  srcUrl.searchParams.set("currency", currency);
  if (mode === "subscribe") {
    srcUrl.searchParams.set("vault", "true");
    srcUrl.searchParams.set("intent", "subscription");
  }

  const promise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = srcUrl.toString();
    script.async = true;
    script.setAttribute("data-woosh-artifact", "true");
    script.onload = () => {
      if (window.paypal && typeof window.paypal.Buttons === "function") {
        resolve(window.paypal);
      } else {
        reject(new Error("PayPal SDK loaded without window.paypal.Buttons."));
      }
    };
    script.onerror = () => {
      sdkLoadPromises.delete(cacheKey);
      reject(new Error("Could not load PayPal JS SDK."));
    };
    document.head.appendChild(script);
  });

  sdkLoadPromises.set(cacheKey, promise);
  return promise;
}

function createPayPalMarkSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("pp-mark");

  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("fill", "currentColor");
  p1.setAttribute(
    "d",
    "M19.5 6.8c-.4-2.5-2.3-3.8-5.2-3.8H7.5c-.5 0-.9.3-1 .8L4 19.3c-.1.4.2.7.6.7h3.6l.9-5.8v.2c.1-.5.5-.8 1-.8h2c3.8 0 6.8-1.5 7.7-6 .1-.3.1-.5.1-.8 0 0-.3 0-.4 0z"
  );

  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("fill", "currentColor");
  p2.setAttribute("opacity", "0.72");
  p2.setAttribute(
    "d",
    "M19.8 8.3c-.8 3.6-3.3 5-6.9 5H11l-1 6.4c0 .3.2.6.5.6h3c.4 0 .8-.3.9-.7l.7-4.3c.1-.4.4-.7.9-.7h.6c3.2 0 5.7-1.3 6.4-5 .3-1.4.2-2.6-.6-3.5-.3.8-.9 1.5-2.6 2.2z"
  );

  svg.append(p1, p2);
  return svg;
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Self-contained PayPal static-site payment & donation Web Component.
 * @extends HTMLElement
 */
export class PayPalButton extends BaseHTMLElement {
  static get observedAttributes() {
    return [
      "mode",
      "payment-link",
      "href",
      "paypal-me",
      "hosted-button-id",
      "business",
      "item-name",
      "description",
      "amount",
      "amounts",
      "allow-custom-amount",
      "currency",
      "period",
      "frequency",
      "label",
      "theme",
      "target",
      "return-url",
      "cancel-url",
      "locale",
      "sandbox",
      "allow-custom-domain",
      "client-id",
      "use-sdk",
    ];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._selectedAmount = null;
    this._sdkRenderToken = 0;
  }

  connectedCallback() {
    this._initInitialAmount();
    this.render();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (name === "amount" || name === "amounts" || name === "currency") {
      this._initInitialAmount();
    }
    if (this.isConnected) {
      this.render();
    }
  }

  _initInitialAmount() {
    const currency = normalizeCurrency(this.getAttribute("currency"));
    const explicit = normalizeAmount(this.getAttribute("amount"), currency);
    const presets = parsePresetAmounts(this.getAttribute("amounts"), currency);
    if (explicit) {
      this._selectedAmount = explicit;
    } else if (presets.length > 0) {
      this._selectedAmount = presets[0];
    } else {
      this._selectedAmount = null;
    }
  }

  /**
   * Returns the resolved checkout URL for the current component configuration.
   * @returns {string|null}
   */
  getCheckoutUrl() {
    return this._resolveCheckout().url;
  }

  _getConfigObject() {
    const currency = normalizeCurrency(this.getAttribute("currency"));
    return {
      mode: this.getAttribute("mode") || "buy",
      paymentLink: this.getAttribute("payment-link") || this.getAttribute("href") || "",
      paypalMe: this.getAttribute("paypal-me") || "",
      hostedButtonId: this.getAttribute("hosted-button-id") || "",
      business: this.getAttribute("business") || "",
      itemName: this.getAttribute("item-name") || "",
      amount: this._selectedAmount !== null ? this._selectedAmount : this.getAttribute("amount"),
      currency,
      period: this.getAttribute("period") || "M",
      frequency: this.getAttribute("frequency") || "1",
      returnUrl: this.getAttribute("return-url") || "",
      cancelUrl: this.getAttribute("cancel-url") || "",
      locale: this.getAttribute("locale") || "",
      sandbox: this.hasAttribute("sandbox") && this.getAttribute("sandbox") !== "false",
      allowCustomDomain:
        this.hasAttribute("allow-custom-domain") &&
        this.getAttribute("allow-custom-domain") !== "false",
      clientId: this.getAttribute("client-id") || "",
      useSdk: this.hasAttribute("use-sdk") && this.getAttribute("use-sdk") !== "false",
    };
  }

  _resolveCheckout() {
    return buildPayPalCheckout(this._getConfigObject());
  }

  _getDefaultLabel(mode) {
    if (mode === "donate") return "Donate with PayPal";
    if (mode === "subscribe") return "Subscribe with PayPal";
    if (mode === "cart") return "Add to PayPal Cart";
    return "Pay with PayPal";
  }

  _setActiveAmount(rawValue) {
    const currency = normalizeCurrency(this.getAttribute("currency"));
    const normalized = normalizeAmount(rawValue, currency);
    if (!normalized) return;
    this._selectedAmount = normalized;
    this.dispatchEvent(
      new CustomEvent("paypal-amount-change", {
        bubbles: true,
        composed: true,
        detail: { amount: normalized, currency },
      })
    );
    this.render();
  }

  _updateCtaOnly(inputRaw) {
    const currency = normalizeCurrency(this.getAttribute("currency"));
    const trimmed = String(inputRaw ?? "").trim();
    const norm = normalizeAmount(trimmed, currency);
    const customWrap = this.shadowRoot.querySelector(".pp-custom-wrap");
    const customInput = this.shadowRoot.querySelector(".pp-custom-input");

    if (norm) {
      this._selectedAmount = norm;
      if (customWrap) customWrap.classList.remove("is-invalid");
      if (customInput) customInput.setCustomValidity("");
      this.dispatchEvent(
        new CustomEvent("paypal-amount-change", {
          bubbles: true,
          composed: true,
          detail: { amount: norm, currency },
        })
      );
    } else if (!trimmed) {
      this._selectedAmount = null;
      if (customWrap) customWrap.classList.remove("is-invalid");
      if (customInput) customInput.setCustomValidity("");
    } else {
      if (customWrap) customWrap.classList.add("is-invalid");
      if (customInput) customInput.setCustomValidity("Enter a positive amount.");
    }

    const checkout = this._resolveCheckout();
    const linkEl = this.shadowRoot.querySelector(".pp-cta");
    const priceEl = this.shadowRoot.querySelector(".pp-price");
    const presetButtons = this.shadowRoot.querySelectorAll(".pp-preset-btn");

    presetButtons.forEach((btn) => {
      const isMatch = !trimmed && btn.dataset.amount === this._selectedAmount;
      btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
      btn.classList.toggle("is-active", isMatch);
    });

    if (priceEl) {
      priceEl.textContent = checkout.amount ? formatPayPalAmount(checkout.amount, currency) : "";
      priceEl.hidden = !checkout.amount;
    }
    if (linkEl && checkout.url) {
      linkEl.setAttribute("href", checkout.url);
    }
  }

  _renderStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: inline-block;
        max-width: 100%;
        box-sizing: border-box;
        font-family: var(--paypal-font-family, var(--font-family, system-ui, -apple-system, sans-serif));
        color: var(--text-color, inherit);
        vertical-align: middle;
      }
      .pp-card {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        max-width: 100%;
        box-sizing: border-box;
        padding: var(--paypal-card-padding, 0);
      }
      .pp-card.is-boxed {
        background: var(--surface-color, transparent);
        border: 1px solid var(--border-color, rgba(127, 127, 127, 0.25));
        border-radius: var(--paypal-card-radius, 10px);
        padding: 1rem 1.15rem;
      }
      .pp-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 1rem;
        flex-wrap: wrap;
      }
      .pp-title {
        font-size: 0.98rem;
        font-weight: 600;
        color: var(--heading-color, currentColor);
        margin: 0;
      }
      .pp-price {
        font-size: 0.98rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--heading-color, currentColor);
        white-space: nowrap;
      }
      .pp-desc {
        margin: 0;
        font-size: 0.86rem;
        opacity: 0.85;
        line-height: 1.45;
      }
      .pp-amount-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .pp-presets {
        display: inline-flex;
        flex-wrap: wrap;
        gap: 0.35rem;
      }
      .pp-preset-btn {
        min-height: 40px;
        padding: 0.45rem 0.8rem;
        border-radius: var(--paypal-btn-radius, 8px);
        border: 1px solid var(--border-color, rgba(127, 127, 127, 0.35));
        background: var(--btn-bg, transparent);
        color: var(--text-color, currentColor);
        font: inherit;
        font-size: 0.875rem;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        cursor: pointer;
        transition: transform 0.15s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.15s ease, background-color 0.15s ease;
      }
      .pp-preset-btn:hover {
        border-color: var(--link-color, #0070ba);
      }
      .pp-preset-btn.is-active {
        background: #003087;
        border-color: #003087;
        color: #ffffff;
      }
      .pp-custom-wrap {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        min-height: 40px;
        padding: 0 0.65rem;
        border-radius: var(--paypal-btn-radius, 8px);
        border: 1px solid var(--border-color, rgba(127, 127, 127, 0.35));
        background: var(--surface-color, transparent);
      }
      .pp-custom-wrap.is-invalid {
        border-color: #dc2626;
      }
      .pp-currency-prefix {
        font-size: 0.82rem;
        opacity: 0.78;
        font-variant-numeric: tabular-nums;
      }
      .pp-custom-input {
        width: 5.5rem;
        min-height: 36px;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 0.875rem;
        font-variant-numeric: tabular-nums;
        outline: none;
      }
      .pp-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.55rem;
        min-height: 44px;
        padding: var(--paypal-btn-padding, 0.65rem 1.25rem);
        border-radius: var(--paypal-btn-radius, 8px);
        border: 1px solid transparent;
        background: var(--paypal-btn-bg, #ffc439);
        color: var(--paypal-btn-color, #003087);
        font: inherit;
        font-size: 0.94rem;
        font-weight: 700;
        line-height: 1.2;
        text-decoration: none;
        white-space: nowrap;
        cursor: pointer;
        box-sizing: border-box;
        transition: background-color 0.18s ease, transform 0.16s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.18s ease;
      }
      .pp-cta:hover {
        background: var(--paypal-btn-hover, #f4b41a);
        text-decoration: none;
      }
      .pp-cta:active {
        transform: translateY(1px);
      }
      .pp-cta.theme-blue {
        background: #0070ba;
        color: #ffffff;
      }
      .pp-cta.theme-blue:hover {
        background: #005ea6;
      }
      .pp-cta.theme-dark {
        background: #2c2e2f;
        color: #ffffff;
      }
      .pp-cta.theme-dark:hover {
        background: #1a1c1d;
      }
      .pp-cta.theme-site {
        background: var(--btn-bg, #16291f);
        color: var(--bold-color, var(--text-color, #ffffff));
        border: var(--btn-border, 1px solid var(--border-color, #5fe082));
      }
      .pp-cta.theme-site:hover {
        border-color: var(--link-color, #5fe082);
      }
      .pp-cta:focus-visible,
      .pp-preset-btn:focus-visible,
      .pp-custom-wrap:focus-within {
        outline: 2px solid var(--link-color, #0070ba);
        outline-offset: 2px;
      }
      .pp-mark {
        flex-shrink: 0;
      }
      .pp-error {
        margin: 0;
        padding: 0.65rem 0.85rem;
        border-radius: 8px;
        border: 1px solid #d97706;
        background: rgba(217, 119, 6, 0.1);
        color: inherit;
        font-size: 0.85rem;
        line-height: 1.45;
      }
      .pp-sdk-mount:empty {
        display: none;
      }
    `;
    return style;
  }

  render() {
    const checkout = this._resolveCheckout();
    const currency = checkout.currency;
    const itemName = (this.getAttribute("item-name") || "").trim();
    const description = (this.getAttribute("description") || "").trim();
    const presets = parsePresetAmounts(this.getAttribute("amounts"), currency);
    const allowCustom =
      this.hasAttribute("allow-custom-amount") && this.getAttribute("allow-custom-amount") !== "false";
    const theme = String(this.getAttribute("theme") || "gold").trim().toLowerCase();
    const target = this.getAttribute("target") === "_self" ? "_self" : "_blank";
    const hasCardChrome = Boolean(itemName || description || presets.length > 0 || allowCustom);

    const card = document.createElement("div");
    card.className = hasCardChrome ? "pp-card is-boxed" : "pp-card";

    if (itemName || checkout.amount) {
      const header = document.createElement("div");
      header.className = "pp-header";

      if (itemName) {
        const titleEl = document.createElement("span");
        titleEl.className = "pp-title";
        titleEl.textContent = itemName;
        header.appendChild(titleEl);
      }

      const priceEl = document.createElement("span");
      priceEl.className = "pp-price";
      const formattedPrice = checkout.amount ? formatPayPalAmount(checkout.amount, currency) : "";
      priceEl.textContent = formattedPrice;
      priceEl.hidden = !formattedPrice;
      header.appendChild(priceEl);

      card.appendChild(header);
    }

    if (description) {
      const descEl = document.createElement("p");
      descEl.className = "pp-desc";
      descEl.textContent = description;
      card.appendChild(descEl);
    }

    if (presets.length > 0 || allowCustom) {
      const amountRow = document.createElement("div");
      amountRow.className = "pp-amount-row";

      if (presets.length > 0) {
        const group = document.createElement("div");
        group.className = "pp-presets";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Select payment amount");

        for (const preset of presets) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "pp-preset-btn";
          btn.dataset.amount = preset;
          const active = this._selectedAmount === preset;
          if (active) btn.classList.add("is-active");
          btn.setAttribute("aria-pressed", active ? "true" : "false");
          btn.textContent = formatPayPalAmount(preset, currency);
          btn.addEventListener("click", () => this._setActiveAmount(preset));
          group.appendChild(btn);
        }
        amountRow.appendChild(group);
      }

      if (allowCustom) {
        const customWrap = document.createElement("label");
        customWrap.className = "pp-custom-wrap";
        const prefix = document.createElement("span");
        prefix.className = "pp-currency-prefix";
        prefix.textContent = currency;
        const input = document.createElement("input");
        input.type = "number";
        input.min = "1";
        input.step = currency === "JPY" ? "1" : "0.01";
        input.className = "pp-custom-input";
        input.placeholder = "Custom";
        input.setAttribute("aria-label", `Custom amount in ${currency}`);
        if (this._selectedAmount && !presets.includes(this._selectedAmount)) {
          input.value = this._selectedAmount;
        }
        input.addEventListener("input", (e) => {
          this._updateCtaOnly(e.target.value);
        });
        customWrap.append(prefix, input);
        amountRow.appendChild(customWrap);
      }

      card.appendChild(amountRow);
    }

    if (!checkout.valid) {
      const errEl = document.createElement("p");
      errEl.className = "pp-error";
      errEl.setAttribute("role", "alert");
      errEl.textContent = checkout.errors[0] || "PayPal button configuration is incomplete.";
      card.appendChild(errEl);

      this.shadowRoot.replaceChildren(this._renderStyles(), card);
      this.dispatchEvent(
        new CustomEvent("paypal-error", {
          bubbles: true,
          composed: true,
          detail: { errors: checkout.errors },
        })
      );
      return;
    }

    const sdkContainer = document.createElement("div");
    sdkContainer.className = "pp-sdk-mount";

    if (checkout.url) {
      const cta = document.createElement("a");
      cta.className = `pp-cta theme-${["gold", "blue", "dark", "site"].includes(theme) ? theme : "gold"}`;
      cta.href = checkout.url;
      cta.target = target;
      if (target === "_blank") {
        cta.rel = "noopener noreferrer";
      }

      const labelText = (this.getAttribute("label") || "").trim() || this._getDefaultLabel(checkout.mode);
      const accessibleLabel = checkout.amount
        ? `${labelText} (${formatPayPalAmount(checkout.amount, currency)})`
        : labelText;
      cta.setAttribute("aria-label", accessibleLabel);

      const labelSpan = document.createElement("span");
      labelSpan.textContent = labelText;
      cta.append(createPayPalMarkSvg(), labelSpan);

      cta.addEventListener("click", (e) => {
        const liveCheckout = this._resolveCheckout();
        if (!liveCheckout.valid || !liveCheckout.url) {
          e.preventDefault();
          return;
        }
        cta.href = liveCheckout.url;
        const ev = new CustomEvent("paypal-click", {
          bubbles: true,
          composed: true,
          cancelable: true,
          detail: {
            url: liveCheckout.url,
            mode: liveCheckout.mode,
            amount: liveCheckout.amount,
            currency: liveCheckout.currency,
            itemName,
          },
        });
        if (!this.dispatchEvent(ev)) {
          e.preventDefault();
        }
      });

      card.appendChild(cta);
    }

    card.appendChild(sdkContainer);

    const slot = document.createElement("slot");
    card.appendChild(slot);

    this.shadowRoot.replaceChildren(this._renderStyles(), card);

    if (checkout.usesSdk) {
      this._mountPayPalSdk(sdkContainer, checkout, itemName);
    }
  }

  async _mountPayPalSdk(container, checkout, itemName) {
    const token = ++this._sdkRenderToken;
    const clientId = String(this.getAttribute("client-id") || "").trim();
    try {
      const paypal = await loadPayPalSdk(clientId, checkout.currency, checkout.mode);
      if (token !== this._sdkRenderToken || !this.isConnected) return;

      container.replaceChildren();
      const btnConfig =
        checkout.mode === "subscribe"
          ? {
              createSubscription: (_data, actions) =>
                actions.subscription.create({
                  plan_id: this.getAttribute("hosted-button-id") || "",
                }),
            }
          : {
              createOrder: (_data, actions) =>
                actions.order.create({
                  purchase_units: [
                    {
                      description: itemName || undefined,
                      amount: {
                        currency_code: checkout.currency,
                        value: checkout.amount || "1.00",
                      },
                    },
                  ],
                }),
              onApprove: (data, actions) =>
                actions.order.capture().then((details) => {
                  this.dispatchEvent(
                    new CustomEvent("paypal-approve", {
                      bubbles: true,
                      composed: true,
                      detail: { data, details },
                    })
                  );
                }),
            };

      await paypal.Buttons(btnConfig).render(container);
      this.dispatchEvent(
        new CustomEvent("paypal-ready", {
          bubbles: true,
          composed: true,
          detail: { usesSdk: true },
        })
      );
    } catch (err) {
      if (token !== this._sdkRenderToken || !this.isConnected) return;
      this.dispatchEvent(
        new CustomEvent("paypal-error", {
          bubbles: true,
          composed: true,
          detail: { errors: [err.message] },
        })
      );
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("paypal-button")) {
  customElements.define("paypal-button", PayPalButton);
}

registerWooshPlugin({
  id: "site-paypal-button",
  category: "site",
  tagName: "paypal-button",
  description: "Self-contained static-site PayPal payment, donation, and subscription button.",
});
