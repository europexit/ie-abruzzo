import test from "node:test";
import assert from "node:assert/strict";
import { isSameLevelCandidate, PeerPageIndexer } from "./PeerPageIndexer.js";

test("isSameLevelCandidate matches sibling folders at identical depth and filename", () => {
  assert.equal(typeof PeerPageIndexer, "function");
  assert.equal(isSameLevelCandidate("/docs/guides/index.html", "/docs/intro/index.html"), true);
  assert.equal(isSameLevelCandidate("/docs/guides/sub/index.html", "/docs/intro/index.html"), false);
  assert.equal(isSameLevelCandidate("/other/guides/index.html", "/docs/intro/index.html"), false);
});
