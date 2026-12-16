import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PLUGIN_PREFS_KEY,
  PLUGIN_TIERS,
  PLUGIN_CATALOG,
  getPluginCatalog,
  getPluginById,
  getPluginPrefs,
  isPluginEnabled,
  setPluginEnabled,
  resetPluginPrefs,
  resolveEnabledCatalogPlugins,
  validatePluginManifest,
} from "./pluginManager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WOOSH_ROOT = path.resolve(__dirname, "..");

function createMockStorage(initial = {}) {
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

test("PLUGIN_CATALOG covers engine, vanilla, woosh, and cms tiers cleanly", () => {
  assert.deepEqual([...PLUGIN_TIERS], ["engine", "vanilla", "woosh", "cms"]);
  assert.equal(getPluginCatalog("engine").length, 1);
  assert.equal(getPluginCatalog("vanilla").length, 15);
  assert.equal(getPluginCatalog("woosh").length, 7);
  assert.equal(getPluginCatalog("cms").length, 13);
  assert.equal(PLUGIN_CATALOG.length, 36);

  const ids = new Set(PLUGIN_CATALOG.map((p) => p.id));
  assert.equal(ids.size, PLUGIN_CATALOG.length);
});

test("Core engine toolbar cannot be disabled and is stripped from corrupted prefs", () => {
  const storage = createMockStorage({
    [PLUGIN_PREFS_KEY]: JSON.stringify({
      disabledIds: ["cms-woosh-engine", "cms-sitemap-editor", "non-existent"],
    }),
  });

  const prefs = getPluginPrefs(storage);
  assert.deepEqual(prefs.disabledIds, ["cms-sitemap-editor"]);
  assert.equal(isPluginEnabled("cms-woosh-engine", storage), true);
  assert.equal(isPluginEnabled("cms-sitemap-editor", storage), false);

  const deny = setPluginEnabled("cms-woosh-engine", false, storage);
  assert.equal(deny.ok, false);
  assert.equal(isPluginEnabled("cms-woosh-engine", storage), true);
});

test("setPluginEnabled, resolveEnabledCatalogPlugins, and resetPluginPrefs persist cleanly", () => {
  const storage = createMockStorage();
  assert.equal(resolveEnabledCatalogPlugins("cms", storage).length, 13);

  const res = setPluginEnabled("cms-ai-panel", false, storage);
  assert.equal(res.ok, true);
  assert.equal(res.enabled, false);
  assert.equal(isPluginEnabled("cms-ai-panel", storage), false);
  assert.equal(resolveEnabledCatalogPlugins("cms", storage).length, 12);

  const raw = JSON.parse(storage.getItem(PLUGIN_PREFS_KEY));
  assert.deepEqual(raw.disabledIds, ["cms-ai-panel"]);

  resetPluginPrefs(storage);
  assert.equal(storage.getItem(PLUGIN_PREFS_KEY), null);
  assert.equal(isPluginEnabled("cms-ai-panel", storage), true);
  assert.equal(resolveEnabledCatalogPlugins("cms", storage).length, 13);
});

test("All 35 folder-packaged plugins ship code, index.js, valid plugin.json, README.md, and tests", () => {
  const folderPlugins = PLUGIN_CATALOG.filter((p) => p.hasFolder !== false);
  assert.equal(folderPlugins.length, 35);

  for (const entry of folderPlugins) {
    const entryPath = path.join(WOOSH_ROOT, entry.entry);
    const folderDir = path.dirname(entryPath);
    const indexPath = path.join(folderDir, "index.js");
    const manifestPath = path.join(folderDir, "plugin.json");
    const readmePath = path.join(WOOSH_ROOT, entry.readme);
    const testPath = path.join(WOOSH_ROOT, entry.test);

    assert.equal(fs.existsSync(entryPath), true, `Missing module file: ${entry.entry}`);
    assert.equal(fs.existsSync(indexPath), true, `Missing index.js in ${folderDir}`);
    assert.equal(fs.existsSync(manifestPath), true, `Missing plugin.json in ${folderDir}`);
    assert.equal(fs.existsSync(readmePath), true, `Missing README.md: ${entry.readme}`);
    assert.equal(fs.existsSync(testPath), true, `Missing test file: ${entry.test}`);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const validation = validatePluginManifest(manifest);
    assert.equal(
      validation.ok,
      true,
      `Invalid plugin.json for ${entry.id}: ${validation.errors.join("; ")}`
    );
    assert.equal(manifest.id, entry.id);
    assert.equal(manifest.tier, entry.tier);
    assert.equal(manifest.entry, entry.entry);
    assert.equal(manifest.readme, entry.readme);
    assert.equal(manifest.test, entry.test);
  }
});

test("Vanilla plugins remain zero-dependency with no engine or _WOOSH_/lib imports", () => {
  const vanillaEntries = getPluginCatalog("vanilla");
  for (const entry of vanillaEntries) {
    const folderDir = path.dirname(path.join(WOOSH_ROOT, entry.entry));
    const files = fs.readdirSync(folderDir).filter((f) => f.endsWith(".js"));
    for (const file of files) {
      const code = fs.readFileSync(path.join(folderDir, file), "utf8");
      assert.equal(
        /(?:from\s+["'][^"']*(?:engine\/|WooshBaseEngine|_WOOSH_\/lib|\.\.\/lib\/))/i.test(code),
        false,
        `Vanilla plugin ${entry.id}/${file} must not import engine or _WOOSH_/lib`
      );
    }
  }
});

test("getPluginById returns null for unknown IDs", () => {
  assert.equal(getPluginById("unknown-plugin"), null);
  assert.equal(getPluginById("vanilla-seo-auditor")?.tagName, "seo-auditor");
});
