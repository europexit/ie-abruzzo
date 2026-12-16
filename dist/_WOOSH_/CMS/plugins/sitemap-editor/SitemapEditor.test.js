import test from "node:test";
import assert from "node:assert/strict";
import { SitemapEditor } from "./SitemapEditor.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("SitemapEditor imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof SitemapEditor, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-sitemap-editor");
  assert.ok(entry);
  assert.equal(entry.tagName, "sitemap-editor");
});
