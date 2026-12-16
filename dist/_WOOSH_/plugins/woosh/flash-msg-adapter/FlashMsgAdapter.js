/**
 * @file FlashMsgAdapter.js
 * @module woosh/plugins/woosh/flash-msg-adapter/FlashMsgAdapter
 * @description WOOSH Adapter Plugin bridging `WOOSH_EVENTS.FLASH` engine events
 * to standalone vanilla `<flash-msg>` components without coupling `FlashMsg.js`
 * to the WOOSH Base Engine.
 *
 * @listens woosh:flash - Relays `{ message }` payloads to `<flash-msg>` hosts.
 * @fires flash-msg - Re-dispatches the normalized `{ detail: { message, type } }` DOM event.
 * @license AGPL-3.0-only
 */

import {
  onWooshEvent,
  registerWooshPlugin,
  WOOSH_EVENTS,
} from "../../../engine/WooshBaseEngine.js";

const ADAPTER_STATE_KEY = "__wooshFlashMsgAdapterState";

/**
 * Normalizes a `woosh:flash` detail payload (`string | { message, type }`) into a message object.
 * @param {unknown} detail
 * @returns {{ message: string, type: string }|null}
 */
export function normalizeFlashPayload(detail) {
  if (typeof detail === "string") {
    const msg = detail.trim();
    return msg ? { message: msg, type: "info" } : null;
  }
  if (detail && typeof detail === "object") {
    const msg = String(detail.message ?? detail.text ?? "").trim();
    if (!msg) return null;
    const type = String(detail.type || "info").trim() || "info";
    return { message: msg, type };
  }
  return null;
}

/**
 * Relays a normalized flash message to all `<flash-msg>` elements and emits `"flash-msg"`.
 * @param {unknown} detail
 * @param {Document|null} [doc]
 * @returns {boolean}
 */
export function relayFlashMessage(detail, doc = typeof document !== "undefined" ? document : null) {
  const payload = normalizeFlashPayload(detail);
  if (!payload) return false;

  if (doc) {
    doc.querySelectorAll("flash-msg").forEach((el) => {
      if (typeof el.show === "function") {
        el.show(payload.message);
      } else {
        el.textContent = payload.message;
      }
    });
    if (typeof CustomEvent === "function" && typeof doc.dispatchEvent === "function") {
      doc.dispatchEvent(
        new CustomEvent("flash-msg", {
          bubbles: true,
          detail: payload,
        })
      );
    }
  }
  return true;
}

/**
 * Attaches the global `woosh:flash` -> `<flash-msg>` bridge. Idempotent.
 * @returns {() => void} Cleanup callback.
 */
export function attachFlashMsgAdapter() {
  if (typeof document === "undefined") return () => {};
  const host = typeof globalThis !== "undefined" ? globalThis : window;
  if (host[ADAPTER_STATE_KEY]?.cleanup) {
    return host[ADAPTER_STATE_KEY].cleanup;
  }

  const unsub = onWooshEvent(WOOSH_EVENTS.FLASH, (detail) => {
    relayFlashMessage(detail, document);
  });

  const cleanup = () => {
    unsub();
    delete host[ADAPTER_STATE_KEY];
  };
  host[ADAPTER_STATE_KEY] = { cleanup };
  return cleanup;
}

attachFlashMsgAdapter();

registerWooshPlugin({
  id: "woosh-flash-msg-adapter",
  category: "woosh",
  tagName: null,
  description: "Bridges WOOSH Base Engine woosh:flash events to vanilla <flash-msg> components.",
});
