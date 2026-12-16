/**
 * @file I18nProvider.js
 * @module woosh/plugins/vanilla/i18n-provider/I18nProvider
 * @description Standard, zero-dependency HTML5 & JavaScript Web Component (`<i18n-provider>`)
 * integrated from `eborgdev/IntlWebComponent`. Compliant with W3C Custom Elements and `Intl` API
 * standards for translating webpage DOM elements, attributes, plurals, dates, numbers, and lists.
 *
 * Designed as a pure vanilla site component with zero coupling to WOOSH CMS internals.
 *
 * @customElement i18n-provider
 * @fires CustomEvent#i18n:localechange - Dispatched on the element and `window` when locale changes (`detail: { locale, dir, isRtl }`).
 *
 * @example
 * <i18n-provider auto-detect controls>
 *   <script type="application/json" data-locale="en">{ "greeting": "Hello!" }</script>
 *   <script type="application/json" data-locale="it">{ "greeting": "Ciao!" }</script>
 * </i18n-provider>
 * <h1 data-i18n="greeting">Hello!</h1>
 *
 * @license AGPL-3.0-only
 */

const RTL_LANGUAGES = new Set([
  "ar", "arc", "bcc", "bqi", "ckb", "dv", "fa", "glk", "he", "ku",
  "mzn", "pnb", "ps", "sd", "ug", "ur", "yi",
]);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Checks whether a BCP-47 locale uses right-to-left script direction.
 *
 * @param {string} locale
 * @returns {boolean}
 */
export function isRtlLocale(locale) {
  if (!locale) return false;
  try {
    const intlLocale = new Intl.Locale(locale);
    if (intlLocale.textInfo && intlLocale.textInfo.direction) {
      return intlLocale.textInfo.direction === "rtl";
    }
    if (typeof intlLocale.getTextInfo === "function") {
      return intlLocale.getTextInfo().direction === "rtl";
    }
  } catch {
    // Fallback to base language code check
  }
  const langCode = String(locale).split("-")[0].toLowerCase();
  return RTL_LANGUAGES.has(langCode);
}

/**
 * Memoized Intl formatter cache for fast translation and formatting lookups.
 */
class IntlCache {
  constructor() {
    this.numberFormatters = new Map();
    this.dateTimeFormatters = new Map();
    this.relativeTimeFormatters = new Map();
    this.pluralRules = new Map();
    this.listFormatters = new Map();
    this.displayNames = new Map();
  }

  getNumberFormat(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.numberFormatters.has(key)) {
      this.numberFormatters.set(key, new Intl.NumberFormat(locale, options));
    }
    return this.numberFormatters.get(key);
  }

  getDateTimeFormat(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.dateTimeFormatters.has(key)) {
      this.dateTimeFormatters.set(key, new Intl.DateTimeFormat(locale, options));
    }
    return this.dateTimeFormatters.get(key);
  }

  getRelativeTimeFormat(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.relativeTimeFormatters.has(key)) {
      this.relativeTimeFormatters.set(key, new Intl.RelativeTimeFormat(locale, options));
    }
    return this.relativeTimeFormatters.get(key);
  }

  getPluralRules(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.pluralRules.has(key)) {
      this.pluralRules.set(key, new Intl.PluralRules(locale, options));
    }
    return this.pluralRules.get(key);
  }

  getListFormat(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.listFormatters.has(key)) {
      this.listFormatters.set(key, new Intl.ListFormat(locale, options));
    }
    return this.listFormatters.get(key);
  }

  getDisplayNames(locale, options) {
    const key = `${locale}:${JSON.stringify(options || {})}`;
    if (!this.displayNames.has(key)) {
      this.displayNames.set(key, new Intl.DisplayNames(locale, options));
    }
    return this.displayNames.get(key);
  }
}

export const intlCache = new IntlCache();

/**
 * Standard I18n Engine adhering to modern Intl APIs.
 */
export class I18nEngine {
  constructor(initialLocale = "en", fallback = "en") {
    this.translations = {};
    this.currentLocale = initialLocale;
    this.fallbackLocale = fallback;
    this.subscribers = new Set();
  }

  addTranslations(locale, dict) {
    if (!locale || !dict || typeof dict !== "object") return;
    const normalized = String(locale).toLowerCase();
    this.translations[normalized] = {
      ...(this.translations[normalized] || {}),
      ...dict,
    };
  }

  setTranslations(map) {
    this.translations = {};
    if (!map || typeof map !== "object") return;
    for (const [loc, dict] of Object.entries(map)) {
      this.addTranslations(loc, dict);
    }
  }

  getTranslations(locale) {
    return this.translations[String(locale || "").toLowerCase()] || {};
  }

  getAvailableLocales() {
    return Object.keys(this.translations);
  }

  get locale() {
    return this.currentLocale;
  }

  set locale(newLocale) {
    this.setLocale(newLocale);
  }

  get fallback() {
    return this.fallbackLocale;
  }

  set fallback(newFallback) {
    this.fallbackLocale = newFallback;
  }

  setLocale(newLocale) {
    if (!newLocale || newLocale === this.currentLocale) return;
    this.currentLocale = newLocale;
    this.subscribers.forEach((cb) => cb(newLocale));
  }

  subscribe(callback) {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  resolveKey(obj, path) {
    if (!obj || typeof obj !== "object") return undefined;
    if (path in obj) return obj[path];
    const parts = String(path).split(".");
    let current = obj;
    for (const part of parts) {
      if (current && typeof current === "object" && part in current) {
        current = current[part];
      } else {
        return undefined;
      }
    }
    return current;
  }

  findPluralKey(dict, key, count, locale) {
    let category = "other";
    try {
      category = intlCache.getPluralRules(locale).select(count);
    } catch {}

    const exactKey = `${key}_${count}`;
    const exactMatch = this.resolveKey(dict, exactKey);
    if (typeof exactMatch === "string") return exactMatch;

    const catKey = `${key}_${category}`;
    const catMatch = this.resolveKey(dict, catKey);
    if (typeof catMatch === "string") return catMatch;

    const nestedObj = this.resolveKey(dict, key);
    if (nestedObj && typeof nestedObj === "object") {
      if (typeof nestedObj[count] === "string") return nestedObj[count];
      if (typeof nestedObj[category] === "string") return nestedObj[category];
      if (typeof nestedObj.other === "string") return nestedObj.other;
    }

    const otherKey = `${key}_other`;
    const otherMatch = this.resolveKey(dict, otherKey);
    if (typeof otherMatch === "string") return otherMatch;

    return undefined;
  }

  t(key, params, options) {
    if (!key) return "";
    const activeLocale = (options && options.locale) || this.currentLocale || "en";
    const fallback = (options && options.fallbackLocale) || this.fallbackLocale || "en";

    const lowerActive = String(activeLocale).toLowerCase();
    const baseActive = lowerActive.split("-")[0];
    const currentDict = this.translations[lowerActive] || {};
    const baseDict = baseActive && baseActive !== lowerActive ? (this.translations[baseActive] || {}) : null;
    const fallbackDict = this.translations[String(fallback).toLowerCase()] || {};

    let template;
    const count = options?.count ?? params?.count;
    if (typeof count === "number") {
      template = this.findPluralKey(currentDict, key, count, activeLocale);
      if (template === undefined && baseDict) {
        template = this.findPluralKey(baseDict, key, count, baseActive);
      }
      if (template === undefined) {
        template = this.findPluralKey(fallbackDict, key, count, fallback);
      }
    }

    if (template === undefined) {
      template = this.resolveKey(currentDict, key);
    }
    if (template === undefined && baseDict) {
      template = this.resolveKey(baseDict, key);
    }
    if (template === undefined) {
      template = this.resolveKey(fallbackDict, key);
    }
    if (template === undefined || template === null) {
      template = options?.defaultValue !== undefined ? options.defaultValue : key;
    }

    if (typeof template !== "string") {
      if (template && typeof template === "object" && typeof template.other === "string") {
        template = template.other;
      } else {
        return String(template);
      }
    }

    return this.interpolate(template, params, activeLocale, options);
  }

  interpolate(template, params, locale = this.currentLocale, options) {
    if (!params && !template.includes("{")) return template;
    const mergedParams = { ...(params || {}) };
    if (options?.count !== undefined && mergedParams.count === undefined) {
      mergedParams.count = options.count;
    }

    return template.replace(
      /\{([a-zA-Z0-9_]+)(?::([a-zA-Z0-9_]+))?(?::([^}]+))?\}/g,
      (match, paramName, formatType, formatArg) => {
        if (!(paramName in mergedParams)) {
          return match;
        }
        const val = mergedParams[paramName];
        if (val === null || val === undefined) return "";

        if (formatType) {
          switch (formatType.toLowerCase()) {
            case "number":
              return intlCache.getNumberFormat(locale).format(Number(val));
            case "currency": {
              const currencyCode = formatArg || options?.currency || "USD";
              return intlCache
                .getNumberFormat(locale, { style: "currency", currency: currencyCode })
                .format(Number(val));
            }
            case "percent":
              return intlCache
                .getNumberFormat(locale, {
                  style: "percent",
                  maximumFractionDigits: formatArg ? parseInt(formatArg, 10) : 1,
                })
                .format(Number(val));
            case "date": {
              const dateVal = val instanceof Date ? val : new Date(val);
              const style = formatArg || options?.dateStyle || "medium";
              return intlCache.getDateTimeFormat(locale, { dateStyle: style }).format(dateVal);
            }
            case "time": {
              const timeVal = val instanceof Date ? val : new Date(val);
              const style = formatArg || options?.timeStyle || "short";
              return intlCache.getDateTimeFormat(locale, { timeStyle: style }).format(timeVal);
            }
            case "datetime": {
              const dtVal = val instanceof Date ? val : new Date(val);
              return intlCache
                .getDateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
                .format(dtVal);
            }
            case "relative": {
              const numericVal = Number(val);
              const unit = formatArg || "day";
              return intlCache
                .getRelativeTimeFormat(locale, { numeric: "auto" })
                .format(numericVal, unit);
            }
            case "list": {
              if (Array.isArray(val)) {
                const listType = formatArg || "conjunction";
                return intlCache
                  .getListFormat(locale, { style: "long", type: listType })
                  .format(val);
              }
              return String(val);
            }
            default:
              return String(val);
          }
        }

        if (val instanceof Date) {
          return intlCache.getDateTimeFormat(locale, { dateStyle: "medium" }).format(val);
        }
        if (
          typeof val === "number" &&
          (paramName === "count" || paramName === "total" || paramName === "amount")
        ) {
          return intlCache.getNumberFormat(locale).format(val);
        }
        return String(val);
      }
    );
  }

  formatNumber(value, options, locale) {
    return intlCache.getNumberFormat(locale || this.currentLocale, options).format(value);
  }

  formatCurrency(value, currency = "USD", locale) {
    return intlCache
      .getNumberFormat(locale || this.currentLocale, { style: "currency", currency })
      .format(value);
  }

  formatDate(date, options, locale) {
    const d = date instanceof Date ? date : new Date(date);
    return intlCache.getDateTimeFormat(locale || this.currentLocale, options).format(d);
  }

  formatRelativeTime(value, unit, locale) {
    return intlCache
      .getRelativeTimeFormat(locale || this.currentLocale, { numeric: "auto" })
      .format(value, unit);
  }

  formatList(list, options, locale) {
    return intlCache.getListFormat(locale || this.currentLocale, options).format(list);
  }

  getLanguageName(targetLocale, displayLocale) {
    try {
      const dn = intlCache.getDisplayNames(displayLocale || this.currentLocale, { type: "language" });
      return dn.of(targetLocale) || targetLocale;
    } catch {
      return targetLocale;
    }
  }
}

export const i18n = new I18nEngine("en", "en");

export const t = (key, params, options) => i18n.t(key, params, options);

if (typeof window !== "undefined") {
  window.t = t;
  window.i18n = i18n;
}

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Standard `<i18n-provider>` Custom Element for declarative webpage translation.
 * @extends HTMLElement
 */
export class I18nProvider extends BaseHTMLElement {
  static get observedAttributes() {
    return ["locale", "fallback-locale", "target", "controls", "storage-key"];
  }

  constructor() {
    super();
    this.shadow = this.attachShadow ? this.attachShadow({ mode: "open" }) : null;
    this.observer = null;
    this.isApplyingTranslations = false;
    this.unsubscribeEngine = null;
    this.targetEl = null;
  }

  connectedCallback() {
    this.readEmbeddedDictionaries();

    const storageKey = this.getAttribute("storage-key") || "i18n_active_locale";
    let storedLocale = null;
    if (storageKey && typeof localStorage !== "undefined") {
      try {
        storedLocale = localStorage.getItem(storageKey);
      } catch {}
    }

    const autoDetect = this.hasAttribute("auto-detect");
    const browserLang = autoDetect && typeof navigator !== "undefined" ? navigator.language : null;
    const initialLocale = this.getAttribute("locale") || storedLocale || browserLang || "en";
    const fallback = this.getAttribute("fallback-locale") || "en";

    i18n.fallback = fallback;
    i18n.locale = initialLocale;

    this.unsubscribeEngine = i18n.subscribe((newLocale) => {
      if (this.getAttribute("locale") !== newLocale) {
        this.setAttribute("locale", newLocale);
      }
      this.syncDocumentAndTarget();
      this.renderUI();
      this.translateTarget();
      this.dispatchChangeEvent(newLocale);
    });

    this.renderUI();
    this.attachDomObserver();
    this.syncDocumentAndTarget();
    this.translateTarget();
  }

  disconnectedCallback() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.unsubscribeEngine) {
      this.unsubscribeEngine();
      this.unsubscribeEngine = null;
    }
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    if (name === "locale" && newValue) {
      if (i18n.locale !== newValue) {
        i18n.locale = newValue;
      }
      const storageKey = this.getAttribute("storage-key") || "i18n_active_locale";
      if (storageKey && typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(storageKey, newValue);
        } catch {}
      }
    } else if (name === "fallback-locale" && newValue) {
      i18n.fallback = newValue;
    } else if (name === "target") {
      this.attachDomObserver();
      this.translateTarget();
    } else if (name === "controls") {
      this.renderUI();
    }
  }

  readEmbeddedDictionaries() {
    this.querySelectorAll('script[type="application/json"]').forEach((script) => {
      try {
        const json = JSON.parse(script.textContent || "{}");
        const lang = script.getAttribute("data-locale") || script.getAttribute("lang");
        if (lang) {
          this.addTranslations(lang, json);
        } else if (json && typeof json === "object") {
          for (const [k, v] of Object.entries(json)) {
            if (v && typeof v === "object") {
              this.addTranslations(k, v);
            }
          }
        }
      } catch (err) {
        console.warn("[i18n-provider] Failed to parse embedded JSON script:", err);
      }
    });
  }

  getTargetElement() {
    const selector = this.getAttribute("target");
    if (selector && typeof document !== "undefined") {
      const found = document.querySelector(selector);
      if (found) return found;
    }
    return typeof document !== "undefined" ? (document.body || document.documentElement) : null;
  }

  syncDocumentAndTarget() {
    if (typeof document === "undefined") return;
    const current = i18n.locale;
    const isRtl = isRtlLocale(current);
    const dir = isRtl ? "rtl" : "ltr";

    if (document.documentElement) {
      document.documentElement.lang = current;
      document.documentElement.setAttribute("dir", dir);
      document.documentElement.classList.toggle("rtl", isRtl);
      document.documentElement.classList.toggle("ltr", !isRtl);
    }

    const target = this.getTargetElement();
    if (target && target !== document.body && target !== document.documentElement) {
      target.setAttribute("dir", dir);
      target.setAttribute("lang", current);
    }
  }

  attachDomObserver() {
    if (typeof MutationObserver === "undefined") return;
    if (this.observer) {
      this.observer.disconnect();
    }
    this.targetEl = this.getTargetElement();
    if (!this.targetEl) return;

    this.observer = new MutationObserver((mutations) => {
      if (this.isApplyingTranslations) return;
      const elementsToTranslate = [];
      for (const mutation of mutations) {
        if (mutation.type === "childList") {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === 1) {
              if (this.contains(node)) return;
              if (this.isTranslatable(node)) {
                elementsToTranslate.push(node);
              }
              node
                .querySelectorAll(
                  "[data-i18n], [data-i18n-attr], [data-i18n-placeholder], [data-i18n-title], [data-i18n-aria-label], [data-i18n-alt], [data-i18n-value]"
                )
                .forEach((child) => elementsToTranslate.push(child));
            }
          });
        } else if (mutation.type === "attributes") {
          const target = mutation.target;
          if (this.contains(target)) continue;
          if (mutation.attributeName && mutation.attributeName.startsWith("data-i18n")) {
            elementsToTranslate.push(target);
          }
        }
      }

      if (elementsToTranslate.length > 0) {
        this.applyTranslationsBatch(elementsToTranslate);
      }
    });

    this.observer.observe(this.targetEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-i18n",
        "data-i18n-params",
        "data-i18n-attr",
        "data-i18n-placeholder",
        "data-i18n-title",
        "data-i18n-aria-label",
        "data-i18n-alt",
        "data-i18n-value",
      ],
    });
  }

  isTranslatable(el) {
    return (
      el.hasAttribute("data-i18n") ||
      el.hasAttribute("data-i18n-attr") ||
      el.hasAttribute("data-i18n-placeholder") ||
      el.hasAttribute("data-i18n-title") ||
      el.hasAttribute("data-i18n-aria-label") ||
      el.hasAttribute("data-i18n-alt") ||
      el.hasAttribute("data-i18n-value")
    );
  }

  translateTarget() {
    const target = this.getTargetElement();
    if (!target) return;
    const elements = Array.from(
      target.querySelectorAll(
        "[data-i18n], [data-i18n-attr], [data-i18n-placeholder], [data-i18n-title], [data-i18n-aria-label], [data-i18n-alt], [data-i18n-value]"
      )
    );
    const filtered = elements.filter((el) => !this.contains(el));
    if (this.isTranslatable(target) && !this.contains(target)) {
      filtered.unshift(target);
    }
    this.applyTranslationsBatch(filtered);
  }

  applyTranslationsBatch(elements) {
    this.isApplyingTranslations = true;
    try {
      for (const el of elements) {
        this.translateElement(el);
      }
    } finally {
      this.isApplyingTranslations = false;
    }
  }

  translateElement(el) {
    let params = {};
    const rawParams = el.getAttribute("data-i18n-params");
    if (rawParams) {
      try {
        params = JSON.parse(rawParams);
      } catch {
        console.warn("[i18n-provider] Invalid JSON in data-i18n-params:", rawParams, el);
      }
    }

    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith("data-i18n-param-")) {
        const paramKey = attr.name.slice("data-i18n-param-".length);
        const val = attr.value;
        params[paramKey] = isNaN(Number(val)) || val.trim() === "" ? val : Number(val);
      }
    }

    if (el.hasAttribute("data-i18n")) {
      const key = el.getAttribute("data-i18n") || "";
      if (key) {
        const translated = i18n.t(key, params);
        if (el.hasAttribute("data-i18n-html")) {
          el.innerHTML = translated;
        } else {
          el.textContent = translated;
        }
      }
    }

    if (el.hasAttribute("data-i18n-attr")) {
      const attrDefs = el.getAttribute("data-i18n-attr") || "";
      const pairs = attrDefs.split(",").map((p) => p.trim());
      for (const pair of pairs) {
        const [attrName, attrKey] = pair.split(":").map((s) => s.trim());
        if (attrName && attrKey) {
          el.setAttribute(attrName, i18n.t(attrKey, params));
        }
      }
    }

    const shorthands = [
      { attr: "placeholder", keyAttr: "data-i18n-placeholder" },
      { attr: "title", keyAttr: "data-i18n-title" },
      { attr: "aria-label", keyAttr: "data-i18n-aria-label" },
      { attr: "alt", keyAttr: "data-i18n-alt" },
      { attr: "value", keyAttr: "data-i18n-value" },
    ];
    for (const { attr, keyAttr } of shorthands) {
      if (el.hasAttribute(keyAttr)) {
        const key = el.getAttribute(keyAttr);
        if (key) {
          el.setAttribute(attr, i18n.t(key, params));
        }
      }
    }
  }

  dispatchChangeEvent(newLocale) {
    const isRtl = isRtlLocale(newLocale);
    const detail = {
      locale: newLocale,
      dir: isRtl ? "rtl" : "ltr",
      isRtl,
    };
    this.dispatchEvent(new CustomEvent("i18n:localechange", { bubbles: true, composed: true, detail }));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("i18n:localechange", { detail }));
    }
  }

  t(key, params, options) {
    return i18n.t(key, params, options);
  }

  setLocale(locale) {
    i18n.setLocale(locale);
  }

  getLocale() {
    return i18n.locale;
  }

  addTranslations(locale, dict) {
    i18n.addTranslations(locale, dict);
    this.renderUI();
    this.translateTarget();
  }

  getTranslations(locale) {
    return i18n.getTranslations(locale);
  }

  getAvailableLocales() {
    return i18n.getAvailableLocales();
  }

  formatNumber(val, options) {
    return i18n.formatNumber(val, options);
  }

  formatDate(d, options) {
    return i18n.formatDate(d, options);
  }

  formatRelativeTime(val, unit) {
    return i18n.formatRelativeTime(val, unit);
  }

  formatList(list, options) {
    return i18n.formatList(list, options);
  }

  renderUI() {
    if (!this.shadow) return;
    const hasControls = this.hasAttribute("controls");
    const activeLocale = i18n.locale;
    const availableLocales = i18n.getAvailableLocales();
    const localesList = availableLocales.includes(activeLocale)
      ? availableLocales
      : [activeLocale, ...availableLocales];
    const isRtl = isRtlLocale(activeLocale);

    if (!hasControls) {
      this.shadow.innerHTML = `
        <style>
          :host { display: contents; }
        </style>
        <slot></slot>
      `;
      return;
    }

    const localeOptions = localesList.map((loc) => {
      let nativeName = loc;
      try {
        const dn = intlCache.getDisplayNames(loc, { type: "language" });
        nativeName = dn.of(loc) || loc;
        nativeName = nativeName.charAt(0).toUpperCase() + nativeName.slice(1);
      } catch {
        nativeName = String(loc).toUpperCase();
      }
      return { code: loc, name: nativeName };
    });

    this.shadow.innerHTML = `
      <style>
        :host {
          display: inline-block;
          font-family: var(--i18n-font-family, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          font-size: 14px;
          color: var(--i18n-text-color, #1e293b);
          box-sizing: border-box;
        }
        *, *::before, *::after {
          box-sizing: inherit;
        }
        .i18n-bar {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 6px 12px;
          background: var(--i18n-bg, #ffffff);
          border: 1px solid var(--i18n-border, #e2e8f0);
          border-radius: 8px;
          box-shadow: var(--i18n-shadow, 0 1px 2px 0 rgba(0, 0, 0, 0.05));
          direction: ${isRtl ? "rtl" : "ltr"};
        }
        .i18n-globe {
          width: 16px;
          height: 16px;
          color: var(--i18n-icon-color, #64748b);
          flex-shrink: 0;
        }
        .i18n-select {
          background: transparent;
          border: none;
          color: inherit;
          font-family: inherit;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          outline: none;
          padding: 2px 4px;
          border-radius: 4px;
        }
        .i18n-select:focus-visible {
          box-shadow: 0 0 0 2px #3b82f6;
        }
        .i18n-badge {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          padding: 2px 6px;
          border-radius: 4px;
          background: var(--i18n-badge-bg, #f1f5f9);
          color: var(--i18n-badge-text, #475569);
          letter-spacing: 0.05em;
        }
        .i18n-direction {
          font-size: 10px;
          font-family: ui-monospace, monospace;
          color: #94a3b8;
          padding: 1px 4px;
          background: #f8fafc;
          border-radius: 3px;
          border: 1px solid #e2e8f0;
        }
      </style>
      <div class="i18n-bar" role="region" aria-label="Language Switcher">
        <svg class="i18n-globe" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
          <path d="M2 12h20"></path>
        </svg>
        <select class="i18n-select" id="locale-select" aria-label="Select Webpage Language">
          ${localeOptions
            .map(
              (opt) => `
            <option value="${escapeHtml(opt.code)}" ${opt.code === activeLocale ? "selected" : ""}>
              ${escapeHtml(opt.name)} (${escapeHtml(String(opt.code).toUpperCase())})
            </option>
          `
            )
            .join("")}
        </select>
        <span class="i18n-badge">${escapeHtml(activeLocale)}</span>
        <span class="i18n-direction" title="Text Direction">${isRtl ? "RTL" : "LTR"}</span>
      </div>
      <slot></slot>
    `;

    const selectEl = this.shadow.getElementById("locale-select");
    if (selectEl) {
      selectEl.addEventListener("change", (e) => {
        this.setLocale(e.target.value);
      });
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("i18n-provider")) {
  customElements.define("i18n-provider", I18nProvider);
}
