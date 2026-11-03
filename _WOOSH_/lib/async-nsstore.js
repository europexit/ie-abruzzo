/**
 * Creates a namespaced storage interface with Web Locks, timeouts, and automatic retries.
 * @param {Object} options - Configuration options.
 * @param {Storage} [options.storage] - The storage to use (localStorage, sessionStorage, etc.).
 * @param {string} [options.namespace] - The namespace to use for storage keys.
 * @param {number} [options.timeout=2000] - Timeout in milliseconds for a single lock attempt.
 * @param {number} [options.retries=3] - Number of retry attempts before throwing an error.
 * @param {number} [options.retryDelay=200] - Delay in milliseconds between retry attempts.
 * @returns {Object} The storage interface with lock, timeout, and retry protection.
 * @example
 * // Quick check with 0 retries (fail immediately if lock isn't granted in 300ms)
 * const quickData = await store.getItem('session_token', { 
 *   timeout: 300, 
 *   retries: 0 
 * });
 * // Patient update for critical data with aggressive retries
 * await store.update((data) => {
 *   data.syncCount = (data.syncCount || 0) + 1;
 *   return data;
 * }, { 
 *   timeout: 2000, 
 *   retries: 5, 
 *   retryDelay: 300 
 * });
*/
const createNSStore = (options = {}) => {
  const {
    storage = sessionStorage,
    namespace = 'nsstore',
    timeout = 2000,
    retries = 3,
    retryDelay = 200
  } = options;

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
    if (opTimeout <= 0) {
      return await navigator.locks.request(lockName, lockOptions, async () => {
        return await callback();
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Storage lock acquisition timed out after ${opTimeout}ms`));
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
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Wraps lock acquisition in a retry loop.
   */
  const withLock = async (callback, lockOptions = {}, config = {}) => {
    if (!('locks' in navigator)) {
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

        // If it was a timeout/AbortError and we still have attempts left, retry after delay
        if (err.name === 'AbortError' && attempt <= maxRetries) {
          // Optional: Apply jittered backoff delay (delay * attempt)
          const backoff = delay * attempt + Math.random() * 50;
          await sleep(backoff);
          continue;
        }

        // If max retries reached or error was unhandled (non-timeout), rethrow formatted error
        if (err.name === 'AbortError') {
          throw new Error(
            `[createNSStore] Failed to acquire lock for namespace "${namespace}" after ${attempt} attempts (timeout: ${opTimeout}ms each).`
          );
        }
        throw err;
      }
    }
  };

  const getStore = () => {
    const data = storage.getItem(namespace);
    return data ? JSON.parse(data) : {};
  };

  const setStore = (data) => {
    storage.setItem(namespace, JSON.stringify(data));
  };

  return {
    /**
     * Gets a value from storage using a shared lock.
     * @param {string} key - The key to get.
     * @param {Object} [retryConfig] - Custom { timeout, retries, retryDelay } override for this operation.
     */
    getItem: async (key, retryConfig) => {
      return withLock(
        () => {
          const store = getStore();
          return key in store ? store[key] : null;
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
          storage.removeItem(namespace);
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

export { createNSStore };
