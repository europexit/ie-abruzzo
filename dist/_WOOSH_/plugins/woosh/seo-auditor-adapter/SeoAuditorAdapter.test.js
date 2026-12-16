import test from "node:test";
import assert from "node:assert/strict";
import {
  WooshSeoAuditor,
  isWooshAuditorActive,
  attachSeoAuditorAdapter,
  syncSeoAuditorInstances,
} from "./SeoAuditorAdapter.js";

test("SeoAuditorAdapter exports clean Node-safe adapter helpers", () => {
  assert.equal(typeof WooshSeoAuditor, "function");
  assert.equal(isWooshAuditorActive(), false);
  const cleanup = attachSeoAuditorAdapter();
  assert.equal(typeof cleanup, "function");
  cleanup();

  const updated = [];
  syncSeoAuditorInstances({
    querySelectorAll: () => [{ active: true, set active(v) { updated.push(v); } }],
  });
});
