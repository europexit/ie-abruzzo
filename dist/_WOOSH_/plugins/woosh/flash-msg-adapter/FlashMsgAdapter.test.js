import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeFlashPayload,
  relayFlashMessage,
  attachFlashMsgAdapter,
} from "./FlashMsgAdapter.js";

test("normalizeFlashPayload handles strings, objects, and blank inputs", () => {
  assert.deepEqual(normalizeFlashPayload("  Saved! "), { message: "Saved!", type: "info" });
  assert.deepEqual(normalizeFlashPayload({ message: "Warning", type: "warn" }), {
    message: "Warning",
    type: "warn",
  });
  assert.equal(normalizeFlashPayload("   "), null);
  assert.equal(normalizeFlashPayload(null), null);
});

test("relayFlashMessage updates mock flash-msg elements and attach is SSR-safe", () => {
  const shown = [];
  const dispatched = [];
  const fakeDoc = {
    querySelectorAll: () => [{ show: (msg) => shown.push(msg) }],
    dispatchEvent: (ev) => dispatched.push(ev),
  };

  const ok = relayFlashMessage({ message: "Published", type: "success" }, fakeDoc);
  assert.equal(ok, true);
  assert.deepEqual(shown, ["Published"]);
  assert.equal(relayFlashMessage("", fakeDoc), false);

  const cleanup = attachFlashMsgAdapter();
  assert.equal(typeof cleanup, "function");
  cleanup();
});
