import test from "node:test";
import assert from "node:assert/strict";
import { PageTitle, resolvePageTitleText } from "./PageTitle.js";

test("PageTitle resolves titles cleanly with fallback in Node", () => {
  assert.equal(typeof PageTitle, "function");
  assert.equal(resolvePageTitleText("  About Us "), "About Us");
  assert.equal(resolvePageTitleText("   "), "Untitled Page");
});
