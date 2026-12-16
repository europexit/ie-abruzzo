import test from "node:test";
import assert from "node:assert/strict";

import {
  CF_KV_LIMIT_BYTES,
  IMAGE_WARNING_BYTES,
  buildAssetTargetPath,
  computeAssetPersistenceState,
  evaluateAssetWarnings,
  getDefaultAssetDir,
  getEnabledAssetTargets,
  inferAssetContentType,
  isImageAsset,
  isTraditionalWebExtension,
  normalizeAssetFolder,
  sanitizeAssetFilename,
} from "./assetUploaderCore.js";
import { loadCfWorkerPrefs, saveCfWorkerPrefs } from "./cfWorkerAuth.js";
import { getWooshLocalStore } from "../../lib/nsstore.js";

test("getDefaultAssetDir returns /assets/<year>/ for toolbar and edited file folder for block-editor", () => {
  const fixedDate = new Date("2026-08-15T12:00:00Z");
  assert.equal(getDefaultAssetDir("toolbar", "/notizie/post.html", fixedDate), "/assets/2026/");

  assert.equal(getDefaultAssetDir("block-editor", "/", fixedDate), "/");
  assert.equal(getDefaultAssetDir("block-editor", "/index.html", fixedDate), "/");
  assert.equal(getDefaultAssetDir("block-editor", "/notizie/", fixedDate), "/notizie/");
  assert.equal(getDefaultAssetDir("block-editor", "/notizie/article.html", fixedDate), "/notizie/");
  assert.equal(getDefaultAssetDir("block-editor", "/notizie", fixedDate), "/notizie/");
  assert.equal(getDefaultAssetDir("block-editor", "/blog/2026/entry.htm?edit=1#top", fixedDate), "/blog/2026/");
});

test("normalizeAssetFolder, sanitizeAssetFilename, and buildAssetTargetPath handle valid & unsafe paths", () => {
  assert.deepEqual(normalizeAssetFolder(""), { ok: true, dir: "/" });
  assert.deepEqual(normalizeAssetFolder("assets/2026"), { ok: true, dir: "/assets/2026/" });
  assert.deepEqual(normalizeAssetFolder("/blog/media/"), { ok: true, dir: "/blog/media/" });

  assert.equal(normalizeAssetFolder("../secret").ok, false);
  assert.equal(normalizeAssetFolder("/assets/..\\evil").ok, false);
  assert.equal(normalizeAssetFolder("/.git/hooks").ok, false);
  assert.equal(normalizeAssetFolder("/_woosh_publish/test").ok, false);

  assert.deepEqual(sanitizeAssetFilename("hero-banner.webp"), {
    ok: true,
    filename: "hero-banner.webp",
  });
  assert.deepEqual(sanitizeAssetFilename("README"), {
    ok: true,
    filename: "README",
  });
  assert.equal(sanitizeAssetFilename("sub/file.png").ok, false);
  assert.equal(sanitizeAssetFilename("..").ok, false);
  assert.equal(sanitizeAssetFilename(".env").ok, false);

  assert.deepEqual(buildAssetTargetPath("/assets/2026", "README"), {
    ok: true,
    uri: "/assets/2026/README",
    siteRelPath: "assets/2026/README",
    dir: "/assets/2026/",
    filename: "README",
  });
});

test("extension and MIME checks distinguish traditional web markup/media from unusual types", () => {
  for (const ext of ["html", "htm", "css", "js", "svg", "png", "jpg", "webp", "avif", "woff2", "pdf", "mp4", "mp3", "json", "xml"]) {
    assert.equal(isTraditionalWebExtension(ext), true, `Expected .${ext} to be traditional`);
  }
  for (const ext of ["exe", "bin", "psd", "mkv", "sketch", "tar", "docx", ""]) {
    assert.equal(isTraditionalWebExtension(ext), false, `Expected "${ext}" to warn`);
  }

  assert.equal(isImageAsset("photo.webp", ""), true);
  assert.equal(isImageAsset("graphic.svg", "image/svg+xml"), true);
  assert.equal(isImageAsset("custom", "image/x-custom"), true);
  assert.equal(isImageAsset("manual.pdf", "application/pdf"), false);

  assert.equal(inferAssetContentType("/assets/2026/photo.webp"), "image/webp");
  assert.equal(inferAssetContentType("/assets/2026/unknown.bin", ""), "application/octet-stream");
});

test("evaluateAssetWarnings warns on non-standard extensions, >5 MiB images, and >CF KV non-images", () => {
  // Traditional image within 5 MiB -> zero warnings
  assert.deepEqual(
    evaluateAssetWarnings({ filename: "hero.webp", size: IMAGE_WARNING_BYTES, mimeType: "image/webp" }),
    []
  );

  // Image just over 5 MiB -> IMAGE_TOO_LARGE only
  const largeImgWarnings = evaluateAssetWarnings({
    filename: "hero.png",
    size: IMAGE_WARNING_BYTES + 1,
    mimeType: "image/png",
  });
  assert.deepEqual(
    largeImgWarnings.map((w) => w.code),
    ["IMAGE_TOO_LARGE"]
  );

  // Non-image video/PDF over 5 MiB but within 25 MiB KV limit -> zero warnings
  assert.deepEqual(
    evaluateAssetWarnings({ filename: "handbook.pdf", size: 12 * 1024 * 1024, mimeType: "application/pdf" }),
    []
  );
  assert.deepEqual(
    evaluateAssetWarnings({ filename: "clip.mp4", size: CF_KV_LIMIT_BYTES, mimeType: "video/mp4" }),
    []
  );

  // Non-image exceeding 25 MiB CF KV cap -> CF_KV_LIMIT_EXCEEDED
  const largePdfWarnings = evaluateAssetWarnings({
    filename: "archive.pdf",
    size: CF_KV_LIMIT_BYTES + 1,
    mimeType: "application/pdf",
  });
  assert.deepEqual(
    largePdfWarnings.map((w) => w.code),
    ["CF_KV_LIMIT_EXCEEDED"]
  );

  // Non-standard extension & exceeding CF KV cap -> both warnings
  const rawBlobWarnings = evaluateAssetWarnings({
    filename: "backup.tar.gz",
    size: CF_KV_LIMIT_BYTES + 1024,
    mimeType: "application/gzip",
  });
  assert.deepEqual(
    rawBlobWarnings.map((w) => w.code),
    ["NON_STANDARD_EXTENSION", "CF_KV_LIMIT_EXCEEDED"]
  );
});

test("computeAssetPersistenceState enables OPFS staging by default alongside optional FS API, Git, and CF API", () => {
  // Explicitly disabled OPFS + no dirHandle/remotes -> zero active targets
  const emptyState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: true, useOpfs: false, useSwCache: false, useDownload: false },
    dirHandle: null,
    gitPrefs: { enabled: false, endpoint: "" },
    cfPrefs: { endpoint: "" },
    cfKeypairInfo: null,
  });
  assert.equal(emptyState.hasAnyActive, false);
  assert.deepEqual(emptyState.activeIds, []);
  assert.equal(emptyState.targets.opfs.enabled, false);
  assert.equal(emptyState.targets.opfs.available, false);

  // Omitted persistence & worker prefs -> OPFS staging only, zero publishing targets enabled
  const omittedDefaults = computeAssetPersistenceState({
    dirHandle: { name: "ignored-until-fs-enabled" },
    opfsSupported: true,
  });
  assert.equal(omittedDefaults.hasAnyActive, true);
  assert.deepEqual(omittedDefaults.activeIds, ["opfs"]);
  assert.equal(omittedDefaults.targets.fsapi.enabled, false);
  assert.equal(omittedDefaults.targets.git.enabled, false);
  assert.equal(omittedDefaults.targets.cf.enabled, false);

  // Default OPFS staging enabled -> activates opfs for instant preview
  const opfsDefaultState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: false, useOpfs: true },
    dirHandle: null,
    gitPrefs: { enabled: false, endpoint: "https://git.example.com" },
    cfPrefs: { endpoint: "https://cf.example.com" },
    cfKeypairInfo: null,
    opfsSupported: true,
  });
  assert.equal(opfsDefaultState.hasAnyActive, true);
  assert.deepEqual(opfsDefaultState.activeIds, ["opfs"]);
  assert.equal(opfsDefaultState.targets.opfs.available, true);

  // OPFS unsupported + useOpfs true -> OPFS unavailable
  const opfsUnavailableState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: false, useOpfs: true },
    opfsSupported: false,
  });
  assert.equal(opfsUnavailableState.hasAnyActive, false);
  assert.equal(opfsUnavailableState.targets.opfs.available, false);

  // FS API connected directory + OPFS enabled
  const fsState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: true, useOpfs: true },
    dirHandle: { name: "my-site" },
  });
  assert.equal(fsState.hasAnyActive, true);
  assert.deepEqual(fsState.activeIds, ["opfs", "fsapi"]);

  // Disabling useFsApi and useOpfs overrides stored dir handle
  const fsDisabledState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: false, useOpfs: false },
    dirHandle: { name: "my-site" },
  });
  assert.equal(fsDisabledState.hasAnyActive, false);

  // Git Worker + CF Worker + OPFS all active
  const remoteState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: true, useOpfs: true },
    dirHandle: null,
    gitPrefs: { enabled: true, endpoint: "/_woosh_git_sandbox", provider: "github", repo: "acme/site", branch: "main" },
    cfPrefs: { endpoint: "/_woosh_cf_sandbox" },
    cfKeypairInfo: { configured: true, unlocked: false },
  });
  assert.equal(remoteState.hasAnyActive, true);
  assert.deepEqual(remoteState.activeIds, ["opfs", "git", "cf"]);

  // Explicit cfPrefs.enabled = false overrides saved endpoint & keypair
  const cfDisabledState = computeAssetPersistenceState({
    persistPrefs: { useFsApi: false, useOpfs: false },
    dirHandle: { name: "ignored" },
    gitPrefs: { enabled: false, endpoint: "https://git.example.com" },
    cfPrefs: { enabled: false, endpoint: "https://cf.example.com" },
    cfKeypairInfo: { configured: true, unlocked: true },
  });
  assert.equal(cfDisabledState.hasAnyActive, false);
  assert.equal(cfDisabledState.targets.cf.enabled, false);
  assert.equal(cfDisabledState.targets.cf.available, false);
  assert.equal(cfDisabledState.targets.cf.detail, "Disabled in CF Worker Configuration");
});

test("getEnabledAssetTargets omits disabled persistence backends and orders opfs first when enabled", () => {
  const opfsGitAndFs = computeAssetPersistenceState({
    persistPrefs: { useFsApi: true, useOpfs: true },
    dirHandle: null,
    gitPrefs: { enabled: true, endpoint: "/_woosh_git_sandbox", provider: "github", repo: "acme/site", branch: "main" },
    cfPrefs: { enabled: false, endpoint: "https://cf.example.com" },
    cfKeypairInfo: { configured: true, unlocked: true },
  });
  assert.deepEqual(
    getEnabledAssetTargets(opfsGitAndFs).map((t) => t.id),
    ["opfs", "fsapi", "git"]
  );

  const noneEnabled = computeAssetPersistenceState({
    persistPrefs: { useFsApi: false, useOpfs: false },
    dirHandle: { name: "ignored" },
    gitPrefs: { enabled: false, endpoint: "https://git.example.com" },
    cfPrefs: { enabled: false, endpoint: "https://cf.example.com" },
    cfKeypairInfo: { configured: true, unlocked: true },
  });
  assert.deepEqual(getEnabledAssetTargets(noneEnabled), []);

  const allEnabled = computeAssetPersistenceState({
    persistPrefs: { useFsApi: true, useOpfs: true },
    dirHandle: { name: "site" },
    gitPrefs: { enabled: true, endpoint: "/_woosh_git_sandbox" },
    cfPrefs: { enabled: true, endpoint: "/_woosh_cf_sandbox" },
    cfKeypairInfo: { configured: true, unlocked: false },
  });
  assert.deepEqual(
    getEnabledAssetTargets(allEnabled).map((t) => t.id),
    ["opfs", "fsapi", "git", "cf"]
  );
});

test("loadCfWorkerPrefs and saveCfWorkerPrefs track explicit enabled flag with legacy endpoint inference", () => {
  const store = getWooshLocalStore("woosh");
  store.removeItem("cfWorkerPrefs");

  // Blank installation defaults to disabled
  const initial = loadCfWorkerPrefs();
  assert.equal(initial.enabled, false);
  assert.equal(initial.endpoint, "");

  // Legacy saved config without explicit enabled field infers enabled from non-empty endpoint
  store.setItem("cfWorkerPrefs", { endpoint: "https://legacy-worker.example.com/" });
  const legacyLoaded = loadCfWorkerPrefs();
  assert.equal(legacyLoaded.enabled, true);
  assert.equal(legacyLoaded.endpoint, "https://legacy-worker.example.com/");

  // Explicitly disabling preserves endpoint and keeps enabled: false
  const disabledSaved = saveCfWorkerPrefs({ enabled: false });
  assert.equal(disabledSaved.enabled, false);
  assert.equal(disabledSaved.endpoint, "https://legacy-worker.example.com");
  assert.equal(loadCfWorkerPrefs().enabled, false);

  // Re-enabling preserves saved endpoint
  const reenabled = saveCfWorkerPrefs({ enabled: true });
  assert.equal(reenabled.enabled, true);
  assert.equal(reenabled.endpoint, "https://legacy-worker.example.com");

  store.removeItem("cfWorkerPrefs");
});
