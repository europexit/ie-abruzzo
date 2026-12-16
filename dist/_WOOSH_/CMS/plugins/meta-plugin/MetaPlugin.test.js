import test from "node:test";
import assert from "node:assert/strict";
import { MetaPlugin } from "./MetaPlugin.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("MetaPlugin imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof MetaPlugin, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-meta-plugin");
  assert.ok(entry);
  assert.equal(entry.tagName, "woosh-meta-plugin");
});
