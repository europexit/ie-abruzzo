import test from "node:test";
import assert from "node:assert/strict";
import { PageActionsPlugin } from "./PageActionsPlugin.js";
import { resolveNewPageTargetPath } from "../../lib/pageCreatorCore.js";
import {
  getSaveAsPublishedSetting,
  setSaveAsPublishedSetting,
} from "../../../engine/WooshBaseEngine.js";

test("PageActionsPlugin imports cleanly in Node and pairs with pageCreatorCore", () => {
  assert.equal(typeof PageActionsPlugin, "function");
  assert.equal(resolveNewPageTargetPath("docs/intro", "/index.html").targetPath, "/docs/intro.html");
});

test("getSaveAsPublishedSetting defaults to false and persists boolean toggle values", () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
  };

  assert.equal(getSaveAsPublishedSetting(storage), false);
  assert.equal(setSaveAsPublishedSetting(true, { storage }), true);
  assert.equal(getSaveAsPublishedSetting(storage), true);
  assert.equal(setSaveAsPublishedSetting(false, { storage }), false);
  assert.equal(getSaveAsPublishedSetting(storage), false);
});
