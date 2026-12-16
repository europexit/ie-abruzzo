/**
 * @file async-nsstore.js
 * @description Creates a namespaced, encapsulated key-value storage interface with Web Locks,
 * shared read locks, exclusive write locks, atomic updates, timeouts, and automatic retries.
 * Prevents storage namespace pollution and race conditions across multiple tabs and asynchronous operations.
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
 * Creates a namespaced storage interface with Web Locks, timeouts, and automatic retries.
 * @param {Object} options - Configuration options.
 * @param {Storage} [options.storage] - The storage to use (localStorage, sessionStorage, etc.).
 * @param {string} [options.namespace='nsstore'] - The namespace to use for storage keys.
 * @param {number} [options.timeout=2000] - Timeout in milliseconds for a single lock attempt.
 * @param {number} [options.retries=3] - Number of retry attempts before throwing an error.
 * @param {number} [options.retryDelay=200] - Delay in milliseconds between retry attempts.
 * @returns {Object} The storage interface with lock, timeout, and retry protection.
 */
const createNSStore = (options = {}) => {
  const {
    storage = (typeof sessionStorage !== 'undefined' ? sessionStorage : null),
    namespace = 'nsstore',
    timeout = 2000,
    retries = 3,
    retryDelay = 200
  } = options;

  const storageAvailable = testStorage(storage, '__storage_test_async__');
  const lockName = `lock:${namespace}`;

  /**
   * Helper to pause execution for a given duration.
   * @param {number} ms - Milliseconds to sleep.
   */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Attempts to acquire a single lock with an AbortSignal timeout.
   */
  const acquireLockOnce = async (callback, lockOptions, opTimeout) => {
    if (typeof navigator === 'undefined' || !navigator.locks) {
      return await callback();
    }

    if (opTimeout <= 0) {
      return await navigator.locks.request(lockName, lockOptions, async () => {
        return await callback();
      });
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      const timeoutErr = new Error(`Storage lock acquisition timed out after ${opTimeout}ms`);
      timeoutErr.name = 'TimeoutError';
      timeoutErr.isTimeout = true;
      controller.abort(timeoutErr);
    }, opTimeout);

    try {
      return await navigator.locks.request(
        lockName,
        { ...lockOptions, signal: controller.signal },
        async () => {
          clearTimeout(timer);
          return await callback();
        }
      );
    } catch (err) {
      if (timedOut && err && !err.isTimeout) {
        err.isTimeout = true;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Wraps lock acquisition in a retry loop.
   */
  const withLock = async (callback, lockOptions = {}, config = {}) => {
    if (typeof navigator === 'undefined' || !navigator.locks) {
      return await callback();
    }

    const opTimeout = config.timeout ?? timeout;
    const maxRetries = config.retries ?? retries;
    const delay = config.retryDelay ?? retryDelay;

    let attempt = 0;

    while (attempt <= maxRetries) {
      try {
        return await acquireLockOnce(callback, lockOptions, opTimeout);
      } catch (err) {
        attempt++;

        const isLockTimeout = Boolean(
          err?.isTimeout || err?.name === 'AbortError' || err?.name === 'TimeoutError'
        );

        // If it was a timeout/AbortError and we still have attempts left, retry after delay
        if (isLockTimeout && attempt <= maxRetries) {
          const backoff = delay * attempt + Math.random() * 50;
          await sleep(backoff);
          continue;
        }

        // If max retries reached or error was unhandled (non-timeout), rethrow formatted error
        if (isLockTimeout) {
          throw new Error(
            `[async createNSStore] Failed to acquire lock for namespace "${namespace}" after ${attempt} attempts (timeout: ${opTimeout}ms each).`
          );
        }
        throw err;
      }
    }
  };

  const { getStore, setStore, clearStore } = createStorageAccessors({
    storage,
    storageAvailable,
    namespace,
    fallbackMap: memoryStorageFallback,
    warnPrefix: '[async createNSStore]',
  });

  return {
    namespace,
    storage,

    /**
     * Gets a value from storage using a shared lock.
     * @param {string} key - The key to get.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override for this operation.
     */
    getItem: async (key, retryConfig) => {
      return withLock(
        () => {
          const store = getStore();
          return (key in store && store[key] !== undefined) ? store[key] : null;
        },
        { mode: 'shared' },
        retryConfig
      );
    },

    /**
     * Checks if a key exists in storage using a shared lock.
     * @param {string} key - The key to check.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    hasItem: async (key, retryConfig) => {
      return withLock(
        () => {
          const store = getStore();
          return key in store;
        },
        { mode: 'shared' },
        retryConfig
      );
    },

    /**
     * Sets a value in storage using an exclusive lock.
     * @param {string} key - The key to set.
     * @param {any} value - The value to store.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override for this operation.
     */
    setItem: async (key, value, retryConfig) => {
      return withLock(
        async () => {
          const store = getStore();
          store[key] = value;
          setStore(store);
        },
        {},
        retryConfig
      );
    },

    /**
     * Removes a value from storage using an exclusive lock.
     * @param {string} key - The key to remove.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    removeItem: async (key, retryConfig) => {
      return withLock(
        async () => {
          const store = getStore();
          if (key in store) {
            delete store[key];
            setStore(store);
          }
        },
        {},
        retryConfig
      );
    },

    /**
     * Clears all data in the namespace.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    clear: async (retryConfig) => {
      return withLock(
        async () => {
          clearStore();
        },
        {},
        retryConfig
      );
    },

    /**
     * Gets all stored key-value pairs.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    getAll: async (retryConfig) => {
      return withLock(
        () => {
          return { ...getStore() };
        },
        { mode: 'shared' },
        retryConfig
      );
    },

    /**
     * Returns all keys stored in this namespace.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    keys: async (retryConfig) => {
      return withLock(
        () => {
          return Object.keys(getStore());
        },
        { mode: 'shared' },
        retryConfig
      );
    },

    /**
     * Executes an atomic mutation function with retry support.
     * @param {Function} updaterFn - Callback modifying current store.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override.
     */
    update: async (updaterFn, retryConfig) => {
      return withLock(
        async () => {
          const store = getStore();
          const updatedStore = (await updaterFn({ ...store })) || store;
          setStore(updatedStore);
          return updatedStore;
        },
        {},
        retryConfig
      );
    }
  };
};

if (typeof window !== 'undefined') {
  window.createAsyncNSStore = createNSStore;
}

export { testStorage, createNSStore };
