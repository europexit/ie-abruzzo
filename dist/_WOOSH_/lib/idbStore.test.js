/**
 * @file idbStore.test.js
 * @description Unit tests for IndexedDB client persistence (`woosh-client-db`),
 * per-page Undo/Redo history, OPFS staging baseline metadata, line diffing,
 * and dynamic Editor PWA manifest generation.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  WOOSH_IDB_NAME,
  IDB_STORES,
  resetIdbMemoryFallbackForTests,
  normalizeUndoPageKey,
  normalizeStagingPath,
  saveIdbSiteConfig,
  getIdbSiteConfig,
  clearIdbSiteConfig,
  saveIdbSiteStructure,
  getIdbSiteStructure,
  clearIdbSiteStructure,
  getIdbPageHistory,
  saveIdbPageHistory,
  listAllIdbPageHistories,
  pruneIdbHistory,
  clearAllIdbHistory,
  getStagingMeta,
  putStagingMeta,
  deleteStagingMeta,
  listAllStagingMeta,
  clearAllStagingMeta,
  computeLineDiff,
} from "./idbStore.js";

import {
  buildEditorManifestObject,
  getEditorShellUrls,
} from "../CMS/lib/pwaManager.js";

function createMockIndexedDb() {
  const stores = new Map();
  const keyPaths = {
    [IDB_STORES.SITE_CONFIG]: "id",
    [IDB_STORES.SITE_STRUCTURE]: "id",
    [IDB_STORES.UNDO_HISTORY]: "path",
    [IDB_STORES.STAGING_META]: "path",
  };

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name),
    },
    createObjectStore(name) {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    close() {},
    transaction(storeName) {
      if (!stores.has(storeName)) stores.set(storeName, new Map());
      const storeMap = stores.get(storeName);
      const tx = {
        oncomplete: null,
        onerror: null,
        objectStore() {
          return {
            get(key) {
              const req = { result: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = storeMap.has(key) ? structuredClone(storeMap.get(key)) : undefined;
                req.onsuccess?.();
                tx.oncomplete?.();
              });
              return req;
            },
            put(val) {
              const keyField = keyPaths[storeName] || "id";
              storeMap.set(val[keyField], structuredClone(val));
              queueMicrotask(() => tx.oncomplete?.());
            },
            delete(key) {
              storeMap.delete(key);
              queueMicrotask(() => tx.oncomplete?.());
            },
            clear() {
              storeMap.clear();
              queueMicrotask(() => tx.oncomplete?.());
            },
            getAll() {
              const req = { result: [], onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = Array.from(storeMap.values()).map((v) => structuredClone(v));
                req.onsuccess?.();
                tx.oncomplete?.();
              });
              return req;
            },
          };
        },
      };
      return tx;
    },
  };

  return {
    stores,
    indexedDB: {
      open(name) {
        assert.equal(name, WOOSH_IDB_NAME);
        const req = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        queueMicrotask(() => {
          req.onupgradeneeded?.({ target: { result: db } });
          req.onsuccess?.({ target: { result: db } });
        });
        return req;
      },
    },
  };
}

test("normalizeUndoPageKey and normalizeStagingPath canonicalize page routes cleanly", () => {
  assert.equal(normalizeUndoPageKey("/"), "/index.html");
  assert.equal(normalizeUndoPageKey("/index.html?edit=1#top"), "/index.html");
  assert.equal(normalizeUndoPageKey("/about"), "/about/index.html");
  assert.equal(normalizeUndoPageKey("/docs/guide.html"), "/docs/guide.html");

  assert.equal(normalizeStagingPath("/"), "index.html");
  assert.equal(normalizeStagingPath("/CNAME"), "CNAME");
  assert.equal(normalizeStagingPath("/assets/2026/photo.png?v=1"), "assets/2026/photo.png");
});

test("saveIdbSiteConfig and saveIdbSiteStructure persist offline config and structure with mock IndexedDB", async () => {
  const prevIdb = globalThis.indexedDB;
  const mock = createMockIndexedDb();
  globalThis.indexedDB = mock.indexedDB;
  resetIdbMemoryFallbackForTests();

  try {
    const okCfg = await saveIdbSiteConfig({
      config: { name: { title: "Offline Site" }, systemFolder: "_WOOSH_", sitemap: { path: "/sitemap.html" } },
      sourcePath: "/sitemap.html",
      sitemapHtml: "<html><title>Offline</title></html>",
    });
    assert.equal(okCfg, true);

    const readCfg = await getIdbSiteConfig();
    assert.equal(readCfg.config.name.title, "Offline Site");
    assert.equal(readCfg.sourcePath, "/sitemap.html");
    assert.equal(readCfg.sitemapHtml, "<html><title>Offline</title></html>");

    // Direct unwrapped config object call also supported
    await saveIdbSiteConfig({ name: { title: "Direct Config" }, sitemap: { path: "/nav.html" } });
    const readDirect = await getIdbSiteConfig();
    assert.equal(readDirect.config.name.title, "Direct Config");
    assert.equal(readDirect.sourcePath, "/nav.html");

    await saveIdbSiteStructure({
      sitemapPath: "/sitemap.html",
      active: [{ loc: "/index.html", title: "Home" }, { loc: "/about.html", title: "About" }],
      drafts: [{ loc: "/draft.html", title: "Draft" }],
    });
    const struct = await getIdbSiteStructure();
    assert.equal(struct.active.length, 2);
    assert.equal(struct.drafts.length, 1);
    assert.deepEqual(struct.allPaths, ["/index.html", "/about.html", "/draft.html"]);
    assert.equal(struct.pagesMap["/about.html"].title, "About");

    await clearIdbSiteConfig();
    await clearIdbSiteStructure();
    assert.equal(await getIdbSiteConfig(), null);
    assert.equal(await getIdbSiteStructure(), null);
  } finally {
    globalThis.indexedDB = prevIdb;
    resetIdbMemoryFallbackForTests();
  }
});

test("per-page IndexedDB Undo/Redo history isolates pages, prunes expired entries, and clears cleanly", async () => {
  const prevIdb = globalThis.indexedDB;
  const mock = createMockIndexedDb();
  globalThis.indexedDB = mock.indexedDB;
  resetIdbMemoryFallbackForTests();

  try {
    const now = Date.now();
    await saveIdbPageHistory("/index.html", {
      undoStack: [
        { state: { html: "<main>old</main>" }, timestamp: now - 10_000_000, size: 17 },
        { state: { html: "<main>recent</main>" }, timestamp: now - 1_000, size: 20 },
      ],
      redoStack: [{ state: { html: "<main>future</main>" }, timestamp: now - 500, size: 20 }],
      versions: [{ id: "v1", name: "Draft 1", state: { html: "<main>v1</main>" }, timestamp: now - 1_000 }],
    });
    await saveIdbPageHistory("/about/", {
      undoStack: [{ state: { html: "<main>about</main>" }, timestamp: now - 20_000_000, size: 19 }],
      redoStack: [],
      versions: [],
    });

    // Querying "/" hits the exact same "/index.html" key
    const homeHist = await getIdbPageHistory("/");
    assert.equal(homeHist.undoStack.length, 2);
    assert.equal(homeHist.redoStack.length, 1);
    assert.equal(homeHist.versions.length, 1);

    const aboutHist = await getIdbPageHistory("/about");
    assert.equal(aboutHist.path, "/about/index.html");
    assert.equal(aboutHist.undoStack.length, 1);

    // Prune older than 1 hour removes expired entries on /index.html and deletes empty /about/index.html
    const removed = await pruneIdbHistory(3_600_000);
    assert.equal(removed, 2);

    const remainingHome = await getIdbPageHistory("/");
    assert.equal(remainingHome.undoStack.length, 1);
    assert.equal(remainingHome.undoStack[0].state.html, "<main>recent</main>");

    const allRows = await listAllIdbPageHistories();
    assert.equal(allRows.length, 1);
    assert.equal(allRows[0].path, "/index.html");

    const clearedCount = await clearAllIdbHistory();
    assert.equal(clearedCount, 1);
    assert.equal((await listAllIdbPageHistories()).length, 0);
  } finally {
    globalThis.indexedDB = prevIdb;
    resetIdbMemoryFallbackForTests();
  }
});

test("stagingMeta CRUD and computeLineDiff inspect added/removed/equal/skip lines accurately", async () => {
  resetIdbMemoryFallbackForTests();

  await putStagingMeta({
    path: "/about.html",
    status: "modified",
    size: 512,
    baselineText: "<h1>Old</h1>",
    baselineLoaded: true,
    updatedAt: 100,
  });
  await putStagingMeta({
    path: "/assets/2026/hero.png",
    status: "uploaded",
    isBinary: true,
    contentType: "image/png",
    size: 4096,
    updatedAt: 200,
  });

  const all = await listAllStagingMeta();
  assert.equal(all.length, 2);
  assert.equal(all[0].path, "assets/2026/hero.png");
  assert.equal((await getStagingMeta("/about.html")).baselineText, "<h1>Old</h1>");

  await deleteStagingMeta("/about.html");
  assert.equal(await getStagingMeta("/about.html"), null);
  await clearAllStagingMeta();
  assert.equal((await listAllStagingMeta()).length, 0);

  // Diff identical strings
  const identical = computeLineDiff("a\nb\nc", "a\nb\nc");
  assert.equal(identical.identical, true);
  assert.equal(identical.lines.length, 0);

  // Diff with skipped context lines + additions + deletions
  const baseline = Array.from({ length: 15 }, (_, i) => `line-${i + 1}`).join("\n");
  const stagedLines = baseline.split("\n");
  stagedLines[7] = "line-8-modified";
  stagedLines.splice(8, 0, "line-8b-inserted");
  const diff = computeLineDiff(baseline, stagedLines.join("\n"), { contextLines: 1 });
  assert.equal(diff.identical, false);
  assert.equal(diff.removedLines, 1);
  assert.equal(diff.addedLines, 2);
  assert.ok(diff.lines.some((l) => l.type === "skip"));
  assert.ok(diff.lines.some((l) => l.type === "del" && l.text === "line-8"));
  assert.ok(diff.lines.some((l) => l.type === "add" && l.text === "line-8-modified"));
  assert.ok(diff.lines.some((l) => l.type === "add" && l.text === "line-8b-inserted"));
});

test("buildEditorManifestObject & getEditorShellUrls build root-scoped installable Editor PWA manifest", () => {
  const manifest = buildEditorManifestObject({
    origin: "https://example.test",
    systemRoot: "/_WOOSH_",
  });
  assert.equal(manifest.id, "https://example.test/?woosh_editor=1");
  assert.equal(manifest.start_url, "https://example.test/?woosh_editor=1");
  assert.equal(manifest.scope, "https://example.test/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.icons.length, 3);
  assert.equal(manifest.icons[0].src, "https://example.test/_WOOSH_/CMS/icons/pwa-192x192.png");
  assert.equal(manifest.icons[2].purpose, "maskable");

  const relativeFallback = buildEditorManifestObject({
    origin: "",
    systemRoot: "/_WOOSH_",
  });
  assert.equal(relativeFallback.start_url, "/?woosh_editor=1");
  assert.equal(relativeFallback.scope, "/");

  const shellUrls = getEditorShellUrls("/_WOOSH_");
  assert.ok(shellUrls.includes("/?woosh_editor=1"));
  assert.ok(shellUrls.includes("/_WOOSH_/CMS/cms.js"));
  assert.ok(shellUrls.includes("/_WOOSH_/CMS/fs-publish.html"));
  assert.ok(shellUrls.includes("/_WOOSH_/CMS/icons/pwa-192x192.png"));
});
