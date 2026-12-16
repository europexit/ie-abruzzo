import test from "node:test";
import assert from "node:assert/strict";
import { FormEditor } from "./FormEditor.js";
import { getRegisteredPlugins } from "../../../engine/WooshBaseEngine.js";

test("FormEditor imports cleanly in Node and registers metadata", () => {
  assert.equal(typeof FormEditor, "function");
  const entry = getRegisteredPlugins("cms").find((p) => p.id === "cms-form-editor");
  assert.ok(entry);
  assert.equal(entry.tagName, "form-editor");
});
