import test from "node:test";
import assert from "node:assert/strict";
import { FlashMsg, consumeFlashMessage } from "./FlashMsg.js";

function mockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("consumeFlashMessage reads and clears direct or namespaced flashmsg entries", () => {
  assert.equal(typeof FlashMsg, "function");

  const direct = mockStorage({ flashmsg: "Saved draft" });
  assert.equal(consumeFlashMessage(direct), "Saved draft");
  assert.equal(direct.getItem("flashmsg"), null);

  const ns = mockStorage({ nsstore: JSON.stringify({ flashmsg: "Published!", other: 1 }) });
  assert.equal(consumeFlashMessage(ns), "Published!");
  assert.deepEqual(JSON.parse(ns.getItem("nsstore")), { other: 1 });
});
