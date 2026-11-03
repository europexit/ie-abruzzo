/**
 * SmartPage CMS - Sitemap Configuration Storage Module
 *
 * This module provides a unified interface for loading and saving sitemap
 * configuration using the nsstore library for namespaced, encapsulated storage.
 */

import { createNSStore } from "../lib/nsstore.js";

// ── Create a namespaced store for sitemap config ──
const storeNamespace = 'sitemap-config';
const siteConfigStoreInstance = createNSStore({
  storage: sessionStorage,
  namespace: storeNamespace,
});

/**
 * Loads the current sitemap configuration from storage.
 * @returns {Promise<Object|null>} The stored config object or null if not found.
 */
export async function loadSiteConfig() {
  try {
    // Get all data from the namespaced store
    const store = siteConfigStoreInstance.getAll();

    // Check if sitemap configuration exists in the store
    return store.sitemap || null;
  } catch (err) {
    console.error('Failed to load sitemap config:', err);
    throw err;
  }
}

/**
 * Saves new or updated sitemap configuration to storage.
 * @param {Object} data - The config data object with nested properties.
 * @returns {Promise<void>} Resolves when the save completes.
 */
export async function saveSiteConfig(data) {
  try {
    // Get current store data
    let currentStore = siteConfigStoreInstance.getAll();

    // Initialize sitemap section if it doesn't exist
    if (!currentStore.sitemap) {
      currentStore.sitemap = {};
    }

    // Merge the new configuration into the existing data
    Object.assign(currentStore.sitemap, data);

    // Save updated store back to storage
    siteConfigStoreInstance.setItem('sitemap', currentStore.sitemap);
  } catch (err) {
    console.error('Failed to save sitemap config:', err);
    throw err;
  }
}

/**
 * Clears all stored sitemap configuration.
 * Use with caution - this removes the entire sitemap section from storage.
 */
export function clearSitemapConfig() {
  try {
    const store = siteConfigStoreInstance.getAll();
    delete store.sitemap;
    siteConfigStoreInstance.setItem('sitemap', {});
  } catch (err) {
    console.error('Failed to clear sitemap config:', err);
    throw err;
  }
}

/**
 * Gets a specific value from the sitemap configuration.
 * @param {string} path - Dot-notation path to the property (e.g., 'sitemap.path').
 * @returns {*} The stored value, or null if not found.
 */
export function getSitemapValue(path) {
  const config = loadSiteConfig();
  return config ? config[path] : null;
}

/**
 * Sets a specific value in the sitemap configuration without saving all data.
 * Call saveSiteConfig() after modifying this to persist changes.
 * @param {string} path - Dot-notation path to set (e.g., 'sitemap.path').
 * @param {*} value - The value to store.
 */
export function setSitemapValue(path, value) {
  const config = loadSiteConfig();
  if (config) {
    // Navigate to the parent object and set the property
    const parts = path.split('.');
    let current = config;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!current[parts[i]]) current[parts[i]] = {};
      current = current[parts[i]];
    }
    current[parts[parts.length - 1]] = value;
  } else {
    console.warn('Cannot set sitemap value: no existing config found. Use saveSiteConfig() directly.');
  }
}
