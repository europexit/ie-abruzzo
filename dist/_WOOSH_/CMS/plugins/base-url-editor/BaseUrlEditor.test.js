import test from "node:test";
import assert from "node:assert/strict";
import { BaseUrlEditor, normalizeBaseUrl } from "./BaseUrlEditor.js";

test("BaseUrlEditor imports cleanly in Node and normalizes trailing slashes", () => {
  assert.equal(typeof BaseUrlEditor, "function");
  assert.equal(normalizeBaseUrl("https://example.com/docs"), "https://example.com/docs/");
  assert.equal(normalizeBaseUrl("/blog"), "/blog/");
});
