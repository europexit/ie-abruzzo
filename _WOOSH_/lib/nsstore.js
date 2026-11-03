/**
 * Tests if a storage object is available and writable.
 * @param {Storage} storage - The storage object to test.
 * @returns {boolean} True if the storage is available, false otherwise.
 */
const testStorage = (storage) => {
  const testKey = '__storage_test__';
  try {
    storage.setItem(testKey, testKey);
    storage.removeItem(testKey);
    return true;
  } catch (e) {
    return false;
  }
};

/**
 * Creates a namespaced storage interface.
 * @param {Object} options - Configuration options.
 * @param {Storage} [options.storage] - The storage to use (localStorage, sessionStorage, etc.).
 * @param {string} [options.namespace] - The namespace to use for storage keys.
 * @returns {Object} The storage interface.
 */
const createNSStore = (options = {}) => {
  const {
    storage = sessionStorage,
    namespace = 'nsstore'
  } = options;
  
  /**
   * Gets the stored data.
   * @returns {Object} The stored data.
   */
  const getStore = () => {
    const data = storage.getItem(namespace);
    return data ? JSON.parse(data) : {};
  };
  
  /**
   * Saves data to storage.
   * @param {Object} data - The data to store.
   */
  const setStore = (data) => {
    storage.setItem(namespace, JSON.stringify(data));
  };
  
  return {
    /**
     * Gets a value from storage.
     * @param {string} key - The key to get.
     * @returns {any} The stored value, or null if not found.
     */
    getItem: (key) => {
      const store = getStore();
      return key in store ? store[key] : null;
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
      storage.removeItem(namespace);
    },
    
    /**
     * Gets all stored data.
     * @returns {Object} All stored key-value pairs.
     */
    getAll: () => {
      return { ...getStore() };
    }
  };
};

export { testStorage, createNSStore }