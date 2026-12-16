/**
 * @file resilience.test.js
 * @description Network-resilience, lock-retry, Service Worker atomic precache,
 * and PageMesh sync recovery tests for WOOSH core modules.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  fetchWithTimeout,
  fetchWithRetry,
  parseJsonOrThrow,
  runWithConcurrency,
} from "./net.js";
import { createNSStore } from "./async-nsstore.js";
import { generateRootServiceWorkerScript } from "./swGenerator.js";
import {
  DEFAULT_INDEX_SUFFIX,
  PM_INDEX_FOLDER_KEY,
  PM_INDEX_SUFFIX_KEY,
  PageMeshDB,
  canonicalizeUrlKey,
  deletePageIndex,
  extractSnippet,
  getCandidateIndexUrls,
  getIndexUrlForPage,
  getNormalizedPageView,
  highlightMatches,
  resolveIndexFolder,
  resolveIndexSuffix,
  searchIndex,
  syncSitemapIndexes,
} from "./pageMesh.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_SW_PATH = path.resolve(__dirname, "../../woosh-sw.js");

test("net.js fetchWithTimeout enforces timeout and respects caller AbortSignal", async () => {
  await assert.rejects(
    () =>
      fetchWithTimeout("https://example.test/slow", {
        timeoutMs: 25,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      }),
    (err) => err.isTimeout === true && err.name === "TimeoutError" && err.retryable === true
  );

  const callerController = new AbortController();
  setTimeout(() => callerController.abort("user-cancelled"), 15);
  await assert.rejects(
    () =>
      fetchWithTimeout("https://example.test/cancel", {
        timeoutMs: 5000,
        signal: callerController.signal,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => {
              const e = new Error("Aborted");
              e.name = "AbortError";
              reject(e);
            });
          }),
      }),
    (err) => err.name === "AbortError" && err.retryable === false
  );
});

test("net.js fetchWithRetry retries idempotent GET on 503/network, drains body, and avoids unsafe POST retry", async () => {
  let getCalls = 0;
  let canceledBody = false;
  const res = await fetchWithRetry("https://example.test/data.json", {
    timeoutMs: 200,
    retries: 2,
    baseDelayMs: 5,
    maxDelayMs: 20,
    fetchImpl: async () => {
      getCalls++;
      if (getCalls === 1) {
        return {
          ok: false,
          status: 503,
          headers: new Headers({ "Retry-After": "0" }),
          body: {
            cancel: async () => {
              canceledBody = true;
            },
          },
        };
      }
      if (getCalls === 2) {
        throw new Error("ECONNRESET");
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(getCalls, 3);
  assert.equal(canceledBody, true);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });

  // POST must NOT retry unless retryUnsafe: true
  let postCalls = 0;
  const postRes = await fetchWithRetry("https://example.test/submit", {
    method: "POST",
    timeoutMs: 200,
    retries: 2,
    baseDelayMs: 5,
    fetchImpl: async () => {
      postCalls++;
      return new Response("Busy", { status: 503 });
    },
  });
  assert.equal(postCalls, 1);
  assert.equal(postRes.status, 503);

  // retryUnsafe: true permits retry
  let safePostCalls = 0;
  const retrySafeRes = await fetchWithRetry("https://example.test/idempotent-post", {
    method: "POST",
    retryUnsafe: true,
    timeoutMs: 200,
    retries: 1,
    baseDelayMs: 5,
    fetchImpl: async () => {
      safePostCalls++;
      return safePostCalls === 1
        ? new Response("Retry", { status: 503 })
        : new Response("OK", { status: 200 });
    },
  });
  assert.equal(safePostCalls, 2);
  assert.equal(retrySafeRes.status, 200);
});

test("net.js parseJsonOrThrow attaches status/retryable and runWithConcurrency caps parallelism & preserves order", async () => {
  await assert.rejects(
    () =>
      parseJsonOrThrow(
        new Response(JSON.stringify({ error: "Upstream unavailable" }), { status: 503 }),
        "Save failed"
      ),
    (err) => err.status === 503 && err.retryable === true && /Save failed: Upstream unavailable/.test(err.message)
  );

  await assert.rejects(
    () =>
      parseJsonOrThrow(new Response("Not found", { status: 404 })),
    (err) => err.status === 404 && err.retryable === false
  );

  let active = 0;
  let maxActive = 0;
  const items = [10, 20, 30, 40, 50];
  const output = await runWithConcurrency(
    items,
    async (val, idx) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, (items.length - idx) * 4));
      active--;
      return val * 2;
    },
    2
  );
  assert.equal(maxActive <= 2, true);
  assert.deepEqual(output, [20, 40, 60, 80, 100]);
});

test("async-nsstore.js retries timed-out Web Lock acquisition and succeeds when lock frees", async () => {
  const prevNavigator = globalThis.navigator;
  let lockAttempts = 0;

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: (_name, options, cb) => {
          lockAttempts++;
          if (lockAttempts === 1) {
            // Simulate hung lock until AbortSignal fires
            return new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              });
            });
          }
          return Promise.resolve(cb());
        },
      },
    },
  });

  try {
    const store = createNSStore({
      storage: null,
      namespace: "lock-retry-test",
      timeout: 20,
      retries: 2,
      retryDelay: 5,
    });
    await store.setItem("alpha", 42);
    const val = await store.getItem("alpha");
    assert.equal(val, 42);
    assert.equal(lockAttempts >= 3, true); // setItem took 2 attempts (1 timeout + 1 success), getItem 1 attempt
  } finally {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prevNavigator,
    });
  }
});

function createMockSwEnv(fetchHandler) {
  const listeners = new Map();
  const buckets = new Map();

  const openBucket = (name) => {
    if (!buckets.has(name)) buckets.set(name, new Map());
    const map = buckets.get(name);
    return {
      put: async (reqOrKey, res) => {
        const key = typeof reqOrKey === "string" ? new URL(reqOrKey, "https://site.test").pathname : new URL(reqOrKey.url).pathname;
        map.set(key, res);
      },
      match: async (reqOrKey) => {
        const key = typeof reqOrKey === "string" ? new URL(reqOrKey, "https://site.test").pathname : new URL(reqOrKey.url).pathname;
        const hit = map.get(key);
        return hit ? hit.clone() : undefined;
      },
      delete: async (reqOrKey) => {
        const key = typeof reqOrKey === "string" ? new URL(reqOrKey, "https://site.test").pathname : new URL(reqOrKey.url).pathname;
        return map.delete(key);
      },
      keys: async () =>
        Array.from(map.keys()).map((p) => ({ url: `https://site.test${p}` })),
    };
  };

  const sandbox = {
    URL,
    Headers,
    Response,
    Request,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: fetchHandler,
    caches: {
      open: async (name) => openBucket(name),
      delete: async (name) => buckets.delete(name),
    },
    navigator: {},
    self: {
      location: { origin: "https://site.test" },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
      addEventListener: (type, fn) => {
        listeners.set(type, fn);
      },
    },
  };

  return { sandbox, listeners, buckets };
}

test("/www/woosh-sw.js is byte-for-byte identical to generateRootServiceWorkerScript() and handles prefix caching, sitemap invalidation, tombstones, and offline shell", async () => {
  const diskSw = await fs.readFile(ROOT_SW_PATH, "utf8");
  const generatedSw = generateRootServiceWorkerScript();
  assert.equal(diskSw, generatedSw);

  let mode = "initial";
  let netFetches = [];
  const { sandbox, listeners, buckets } = createMockSwEnv(async (input) => {
    const urlStr = typeof input === "string" ? input : input.url;
    const u = new URL(urlStr, "https://site.test");
    netFetches.push(u.pathname);

    if (mode === "offline") {
      throw new Error("ERR_INTERNET_DISCONNECTED");
    }
    if (u.pathname === "/sitemap.html") {
      const stamp = mode === "sitemap-updated" ? "2026-12-10T00:00:00Z" : "2026-12-09T00:00:00Z";
      return new Response(
        `<!doctype html><html><head><meta name="last-updated" content="${stamp}"></head><body>${stamp}</body></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } }
      );
    }
    if (u.pathname === "/_WOOSH_/fonts/inter.woff2") {
      const body = mode === "sitemap-updated" ? "font-v2" : "font-v1";
      return new Response(body, { status: 200, headers: { "Content-Type": "font/woff2" } });
    }
    if (u.pathname === "/assets/hero.css") {
      const body = mode === "sitemap-updated" ? "body{color:green}" : "body{color:blue}";
      return new Response(body, { status: 200, headers: { "Content-Type": "text/css" } });
    }
    if (u.pathname === "/_WOOSH_/CMS/cms.js") {
      return new Response("export const booted = true;", { status: 200, headers: { "Content-Type": "application/javascript" } });
    }
    if (u.pathname === "/uncached-page.html") {
      return new Response("<h1>Dynamic</h1>", { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return new Response("<h1>Normal page</h1>", { status: 200 });
  });

  vm.runInNewContext(generatedSw, sandbox);

  const sendMessage = (data) =>
    new Promise((resolve) => {
      listeners.get("message")({
        data,
        ports: [{ postMessage: (msg) => resolve(msg) }],
        waitUntil: () => {},
      });
    });

  const runFetch = (urlStr) => {
    let promised = null;
    const waits = [];
    listeners.get("fetch")({
      request: new Request(urlStr),
      respondWith: (p) => {
        promised = p;
      },
      waitUntil: (p) => waits.push(p),
    });
    return { promised, waits };
  };

  // 1. Configure published-site prefix rules + precache URLs and warm initial cache
  const cfgRes = await sendMessage({
    type: "WOOSH_SW_CONFIGURE",
    config: {
      editModeActive: false,
      pathPrefixes: ["/_WOOSH_/fonts/", "/assets/"],
      precacheUrls: ["/_WOOSH_/fonts/inter.woff2"],
      checkIntervalMs: 300000,
      forceWarmPrecache: true,
    },
  });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.precacheInfo.count, 1);
  assert.equal(buckets.get("woosh-site-cache-v1").has("/_WOOSH_/fonts/inter.woff2"), true);

  // 2. Prefix match caches /assets/hero.css on first fetch and serves cache-first while offline
  const firstHeroEvt = runFetch("https://site.test/assets/hero.css");
  const firstHero = await firstHeroEvt.promised;
  assert.equal(await firstHero.text(), "body{color:blue}");
  assert.equal(buckets.get("woosh-site-cache-v1").has("/assets/hero.css"), true);
  await Promise.all(firstHeroEvt.waits);

  mode = "offline";
  netFetches = [];
  const cachedHeroEvt = runFetch("https://site.test/assets/hero.css");
  const cachedHero = await cachedHeroEvt.promised;
  await Promise.all(cachedHeroEvt.waits);
  assert.equal(cachedHero.status, 200);
  assert.equal(await cachedHero.text(), "body{color:blue}");
  assert.equal(netFetches.includes("/assets/hero.css"), false);
  // Subsequent fetch within the 5-minute interval skips redundant /sitemap.html checks
  assert.equal(netFetches.includes("/sitemap.html"), false);

  // 3. Detect sitemap.html change -> wipe & reload cache
  mode = "sitemap-updated";
  const updateCheck = await sendMessage({ type: "WOOSH_SW_CHECK_SITEMAP_NOW" });
  assert.equal(updateCheck.checked, true);
  assert.equal(updateCheck.refreshed, true);
  assert.equal(updateCheck.cleared, true);
  const refreshedFont = await (await runFetch("https://site.test/_WOOSH_/fonts/inter.woff2").promised).text();
  assert.equal(refreshedFont, "font-v2");

  // 4. Edit Mode: tombstones return 404 + editor shell falls back to woosh-editor-pwa-v1 offline
  await sendMessage({
    type: "WOOSH_SW_CONFIGURE",
    config: { editModeActive: true },
  });
  await sendMessage({
    type: "WOOSH_SW_SYNC_TOMBSTONES",
    tombstones: ["/deleted-page.html"],
  });
  const tombRes = await runFetch("https://site.test/deleted-page.html").promised;
  assert.equal(tombRes.status, 404);
  assert.equal(tombRes.headers.get("X-Woosh-Tombstone"), "1");

  const editorRes = await runFetch("https://site.test/_WOOSH_/CMS/cms.js").promised;
  assert.equal(editorRes.status, 200);
  mode = "offline";
  const offlineEditorRes = await runFetch("https://site.test/_WOOSH_/CMS/cms.js").promised;
  assert.equal(offlineEditorRes.status, 200);

  // 5. Bypass boundary check: /_woosh_health bypasses, /_woosh_health_check.html does NOT bypass
  const bypassed = runFetch("https://site.test/_woosh_health");
  assert.equal(bypassed.promised, null);

  const nonBypass = runFetch("https://site.test/_woosh_health_check.html");
  assert.ok(nonBypass.promised);
  const offlineRes = await nonBypass.promised;
  assert.equal(offlineRes.status, 503);
  assert.equal(offlineRes.headers.get("X-Woosh-Offline"), "1");
});

test("pageMesh syncSitemapIndexes retains lastSync when all index fetches fail and recovers on next sync", async () => {
  const prevFetch = globalThis.fetch;
  const prevDOMParser = globalThis.DOMParser;

  // Minimal DOMParser shim for <url><loc>...</loc></url>
  globalThis.DOMParser = class {
    parseFromString(xml) {
      const locs = Array.from(xml.matchAll(/<url>[\s\S]*?<loc>(.*?)<\/loc>[\s\S]*?(?:<lastmod>(.*?)<\/lastmod>)?[\s\S]*?<\/url>/g));
      return {
        querySelector: () => null,
        querySelectorAll: () =>
          locs.map((m) => ({
            querySelector: (tag) => {
              if (tag === "loc") return { textContent: m[1] };
              if (tag === "lastmod") return m[2] ? { textContent: m[2] } : null;
              return null;
            },
          })),
      };
    }
  };

  let failMode = true;
  globalThis.fetch = async (url) => {
    if (failMode) {
      return new Response("Down", { status: 503 });
    }
    return new Response(
      JSON.stringify({
        url: "/about.html",
        title: "About",
        terms: { about: { tf: 1, headings: [], positions: [0] } },
      }),
      { status: 200 }
    );
  };

  try {
    const db = new PageMeshDB();
    await db.setMeta({ key: "sync_state", lastSync: 123456 });
    const pagesMap = new Map();
    const xml = `<urlset><url><loc>/about.html</loc><lastmod>2026-01-01</lastmod></url></urlset>`;

    const failedSync = await syncSitemapIndexes({ db, pagesMap, sitemapXml: xml });
    assert.equal(failedSync.syncFailed, true);
    assert.equal(failedSync.timestamp, 123456);
    assert.equal((await db.getMeta("sync_state")).lastSync, 123456);

    failMode = false;
    const recoveredSync = await syncSitemapIndexes({ db, pagesMap, sitemapXml: xml });
    assert.equal(recoveredSync.syncFailed, false);
    assert.equal(recoveredSync.updated, 1);
    assert.ok(recoveredSync.timestamp > 123456);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.DOMParser = prevDOMParser;
  }
});

test("pageMesh co-locates _pm.json indexes by default and honors PM_INDEX_FOLDER_KEY and PM_INDEX_SUFFIX_KEY in localStorage", () => {
  assert.equal(DEFAULT_INDEX_SUFFIX, "_pm.json");
  assert.equal(PM_INDEX_FOLDER_KEY, "pagemesh-folder");
  assert.equal(PM_INDEX_SUFFIX_KEY, "pagemesh-suffix");

  const prevLocalStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  try {
    assert.equal(resolveIndexFolder(), "");
    assert.equal(resolveIndexSuffix(), "_pm.json");
    assert.equal(getIndexUrlForPage("/"), "/index_pm.json");
    assert.equal(getIndexUrlForPage("/about.html"), "/about.html_pm.json");
    assert.equal(getIndexUrlForPage("/docs/guide.html"), "/docs/guide.html_pm.json");
    assert.deepEqual(getCandidateIndexUrls("/about.html"), ["/about.html_pm.json"]);
    assert.deepEqual(getCandidateIndexUrls("/"), ["/index_pm.json", "/index.html_pm.json"]);

    globalThis.localStorage.setItem(PM_INDEX_FOLDER_KEY, "/custom-indexes/");
    globalThis.localStorage.setItem(PM_INDEX_SUFFIX_KEY, ".mesh.json");
    assert.equal(resolveIndexFolder(), "/custom-indexes");
    assert.equal(resolveIndexSuffix(), ".mesh.json");
    assert.equal(getIndexUrlForPage("/"), "/custom-indexes/index.mesh.json");
    assert.equal(getIndexUrlForPage("/about.html"), "/custom-indexes/about.html.mesh.json");
    assert.deepEqual(getCandidateIndexUrls("/about.html"), [
      "/custom-indexes/about.html.mesh.json",
      "/about.html.mesh.json",
    ]);
  } finally {
    globalThis.localStorage = prevLocalStorage;
  }
});

test("pageMesh syncSitemapIndexes forces refresh and updates sync_state when indexFolder or indexSuffix changes", async () => {
  const prevFetch = globalThis.fetch;
  const prevDOMParser = globalThis.DOMParser;

  globalThis.DOMParser = class {
    parseFromString(xml) {
      const locs = Array.from(xml.matchAll(/<url>[\s\S]*?<loc>(.*?)<\/loc>[\s\S]*?(?:<lastmod>(.*?)<\/lastmod>)?[\s\S]*?<\/url>/g));
      return {
        querySelector: () => null,
        querySelectorAll: () =>
          locs.map((m) => ({
            querySelector: (tag) => {
              if (tag === "loc") return { textContent: m[1] };
              if (tag === "lastmod") return m[2] ? { textContent: m[2] } : null;
              return null;
            },
          })),
      };
    }
  };

  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return new Response(
      JSON.stringify({
        url: "/about.html",
        title: `Loaded from ${url}`,
        terms: { about: { tf: 1, headings: [], positions: [0] } },
      }),
      { status: 200 }
    );
  };

  try {
    const db = new PageMeshDB();
    const pagesMap = new Map();
    const xml = `<urlset><url><loc>/about.html</loc><lastmod>2026-01-01</lastmod></url></urlset>`;

    const first = await syncSitemapIndexes({ db, pagesMap, sitemapXml: xml });
    assert.equal(first.updated, 1);
    assert.equal(requestedUrls[0], "/about.html_pm.json");
    assert.equal((await db.getMeta("sync_state")).indexFolder, "");
    assert.equal((await db.getMeta("sync_state")).indexSuffix, "_pm.json");

    // Switching indexFolder or indexSuffix should NOT skip based on cached lastmod; it must re-fetch
    const second = await syncSitemapIndexes({
      db,
      pagesMap,
      sitemapXml: xml,
      indexFolder: "/custom-indexes",
      indexSuffix: "_idx.json",
    });
    assert.equal(second.updated, 1);
    assert.equal(second.skipped, 0);
    assert.equal(requestedUrls[1], "/custom-indexes/about.html_idx.json");
    assert.equal((await db.getMeta("sync_state")).indexFolder, "/custom-indexes");
    assert.equal((await db.getMeta("sync_state")).indexSuffix, "_idx.json");
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.DOMParser = prevDOMParser;
  }
});

test("pageMesh deletePageIndex prunes DB/pagesMap and dispatches woosh:delete-file CustomEvent", async () => {
  const prevDocument = globalThis.document;
  const prevCustomEvent = globalThis.CustomEvent;
  const dispatched = [];

  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.composed = Boolean(init.composed);
      this.detail = init.detail || {};
    }
  };
  globalThis.document = {
    dispatchEvent(ev) {
      dispatched.push(ev);
      if (ev.type === "woosh:delete-file") {
        ev.detail.handled = true;
        ev.detail.waitUntil(
          Promise.resolve().then(() => {
            ev.detail.results.push({ deleted: true, path: ev.detail.path.replace(/^\//, ""), targets: ["opfs"] });
          })
        );
      }
      return true;
    },
  };

  try {
    const db = new PageMeshDB();
    const pagesMap = new Map();
    const pageA = {
      url: "/about.html",
      title: "About Us",
      terms: { about: { tf: 1, headings: [], positions: [0] } },
    };
    const pageB = {
      url: "/contact.html",
      title: "Contact",
      terms: { contact: { tf: 1, headings: [], positions: [0] } },
    };
    await db.savePagesAndRebuildInverted([pageA, pageB], { replaceAll: true });
    pagesMap.set(pageA.url, pageA);
    pagesMap.set(pageB.url, pageB);

    const res = await deletePageIndex({
      pageUrl: "/about.html",
      db,
      pagesMap,
    });

    assert.equal(res.indexPath, "/about.html_pm.json");
    assert.equal(res.handledByBus, true);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, "woosh:delete-file");
    assert.equal(dispatched[0].detail.path, "/about.html_pm.json");
    assert.equal(dispatched[0].detail.kind, "search-index");
    assert.equal(pagesMap.has("/about.html"), false);
    assert.equal(pagesMap.has("/contact.html"), true);
    assert.equal(await db.getPage("/about.html"), null);
    assert.equal((await db.getPage("/contact.html"))?.title, "Contact");
  } finally {
    globalThis.document = prevDocument;
    globalThis.CustomEvent = prevCustomEvent;
  }
});

test("canonicalizeUrlKey, PageMeshDB canonical lookup, and getNormalizedPageView cache invalidation", async () => {
  assert.equal(canonicalizeUrlKey("https://example.com/docs/guide/?q=1#intro"), "/docs/guide");
  assert.equal(canonicalizeUrlKey("/docs/guide/"), "/docs/guide");
  assert.equal(canonicalizeUrlKey("/"), "/");
  assert.equal(canonicalizeUrlKey("https://example.com/"), "/");

  const db = new PageMeshDB();
  const page = {
    url: "/docs/guide/",
    title: "Installation Guide",
    lastmod: "2026-01-01",
    terms: {
      install: { tf: 2, headings: ["h1"], positions: [0, 12] },
    },
  };
  await db.savePagesAndRebuildInverted([page], { replaceAll: true });

  const fetched = await db.getPage("https://example.com/docs/guide?ref=nav#top");
  assert.equal(fetched?.title, "Installation Guide");

  const view1 = getNormalizedPageView(page);
  const view2 = getNormalizedPageView(page);
  assert.equal(view1, view2);
  assert.equal(view1.title, "installation guide");
  assert.equal(view1.url, "/docs/guide/");

  page.lastmod = "2026-01-02";
  const view3 = getNormalizedPageView(page);
  assert.notEqual(view3, view1);

  page.title = "Updated Guide";
  const view4 = getNormalizedPageView(page);
  assert.notEqual(view4, view3);
  assert.equal(view4.title, "updated guide");
});

test("searchIndex honors AbortSignal and preserves per-page lang for snippet and highlighting", async () => {
  const db = new PageMeshDB();
  const pagesMap = new Map();
  const italianPage = {
    url: "/it/storia.html",
    title: "Architettura Contemporanea",
    lang: "it-IT",
    description: "Guida alle architetture moderne e storiche.",
    sections: [
      { heading: "Storia", text: "Guida alle architetture moderne e storiche." },
    ],
    terms: {
      architettura: { tf: 2, headings: ["h1"], positions: [0, 5] },
      contemporanea: { tf: 1, headings: ["h1"], positions: [1] },
    },
  };
  await db.savePagesAndRebuildInverted([italianPage], { replaceAll: true });
  pagesMap.set(italianPage.url, italianPage);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => searchIndex({ query: "architettura", db, pagesMap, lang: "en-US", signal: controller.signal }),
    (err) => err?.name === "AbortError"
  );

  const { results, queryWords, queryTokens } = await searchIndex({
    query: "architetture",
    db,
    pagesMap,
    lang: "en-US",
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].lang, "it-IT");

  const snippet = extractSnippet(italianPage, queryWords, queryTokens, "en-US");
  const highlighted = highlightMatches(snippet.text, queryWords, queryTokens, results[0].lang);
  assert.match(highlighted, /<mark class="pms-mark">architetture<\/mark>/i);
});

