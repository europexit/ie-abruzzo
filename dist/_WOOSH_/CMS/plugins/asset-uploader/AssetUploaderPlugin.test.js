import test from "node:test";
import assert from "node:assert/strict";
import { AssetUploaderPlugin } from "./AssetUploaderPlugin.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("AssetUploaderPlugin imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof AssetUploaderPlugin, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-asset-uploader");
  assert.ok(entry);
  assert.equal(entry.tagName, "woosh-asset-uploader");
});
