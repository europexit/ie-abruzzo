import test from "node:test";
import assert from "node:assert/strict";

import {
  STATIC_EXPORT_WINDOW_NAME,
  getOrigSetting,
  setOrigSetting,
  isStaticExportContext,
  isEditMode,
} from "../../lib/engine.js";

import {
  sanitizeExportSubfolderName,
  resolveExportTargetPath,
  formatExportDownloadFilename,
  buildSubfolderMetadataFiles,
  runBulkStaticExport,
} from "./staticExporter.js";

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("Orig setting defaults to true and persists across storage toggles", () => {
  const storage = createMockStorage();
  assert.equal(getOrigSetting(storage), true);

  assert.equal(setOrigSetting(false, { storage }), false);
  assert.equal(getOrigSetting(storage), false);

  assert.equal(setOrigSetting(true, { storage }), true);
  assert.equal(getOrigSetting(storage), true);
});

test("isStaticExportContext detects hidden export runner window and suppresses Edit Mode", () => {
  const origWindow = globalThis.window;
  const origLocalStorage = globalThis.localStorage;
  try {
    const store = createMockStorage({ "woosh.editMode": "True" });
    globalThis.localStorage = store;
    globalThis.window = {
      name: STATIC_EXPORT_WINDOW_NAME,
      location: { href: "http://localhost:3000/index.html", search: "" },
    };

    assert.equal(isStaticExportContext(), true);
    assert.equal(isEditMode(), false);

    globalThis.window = {
      name: "",
      location: { href: "http://localhost:3000/index.html", search: "" },
    };
    assert.equal(isStaticExportContext(), false);
    assert.equal(isEditMode(), true);
  } finally {
    globalThis.window = origWindow;
    globalThis.localStorage = origLocalStorage;
  }
});

test("sanitizeExportSubfolderName validates safe relative subfolders and blocks traversal", () => {
  assert.deepEqual(sanitizeExportSubfolderName("static-export"), {
    ok: true,
    subfolder: "static-export",
  });
  assert.deepEqual(sanitizeExportSubfolderName("/dist/v2/"), {
    ok: true,
    subfolder: "dist/v2",
  });

  assert.equal(sanitizeExportSubfolderName("").ok, false);
  assert.equal(sanitizeExportSubfolderName("/").ok, false);
  assert.equal(sanitizeExportSubfolderName("../outside").ok, false);
  assert.equal(sanitizeExportSubfolderName(".hidden").ok, false);
  assert.equal(sanitizeExportSubfolderName("node_modules/build").ok, false);
  assert.equal(sanitizeExportSubfolderName("bad\\slash").ok, false);
});

test("resolveExportTargetPath & formatExportDownloadFilename map in-place vs subfolder paths cleanly", () => {
  assert.equal(
    resolveExportTargetPath("blog/post.html", { mode: "subfolder", subfolder: "static-export" }),
    "static-export/blog/post.html"
  );
  assert.equal(
    resolveExportTargetPath("blog/post.html", { mode: "in-place" }),
    "blog/post.html"
  );
  assert.equal(formatExportDownloadFilename("index.html"), "index.html");
  assert.equal(
    formatExportDownloadFilename("static-export/blog/index.html"),
    "static-export__blog__index.html"
  );
});

test("buildSubfolderMetadataFiles outputs ONLY sitemap.xml and feed.xml inside subfolder mode", () => {
  const entries = [
    {
      loc: "/index.html",
      title: "Home",
      description: "Main landing page",
      lastmod: "2026-12-01T10:00:00Z",
    },
    {
      loc: "/docs/guide.html",
      title: "User Guide",
      description: "Documentation guide",
      lastmod: "2026-12-02T10:00:00Z",
    },
  ];
  const config = {
    name: { title: "Demo Site", description: "Static Build" },
    baseUrl: "https://example.com",
    domain: "example.com",
    sitemapXml: { path: "sitemap.xml" },
    atom: { path: "feed.xml" },
  };

  const metaFiles = buildSubfolderMetadataFiles(entries, config, {
    mode: "subfolder",
    subfolder: "static-out",
  });

  assert.deepEqual(
    metaFiles.map((f) => f.outPath),
    ["static-out/sitemap.xml", "static-out/feed.xml"]
  );
  assert.match(metaFiles[0].content, /https:\/\/example\.com\/index\.html/);
  assert.match(metaFiles[0].content, /https:\/\/example\.com\/docs\/guide\.html/);
  assert.match(metaFiles[1].content, /<title>User Guide<\/title>/);

  assert.deepEqual(
    buildSubfolderMetadataFiles(entries, config, { mode: "in-place" }),
    []
  );
});

test("runBulkStaticExport exports subfolder pages + sitemap.xml/feed.xml only and supports in-place & abort", async () => {
  const samplePages = [
    {
      loc: "/index.html",
      urlPath: "/",
      siteRelPath: "index.html",
      title: "Home",
      description: "Landing",
      lastmod: "2026-12-01T00:00:00Z",
    },
    {
      loc: "/about.html",
      urlPath: "/about.html",
      siteRelPath: "about.html",
      title: "About",
      description: "About Us",
      lastmod: "2026-12-02T00:00:00Z",
    },
  ];

  // 1. Subfolder export
  const writtenSub = [];
  const resSub = await runBulkStaticExport({
    mode: "subfolder",
    subfolder: "dist-static",
    targets: { opfs: true },
    loadSitemapFn: async () => ({
      pages: samplePages,
      sourcePath: "/_WOOSH_/sitemap.html",
      config: { name: { title: "Test", description: "" }, baseUrl: "https://test.example" },
    }),
    renderPageFn: async (urlPath) => ({
      html: `<!DOCTYPE html><html><body><h1>Static ${urlPath}</h1></body></html>`,
      title: `Rendered ${urlPath}`,
      description: "Desc",
      durationMs: 12,
    }),
    writeArtifactFn: async (artifact) => {
      writtenSub.push(artifact.outPath);
      return ["opfs"];
    },
  });

  assert.equal(resSub.ok, true);
  assert.equal(resSub.exportedCount, 2);
  assert.deepEqual(writtenSub, [
    "dist-static/index.html",
    "dist-static/about.html",
    "dist-static/sitemap.xml",
    "dist-static/feed.xml",
  ]);
  assert.deepEqual(resSub.xmlWritten, ["dist-static/sitemap.xml", "dist-static/feed.xml"]);

  // 2. In-place export
  const writtenInPlace = [];
  const resInPlace = await runBulkStaticExport({
    mode: "in-place",
    targets: { swCache: true },
    loadSitemapFn: async () => ({
      pages: samplePages,
      sourcePath: "/sitemap.html",
      config: null,
    }),
    renderPageFn: async (urlPath) => ({
      html: `<!DOCTYPE html><html><body>InPlace ${urlPath}</body></html>`,
      durationMs: 5,
    }),
    writeArtifactFn: async (artifact) => {
      writtenInPlace.push(artifact.outPath);
      return ["swCache"];
    },
  });
  assert.equal(resInPlace.ok, true);
  assert.deepEqual(writtenInPlace, ["index.html", "about.html"]);
  assert.deepEqual(resInPlace.xmlWritten, []);

  // 3. Cancellation via AbortController mid-run
  const controller = new AbortController();
  let renderCount = 0;
  const resCanceled = await runBulkStaticExport({
    mode: "subfolder",
    subfolder: "dist-abort",
    targets: { opfs: true },
    signal: controller.signal,
    loadSitemapFn: async () => ({
      pages: samplePages,
      sourcePath: "/_WOOSH_/sitemap.html",
      config: null,
    }),
    renderPageFn: async () => {
      renderCount += 1;
      controller.abort();
      return { html: "<!DOCTYPE html><html></html>", durationMs: 4 };
    },
    writeArtifactFn: async () => ["opfs"],
  });

  assert.equal(resCanceled.canceled, true);
  assert.equal(resCanceled.exportedCount, 1);
  assert.equal(renderCount, 1);
});
