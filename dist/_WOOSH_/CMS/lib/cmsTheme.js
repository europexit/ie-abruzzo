/**
 * @file cmsTheme.js
 * @module woosh/cms/lib/cmsTheme
 * @description Host-independent theme detection, dynamic dark/light synchronization,
 * and isolated CMS font loading (`'Iosevka Custom'`) for WOOSH CMS Web Components.
 *
 * Ensures CMS toolbars and editors look consistent regardless of the host page's
 * CSS, while automatically tracking the host site theme or OS `prefers-color-scheme`.
 * @license AGPL-3.0-only
 */

export const CMS_THEME_ATTR = "data-woosh-theme";
export const CMS_FONT_LINK_ID = "woosh-cms-fonts-link";
export const CMS_FONT_FAMILY =
  "'Iosevka Custom', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

const THEME_ATTR_NAMES = [
  "data-theme",
  "data-bs-theme",
  "data-color-mode",
  "data-color-scheme",
  "data-theme-mode",
  "data-mode",
];

const DARK_CLASSES = new Set([
  "dark",
  "dark-mode",
  "dark-theme",
  "theme-dark",
  "is-dark",
  "sl-theme-dark",
  "night-mode",
]);

const LIGHT_CLASSES = new Set([
  "light",
  "light-mode",
  "light-theme",
  "theme-light",
  "is-light",
  "sl-theme-light",
  "day-mode",
]);

/**
 * Returns the resolved URL to `/_WOOSH_/fonts/fonts.css` relative to this module
 * so custom `_WOOSH_` folder renames continue loading `'Iosevka Custom'`.
 * @returns {string}
 */
export function getCmsFontsCssUrl() {
  return new URL("../../fonts/fonts.css", import.meta.url).href;
}

/**
 * Idempotently injects the `@font-face` stylesheet (`/_WOOSH_/fonts/fonts.css`) into
 * `document.head` marked with `data-woosh-artifact="true"` so `'Iosevka Custom'` is
 * available inside every CMS Shadow DOM even on pages without host CSS, and cleanly
 * stripped on serialization.
 *
 * @param {Document} [doc]
 * @returns {HTMLLinkElement|null}
 */
export function ensureCmsFontLoaded(doc = typeof document !== "undefined" ? document : null) {
  if (!doc || !doc.head) return null;
  const existing = doc.getElementById(CMS_FONT_LINK_ID);
  if (existing) {
    if (!existing.hasAttribute("data-woosh-artifact")) {
      existing.setAttribute("data-woosh-artifact", "true");
    }
    return existing;
  }

  const link = doc.createElement("link");
  link.id = CMS_FONT_LINK_ID;
  link.rel = "stylesheet";
  link.href = getCmsFontsCssUrl();
  link.setAttribute("data-woosh-artifact", "true");
  doc.head.appendChild(link);
  return link;
}

/**
 * Parses common CSS color strings (`rgb()`, `rgba()`, CSS Color 4 space syntax,
 * `color(srgb ...)`, `#rgb`, `#rrggbb`, `#rgba`, `#rrggbbaa`, `transparent`)
 * into `{ r, g, b, a }` where `r,g,b` are `0..255` and `a` is `0..1`.
 *
 * @param {string} colorStr
 * @returns {{ r: number, g: number, b: number, a: number } | null}
 */
export function parseCssColor(colorStr) {
  if (typeof colorStr !== "string") return null;
  const raw = colorStr.trim().toLowerCase();
  if (!raw || raw === "transparent" || raw === "none" || raw === "initial" || raw === "inherit") {
    return raw === "transparent" ? { r: 0, g: 0, b: 0, a: 0 } : null;
  }

  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }

  // color(srgb r g b [/ a])
  const srgbMatch = raw.match(/^color\(\s*srgb\s+([^)]+)\)$/);
  if (srgbMatch) {
    const [channelsPart, alphaPart] = srgbMatch[1].split("/");
    const channels = channelsPart.trim().split(/\s+/).map((tok) => {
      if (tok.endsWith("%")) return (parseFloat(tok) / 100) * 255;
      return parseFloat(tok) * 255;
    });
    if (channels.length < 3 || channels.slice(0, 3).some(Number.isNaN)) return null;
    let a = 1;
    if (alphaPart !== undefined) {
      const t = alphaPart.trim();
      a = t.endsWith("%") ? parseFloat(t) / 100 : parseFloat(t);
      if (Number.isNaN(a)) return null;
    }
    return {
      r: Math.max(0, Math.min(255, channels[0])),
      g: Math.max(0, Math.min(255, channels[1])),
      b: Math.max(0, Math.min(255, channels[2])),
      a: Math.max(0, Math.min(1, a)),
    };
  }

  // rgb(...) / rgba(...) both comma and CSS Color 4 space/slash syntax
  const rgbMatch = raw.match(/^rgba?\(\s*([^)]+)\)$/);
  if (rgbMatch) {
    const inner = rgbMatch[1].trim();
    let channels;
    let alphaPart;
    if (inner.includes(",")) {
      const parts = inner.split(",").map((s) => s.trim());
      channels = parts.slice(0, 3);
      alphaPart = parts[3];
    } else {
      const [left, right] = inner.split("/");
      channels = left.trim().split(/\s+/);
      alphaPart = right?.trim();
    }
    if (!channels || channels.length < 3) return null;
    const nums = channels.map((tok) =>
      tok.endsWith("%") ? (parseFloat(tok) / 100) * 255 : parseFloat(tok)
    );
    if (nums.some(Number.isNaN)) return null;
    let a = 1;
    if (alphaPart !== undefined) {
      a = alphaPart.endsWith("%") ? parseFloat(alphaPart) / 100 : parseFloat(alphaPart);
      if (Number.isNaN(a)) return null;
    }
    return {
      r: Math.max(0, Math.min(255, nums[0])),
      g: Math.max(0, Math.min(255, nums[1])),
      b: Math.max(0, Math.min(255, nums[2])),
      a: Math.max(0, Math.min(1, a)),
    };
  }

  return null;
}

/**
 * Computes WCAG 2.x relative luminance (`0` = black, `1` = white) for an sRGB `{r,g,b}` color.
 * @param {{ r: number, g: number, b: number }} rgb
 * @returns {number}
 */
export function relativeLuminance({ r, g, b }) {
  const linearize = (channel) => {
    const s = Math.max(0, Math.min(1, channel / 255));
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function normalizeThemeToken(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (!v || v === "auto" || v === "system" || v === "default") return null;
  if (v === "dark" || /(?:^|[-_])dark(?:$|[-_])/.test(v)) return "dark";
  if (v === "light" || /(?:^|[-_])light(?:$|[-_])/.test(v)) return "light";
  return null;
}

function detectExplicitAttributeTheme(el) {
  if (!el || typeof el.getAttribute !== "function") return null;
  for (const attr of THEME_ATTR_NAMES) {
    const theme = normalizeThemeToken(el.getAttribute(attr));
    if (theme) return theme;
  }
  return null;
}

function detectExplicitClassTheme(el) {
  if (!el) return null;
  const list = el.classList
    ? Array.from(el.classList)
    : typeof el.className === "string"
      ? el.className.split(/\s+/).filter(Boolean)
      : [];
  for (const cls of list) {
    const lower = cls.toLowerCase();
    if (DARK_CLASSES.has(lower)) return "dark";
    if (LIGHT_CLASSES.has(lower)) return "light";
  }
  return null;
}

function compositeOver(fg, bg) {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function safeGetComputedStyle(win, el) {
  if (!win || !el || typeof win.getComputedStyle !== "function") return null;
  try {
    return win.getComputedStyle(el);
  } catch {
    return null;
  }
}

/**
 * Detects whether the CMS UI should render in `'dark'` or `'light'` mode by inspecting:
 * 1. Explicit theme attributes (`data-theme`, `data-bs-theme`, `data-color-mode`, etc.) on `body` / `html`
 * 2. Explicit theme classes (`dark`, `light`, `dark-mode`, `theme-dark`, etc.) on `body` / `html`
 * 3. Computed host background color luminance (`body` then `html`)
 * 4. Strict `color-scheme` computed CSS property (`dark` vs `light`)
 * 5. Device OS preference (`prefers-color-scheme: dark`)
 *
 * @param {Object} [opts]
 * @param {Document} [opts.doc]
 * @param {Window} [opts.win]
 * @param {string} [opts.computedBg] - Optional override for testing
 * @param {string} [opts.computedColorScheme] - Optional override for testing
 * @param {boolean} [opts.prefersDark] - Optional override for testing
 * @returns {"dark" | "light"}
 */
export function detectHostTheme(opts = {}) {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== "undefined" ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== "undefined" ? window : null;

  const body = doc?.body || null;
  const html = doc?.documentElement || null;

  // 1. Explicit theme attributes (body overrides html in cascade)
  const attrTheme = detectExplicitAttributeTheme(body) || detectExplicitAttributeTheme(html);
  if (attrTheme) return attrTheme;

  // 2. Explicit theme classes (body overrides html in cascade)
  const classTheme = detectExplicitClassTheme(body) || detectExplicitClassTheme(html);
  if (classTheme) return classTheme;

  // Resolve OS preference once for fallback & alpha backdrop calculation
  let prefersDark = false;
  if (typeof opts.prefersDark === "boolean") {
    prefersDark = opts.prefersDark;
  } else if (win && typeof win.matchMedia === "function") {
    try {
      prefersDark = Boolean(win.matchMedia("(prefers-color-scheme: dark)")?.matches);
    } catch {}
  }

  // 3. Computed background color luminance
  const bodyStyle = opts.computedBg ? { backgroundColor: opts.computedBg, colorScheme: opts.computedColorScheme } : safeGetComputedStyle(win, body);
  const htmlStyle = !opts.computedBg ? safeGetComputedStyle(win, html) : null;

  const htmlBg = parseCssColor(htmlStyle?.backgroundColor || "");
  const bodyBg = parseCssColor(bodyStyle?.backgroundColor || "");
  const fallbackCanvas = prefersDark ? { r: 18, g: 18, b: 18, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };

  let effectiveBg = null;
  if (bodyBg && bodyBg.a > 0.1) {
    if (bodyBg.a < 0.99) {
      const backdrop = htmlBg && htmlBg.a > 0.1 ? compositeOver(htmlBg, fallbackCanvas) : fallbackCanvas;
      effectiveBg = compositeOver(bodyBg, backdrop);
    } else {
      effectiveBg = bodyBg;
    }
  } else if (htmlBg && htmlBg.a > 0.1) {
    effectiveBg = htmlBg.a < 0.99 ? compositeOver(htmlBg, fallbackCanvas) : htmlBg;
  }

  if (effectiveBg) {
    return relativeLuminance(effectiveBg) < 0.5 ? "dark" : "light";
  }

  // 4. Explicit strict CSS color-scheme property
  const schemeRaw = (
    opts.computedColorScheme ||
    bodyStyle?.colorScheme ||
    htmlStyle?.colorScheme ||
    ""
  )
    .trim()
    .toLowerCase();
  if (schemeRaw === "dark" || schemeRaw === "only dark") return "dark";
  if (schemeRaw === "light" || schemeRaw === "only light") return "light";

  // 5. Device OS preference
  return prefersDark ? "dark" : "light";
}

/**
 * Applies `data-woosh-theme="dark" | "light"` to `hostEl` and direct UI element
 * children inside `hostEl.shadowRoot` (so both `:host([data-woosh-theme="..."])`
 * and `[data-woosh-theme="..."]` Shadow DOM selectors work across all browsers).
 *
 * @param {HTMLElement} hostEl
 * @param {"dark" | "light"} [theme]
 * @returns {"dark" | "light"}
 */
export function syncCmsThemeNow(hostEl, theme) {
  const resolved = theme === "dark" || theme === "light" ? theme : detectHostTheme();
  if (!hostEl) return resolved;

  if (typeof hostEl.setAttribute === "function") {
    if (hostEl.getAttribute(CMS_THEME_ATTR) !== resolved) {
      hostEl.setAttribute(CMS_THEME_ATTR, resolved);
    }
  }

  const root = hostEl.shadowRoot;
  if (root && root.children) {
    for (const child of Array.from(root.children)) {
      const tag = child.tagName?.toUpperCase();
      if (tag === "STYLE" || tag === "LINK" || tag === "SLOT") continue;
      if (child.getAttribute?.(CMS_THEME_ATTR) !== resolved) {
        child.setAttribute?.(CMS_THEME_ATTR, resolved);
      }
    }
  }

  return resolved;
}

/**
 * Attaches automatic, dynamic CMS theme synchronization + font loading to a Web Component.
 * Watches host `<html>` / `<body>` attributes & classes, `prefers-color-scheme` changes,
 * `theme-change` events, and lazy child additions inside `hostEl.shadowRoot`.
 *
 * @param {HTMLElement} hostEl
 * @param {{ onChange?: (theme: "dark" | "light") => void }} [options]
 * @returns {() => void} Unsubscribe cleanup function
 */
export function attachCmsThemeSync(hostEl, options = {}) {
  ensureCmsFontLoaded();

  let lastTheme = null;
  let scheduled = false;

  const applySync = () => {
    scheduled = false;
    const nextTheme = syncCmsThemeNow(hostEl);
    if (nextTheme !== lastTheme) {
      lastTheme = nextTheme;
      if (typeof options.onChange === "function") {
        try {
          options.onChange(nextTheme);
        } catch {}
      }
    }
  };

  const scheduleSync = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(applySync);
  };

  // Initial synchronous sync
  applySync();

  const cleanups = [];

  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    const docObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes") {
          scheduleSync();
          return;
        }
        if (m.type === "childList" && m.addedNodes?.length) {
          for (const node of m.addedNodes) {
            if (node.nodeName === "BODY") {
              observeBody(node);
              scheduleSync();
              return;
            }
          }
        }
      }
    });

    const attrFilter = [
      "data-theme",
      "data-bs-theme",
      "data-color-mode",
      "data-color-scheme",
      "data-theme-mode",
      "data-mode",
      "class",
      "style",
    ];

    const observeBody = (bodyEl) => {
      if (!bodyEl) return;
      docObserver.observe(bodyEl, { attributes: true, attributeFilter: attrFilter });
    };

    if (document.documentElement) {
      docObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: attrFilter,
        childList: true,
      });
    }
    if (document.body) {
      observeBody(document.body);
    }
    cleanups.push(() => docObserver.disconnect());

    if (hostEl?.shadowRoot) {
      const shadowObserver = new MutationObserver(() => {
        syncCmsThemeNow(hostEl, lastTheme || undefined);
      });
      shadowObserver.observe(hostEl.shadowRoot, { childList: true });
      cleanups.push(() => shadowObserver.disconnect());
    }
  }

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      const onMediaChange = () => scheduleSync();
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onMediaChange);
        cleanups.push(() => mql.removeEventListener("change", onMediaChange));
      } else if (typeof mql.addListener === "function") {
        mql.addListener(onMediaChange);
        cleanups.push(() => mql.removeListener(onMediaChange));
      }
    } catch {}
  }

  if (typeof document !== "undefined") {
    const onThemeEvent = () => scheduleSync();
    document.addEventListener("theme-change", onThemeEvent);
    document.addEventListener("woosh:theme-change", onThemeEvent);
    cleanups.push(() => {
      document.removeEventListener("theme-change", onThemeEvent);
      document.removeEventListener("woosh:theme-change", onThemeEvent);
    });
  }

  if (typeof window !== "undefined") {
    const onWindowSync = () => scheduleSync();
    window.addEventListener("theme-change", onWindowSync);
    window.addEventListener("storage", onWindowSync);
    cleanups.push(() => {
      window.removeEventListener("theme-change", onWindowSync);
      window.removeEventListener("storage", onWindowSync);
    });
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {}
    }
  };
}
