/**
 * @file sitemap-config.js
 * @module woosh/cms/lib/sitemap-config
 * @description Sitemap Configuration Storage Module using `async-nsstore` for
 * namespaced, encapsulated, Web-Lock-protected asynchronous storage.
 *
 * @license AGPL-3.0-only
 */

import { createNSStore } from "../../lib/async-nsstore.js";

// ── Create an async namespaced store for sitemap config ──
const storeNamespace = 'sitemap-config';
const siteConfigStoreInstance = createNSStore({
  storage: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  namespace: storeNamespace,
});

/**
 * Loads the current sitemap configuration from storage.
 * @returns {Promise<Object|null>} The stored config object or null if not found.
 */
export async function loadSiteConfig() {
  try {
    const store = await siteConfigStoreInstance.getAll();
    return store.sitemap || null;
  } catch (err) {
    console.error('Failed to load sitemap config:', err);
    throw err;
  }
}

/**
 * Saves new or updated sitemap configuration to storage atomically using Web Locks.
 * @param {Object} data - The config data object with nested properties.
 * @returns {Promise<void>} Resolves when the save completes.
 */
export async function saveSiteConfig(data) {
  try {
    await siteConfigStoreInstance.update((store = {}) => {
      if (!store.sitemap) {
        store.sitemap = {};
      }
      Object.assign(store.sitemap, data);
      return store;
    });
  } catch (err) {
    console.error('Failed to save sitemap config:', err);
    throw err;
  }
}

/**
 * Clears all stored sitemap configuration atomically.
 * Use with caution - this removes the entire sitemap section from storage.
 * @returns {Promise<void>}
 */
export async function clearSitemapConfig() {
  try {
    await siteConfigStoreInstance.update((store = {}) => {
      delete store.sitemap;
      return store;
    });
  } catch (err) {
    console.error('Failed to clear sitemap config:', err);
    throw err;
  }
}

/**
 * Gets a specific value from the sitemap configuration.
 * @param {string} path - Dot-notation path to the property (e.g., 'sitemap.path').
 * @returns {Promise<*>} The stored value, or null if not found.
 */
export async function getSitemapValue(path) {
  const config = await loadSiteConfig();
  if (!config || !path) return null;
  const parts = path.split('.');
  let current = config;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return null;
    }
    current = current[part];
  }
  return current !== undefined ? current : null;
}

/**
 * Sets a specific value in the sitemap configuration atomically.
 * @param {string} path - Dot-notation path to set (e.g., 'sitemap.path').
 * @param {*} value - The value to store.
 * @returns {Promise<void>}
 */
export async function setSitemapValue(path, value) {
  await siteConfigStoreInstance.update((store = {}) => {
    if (!store.sitemap) store.sitemap = {};
    const parts = path.split('.');
    let current = store.sitemap;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!current[parts[i]]) current[parts[i]] = {};
      current = current[parts[i]];
    }
    current[parts[parts.length - 1]] = value;
    return store;
  });
}
