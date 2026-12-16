/**
 * @file woosh.js
 * @module woosh
 * @description Unified single-script loader for WOOSH CMS.
 * Registers all enabled built-site plugins (Vanilla & WOOSH-Aware Web Components)
 * and boots the Base Engine (`./engine/WooshBaseEngine.js`), which lazily loads
 * `/_WOOSH_/CMS/cms.js` only when Edit Mode or `?woosh_plugins=1` is enabled and
 * fails silently if `_WOOSH_/CMS` is deleted on production.
 *
 * @license AGPL-3.0-only
 */

/**
 * Canonical WOOSH CMS runtime version constant.
 */
export const WOOSH_VERSION = "3.0.0";

import { pluginsReady } from "./plugins/register.js";
import { initWooshEngine } from "./engine/WooshBaseEngine.js";

/**
 * Starts the Woosh runtime once the DOM is interactive/complete.
 * @returns {Promise<void>}
 */
async function startWoosh() {
  await pluginsReady.catch(() => []);
  await initWooshEngine({ cmsEntryUrl: "../CMS/cms.js" });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startWoosh, { once: true });
  } else {
    startWoosh();
  }
}
