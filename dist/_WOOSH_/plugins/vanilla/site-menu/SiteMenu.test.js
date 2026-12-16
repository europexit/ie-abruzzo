import test from "node:test";
import assert from "node:assert/strict";
import { SiteMenu, normalizeMenuPath, readStoredCurrentPage } from "./SiteMenu.js";

test("SiteMenu normalizes paths and reads stored route safely in Node", () => {
  assert.equal(typeof SiteMenu, "function");
  assert.equal(normalizeMenuPath("/docs/index.html"), "/docs/");
  assert.equal(normalizeMenuPath("/about.html?ref=1#top"), "/about.html");
  assert.equal(
    readStoredCurrentPage({
      getItem: (k) => (k === "currentPage" ? "/custom/" : null),
    }),
    "/custom/"
  );
  assert.equal(
    readStoredCurrentPage({
      getItem: (k) => (k === "nsstore" ? JSON.stringify({ currentPage: "/legacy/" }) : null),
    }),
    "/legacy/"
  );
});
