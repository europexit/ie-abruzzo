/**
 * @file woosh.js
 * @module woosh
 * @description Unified single-script loader for Woosh SmartPage.
 * Registers all built-site plugins (Vanilla Site & WOOSH Hybrid Web Components)
 * and boots the Base Engine, which lazily loads `/_WOOSH_/CMS/cms.js` only when
 * Edit Mode is enabled and fails silently if `_WOOSH_/CMS` is deleted on production.
 *
 * @license AGPL-3.0-only
 */

import "./plugins/register.js";
import { initWooshEngine } from "./lib/engine.js";

/**
 * Starts the Woosh runtime once the DOM is interactive/complete.
 * @returns {Promise<void>}
 */
async function startWoosh() {
  await initWooshEngine({ cmsEntryUrl: "../CMS/cms.js" });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startWoosh, { once: true });
} else {
  startWoosh();
}
