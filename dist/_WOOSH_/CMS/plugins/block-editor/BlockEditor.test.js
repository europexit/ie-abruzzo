import test from "node:test";
import assert from "node:assert/strict";
import { BlockEditor } from "./BlockEditor.js";
import { escapeHtml } from "../../lib/socialPostCore.js";
import { detectIndentUnit, stripBlockIndentation } from "../../lib/blockEditorCore.js";

test("BlockEditor imports cleanly in Node and pairs with core helpers", () => {
  assert.equal(typeof BlockEditor, "function");
  assert.equal(escapeHtml("<p>Hello & World</p>"), "&lt;p&gt;Hello &amp; World&lt;/p&gt;");
  assert.equal(detectIndentUnit("  <p>Hello</p>\n    <span>World</span>"), "  ");
  assert.equal(stripBlockIndentation("\n  <p>Hello</p>\n  <p>World</p>\n").text, "<p>Hello</p>\n<p>World</p>");
});
