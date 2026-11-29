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
  assert.equal(inferChangeKind("/indexes/blank/index.html-pagemesh.json"), "search-index");

  await removePendingChanges(["blank/index.html", "sitemap.xml"], storage);
  const remaining = getPendingChanges(storage);
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((i) => i.path === "_WOOSH_/sitemap.html"));
  assert.ok(remaining.some((i) => i.path === "feed.xml"));

  await clearPendingChanges(storage);
  assert.equal(getPendingChanges(storage).length, 0);
});

test("generateRootServiceWorkerScript builds valid root-scoped SW without Express or header assumptions", () => {
  const defaultScript = generateRootServiceWorkerScript();
  assert.match(defaultScript, /@file woosh-sw\.js/);
  assert.match(defaultScript, /swPrecachePath": "\/_WOOSH_\/cached"/);
  assert.doesNotMatch(defaultScript, /Express/);
  assert.doesNotMatch(defaultScript, /Service-Worker-Allowed/);

  const customScript = generateRootServiceWorkerScript({
    useOpfs: true,
    useSwCache: false,
    swPrecachePath: "assets/fast/",
  });
  assert.match(customScript, /"useOpfs": true/);
  assert.match(customScript, /"useSwCache": false/);
  assert.match(customScript, /"swPrecachePath": "\/assets\/fast"/);
  assert.deepEqual(DEFAULT_SW_OPTIONS, {
    useOpfs: false,
    useSwCache: false,
    swPrecachePath: "/_WOOSH_/cached",
  });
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
