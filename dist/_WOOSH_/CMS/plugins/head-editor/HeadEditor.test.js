import test from "node:test";
import assert from "node:assert/strict";
import { HeadEditor } from "./HeadEditor.js";
import { createHeadBlock, validateJsonLdText } from "../../lib/headEditorCore.js";

test("HeadEditor imports cleanly in Node and works with headEditorCore helpers", () => {
  assert.equal(typeof HeadEditor, "function");
  const block = createHeadBlock("meta", [{ name: "name", value: "description" }, { name: "content", value: "Docs" }]);
  assert.equal(block.tag, "meta");
  const valid = validateJsonLdText('{"@context":"https://schema.org","@type":"WebPage"}');
  assert.equal(valid.valid, true);
  assert.equal(validateJsonLdText("{bad").valid, false);
});
