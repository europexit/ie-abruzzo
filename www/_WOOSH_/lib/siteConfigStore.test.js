/**
 * @file siteConfigStore.test.js
 * @description Tests for dynamic systemFolder resolution, /sitemap.html default location,
 * saving/loading from configured paths without creating legacy _WOOSH_/sitemap.html, and
 * deriving sitemap.xml from sitemap.html as single source of truth.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SYSTEM_FOLDER,
  DEFAULT_SITEMAP_PATH,
  DEFAULT_SITEMAP_REL_PATH,
  detectSystemFolderFromModuleUrl,
  resolveConfiguredSystemFolder,
  getSystemRootPrefix,
  resolveConfiguredSitemapRelPath,
  resolveConfiguredSitemapUrlPath,
  extractConfigFromSitemapHtml,
  saveSiteConfig,
  loadSiteConfig,
} from "./siteConfigStore.js";

import {
  resolveSitemapFilePath,
  resolveSitemapXmlFilePath,
  isSystemFolderPath,
  parseSitemapEntries,
  buildSitemapXmlFromMap,
} from "./sitemap-generator.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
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

test("resolveConfiguredSitemapUrlPath normalizes safe paths and rejects traversal/external URLs", () => {
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "sitemap.html" } }), "/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "/nav/map.html?v=2#top" } }), "/nav/map.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "_WOOSH_/sitemap.html" } }), "/_WOOSH_/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "../evil.html" } }), "/sitemap.html");
  assert.equal(resolveConfiguredSitemapUrlPath({ sitemap: { path: "https://evil.example/sitemap.html" } }), "/sitemap.html");
});

test("saveSiteConfig and loadSiteConfig honor configured /sitemap.html and never fetch or overwrite _WOOSH_/sitemap.html when configured elsewhere", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const origDomParser = globalThis.DOMParser;

  const localStore = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  const requests = [];

  // Minimal DOMParser shim sufficient for injectConfigIntoSitemapHtml & extractConfigFromSitemapHtml
  class MinimalEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._textContent = "";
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
      this.documentElement = {
        appendChild: () => {},
        get outerHTML() {
          return `<html>\n${this._head.outerHTML}\n${this._body.outerHTML}\n</html>`;
        },
      };
      this.documentElement._head = this.head;
      this.documentElement._body = this.body;

      // Seed existing script if present
      const m = /<script\s+id=["']woosh-site-config["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
      if (m) {
        const s = new MinimalEl("script");
        s.id = "woosh-site-config";
        s.type = "application/json";
        s.textContent = m[1];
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
      "/sitemap.html": `<!doctype html><html><head><script id="woosh-site-config" type="application/json">{"name":{"title":"Root Site"},"systemFolder":"_WOOSH_","sitemap":{"path":"/sitemap.html","autoGenerate":true}}</script></head><body><ul class="sitemap-list"><li><a href="/index.html">Home</a></li></ul></body></html>`,
      "/_WOOSH_/sitemap.html": `<!doctype html><html><head><script id="woosh-site-config" type="application/json">{"name":{"title":"Legacy Stale"},"systemFolder":"_WOOSH_","sitemap":{"path":"_WOOSH_/sitemap.html"}}</script></head><body></body></html>`,
    };

    globalThis.fetch = async (url) => {
      const cleanUrl = new URL(url, "http://localhost:3000/").pathname;
      requests.push(cleanUrl);
      if (cleanUrl in virtualFiles) {
        return { ok: true, status: 200, text: async () => virtualFiles[cleanUrl] };
      }
      return { ok: false, status: 404, text: async () => "" };
    };

    // Stub URL.createObjectURL & download anchor behavior
    const downloadedFiles = [];
    globalThis.window = {
      location: { href: "http://localhost:3000/_WOOSH_/CMS/config.html", origin: "http://localhost:3000", pathname: "/_WOOSH_/CMS/config.html" },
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

    const loaded = await loadSiteConfig();
    assert.equal(loaded.name.title, "Root Site");
    assert.equal(loaded.sitemap.path, "/sitemap.html");
    assert.equal(requests[0], "/sitemap.html");
    assert.equal(requests.includes("/_WOOSH_/sitemap.html"), false);

    // Saving with custom /nav/map.html must NOT target _WOOSH_/sitemap.html
    const saveRes = await saveSiteConfig({
      name: { title: "Moved Site", description: "" },
      systemFolder: "customSys",
      sitemap: { path: "/nav/map.html", autoGenerate: true },
      sitemapXml: { path: "sitemap.xml", autoGenerate: true },
      atom: { path: "feed.xml", autoGenerate: true },
    });
    assert.equal(saveRes.path, "/nav/map.html");
    const pointer = JSON.parse(localStore.getItem("woosh.siteConfigPointer"));
    assert.equal(pointer.sitemapPath, "/nav/map.html");
    assert.equal(pointer.systemFolder, "customSys");
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.localStorage = origLocalStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.fetch = origFetch;
    globalThis.DOMParser = origDomParser;
  }
});

test("parseSitemapEntries & buildSitemapXmlFromMap derive sitemap.xml strictly from sitemap.html active entries", () => {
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
  const xml = buildSitemapXmlFromMap(map, { baseUrl: "https://example.com", systemFolder: "customSys" }, parsed.drafts);
  assert.match(xml, /<loc>https:\/\/example\.com\/index\.html<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.com\/about\.html<\/loc>/);
  assert.doesNotMatch(xml, /draft\.html/);
  assert.doesNotMatch(xml, /customSys/);
});

test("extractConfigFromSitemapHtml applies defaults when fields are omitted", () => {
  const html = `<!doctype html><html><head><script id="woosh-site-config" type="application/json">{"name":{"title":"Minimal"}}</script></head><body></body></html>`;
  const cfg = extractConfigFromSitemapHtml(html);
  assert.equal(cfg.systemFolder, "_WOOSH_");
  assert.equal(cfg.sitemap.path, "/sitemap.html");
});
