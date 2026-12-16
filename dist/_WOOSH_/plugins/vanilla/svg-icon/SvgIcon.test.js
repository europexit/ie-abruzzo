import test from "node:test";
import assert from "node:assert/strict";
import { SvgIcon, resolveSvgCacheKey } from "./SvgIcon.js";

test("SvgIcon resolves deduplicated URL cache keys and imports safely in Node", () => {
  assert.equal(typeof SvgIcon, "function");
  assert.equal(
    resolveSvgCacheKey("/_WOOSH_/ionicons/svg/save.svg", "https://example.com/docs/guide.html"),
    "https://example.com/_WOOSH_/ionicons/svg/save.svg"
  );
  assert.equal(
    resolveSvgCacheKey("../icons/home.svg", "https://example.com/docs/guide.html"),
    "https://example.com/icons/home.svg"
  );
});
