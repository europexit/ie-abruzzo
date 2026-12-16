import test from "node:test";
import assert from "node:assert/strict";
import { DoubleTap, isDoubleTapInterval } from "./DoubleTap.js";

test("DoubleTap detects rapid touch intervals and imports safely in Node", () => {
  assert.equal(typeof DoubleTap, "function");
  assert.equal(isDoubleTapInterval(1000, 1200, 300), true);
  assert.equal(isDoubleTapInterval(1000, 1450, 300), false);
  assert.equal(isDoubleTapInterval(1000, 1000, 300), false);
});
