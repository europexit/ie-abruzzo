/**
 * @file register.js
 * @module woosh/plugins/register
 * @description Dynamic built-site Web Component registry for WOOSH CMS.
 * Resolves enabled production-safe plugin tiers from `../engine/pluginManager.js`:
 * 1. **Vanilla Plugins** (`./vanilla/*`): standalone custom elements with zero engine/lib coupling.
 * 2. **WOOSH-Aware Plugins** (`./woosh/*`): site features & adapters bound to `WooshBaseEngine`.
 *
 * CMS authoring plugins (`/_WOOSH_/CMS/`) are NEVER imported here so deleting
 * `/_WOOSH_/CMS` on a production site leaves zero broken imports or console errors.
 *
 * @license AGPL-3.0-only
 */

import { resolveEnabledCatalogPlugins } from "../engine/pluginManager.js";

/**
 * Loads all currently enabled Vanilla and WOOSH-Aware plugins.
 * Fails gracefully per plugin so one missing optional plugin never blocks others.
 * @returns {Promise<Array<{ id: string, ok: boolean }>>}
 */
export async function loadEnabledSitePlugins() {
  const enabled = resolveEnabledCatalogPlugins(["vanilla", "woosh"]);
  const results = await Promise.allSettled(
    enabled.map(async (plugin) => {
      const specifier = `../${plugin.entry}`;
      await import(specifier);
      return { id: plugin.id, ok: true };
    })
  );
  return results.map((res, idx) =>
    res.status === "fulfilled"
      ? res.value
      : { id: enabled[idx]?.id || "unknown", ok: false }
  );
}

export const pluginsReady = loadEnabledSitePlugins();
