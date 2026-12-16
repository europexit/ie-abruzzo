import test from "node:test";
import assert from "node:assert/strict";
import { resolveTargetFolderPrefix } from "./Indexer.js";

test("resolveTargetFolderPrefix derives folder paths from explicit, start, or current page paths", () => {
  assert.equal(resolveTargetFolderPrefix("blog", null, "/index.html"), "/blog/");
  assert.equal(resolveTargetFolderPrefix(null, "/guides/start.html", "/index.html"), "/guides/");
  assert.equal(resolveTargetFolderPrefix(null, null, "/docs/intro/page.html"), "/docs/intro/");
});
