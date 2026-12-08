/**
 * @file dirStore.test.js
 * @description Unit tests for simplified File System Access API local master directory validation.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import { validateMasterDirectory } from "./dirStore.js";

function createMockDirHandle(name, tree = {}) {
  return {
    name,
    kind: "directory",
    async getDirectoryHandle(childName) {
      if (!(childName in tree)) {
        const err = new Error(`Directory not found: ${childName}`);
        err.name = "NotFoundError";
        throw err;
      }
      const val = tree[childName];
      if (!val || typeof val !== "object") {
        const err = new Error(`Not a directory: ${childName}`);
        err.name = "TypeMismatchError";
        throw err;
      }
      return createMockDirHandle(childName, val);
    },
    async getFileHandle(childName) {
      if (!(childName in tree)) {
        const err = new Error(`File not found: ${childName}`);
        err.name = "NotFoundError";
        throw err;
      }
      const val = tree[childName];
      if (typeof val !== "string") {
        const err = new Error(`Not a file: ${childName}`);
        err.name = "TypeMismatchError";
        throw err;
      }
      return { name: childName, kind: "file" };
    },
    async *values() {
      for (const [childName, val] of Object.entries(tree)) {
        if (typeof val === "string") {
          yield { name: childName, kind: "file" };
        } else if (val && typeof val === "object") {
          yield createMockDirHandle(childName, val);
        }
      }
    },
  };
}

test("validateMasterDirectory passes when default root sitemap.html and CMS/site page exist", async () => {
  const wwwDir = createMockDirHandle("www", {
    "sitemap.html": "<html></html>",
    _WOOSH_: {
      CMS: { "config.html": "<html></html>" },
      site: { "index.html": "<html></html>" },
    },
  });

  const res = await validateMasterDirectory(wwwDir);
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.checks.sitemapHtml.path, "sitemap.html");
  assert.equal(res.checks.sitemapHtml.exists, true);
  assert.equal(res.checks.cmsOrSitePage.hasCmsPage, true);
  assert.equal(res.checks.cmsOrSitePage.hasSitePage, true);
});

test("validateMasterDirectory passes when only CMS or only site subdir has a page", async () => {
  const cmsOnly = createMockDirHandle("www", {
    "sitemap.html": "<html></html>",
    _WOOSH_: {
      CMS: { "cf-worker.html": "<html></html>" },
    },
  });
  const resCms = await validateMasterDirectory(cmsOnly);
  assert.equal(resCms.ok, true);

  const siteOnly = createMockDirHandle("www", {
    "sitemap.html": "<html></html>",
    _WOOSH_: {
      site: { "about.html": "<html></html>" },
    },
  });
  const resSite = await validateMasterDirectory(siteOnly);
  assert.equal(resSite.ok, true);
});

test("validateMasterDirectory warns when sitemap.html or CMS/site page is missing", async () => {
  const wrongDir = createMockDirHandle("project-root", {
    www: {
      _WOOSH_: {
        "sitemap.html": "<html></html>",
        CMS: { "config.html": "<html></html>" },
      },
    },
  });
  const resWrong = await validateMasterDirectory(wrongDir);
  assert.equal(resWrong.ok, false);
  assert.equal(resWrong.warnings.length, 2);

  const missingSitemapHtml = createMockDirHandle("www", {
    _WOOSH_: {
      CMS: { "config.html": "<html></html>" },
    },
  });
  const resNoSitemap = await validateMasterDirectory(missingSitemapHtml);
  assert.equal(resNoSitemap.ok, false);
  assert.equal(resNoSitemap.checks.sitemapHtml.exists, false);
  assert.equal(resNoSitemap.checks.cmsOrSitePage.exists, true);
});

test("validateMasterDirectory honors configured systemFolder and sitemap.path", async () => {
  const customRoot = createMockDirHandle("custom-site", {
    _SYS_: {
      "custom-sitemap.html": "<html></html>",
      CMS: { "config.html": "<html></html>" },
    },
  });

  const res = await validateMasterDirectory(customRoot, {
    config: {
      systemFolder: "_SYS_",
      sitemap: { path: "_SYS_/custom-sitemap.html" },
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, []);
});
