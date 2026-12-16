import test from "node:test";
import assert from "node:assert/strict";
import { GitPersisterPlugin } from "./GitPersisterPlugin.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("GitPersisterPlugin imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof GitPersisterPlugin, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-git-persister");
  assert.ok(entry);
  assert.equal(entry.tagName, "woosh-git-persister");
});
