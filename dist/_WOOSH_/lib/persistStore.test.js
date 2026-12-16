/**
 * @file persistStore.test.js
 * @description Unit tests for persistence preferences, pending changes ledger,
 * root Service Worker presence probing, and `/woosh-sw.js` code generation.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PERSIST_PREFS,
  loadPersistPrefs,
  savePersistPrefs,
  normalizePrecachePath,
  normalizeSiteRelativePath,
  inferChangeKind,
  getPendingChanges,
  recordPendingChange,
  removePendingChanges,
  clearPendingChanges,
  probeRootServiceWorkerScript,
  sanitizeArbitraryStoragePath,
  isLikelyBinaryPath,
  isLikelyBinaryData,
  SW_CACHE_CHECK_INTERVAL_MS,
  DEFAULT_SW_PATH_PREFIXES,
  loadSwCachePrefs,
  saveSwCachePrefs,
  normalizePathPrefixes,
  normalizePrecacheUrls,
  settlePublishedFiles,
  discardStagedFile,
  discardAllStagedFiles,
  saveRawLocalPayload,
  readRawLocalPayload,
  listLocalPayloadEntries,
} from "./persistStore.js";
import { DEFAULT_SW_OPTIONS, generateRootServiceWorkerScript } from "./swGenerator.js";

function createMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("normalizePrecachePath & normalizeSiteRelativePath normalize cleanly", () => {
  assert.equal(normalizePrecachePath(""), "/_WOOSH_/cached");
  assert.equal(normalizePrecachePath("_WOOSH_/cached/"), "/_WOOSH_/cached");
  assert.equal(normalizePrecachePath("/assets/fast///"), "/assets/fast");

  assert.equal(normalizeSiteRelativePath("/"), "index.html");
  assert.equal(normalizeSiteRelativePath("/blank/"), "blank/index.html");
  assert.equal(normalizeSiteRelativePath("/blank"), "blank/index.html");
  assert.equal(normalizeSiteRelativePath("/_WOOSH_/sitemap.html?v=1#top"), "_WOOSH_/sitemap.html");
});

test("persistPrefs defaults and save/load round-trip", () => {
  const storage = createMockStorage();
  assert.deepEqual(DEFAULT_PERSIST_PREFS, {
    useOpfs: true,
    useSwCache: false,
    useDownload: false,
    useFsApi: false,
    swPrecachePath: "/_WOOSH_/cached",
  });
  assert.deepEqual(loadPersistPrefs(storage), DEFAULT_PERSIST_PREFS);

  const saved = savePersistPrefs(
    {
      useOpfs: true,
      useSwCache: true,
      useDownload: true,
      useFsApi: false,
      swPrecachePath: "custom/cache/",
    },
    storage
  );

  assert.deepEqual(saved, {
    useOpfs: true,
    useSwCache: true,
    useDownload: true,
    useFsApi: false,
    swPrecachePath: "/custom/cache",
  });
  assert.deepEqual(loadPersistPrefs(storage), saved);
});

test("pendingChanges tracks page + dependent artifacts, deduplicates, and partially clears", async () => {
  const storage = createMockStorage();
  assert.equal(getPendingChanges(storage).length, 0);

  recordPendingChange({ path: "/blank/index.html", content: "<h1>Blank</h1>", targets: ["opfs"] }, storage);
  recordPendingChange({ path: "/_WOOSH_/sitemap.html", content: "<html>sitemap</html>", targets: ["opfs"] }, storage);
  recordPendingChange({ path: "/sitemap.xml", content: "<urlset/>", targets: ["opfs"] }, storage);
  recordPendingChange({ path: "/feed.xml", content: "<feed/>", targets: ["opfs"] }, storage);
  recordPendingChange({ path: "blank/index.html", content: "<h1>Updated Blank</h1>", targets: ["opfs", "sw-cache"] }, storage);

  const items = getPendingChanges(storage);
  assert.equal(items.length, 4);
  const byPath = new Map(items.map((i) => [i.path, i]));
  assert.equal(byPath.get("blank/index.html").kind, "page");
  assert.deepEqual(byPath.get("blank/index.html").targets, ["opfs", "sw-cache"]);
  assert.equal(byPath.get("_WOOSH_/sitemap.html").kind, "sitemap");
  assert.equal(byPath.get("sitemap.xml").kind, "sitemap-xml");
  assert.equal(byPath.get("feed.xml").kind, "feed");
  assert.equal(inferChangeKind("/index_pm.json"), "search-index");
  assert.equal(inferChangeKind("/about.html_pm.json"), "search-index");
  assert.equal(inferChangeKind("/pagemesh-indexes/index.json"), "search-index");
  assert.equal(inferChangeKind("/pagemesh-indexes/blank/index.html-pagemesh.json"), "search-index");
  assert.equal(inferChangeKind("/indexes/blank/index.html-pagemesh.json"), "search-index");

  await removePendingChanges(["blank/index.html", "sitemap.xml"], storage);
  const remaining = getPendingChanges(storage);
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((i) => i.path === "_WOOSH_/sitemap.html"));
  assert.ok(remaining.some((i) => i.path === "feed.xml"));

  await clearPendingChanges(storage);
  assert.equal(getPendingChanges(storage).length, 0);
});

test("generateRootServiceWorkerScript builds valid prefix-cached root SW without Express or header assumptions", () => {
  const defaultScript = generateRootServiceWorkerScript();
  assert.match(defaultScript, /@file woosh-sw\.js/);
  assert.match(defaultScript, /"checkIntervalMs": 300000/);
  assert.match(defaultScript, /"\/_WOOSH_\/fonts\/"/);
  assert.match(defaultScript, /"\/_WOOSH_\/site\/assets\/"/);
  assert.match(defaultScript, /"sitemapUrl": "\/sitemap\.html"/);
  assert.doesNotMatch(defaultScript, /Express/);
  assert.doesNotMatch(defaultScript, /Service-Worker-Allowed/);

  const customScript = generateRootServiceWorkerScript({
    editModeActive: true,
    pathPrefixes: ["assets/", "/media/hero/"],
    precacheUrls: ["/", "/about.html"],
    checkIntervalMs: 300000,
  });
  assert.match(customScript, /"editModeActive": true/);
  assert.match(customScript, /"\/assets\/"/);
  assert.match(customScript, /"\/media\/hero\/"/);
  assert.match(customScript, /"\/about\.html"/);
  assert.deepEqual(DEFAULT_SW_OPTIONS, {
    editModeActive: false,
    pathPrefixes: ["/_WOOSH_/fonts/", "/_WOOSH_/site/assets/"],
    precacheUrls: [],
    checkIntervalMs: 300000,
  });
});

test("loadSwCachePrefs, saveSwCachePrefs, and staged settlement clean up published/discarded entries", async () => {
  const storage = createMockStorage();
  const initial = loadSwCachePrefs(storage);
  assert.deepEqual(initial.pathPrefixes, [...DEFAULT_SW_PATH_PREFIXES]);
  assert.deepEqual(initial.precacheUrls, []);
  assert.equal(initial.checkIntervalMs, SW_CACHE_CHECK_INTERVAL_MS);

  const saved = saveSwCachePrefs(
    {
      pathPrefixes: "blog/\n/assets/2026/\n../bad",
      precacheUrls: ["/", "/about.html", "https://evil.example/x"],
    },
    storage
  );
  assert.deepEqual(saved.pathPrefixes, ["/blog/", "/assets/2026/"]);
  assert.deepEqual(saved.precacheUrls, ["/", "/about.html"]);
  assert.deepEqual(loadSwCachePrefs(storage), saved);
  assert.deepEqual(normalizePathPrefixes(["/a/", "https://skip.test/x", "b/"]), ["/a/", "/b/"]);
  assert.deepEqual(normalizePrecacheUrls("/index.html\n/feed.xml"), ["/index.html", "/feed.xml"]);

  // Verify discard and publish settlement clean pending ledger
  const prevLocal = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    recordPendingChange({ path: "/about.html", content: "<h1>1</h1>", targets: ["opfs"] }, storage);
    recordPendingChange({ path: "/contact.html", content: "<h1>2</h1>", targets: ["opfs"] }, storage);
    await discardStagedFile("/about.html");
    assert.deepEqual(
      getPendingChanges(storage).map((c) => c.path),
      ["contact.html"]
    );

    await settlePublishedFiles(["contact.html"]);
    assert.equal(getPendingChanges(storage).length, 0);

    recordPendingChange({ path: "/extra.html", content: "<h1>3</h1>", targets: ["opfs"] }, storage);
    await discardAllStagedFiles();
    assert.equal(getPendingChanges(storage).length, 0);
  } finally {
    globalThis.localStorage = prevLocal;
  }
});

test("probeRootServiceWorkerScript handles missing and existing /woosh-sw.js cleanly", async () => {
  const present = await probeRootServiceWorkerScript(async () => ({ ok: true, status: 200 }));
  assert.deepEqual(present, { exists: true, status: 200 });

  const missing = await probeRootServiceWorkerScript(async () => ({ ok: false, status: 404 }));
  assert.deepEqual(missing, { exists: false, status: 404 });

  const errored = await probeRootServiceWorkerScript(async () => {
    throw new Error("network down");
  });
  assert.deepEqual(errored, { exists: false });
});

test("sanitizeArbitraryStoragePath permits root dotfiles and extensionless files while blocking traversal", () => {
  assert.deepEqual(sanitizeArbitraryStoragePath("/.htaccess"), {
    ok: true,
    path: "/.htaccess",
    relPath: ".htaccess",
    segments: [".htaccess"],
  });
  assert.deepEqual(sanitizeArbitraryStoragePath("CNAME"), {
    ok: true,
    path: "/CNAME",
    relPath: "CNAME",
    segments: ["CNAME"],
  });
  assert.deepEqual(sanitizeArbitraryStoragePath("/.well-known/security.txt?v=1"), {
    ok: true,
    path: "/.well-known/security.txt",
    relPath: ".well-known/security.txt",
    segments: [".well-known", "security.txt"],
  });

  assert.equal(sanitizeArbitraryStoragePath("").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("/").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("../../etc/passwd").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("/.git/config").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("/node_modules/pkg/a.js").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("https://evil.com/x.html").ok, false);
  assert.equal(sanitizeArbitraryStoragePath("bad\\path.txt").ok, false);
});

test("isLikelyBinaryPath & isLikelyBinaryData classify binary vs text reliably", () => {
  assert.equal(isLikelyBinaryPath("/img/logo.png"), true);
  assert.equal(isLikelyBinaryPath("/fonts/type.woff2"), true);
  assert.equal(isLikelyBinaryPath("/docs/book.pdf"), true);
  assert.equal(isLikelyBinaryPath("/.htaccess"), false);
  assert.equal(isLikelyBinaryPath("/CNAME"), false);
  assert.equal(isLikelyBinaryPath("/assets/icon.svg"), false);

  assert.equal(isLikelyBinaryData(new Uint8Array([0x41, 0x00, 0x42]), "/unknown"), true);
  assert.equal(isLikelyBinaryData(new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]), "/CNAME", "text/plain"), false);
  assert.equal(isLikelyBinaryData(null, "/blob", "image/webp"), true);
});

test("saveRawLocalPayload, readRawLocalPayload, and listLocalPayloadEntries preserve raw keys", async () => {
  await saveRawLocalPayload("/CNAME", "example.net\n");
  await saveRawLocalPayload("/.nojekyll", "");

  const cname = await readRawLocalPayload("/CNAME");
  assert.equal(cname.ok, true);
  assert.equal(cname.path, "/CNAME");
  assert.equal(cname.text, "example.net\n");

  const entries = await listLocalPayloadEntries();
  assert.ok(entries.some((e) => e.path === "/CNAME"));
  assert.ok(entries.some((e) => e.path === "/.nojekyll"));

  const missing = await readRawLocalPayload("/nonexistent-key.txt");
  assert.equal(missing.ok, false);
});

