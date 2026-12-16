import test from "node:test";
import assert from "node:assert/strict";
import { AiPanelPlugin } from "./AiPanelPlugin.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("AiPanelPlugin imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof AiPanelPlugin, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-ai-panel");
  assert.ok(entry);
  assert.equal(entry.tagName, "woosh-ai-panel");
});
