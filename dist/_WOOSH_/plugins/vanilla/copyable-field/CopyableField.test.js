import test from "node:test";
import assert from "node:assert/strict";
import { CopyableField, normalizeCopyableText } from "./CopyableField.js";

test("CopyableField imports cleanly in Node without DOM globals", () => {
  assert.equal(typeof CopyableField, "function");
  assert.equal(normalizeCopyableText("  hello woosh \n "), "hello woosh");
  assert.equal(normalizeCopyableText(null), "");
});
