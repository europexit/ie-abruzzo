import test from "node:test";
import assert from "node:assert/strict";
import { CfPublisherPlugin } from "./CfPublisherPlugin.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("CfPublisherPlugin imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof CfPublisherPlugin, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-cf-publisher");
  assert.ok(entry);
  assert.equal(entry.tagName, "woosh-cf-publisher");
});
