/**
 * @file cmsI18n.test.js
 * @description Node unit tests for the standard `I18nEngine` / `intlCache` / `isRtlLocale`
 * (`plugins/vanilla/i18n-provider/I18nProvider.js`) and the isolated CMS UI localization module (`cmsI18n.js`).
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  I18nEngine,
  intlCache,
  isRtlLocale,
} from "../../plugins/vanilla/i18n-provider/I18nProvider.js";
import {
  CMS_LOCALE_STORAGE_KEY,
  CMS_LOCALE_DICTIONARIES,
  normalizeCmsLanguagePref,
  getCmsLanguagePref,
  resolveCmsLocale,
  getEffectiveCmsLocale,
  setCmsLanguagePref,
  syncCmsLocaleFromStorage,
  cmt,
  onCmsLocaleChange,
  applyCmsTranslationsToRoot,
} from "./cmsI18n.js";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

function extractPlaceholders(str) {
  const matches = String(str || "").match(/\{[a-zA-Z0-9_]+(?::[^}]+)?\}/g) || [];
  return [...new Set(matches)].sort();
}

test("I18nEngine resolves base locale fallback, CLDR plurals, and RTL detection", () => {
  const engine = new I18nEngine("it-IT", "en");
  engine.addTranslations("en", {
    greeting: "Hello {name}",
    items_one: "{count} item",
    items_other: "{count} items",
    onlyEnglish: "Fallback EN",
  });
  engine.addTranslations("it", {
    greeting: "Ciao {name}",
    items_one: "{count} elemento",
    items_other: "{count} elementi",
  });

  assert.equal(engine.t("greeting", { name: "Mario" }), "Ciao Mario");
  assert.equal(engine.t("items", { count: 1 }), "1 elemento");
  assert.equal(engine.t("items", { count: 3 }), "3 elementi");
  assert.equal(engine.t("onlyEnglish"), "Fallback EN");

  assert.equal(isRtlLocale("ar-EG"), true);
  assert.equal(isRtlLocale("he"), true);
  assert.equal(isRtlLocale("it-IT"), false);
  assert.equal(isRtlLocale("en-US"), false);

  const nf1 = intlCache.getNumberFormat("it-IT");
  const nf2 = intlCache.getNumberFormat("it-IT");
  assert.equal(nf1, nf2);
});

test("normalizeCmsLanguagePref and resolveCmsLocale handle auto-detect and overrides", () => {
  assert.equal(normalizeCmsLanguagePref("auto"), "auto");
  assert.equal(normalizeCmsLanguagePref("IT-it"), "it");
  assert.equal(normalizeCmsLanguagePref("en-US"), "en");
  assert.equal(normalizeCmsLanguagePref("unknown"), "auto");

  // Auto with Italian browser tags -> it
  assert.equal(
    resolveCmsLocale({ pref: "auto", languages: ["it-IT", "en-US"], language: "it-IT" }),
    "it"
  );
  assert.equal(
    resolveCmsLocale({ pref: "auto", languages: ["fr-FR", "it"], language: "fr-FR" }),
    "it"
  );
  // Auto with non-Italian browser tags -> en
  assert.equal(
    resolveCmsLocale({ pref: "auto", languages: ["en-US", "fr"], language: "en-US" }),
    "en"
  );
  // Explicit overrides win regardless of browser preferences
  assert.equal(
    resolveCmsLocale({ pref: "en", languages: ["it-IT"], language: "it-IT" }),
    "en"
  );
  assert.equal(
    resolveCmsLocale({ pref: "it", languages: ["en-US"], language: "en-US" }),
    "it"
  );
});

test("getCmsLanguagePref, setCmsLanguagePref, and syncCmsLocaleFromStorage persist preference and update cmt", () => {
  // Ensure deterministic starting locale regardless of host navigator.language (e.g. it-IT).
  setCmsLanguagePref("en", { storage: createMemoryStorage() });

  const storage = createMemoryStorage();
  const observed = [];
  const unsub = onCmsLocaleChange((loc) => observed.push(loc));

  try {
    assert.equal(getCmsLanguagePref(storage), "auto");

    const resIt = setCmsLanguagePref("it", { storage });
    assert.deepEqual(resIt, { pref: "it", locale: "it" });
    assert.equal(storage.getItem(CMS_LOCALE_STORAGE_KEY), "it");
    assert.equal(getCmsLanguagePref(storage), "it");
    assert.equal(getEffectiveCmsLocale(), "it");
    assert.equal(cmt("toolbar.save.label"), "Salva");
    assert.equal(cmt("sitemap.pageCount", { count: 1 }), "1 pagina");
    assert.equal(cmt("sitemap.pageCount", { count: 4 }), "4 pagine");

    const resEn = setCmsLanguagePref("en", { storage });
    assert.deepEqual(resEn, { pref: "en", locale: "en" });
    assert.equal(getEffectiveCmsLocale(), "en");
    assert.equal(cmt("toolbar.save.label"), "Persist");

    // Simulate external storage update (e.g. another tab changing preference)
    storage.setItem(CMS_LOCALE_STORAGE_KEY, "it");
    assert.equal(syncCmsLocaleFromStorage(storage), "it");
    assert.equal(getEffectiveCmsLocale(), "it");

    assert.deepEqual(observed, ["it", "en", "it"]);
  } finally {
    unsub();
    setCmsLanguagePref("en");
  }
});

test("CMS EN and IT dictionaries have exact key and placeholder parity", () => {
  const enDict = CMS_LOCALE_DICTIONARIES.en;
  const itDict = CMS_LOCALE_DICTIONARIES.it;

  const enKeys = Object.keys(enDict).sort();
  const itKeys = Object.keys(itDict).sort();

  assert.deepEqual(
    itKeys,
    enKeys,
    "IT_MESSAGES and EN_MESSAGES must contain the exact same translation keys"
  );

  for (const key of enKeys) {
    const enPlaceholders = extractPlaceholders(enDict[key]);
    const itPlaceholders = extractPlaceholders(itDict[key]);
    assert.deepEqual(
      itPlaceholders,
      enPlaceholders,
      `Placeholder mismatch for key "${key}": EN=${JSON.stringify(enPlaceholders)} IT=${JSON.stringify(itPlaceholders)}`
    );
  }
});

test("applyCmsTranslationsToRoot updates text, html, placeholder, title, and aria-label without touching document", () => {
  const makeEl = (attrs) => {
    const map = new Map(Object.entries(attrs));
    return {
      textContent: "",
      innerHTML: "",
      getAttribute(k) {
        return map.has(k) ? map.get(k) : null;
      },
      setAttribute(k, v) {
        map.set(k, String(v));
      },
    };
  };

  const textEl = makeEl({ "data-cms-i18n": "toolbar.save.label" });
  const htmlEl = makeEl({ "data-cms-i18n-html": "sitemap.infoBannerHtml" });
  const phEl = makeEl({ "data-cms-i18n-placeholder": "social.body.placeholder" });
  const titleEl = makeEl({ "data-cms-i18n-title": "toolbar.save.title" });
  const ariaEl = makeEl({ "data-cms-i18n-aria-label": "common.close" });
  const paramEl = makeEl({
    "data-cms-i18n": "sitemap.pageCount",
    "data-cms-i18n-params": '{"count":2}',
  });

  const mockRoot = {
    querySelectorAll(selector) {
      if (selector === "[data-cms-i18n]") return [textEl, paramEl];
      if (selector === "[data-cms-i18n-html]") return [htmlEl];
      if (selector === "[data-cms-i18n-placeholder]") return [phEl];
      if (selector === "[data-cms-i18n-title]") return [titleEl];
      if (selector === "[data-cms-i18n-aria-label]") return [ariaEl];
      return [];
    },
  };

  const storage = createMemoryStorage();
  try {
    assert.equal(globalThis.document, undefined);
    setCmsLanguagePref("it", { storage });
    applyCmsTranslationsToRoot(mockRoot);

    assert.equal(textEl.textContent, "Salva");
    assert.equal(paramEl.textContent, "2 pagine");
    assert.match(htmlEl.innerHTML, /<strong>Ordine delle pagine:<\/strong>/);
    assert.match(phEl.getAttribute("placeholder"), /Scrivi il tuo post/);
    assert.match(titleEl.getAttribute("title"), /Salva pagina/);
    assert.equal(ariaEl.getAttribute("aria-label"), "Chiudi");
    assert.equal(globalThis.document, undefined);
  } finally {
    setCmsLanguagePref("en");
  }
});
