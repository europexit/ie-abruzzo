import test from "node:test";
import assert from "node:assert/strict";
import {
  PageMeshSearch,
  canonicalizeUrlKey,
  getIndexUrlForPage,
} from "./PageMeshSearch.js";

test("PageMeshSearch imports cleanly in Node and re-exports PageMesh helpers", () => {
  assert.equal(typeof PageMeshSearch, "function");
  assert.equal(canonicalizeUrlKey("/docs/intro/?utm=1#sec"), "/docs/intro");
  assert.ok(getIndexUrlForPage("/docs/intro.html").endsWith(".json"));
});
