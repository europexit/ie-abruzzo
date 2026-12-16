/**
 * @file cms.js
 * @module woosh/cms
 * @description Master bootstrapper for the deletable `/_WOOSH_/CMS/` authoring subsystem.
 * Dynamically imported by `/_WOOSH_/engine/WooshBaseEngine.js` strictly when Edit Mode
 * or `?woosh_plugins=1` is enabled; omitted cleanly on production sites where
 * `_WOOSH_/CMS/` is deleted.
 *
 * Loads:
 * - Core CMS Engine (`<woosh-ui>`) & Plugin Manager (`<woosh-plugin-manager>`)
 * - Enabled modular CMS plugins from `/_WOOSH_/CMS/plugins/<slug>/`
 *
 * @license AGPL-3.0-only
 */

import "./engine/WooshEngine.js";
import "./engine/PluginManagerPanel.js";
import { resolveEnabledCatalogPlugins, getPluginById, isPluginEnabled } from "../engine/pluginManager.js";
import { onWooshEvent, WOOSH_EVENTS } from "../engine/WooshBaseEngine.js";
import { initEditorPwa } from "./lib/pwaManager.js";
import { getTopPanelDock, mountInTopDock } from "./lib/topPanelDock.js";

const loadedCmsModules = new Set();

function ensureElement(tagName) {
  if (typeof document === "undefined" || !document.body || !tagName) return;
  if (!document.querySelector(tagName)) {
    const el = document.createElement(tagName);
    el.setAttribute("data-woosh-artifact", "true");
    if (tagName === "woosh-ui") {
      document.body.appendChild(el);
    } else {
      mountInTopDock(el);
    }
  }
}

async function loadCmsPlugin(plugin) {
  if (!plugin || plugin.tier !== "cms" || !plugin.entry) return;
  const specifier = `../${plugin.entry}`;
  if (!loadedCmsModules.has(plugin.id)) {
    await import(specifier);
    loadedCmsModules.add(plugin.id);
  }
  if (plugin.autoMount && plugin.tagName) {
    ensureElement(plugin.tagName);
  }
}

async function syncEnabledCmsPlugins() {
  const enabled = resolveEnabledCatalogPlugins("cms");
  await Promise.allSettled(enabled.map((plugin) => loadCmsPlugin(plugin)));
}

let pluginsListenerBound = false;

/**
 * Ensures the CMS Top Dock (`<woosh-top-dock>`), Engine host (`<woosh-ui>`),
 * Plugin Manager (`<woosh-plugin-manager>`), and enabled CMS plugin hosts are loaded and mounted.
 *
 * @returns {Promise<{ mounted: boolean }>}
 */
export async function initWooshCms() {
  if (typeof document === "undefined" || !document.body) {
    return { mounted: false };
  }

  initEditorPwa().catch(() => {});
  getTopPanelDock();

  ensureElement("woosh-ui");
  ensureElement("woosh-plugin-manager");

  await syncEnabledCmsPlugins();

  if (!pluginsListenerBound) {
    pluginsListenerBound = true;
    onWooshEvent(WOOSH_EVENTS.PLUGINS_CHANGED, async (e) => {
      const id = e?.detail?.id;
      if (id) {
        const plugin = getPluginById(id);
        if (plugin?.tier === "cms" && isPluginEnabled(plugin.id)) {
          await loadCmsPlugin(plugin).catch(() => {});
        }
      } else {
        await syncEnabledCmsPlugins().catch(() => {});
      }
    });
  }

  return { mounted: true };
}
