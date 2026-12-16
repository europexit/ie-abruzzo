/**
 * @file cmsTheme.test.js
 * @description Unit tests for `cmsTheme.js` (host attribute/class detection, background
 * color luminance detection, OS `prefers-color-scheme` fallback, color parsing, and font URL).
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  CMS_THEME_ATTR,
  CMS_FONT_FAMILY,
  CMS_FONT_LINK_ID,
  getCmsFontsCssUrl,
  ensureCmsFontLoaded,
  parseCssColor,
  relativeLuminance,
  detectHostTheme,
  syncCmsThemeNow,
} from "./cmsTheme.js";

function makeEl(attrs = {}, classes = []) {
  const attrMap = new Map(Object.entries(attrs));
  const classList = new Set(classes);
  return {
    classList,
    className: classes.join(" "),
    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null;
    },
    setAttribute(name, value) {
      attrMap.set(name, String(value));
    },
  };
}

test("parseCssColor parses rgb, rgba, CSS Color 4, srgb, hex, and transparent", () => {
  assert.deepEqual(parseCssColor("transparent"), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(parseCssColor("rgb(11, 20, 16)"), { r: 11, g: 20, b: 16, a: 1 });
  assert.deepEqual(parseCssColor("rgba(255, 255, 255, 0.5)"), { r: 255, g: 255, b: 255, a: 0.5 });
  assert.deepEqual(parseCssColor("rgb(10 20 30 / 50%)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseCssColor("#0b1410"), { r: 11, g: 20, b: 16, a: 1 });
  assert.deepEqual(parseCssColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  const srgb = parseCssColor("color(srgb 0 1 0)");
  assert.equal(Math.round(srgb.g), 255);
  assert.equal(srgb.r, 0);
  assert.equal(parseCssColor("invalid"), null);
});

test("relativeLuminance distinguishes dark and light colors", () => {
  assert.ok(relativeLuminance({ r: 11, g: 20, b: 16 }) < 0.05);
  assert.ok(relativeLuminance({ r: 244, g: 248, b: 245 }) > 0.9);
});

test("detectHostTheme respects explicit theme attributes on html and body", () => {
  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl({ "data-theme": "dark" }), body: makeEl() },
      win: null,
      prefersDark: false,
    }),
    "dark"
  );

  assert.equal(
    detectHostTheme({
      doc: {
        documentElement: makeEl({ "data-theme": "dark" }),
        body: makeEl({ "data-bs-theme": "light" }),
      },
      win: null,
      prefersDark: true,
    }),
    "light"
  );

  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl({ "data-color-mode": "auto" }), body: makeEl() },
      win: null,
      prefersDark: true,
    }),
    "dark"
  );
});

test("detectHostTheme respects explicit theme classes on html and body", () => {
  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl({}, ["dark"]), body: makeEl() },
      win: null,
      prefersDark: false,
    }),
    "dark"
  );

  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl({}, ["theme-light"]) },
      win: null,
      prefersDark: true,
    }),
    "light"
  );
});

test("detectHostTheme inspects host computed background luminance before OS preference", () => {
  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl() },
      win: null,
      computedBg: "rgb(18, 22, 20)",
      prefersDark: false,
    }),
    "dark"
  );

  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl() },
      win: null,
      computedBg: "rgb(250, 250, 250)",
      prefersDark: true,
    }),
    "light"
  );
});

test("detectHostTheme falls back to color-scheme then device prefers-color-scheme when background is transparent", () => {
  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl() },
      win: null,
      computedBg: "rgba(0, 0, 0, 0)",
      computedColorScheme: "dark",
      prefersDark: false,
    }),
    "dark"
  );

  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl() },
      win: null,
      computedBg: "rgba(0, 0, 0, 0)",
      computedColorScheme: "light dark",
      prefersDark: true,
    }),
    "dark"
  );

  assert.equal(
    detectHostTheme({
      doc: { documentElement: makeEl(), body: makeEl() },
      win: null,
      computedBg: "rgba(0, 0, 0, 0)",
      prefersDark: false,
    }),
    "light"
  );
});

test("getCmsFontsCssUrl resolves fonts.css and ensureCmsFontLoaded adds artifact link once", () => {
  const url = getCmsFontsCssUrl();
  assert.match(url, /\/fonts\/fonts\.css$/);
  assert.match(CMS_FONT_FAMILY, /Iosevka Custom/);

  const appended = [];
  const fakeHead = {
    appendChild(el) {
      appended.push(el);
    },
  };
  const fakeDoc = {
    head: fakeHead,
    getElementById(id) {
      return appended.find((n) => n.id === id) || null;
    },
    createElement(tag) {
      const attrs = new Map();
      return {
        tagName: tag.toUpperCase(),
        id: "",
        rel: "",
        href: "",
        setAttribute(k, v) {
          attrs.set(k, v);
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
      };
    },
  };

  const first = ensureCmsFontLoaded(fakeDoc);
  const second = ensureCmsFontLoaded(fakeDoc);
  assert.equal(first, second);
  assert.equal(appended.length, 1);
  assert.equal(first.id, CMS_FONT_LINK_ID);
  assert.equal(first.getAttribute("data-woosh-artifact"), "true");
  assert.equal(first.href, url);
});

test("syncCmsThemeNow applies data-woosh-theme to host and non-style shadow children", () => {
  const styleEl = { tagName: "STYLE", ...makeEl() };
  const toolbarEl = { tagName: "DIV", ...makeEl() };
  const slotEl = { tagName: "SLOT", ...makeEl() };
  const hostEl = {
    ...makeEl(),
    shadowRoot: { children: [styleEl, toolbarEl, slotEl] },
  };

  const applied = syncCmsThemeNow(hostEl, "dark");
  assert.equal(applied, "dark");
  assert.equal(hostEl.getAttribute(CMS_THEME_ATTR), "dark");
  assert.equal(toolbarEl.getAttribute(CMS_THEME_ATTR), "dark");
  assert.equal(styleEl.getAttribute(CMS_THEME_ATTR), null);
  assert.equal(slotEl.getAttribute(CMS_THEME_ATTR), null);
});
