/**
 * @file nsstore.js
 * @description Creates namespaced, encapsulated key-value storage interfaces over localStorage, sessionStorage, or in-memory fallback.
 * Prevents storage namespace pollution by grouping related keys under a single JSON-serialized namespace key.
 *
 * @license AGPL-3.0-only
 */

import { testStorage, createStorageAccessors } from "./utils.js";

/**
 * In-memory fallback map reserved strictly for Node test environments without Web Storage.
 */
const isTestEnv = typeof process !== "undefined" && Boolean(process.versions?.node);
const memoryStorageFallback = isTestEnv ? new Map() : null;

/**
 * Creates a namespaced storage interface.
 * All keys stored in this interface are nested inside a single root storage key (the namespace).
 * 
 * @param {Object} options - Configuration options.
 * @param {Storage} [options.storage] - The storage to use (localStorage, sessionStorage, etc.). Defaults to sessionStorage.
 * @param {string} [options.namespace='nsstore'] - The namespace to use for storage keys.
 * @returns {Object} The namespaced storage interface.
 */
const createNSStore = (options = {}) => {
  const {
    storage = (typeof sessionStorage !== 'undefined' ? sessionStorage : null),
    namespace = 'nsstore'
  } = options;

  const storageAvailable = testStorage(storage, '__storage_test__');
  const { getStore, setStore, clearStore } = createStorageAccessors({
    storage,
    storageAvailable,
    namespace,
    fallbackMap: memoryStorageFallback,
    warnPrefix: '[createNSStore]',
  });

  return {
    namespace,
    storage,

    /**
     * Gets a value from storage.
     * @param {string} key - The key to get.
     * @returns {any} The stored value, or null if not found.
     */
    getItem: (key) => {
      const store = getStore();
      return (key in store && store[key] !== undefined) ? store[key] : null;
    },

    /**
     * Checks if a key exists in storage.
     * @param {string} key - The key to check.
     * @returns {boolean} True if the key exists.
     */
    hasItem: (key) => {
      const store = getStore();
      return key in store;
    },

    /**
     * Sets a value in storage.
     * @param {string} key - The key to set.
     * @param {any} value - The value to store.
     */
    setItem: (key, value) => {
      const store = getStore();
      store[key] = value;
      setStore(store);
    },

    /**
     * Removes a value from storage.
     * @param {string} key - The key to remove.
     */
    removeItem: (key) => {
      const store = getStore();
      if (key in store) {
        delete store[key];
        setStore(store);
      }
    },

    /**
     * Clears all data in the namespace.
     */
    clear: () => {
      clearStore();
    },

    /**
     * Gets all stored data.
     * @returns {Object} All stored key-value pairs.
     */
    getAll: () => {
      return { ...getStore() };
    },

    /**
     * Returns an array of all keys stored in this namespace.
     * @returns {string[]}
     */
    keys: () => {
      return Object.keys(getStore());
    }
  };
};

function getWooshLocalStore(namespace = 'woosh') {
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  return createNSStore({ storage, namespace });
}

if (typeof window !== 'undefined') {
  window.createNSStore = createNSStore;
  window.testStorage = testStorage;
}

export { testStorage, createNSStore, getWooshLocalStore };