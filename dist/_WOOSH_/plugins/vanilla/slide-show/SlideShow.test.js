import test from "node:test";
import assert from "node:assert/strict";
import { SlideShow, wrapSlideIndex } from "./SlideShow.js";

test("SlideShow wraps indices safely and imports cleanly in Node", () => {
  assert.equal(typeof SlideShow, "function");
  assert.equal(wrapSlideIndex(0, -1, 4), 3);
  assert.equal(wrapSlideIndex(3, 1, 4), 0);
  assert.equal(wrapSlideIndex(1, 1, 4), 2);
  assert.equal(wrapSlideIndex(0, 1, 0), 0);
});
