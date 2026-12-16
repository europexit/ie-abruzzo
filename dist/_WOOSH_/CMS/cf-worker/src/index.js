/**
 * @file index.js
 * @description Cloudflare Worker entrypoint for Woosh Static Assets + KV publishing.
 * Optimized for Cloudflare Workers Free tier:
 *  - `run_worker_first = false` in Worker config serves static assets at 0 Worker CPU & 0 daily quota.
 *  - Reuses isolate-level key cache across invocations to keep signature checks < 1ms.
 * @license AGPL-3.0-only
 */

import { createKvAdapter } from "./adapters/kvAdapter.js";
import { createPublisherHandler } from "./router.js";

const handlerCache = new WeakMap();

export default {
  async fetch(request, env) {
    if (!env?.WOOSH_KV) {
      return new Response(
        JSON.stringify({ ok: false, error: "Missing WOOSH_KV binding in Worker configuration." }),
        { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    let handler = handlerCache.get(env.WOOSH_KV);
    if (!handler) {
      const storage = createKvAdapter(env.WOOSH_KV, { env });
      handler = createPublisherHandler({
        storage,
        assetsBinding: env.ASSETS || null,
        config: {},
      });
      handlerCache.set(env.WOOSH_KV, handler);
    }

    return handler(request, env);
  },
};
