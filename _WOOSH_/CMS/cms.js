/**
 * @file cms.js
 * @module woosh/cms
 * @description Master bootstrapper for the deletable `/_WOOSH_/CMS/` authoring subsystem.
 * Dynamically imported by `/_WOOSH_/lib/engine.js` strictly when Edit Mode is enabled;
 * omitted completely on production deployments where `_WOOSH_/CMS` is deleted.
 *
 * Loads:
 * - Core CMS Engine (`<smart-page-ui>`)
 * - All CMS-specific Web Component plugins (`BlockEditor`, `FormEditor`, `SitemapEditor`,
 *   `BaseUrlEditor`, `MetaPlugin`, `PageActionsPlugin`, `CfPublisherPlugin`, `GitPersisterPlugin`)
 *
 * @license AGPL-3.0-only
 */

import "./engine/SmartPageEngine.js";
import "./plugins/BlockEditor.js";
import "./plugins/FormEditor.js";
import "./plugins/SitemapEditor.js";
import "./plugins/BaseUrlEditor.js";
import "./plugins/MetaPlugin.js";
import "./plugins/PageActionsPlugin.js";
import "./plugins/CfPublisherPlugin.js";
import "./plugins/GitPersisterPlugin.js";

/**
 * Ensures the CMS Engine host (`<smart-page-ui>`) and decoupled CMS plugin host elements
 * are mounted into `document.body` without duplicating existing nodes.
 *
 * @returns {Promise<{ mounted: boolean }>}
 */
export async function initWooshCms() {
  if (typeof document === "undefined" || !document.body) {
    return { mounted: false };
  }

  const ensureElement = (tagName) => {
    if (!document.querySelector(tagName)) {
      const el = document.createElement(tagName);
      el.setAttribute("data-woosh-artifact", "true");
      document.body.appendChild(el);
    }
  };

  ensureElement("smart-page-ui");
  ensureElement("woosh-meta-plugin");
  ensureElement("woosh-page-actions");
  ensureElement("woosh-cf-publisher");
  ensureElement("woosh-git-persister");

  return { mounted: true };
}
