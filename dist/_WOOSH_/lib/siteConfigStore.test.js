/**
 * @file siteConfigStore.test.js
 * @description Tests for dynamic systemFolder resolution, /sitemap.html default location,
 * saving/loading from configured paths without creating legacy _WOOSH_/sitemap.html, and
 * deriving sitemap.xml from sitemap.html as single source of truth.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SYSTEM_FOLDER,
  DEFAULT_SITEMAP_PATH,
  DEFAULT_SITEMAP_REL_PATH,
  SITE_CONFIG_STORAGE_KEY,
  detectSystemFolderFromModuleUrl,
  resolveConfiguredSystemFolder,
  getSystemRootPrefix,
  isExternalModuleOrigin,
  resolveToolbarConfigTarget,
  probeLocalConfigPage,
  resolveConfiguredSitemapRelPath,
  resolveConfiguredSitemapUrlPath,
  extractConfigFromSitemapHtml,
  injectConfigIntoSitemapHtml,
  hasSitemapConfigMetaTags,
  getCachedSiteConfig,
  cacheSiteConfig,
  clearCachedSiteConfig,
  discoverAndLoadSitemapConfig,
  checkOnlineSitemapChanged,
  downloadAndSyncSiteContext,
  parseSitemapStructureSummary,
  saveSiteConfig,
  loadSiteConfig,
} from "./siteConfigStore.js";
import {
  getIdbSiteConfig,
  getIdbSiteStructure,
  resetIdbMemoryFallbackForTests,
} from "./idbStore.js";

import {
  isLocalOrPrivateOrigin,
  detectEditingOriginContext,
  resolveCanonicalBaseUrl,
} from "./utils.js";

import {
  isConfigOrUtilityPage,
  buildConfigRedirectUrl,
  shouldRedirectToSiteConfig,
} from "./engine.js";

import {
  resolveSitemapFilePath,
  resolveSitemapXmlFilePath,
  isSystemFolderPath,
  parseSitemapEntries,
  buildSitemapXmlFromMap,
  buildSitemapHtmlFromMap,
  buildAtomFeedFromMap,
} from "./sitemap-generator.js";
import { clearLocalPreviewEdits } from "./persistStore.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

class MinimalEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this._textContent = "";
    this._innerHtml = "";
  }
  set id(v) { this.setAttribute("id", v); }
  get id() { return this.getAttribute("id") || ""; }
  set type(v) { this.setAttribute("type", v); }
  set className(v) { this.setAttribute("class", v); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  set textContent(v) { this._textContent = String(v); }
  get textContent() { return this._textContent; }
  set innerHTML(v) { this._innerHtml = String(v); }
  remove() {
    if (this.parentNode && Array.isArray(this.parentNode.children)) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  querySelector(sel) {
    const m = /^meta\[name="([^"]+)"\]$/.exec(sel);
    if (m) {
      return this.children.find((c) => c.tagName === "META" && c.getAttribute("name") === m[1]) || null;
    }
    return null;
  }
  get outerHTML() {
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => `${k}="${v.replace(/"/g, "&quot;")}"`)
      .join(" ");
    const open = attrs ? `<${this.tagName.toLowerCase()} ${attrs}>` : `<${this.tagName.toLowerCase()}>`;
    if (this.tagName === "META") return open;
    const body = this.children.length
      ? this.children.map((c) => c.outerHTML).join("\n")
      : (this._innerHtml || this._textContent || "");
    return `${open}${body}</${this.tagName.toLowerCase()}>`;
  }
}

class MinimalDoc {
  constructor(html = "") {
    this._raw = html;
    this.head = new MinimalEl("head");
    this.body = new MinimalEl("body");
    this.title = "";
    this.documentElement = {
      appendChild: () => {},
      get outerHTML() {
        return `<html>\n${this._head.outerHTML}\n${this._body.outerHTML}\n</html>`;
      },
    };
    this.documentElement._head = this.head;
    this.documentElement._body = this.body;

    // Seed existing meta tags
    const metaRe = /<meta\b([^>]*?)\/?>/gi;
    let m;
    while ((m = metaRe.exec(html)) !== null) {
      const attrs = m[1];
      const nameM = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const contentM = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      if (nameM) {
        const metaEl = new MinimalEl("meta");
        metaEl.setAttribute("name", nameM[1] ?? nameM[2] ?? "");
        metaEl.setAttribute("content", contentM ? (contentM[1] ?? contentM[2] ?? "") : "");
        this.head.appendChild(metaEl);
      }
    }

    const globalMatch = /<script\s+id=["']woosh-global-jsonld["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (globalMatch) {
      const s = new MinimalEl("script");
      s.id = "woosh-global-jsonld";
      s.type = "application/ld+json";
      s.textContent = globalMatch[1];
      this.head.appendChild(s);
    }
  }
  createElement(tag) { return new MinimalEl(tag); }
  getElementById(id) {
    return this.head.children.find((c) => c.id === id) || null;
  }
  querySelector(sel) {
    if (sel.startsWith('meta[name="')) return this.head.querySelector(sel);
    if (sel.includes("main")) return this.body;
    return null;
  }
}

test("siteConfigStore enforces default _WOOSH_ system folder and /sitemap.html path", () => {
  assert.equal(DEFAULT_SYSTEM_FOLDER, "_WOOSH_");
  assert.equal(DEFAULT_SITEMAP_PATH, "/sitemap.html");
  assert.equal(DEFAULT_SITEMAP_REL_PATH, "sitemap.html");

  assert.equal(resolveConfiguredSystemFolder(null), "_WOOSH_");
  assert.equal(getSystemRootPrefix(null), "/_WOOSH_");
  assert.equal(resolveConfiguredSitemapRelPath(null), "sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath(null), "/sitemap.html");
  assert.equal(resolveSitemapFilePath(null), "sitemap.html");
  assert.equal(resolveSitemapXmlFilePath(null), "sitemap.xml");
});

test("detectSystemFolderFromModuleUrl and resolveConfiguredSystemFolder support renamed system folders", () => {
  assert.equal(
    detectSystemFolderFromModuleUrl("https://example.com/_SYS_/CMS/cms.js"),
    "_SYS_"
  );
  assert.equal(
    detectSystemFolderFromModuleUrl("https://example.com/core-cms/lib/siteConfigStore.js"),
    "core-cms"
  );
  assert.equal(
    resolveConfiguredSystemFolder(
      { systemFolder: "custom-sys" },
      "https://example.com/_WOOSH_/lib/siteConfigStore.js"
    ),
    "custom-sys"
  );
  assert.equal(
    getSystemRootPrefix({ systemFolder: "custom-sys" }),
    "/custom-sys"
  );
  assert.equal(isSystemFolderPath("/custom-sys/CMS/config.html", "custom-sys"), true);
  assert.equal(isSystemFolderPath("/_WOOSH_/CMS/config.html", "custom-sys"), false);
});

test("getSystemRootPrefix and isExternalModuleOrigin resolve external CMS origins accurately", () => {
  const hostSite = { origin: "https://mysite.example", href: "https://mysite.example/index.html" };

  assert.equal(
    isExternalModuleOrigin("https://cms.other-domain.example/_WOOSH_/woosh.js", hostSite),
    true
  );
  assert.equal(
    isExternalModuleOrigin("https://mysite.example/_WOOSH_/woosh.js", hostSite),
    false
  );
  assert.equal(
    getSystemRootPrefix(null, "https://cms.other-domain.example/_WOOSH_/woosh.js", hostSite),
    "https://cms.other-domain.example/_WOOSH_"
  );
  assert.equal(
    getSystemRootPrefix(null, "https://cdn.example.com/v3/_WOOSH_/engine/WooshBaseEngine.js", hostSite),
    "https://cdn.example.com/v3/_WOOSH_"
  );
  assert.equal(
    getSystemRootPrefix(null, "https://mysite.example/_WOOSH_/engine/WooshBaseEngine.js", hostSite),
    "/_WOOSH_"
  );
});

test("resolveConfiguredSitemapUrlPath normalizes safe paths and rejects traversal/external URLs", () => {
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "sitemap.html" } }), "/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "/nav/map.html?v=2#top" } }), "/nav/map.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "_WOOSH_/sitemap.html" } }), "/_WOOSH_/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "../evil.html" } }), "/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "https://evil.example/sitemap.html" } }), "/sitemap.html");
});

test("custom meta tags and #woosh-global-jsonld strictly store site config inside sitemap.html", () => {
  const origDomParser = globalThis.DOMParser;
  try {
    globalThis.DOMParser = class {
      parseFromString(html) { return new MinimalDoc(html); }
    };

    const metaHtml = `<!doctype html><html><head>
      <meta name="site-title" content="Meta Title" />
      <meta name="site-description" content="From meta tags" />
      <meta name="sitemap-path" content="/nav/sitemap.html" />
      <meta name="base-url" content="https://example.com" />
      <meta name="domain" content="example.com" />
    </head><body></body></html>`;

    const parsed = extractConfigFromSitemapHtml(metaHtml, { requireMetaTags: true });
    assert.equal(parsed.name.title, "Meta Title");
    assert.equal(parsed.name.description, "From meta tags");
    assert.equal(parsed.sitemap.path, "/nav/sitemap.html");
    assert.equal(parsed.baseUrl, "https://example.com");
    assert.equal(parsed.domain, "example.com");

    // Require meta tags rejects bare HTML lacking core config meta tags
    const bareHtml = `<!doctype html><html><head><title>Plain</title></head><body></body></html>`;
    assert.equal(hasSitemapConfigMetaTags(bareHtml), false);
    assert.equal(extractConfigFromSitemapHtml(bareHtml, { requireMetaTags: true }), null);

    // injectConfigIntoSitemapHtml updates core meta tags and #woosh-global-jsonld
    const updatedHtml = injectConfigIntoSitemapHtml(metaHtml, {
      name: { title: "Updated Meta Site", description: "Updated desc" },
      sitemap: { path: "/sitemap.html" },
      baseUrl: "https://example.com",
      domain: "example.com",
      jsonLd: {
        type: "WebSite",
        name: "Updated Meta Site",
        publisher: { type: "Organization", name: "Acme", logo: "/logo.svg" },
      },
    });
    assert.match(updatedHtml, /<meta name="site-title" content="Updated Meta Site">/);
    assert.match(updatedHtml, /<meta name="site-description" content="Updated desc">/);
    assert.match(updatedHtml, /<meta name="sitemap-path" content="\/sitemap.html">/);
    assert.match(updatedHtml, /<meta name="jsonld-publisher-name" content="Acme">/);
    assert.match(updatedHtml, /id="woosh-global-jsonld"/);
  } finally {
    globalThis.DOMParser = origDomParser;
  }
});

test("saveSiteConfig and loadSiteConfig cache full config in localStorage and never read _WOOSH_/sitemap.html when /sitemap.html is configured", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const origDomParser = globalThis.DOMParser;

  const localStore = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  const requests = [];

  try {
    globalThis.DOMParser = class {
      parseFromString(html) { return new MinimalDoc(html); }
    };
    globalThis.localStorage = localStore;
    globalThis.sessionStorage = sessionStore;
    globalThis.document = {
      title: "Demo",
      querySelector: () => null,
      createElement: (tag) => new MinimalEl(tag),
      dispatchEvent: () => true,
    };

    const virtualFiles = {
      "/sitemap.html": `<!doctype html><html><head>
        <meta name="site-title" content="Root Site" />
        <meta name="sitemap-path" content="/sitemap.html" />
      </head><body><ul class="sitemap-list"><li><a href="/index.html">Home</a></li></ul></body></html>`,
      "/_WOOSH_/sitemap.html": `<!doctype html><html><head>
        <meta name="site-title" content="Legacy Stale" />
        <meta name="sitemap-path" content="_WOOSH_/sitemap.html" />
      </head><body></body></html>`,
    };

    globalThis.fetch = async (url) => {
      const cleanUrl = new URL(url, "http://localhost:3000/").pathname;
      requests.push(cleanUrl);
      if (cleanUrl in virtualFiles) {
        return { ok: true, status: 200, text: async () => virtualFiles[cleanUrl] };
      }
      return { ok: false, status: 404, text: async () => "" };
    };

    const downloadedFiles = [];
    globalThis.window = {
      location: { href: "http://localhost:3000/_WOOSH_/CMS/config.html", origin: "http://localhost:3000", pathname: "/_WOOSH_/CMS/config.html", hostname: "localhost", protocol: "http:" },
      localStorage: localStore,
      sessionStorage: sessionStore,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
      URL: {
        createObjectURL: () => "blob:mock",
        revokeObjectURL: () => {},
      },
    };
    globalThis.document.createElement = (tag) => {
      const el = new MinimalEl(tag);
      el.click = () => {
        if (tag === "a") downloadedFiles.push(el.attributes.get("download"));
      };
      return el;
    };
    globalThis.document.body = { appendChild: () => {}, removeChild: () => {} };

    const loaded = await loadSiteConfig({ forceRefresh: true });
    assert.equal(loaded.name.title, "Root Site");
    assert.equal(loaded.sitemap.path, "/sitemap.html");
    assert.equal(requests[0], "/sitemap.html");
    assert.equal(requests.includes("/_WOOSH_/sitemap.html"), false);

    // Verify full config is cached in localStorage["woosh.siteConfig"]
    const cached = getCachedSiteConfig(localStore);
    assert.equal(cached.name.title, "Root Site");
    assert.equal(cached.sitemap.path, "/sitemap.html");

    // Subsequent loadSiteConfig() hits localStorage cache without extra fetch
    const countBeforeCacheHit = requests.length;
    const loadedCached = await loadSiteConfig();
    assert.equal(loadedCached.name.title, "Root Site");
    assert.equal(requests.length, countBeforeCacheHit);

    // Saving with custom /nav/map.html updates woosh.siteConfig and woosh.siteConfigPointer
    const saveRes = await saveSiteConfig({
      name: { title: "Moved Site", description: "" },
      sitemap: { path: "/nav/map.html" },
    });
    assert.equal(saveRes.path, "/nav/map.html");
    const pointer = JSON.parse(localStore.getItem("woosh.siteConfigPointer"));
    assert.equal(pointer.sitemapPath, "/nav/map.html");
    assert.equal(pointer.systemFolder, undefined);
    const updatedCache = JSON.parse(localStore.getItem(SITE_CONFIG_STORAGE_KEY));
    assert.equal(updatedCache.name.title, "Moved Site");
    assert.equal(updatedCache.sitemap.path, "/nav/map.html");

    // Verify clear & cache helpers
    clearCachedSiteConfig(localStore);
    assert.equal(getCachedSiteConfig(localStore), null);
    cacheSiteConfig(loaded, localStore);
    assert.equal(getCachedSiteConfig(localStore).name.title, "Root Site");
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.localStorage = origLocalStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.fetch = origFetch;
    globalThis.DOMParser = origDomParser;
    await clearLocalPreviewEdits();
  }
});

test("detectEditingOriginContext & resolveCanonicalBaseUrl distinguish own live address vs local dev", () => {
  assert.equal(isLocalOrPrivateOrigin("http://localhost:3000/index.html"), true);
  assert.equal(isLocalOrPrivateOrigin("http://127.0.0.1:8080/"), true);
  assert.equal(isLocalOrPrivateOrigin("https://example.com/"), false);

  const prodConfig = { baseUrl: "https://example.com", domain: "example.com" };

  // Local dev editing site with production config
  const localDevCtx = detectEditingOriginContext(prodConfig, {
    protocol: "http:",
    hostname: "localhost",
    origin: "http://localhost:3000",
  });
  assert.equal(localDevCtx.mode, "local-dev");
  assert.equal(localDevCtx.isLocalDev, true);
  assert.equal(localDevCtx.isOwnAddress, false);
  assert.equal(
    resolveCanonicalBaseUrl(prodConfig, { protocol: "http:", hostname: "localhost", origin: "http://localhost:3000" }),
    "https://example.com"
  );

  // Live production address editing its own live site
  const liveCtx = detectEditingOriginContext(prodConfig, {
    protocol: "https:",
    hostname: "example.com",
    origin: "https://example.com",
  });
  assert.equal(liveCtx.mode, "own-address");
  assert.equal(liveCtx.isOwnAddress, true);
  assert.equal(liveCtx.isLocalDev, false);
  assert.equal(
    resolveCanonicalBaseUrl(prodConfig, { protocol: "https:", hostname: "example.com", origin: "https://example.com" }),
    "https://example.com"
  );

  // Local dev without configured production domain does NOT leak localhost canonical
  assert.equal(
    resolveCanonicalBaseUrl({}, { protocol: "http:", hostname: "localhost", origin: "http://localhost:3000" }),
    ""
  );

  // Public live host without explicit baseUrl falls back to live origin
  assert.equal(
    resolveCanonicalBaseUrl({}, { protocol: "https:", hostname: "liveblog.org", origin: "https://liveblog.org" }),
    "https://liveblog.org"
  );
});

test("checkOnlineSitemapChanged skips remote fetch on own live address and executes on local dev", async () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const fetchedUrls = [];

  try {
    globalThis.fetch = async (url) => {
      fetchedUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => `<!doctype html><html><head><meta name="last-updated" content="2099-01-01T00:00:00.000Z" /></head></html>`,
      };
    };

    // Own live address -> skips self-check
    globalThis.window = {
      location: {
        protocol: "https:",
        hostname: "example.com",
        origin: "https://example.com",
        href: "https://example.com/about.html",
      },
    };
    const liveRes = await checkOnlineSitemapChanged({
      baseUrl: "https://example.com",
      domain: "example.com",
      sitemap: { path: "/sitemap.html" },
      lastUpdated: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(liveRes.hasChanged, false);
    assert.equal(liveRes.reason, "own_live_address");
    assert.equal(fetchedUrls.length, 0);

    // Local dev -> performs remote online sitemap check
    globalThis.window = {
      location: {
        protocol: "http:",
        hostname: "localhost",
        origin: "http://localhost:3000",
        href: "http://localhost:3000/about.html",
      },
    };
    const devRes = await checkOnlineSitemapChanged(
      {
        baseUrl: "https://example.com",
        domain: "example.com",
        sitemap: { path: "/sitemap.html" },
        lastUpdated: "2026-01-01T00:00:00.000Z",
      },
      `<!doctype html><html><head><meta name="last-updated" content="2026-01-01T00:00:00.000Z" /></head></html>`
    );
    assert.deepEqual(fetchedUrls, ["https://example.com/sitemap.html"]);
    assert.equal(devRes.hasChanged, true);
    assert.equal(devRes.reason, "newer_timestamp");
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  }
});

test("Edit Mode config redirect guard protects config/utility pages and builds safe returnTo URLs", () => {
  assert.equal(isConfigOrUtilityPage("/_WOOSH_/CMS/config.html"), true);
  assert.equal(isConfigOrUtilityPage("/_WOOSH_/CMS/advanced-config.html"), true);
  assert.equal(isConfigOrUtilityPage("/_WOOSH_/CMS/profile-manager.html"), true);
  assert.equal(isConfigOrUtilityPage("/customSys/CMS/cf-worker.html"), true);
  assert.equal(isConfigOrUtilityPage("/_WOOSH_/CMS/git-worker.html"), true);
  assert.equal(isConfigOrUtilityPage("/index.html"), false);

  assert.equal(
    shouldRedirectToSiteConfig({
      editMode: true,
      staticExport: false,
      pathname: "/about.html",
      cachedConfig: null,
    }),
    true
  );
  assert.equal(
    shouldRedirectToSiteConfig({
      editMode: true,
      staticExport: false,
      pathname: "/_WOOSH_/CMS/config.html",
      cachedConfig: null,
    }),
    false
  );
  assert.equal(
    shouldRedirectToSiteConfig({
      editMode: true,
      staticExport: false,
      pathname: "/about.html",
      cachedConfig: { name: { title: "Configured" } },
    }),
    false
  );
  assert.equal(
    shouldRedirectToSiteConfig({
      editMode: false,
      staticExport: false,
      pathname: "/about.html",
      cachedConfig: null,
    }),
    false
  );

  const redirectHref = buildConfigRedirectUrl(
    "http://localhost:3000/blog/post.html?preview=1",
    "http://localhost:3000/_SYS_/lib/engine.js"
  );
  assert.equal(
    redirectHref,
    "http://localhost:3000/_SYS_/CMS/config.html?returnTo=http%3A%2F%2Flocalhost%3A3000%2Fblog%2Fpost.html%3Fpreview%3D1"
  );
});

test("discoverAndLoadSitemapConfig returns found:false when no sitemap with meta tags exists", async () => {
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;

  try {
    globalThis.localStorage = makeMemoryStorage();
    globalThis.sessionStorage = makeMemoryStorage();
    globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => "" });

    const res = await discoverAndLoadSitemapConfig({ requireMetaTags: true });
    assert.equal(res.found, false);
    assert.equal(res.config, null);
    assert.ok(res.candidatesTried.includes("/sitemap.html"));
  } finally {
    globalThis.localStorage = origLocalStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.fetch = origFetch;
  }
});

test("parseSitemapEntries, buildSitemapHtmlFromMap, buildSitemapXmlFromMap, and buildAtomFeedFromMap preserve meta-tag source of truth", () => {
  const html = `<!doctype html>
  <html><body>
    <ul class="sitemap-list">
      <li><a href="/index.html" data-lastmod="2026-12-01T00:00:00Z" data-priority="1.0" data-changefreq="weekly" data-description="Home">Home</a></li>
      <!-- DRAFT: <li><a href="/draft.html" data-description="Unpublished">Draft Page</a></li> -->
      <li><a href="/customSys/secret.html">Internal</a></li>
      <li><a href="/about.html" data-description="About us">About</a></li>
    </ul>
  </body></html>`;

  const parsed = parseSitemapEntries(html, "customSys");
  assert.equal(parsed.active.length, 2);
  assert.deepEqual(parsed.active.map((e) => e.loc), ["/index.html", "/about.html"]);
  assert.equal(parsed.drafts.length, 1);
  assert.equal(parsed.drafts[0].loc, "/draft.html");

  const map = new Map(parsed.active.map((e) => [e.loc, e]));
  const builtHtml = buildSitemapHtmlFromMap(
    map,
    { name: { title: "Demo" }, baseUrl: "https://example.com", systemFolder: "customSys" },
    parsed.drafts
  );
  assert.match(builtHtml, /<meta name="site-title" content="Demo"/);

  const xml = buildSitemapXmlFromMap(map, { baseUrl: "https://example.com", systemFolder: "customSys" }, parsed.drafts);
  assert.match(xml, /<loc>https:\/\/example\.com\/index\.html<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.com\/about\.html<\/loc>/);
  assert.doesNotMatch(xml, /draft\.html/);
  assert.doesNotMatch(xml, /customSys/);

  const atom = buildAtomFeedFromMap(map, { name: { title: "Demo" }, baseUrl: "https://example.com" });
  assert.match(atom, /href="https:\/\/example\.com\/feed\.xml"/);
});

test("extractConfigFromSitemapHtml applies defaults when meta fields are omitted", () => {
  const html = `<!doctype html><html><head><meta name="site-title" content="Minimal"></head><body></body></html>`;
  const cfg = extractConfigFromSitemapHtml(html);
  assert.equal(cfg.name.title, "Minimal");
  assert.equal(cfg.sitemap.path, "/sitemap.html");
  assert.equal(cfg.baseUrl, "");
  assert.equal(cfg.domain, "");
});

test("WOOSH_VERSION is exported as a constant in woosh.js and downloadAndSyncSiteContext caches structure in IndexedDB", async () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const wooshJs = await fs.readFile(path.resolve(__dirname, "../woosh.js"), "utf8");
  assert.match(wooshJs, /export\s+const\s+WOOSH_VERSION\s*=\s*"3\.0\.0"/);

  const sitemapHtml = `<!doctype html><html><head>
    <meta name="site-title" content="IndexedDB Ready" />
    <meta name="sitemap-path" content="/sitemap.html" />
    <meta name="last-updated" content="2026-12-09T12:00:00.000Z" />
  </head><body>
    <ul class="sitemap-list">
      <li><a href="/index.html" data-description="Landing">Home</a></li>
      <li><a href="/about.html" data-description="About page">About</a></li>
      <li><a href="/_WOOSH_/CMS/config.html">Config</a></li>
      <!-- DRAFT: <li><a href="/secret-draft.html">Draft Note</a></li> -->
    </ul>
  </body></html>`;

  const parsedStruct = parseSitemapStructureSummary(sitemapHtml, "_WOOSH_");
  assert.deepEqual(parsedStruct.active.map((p) => p.loc), ["/index.html", "/about.html"]);
  assert.deepEqual(parsedStruct.drafts.map((p) => p.loc), ["/secret-draft.html"]);

  const origLocal = globalThis.localStorage;
  const origSession = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const origDomParser = globalThis.DOMParser;
  const origDoc = globalThis.document;
  resetIdbMemoryFallbackForTests();

  let fetchCalls = 0;
  try {
    globalThis.DOMParser = class {
      parseFromString(html) { return new MinimalDoc(html); }
    };
    globalThis.localStorage = makeMemoryStorage();
    globalThis.sessionStorage = makeMemoryStorage();
    globalThis.document = {
      title: "IndexedDB Sync",
      querySelector: () => null,
      dispatchEvent: () => true,
    };
    globalThis.fetch = async (url) => {
      fetchCalls++;
      const clean = new URL(url, "http://localhost:3000/").pathname;
      if (clean === "/sitemap.html") {
        return { ok: true, status: 200, text: async () => sitemapHtml };
      }
      return { ok: false, status: 404, text: async () => "" };
    };

    const synced = await downloadAndSyncSiteContext({ forceRefresh: true });
    assert.equal(synced.found, true);
    assert.equal(synced.config.name.title, "IndexedDB Ready");
    assert.equal(synced.siteStructure.active.length, 2);
    assert.equal(synced.siteStructure.drafts.length, 1);

    const idbCfg = await getIdbSiteConfig();
    const idbStruct = await getIdbSiteStructure();
    assert.equal(idbCfg.config.name.title, "IndexedDB Ready");
    assert.equal(idbStruct.active.length, 2);

    // Offline reload with forceRefresh: false uses IndexedDB without hitting network
    const countAfterSync = fetchCalls;
    const offlineRead = await downloadAndSyncSiteContext({ forceRefresh: false });
    assert.equal(offlineRead.found, true);
    assert.equal(offlineRead.siteStructure.active.length, 2);
    assert.equal(fetchCalls, countAfterSync);
  } finally {
    globalThis.localStorage = origLocal;
    globalThis.sessionStorage = origSession;
    globalThis.fetch = origFetch;
    globalThis.DOMParser = origDomParser;
    globalThis.document = origDoc;
    resetIdbMemoryFallbackForTests();
  }
});

test("resolveToolbarConfigTarget resolves local site origin when CMS modules are imported cross-origin", () => {
  const localSite = {
    origin: "https://mysite.example",
    href: "https://mysite.example/blog/post.html",
    pathname: "/blog/post.html",
  };

  const crossOrigin = resolveToolbarConfigTarget({
    moduleUrl: "https://cms-cdn.example/_WOOSH_/CMS/engine/WooshEngine.js",
    locationLike: localSite,
  });
  assert.equal(crossOrigin.isCrossOrigin, true);
  assert.equal(crossOrigin.localPath, "/_WOOSH_/CMS/config.html");
  assert.equal(crossOrigin.url, "https://mysite.example/_WOOSH_/CMS/config.html");

  const crossOriginCustomFolder = resolveToolbarConfigTarget({
    moduleUrl: "https://cms-cdn.example/_WOOSH_/CMS/engine/WooshEngine.js",
    locationLike: localSite,
    config: { systemFolder: "custom-cms" },
  });
  assert.equal(crossOriginCustomFolder.isCrossOrigin, true);
  assert.equal(crossOriginCustomFolder.localPath, "/custom-cms/CMS/config.html");
  assert.equal(crossOriginCustomFolder.url, "https://mysite.example/custom-cms/CMS/config.html");

  const sameOrigin = resolveToolbarConfigTarget({
    moduleUrl: "https://mysite.example/sub/_WOOSH_/CMS/engine/WooshEngine.js",
    locationLike: localSite,
  });
  assert.equal(sameOrigin.isCrossOrigin, false);
  assert.equal(sameOrigin.url, "https://mysite.example/sub/_WOOSH_/CMS/config.html");
});

test("probeLocalConfigPage accepts genuine config.html and rejects 404 or SPA index.html fallbacks", async () => {
  const genuine = await probeLocalConfigPage("https://mysite.example/_WOOSH_/CMS/config.html", async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
    text: async () => '<div class="woosh-config-page"><input id="edit-mode-toggle" type="checkbox" /></div>',
  }));
  assert.equal(genuine, true);

  const spaFallback = await probeLocalConfigPage("https://mysite.example/_WOOSH_/CMS/config.html", async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/html" }),
    text: async () => "<html><body><h1>My Homepage</h1></body></html>",
  }));
  assert.equal(spaFallback, false);

  const notFound = await probeLocalConfigPage("https://mysite.example/_WOOSH_/CMS/config.html", async () => ({
    ok: false,
    status: 404,
    headers: new Headers({ "content-type": "text/html" }),
    text: async () => "Not Found",
  }));
  assert.equal(notFound, false);

  const nonHtml = await probeLocalConfigPage("https://mysite.example/_WOOSH_/CMS/config.html", async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => '{"woosh-config-page":true}',
  }));
  assert.equal(nonHtml, false);
});

