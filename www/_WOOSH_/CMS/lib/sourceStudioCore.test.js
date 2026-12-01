import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeEditRole,
  getEditRole,
  isAdminMode,
  setEditRole,
} from "../../lib/engine.js";

import {
  isTextEditablePath,
  sanitizeSitePath,
  discoverFragmentsFromHtml,
  extractCssImportUrls,
  discoverStylesheetsFromHtml,
  extractCleanBodyFromHtml,
  stripTransientCmsMarkersFromHtml,
  validateBodyMarkup,
  categorizeSiteFilePath,
  filterEditableSiteFiles,
  computeCodeEditorStats,
} from "./sourceStudioCore.js";

function makeMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

// ── Role Separation (Editor vs Admin) ──────────────────────────────────────

test("role defaults safely to 'editor' when unset or invalid", () => {
  assert.equal(normalizeEditRole(undefined), "editor");
  assert.equal(normalizeEditRole(""), "editor");
  assert.equal(normalizeEditRole("superadmin"), "editor");
  assert.equal(normalizeEditRole("ADMIN"), "admin");

  const store = makeMockStorage();
  assert.equal(getEditRole(store), "editor");
  assert.equal(isAdminMode(store), false);
});

test("role switches cleanly between editor and admin using storage", () => {
  const store = makeMockStorage();
  assert.equal(setEditRole("admin", { storage: store }), "admin");
  assert.equal(getEditRole(store), "admin");
  assert.equal(isAdminMode(store), true);

  assert.equal(setEditRole("editor", { storage: store }), "editor");
  assert.equal(getEditRole(store), "editor");
  assert.equal(isAdminMode(store), false);
});

// ── Text-file Whitelist & Path Confinement ─────────────────────────────────

test("isTextEditablePath accepts editable text extensions and rejects binaries & hidden paths", () => {
  assert.equal(isTextEditablePath("/index.html"), true);
  assert.equal(isTextEditablePath("/_WOOSH_/site/assets/style.css?v=2"), true);
  assert.equal(isTextEditablePath("/_WOOSH_/site/sitemap.json"), true);
  assert.equal(isTextEditablePath("/feed.xml"), true);
  assert.equal(isTextEditablePath("/notes/readme.md"), true);
  assert.equal(isTextEditablePath("/icons/badge.svg"), true);

  assert.equal(isTextEditablePath("/images/hero.png"), false);
  assert.equal(isTextEditablePath("/fonts/Iosevka.woff2"), false);
  assert.equal(isTextEditablePath("/docs/manual.pdf"), false);
  assert.equal(isTextEditablePath("/.env"), false);
  assert.equal(isTextEditablePath("/.git/config"), false);
  assert.equal(isTextEditablePath("/node_modules/pkg/index.js"), false);
  assert.equal(isTextEditablePath("/Makefile"), false);
});

test("sanitizeSitePath resolves same-site relative paths and blocks traversal & external URLs", () => {
  assert.deepEqual(sanitizeSitePath("/_WOOSH_/site/assets/style.css", "/index.html"), {
    ok: true,
    path: "/_WOOSH_/site/assets/style.css",
    siteRelPath: "_WOOSH_/site/assets/style.css",
  });

  assert.deepEqual(sanitizeSitePath("assets/custom.css?t=1#top", "/blog/post.html"), {
    ok: true,
    path: "/blog/assets/custom.css",
    siteRelPath: "blog/assets/custom.css",
  });

  assert.equal(sanitizeSitePath("../../etc/passwd", "/blog/post.html").ok, false);
  assert.equal(sanitizeSitePath("/_WOOSH_/site/../.env", "/").ok, false);
  assert.equal(sanitizeSitePath("/.git/HEAD", "/").ok, false);
  assert.equal(sanitizeSitePath("https://cdn.example.com/site.css", "/").ok, false);
  assert.equal(sanitizeSitePath("//cdn.example.com/site.css", "/").ok, false);
  assert.equal(sanitizeSitePath("javascript:alert(1)", "/").ok, false);
  assert.equal(sanitizeSitePath("data:text/css,body{}", "/").ok, false);
  assert.equal(sanitizeSitePath("path\\with\\backslash.css", "/").ok, false);
  assert.equal(sanitizeSitePath("", "/").ok, false);
});

// ── Stylesheet & Fragment Discovery ────────────────────────────────────────

test("discoverStylesheetsFromHtml collects site stylesheets & inline styles while ignoring CMS artifacts", () => {
  const html = `<!DOCTYPE html>
  <html><head>
    <link rel="stylesheet" href="/_WOOSH_/site/assets/style.css">
    <link rel="stylesheet" href="theme.css">
    <link rel="stylesheet" href="https://cdn.example.com/reset.css">
    <link rel="stylesheet" href="/_WOOSH_/CMS/config.css" data-woosh-artifact="true">
    <style id="woosh-structural-fallback-css">block-editor { display: block; }</style>
    <style data-woosh-artifact="true">.cms-temp { color: red; }</style>
    <style id="hero-custom">main h1 { letter-spacing: -0.02em; }</style>
  </head><body></body></html>`;

  const discovered = discoverStylesheetsFromHtml(html, "/blog/post.html");
  assert.deepEqual(
    discovered.links.map((l) => l.resolvedPath),
    ["/_WOOSH_/site/assets/style.css", "/blog/theme.css"]
  );
  assert.equal(discovered.inlineStyles.length, 1);
  assert.equal(discovered.inlineStyles[0].id, "hero-custom");
  assert.match(discovered.inlineStyles[0].content, /letter-spacing/);
});

test("extractCssImportUrls ignores commented imports and resolves nested local paths", () => {
  const css = `
    /* @import url("./disabled.css"); */
    @import "./tokens.css";
    @import url('../shared/typography.css');
    @import url("https://fonts.googleapis.com/css2?family=Inter");
    @import "./tokens.css";
  `;

  const imports = extractCssImportUrls(css, "/_WOOSH_/site/styles/main.css");
  assert.deepEqual(
    imports.map((i) => i.resolvedPath),
    ["/_WOOSH_/site/styles/tokens.css", "/_WOOSH_/site/shared/typography.css"]
  );
});

test("discoverFragmentsFromHtml extracts <include-html> partials with attributes and deduplicates", () => {
  const html = `
    <body>
      <include-html src="/_WOOSH_/site/assets/nav.html"></include-html>
      <include-html src="partials/sidebar.html" shadow="open" filter-tag="aside"></include-html>
      <include-html src="/_WOOSH_/site/assets/nav.html"></include-html>
    </body>
  `;

  const frags = discoverFragmentsFromHtml(html, "/docs/guide.html");
  assert.equal(frags.length, 2);
  assert.equal(frags[0].resolvedPath, "/_WOOSH_/site/assets/nav.html");
  assert.equal(frags[1].resolvedPath, "/docs/partials/sidebar.html");
  assert.equal(frags[1].shadow, "open");
  assert.equal(frags[1].filterTag, "aside");
});

// ── Clean Body Extraction & Markup Diagnostics ─────────────────────────────

test("stripTransientCmsMarkersFromHtml & extractCleanBodyFromHtml strip CMS artifacts & comment markers", () => {
  const fullHtml = `<!DOCTYPE html>
  <html><head><title>Page</title></head>
  <body>
    <!-- woosh-fragment-start:/_WOOSH_/site/assets/nav.html -->
    <nav><a href="/">Home</a></nav>
    <!-- woosh-fragment-end:/_WOOSH_/site/assets/nav.html -->
    <main><block-editor id="woosh-editable-content"><p>Hello</p></block-editor></main>
    <woosh-ui data-woosh-artifact="true"></woosh-ui>
    <woosh-source-studio></woosh-source-studio>
  </body></html>`;

  const clean = extractCleanBodyFromHtml(fullHtml);
  assert.equal(clean.includes("woosh-fragment-start"), false);
  assert.equal(clean.includes("woosh-ui"), false);
  assert.equal(clean.includes("woosh-source-studio"), false);
  assert.match(clean, /<nav><a href="\/">Home<\/a><\/nav>/);
  assert.match(clean, /<block-editor id="woosh-editable-content"><p>Hello<\/p><\/block-editor>/);
});

test("validateBodyMarkup checks <block-editor> invariants, scripts, and tag balance", () => {
  const ok = validateBodyMarkup(
    `<main><block-editor id="woosh-editable-content"><p>Hi</p></block-editor></main>`
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.blockEditorCount, 1);
  assert.deepEqual(ok.warnings, []);

  const missing = validateBodyMarkup(`<main><p>No block editor</p></main>`);
  assert.equal(missing.blockEditorCount, 0);
  assert.equal(missing.warnings.length, 1);

  const dup = validateBodyMarkup(
    `<main><block-editor></block-editor><block-editor></block-editor>`
  );
  assert.equal(dup.blockEditorCount, 2);
  assert.ok(dup.warnings.some((w) => w.includes("only ONE")));
  assert.ok(dup.warnings.some((w) => w.includes("mismatch for <main>")));

  const withScript = validateBodyMarkup(
    `<block-editor></block-editor><script>console.log(1)</script>`
  );
  assert.equal(withScript.scriptCount, 1);
  assert.ok(withScript.warnings.some((w) => w.includes("<script>")));
});

// ── File Filtering & Editor Stats ──────────────────────────────────────────

test("filterEditableSiteFiles deduplicates, filters binaries/dotfiles, and categorizes", () => {
  const input = [
    "/index.html",
    "/_WOOSH_/site/assets/style.css",
    "/_WOOSH_/site/assets/nav.html",
    "/_WOOSH_/site/sitemap.json",
    "/favicon.ico",
    "/img/photo.jpg",
    "/.git/index",
    "/index.html",
  ];

  const all = filterEditableSiteFiles(input, {
    knownFragments: ["/_WOOSH_/site/assets/nav.html"],
  });

  assert.deepEqual(all, [
    { path: "/_WOOSH_/site/assets/nav.html", category: "fragment" },
    { path: "/_WOOSH_/site/assets/style.css", category: "stylesheet" },
    { path: "/index.html", category: "page" },
    { path: "/_WOOSH_/site/sitemap.json", category: "config" },
  ]);

  assert.equal(categorizeSiteFilePath("/app.js"), "script");
  const cssOnly = filterEditableSiteFiles(input, { query: "style" });
  assert.equal(cssOnly.length, 1);
  assert.equal(cssOnly[0].path, "/_WOOSH_/site/assets/style.css");
});

test("computeCodeEditorStats returns accurate line, character, and UTF-8 byte counts", () => {
  assert.deepEqual(computeCodeEditorStats(""), { lines: 1, chars: 0, bytes: 0 });
  assert.deepEqual(computeCodeEditorStats("a\nb\nc"), { lines: 3, chars: 5, bytes: 5 });
  assert.deepEqual(computeCodeEditorStats("€"), { lines: 1, chars: 1, bytes: 3 });
});
