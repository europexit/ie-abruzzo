/**
 * @file dirStore.js
 * @description IndexedDB helper to store and retrieve the File System Access API root directory handle.
 * @license AGPL-3.0-only
 */

const DB_NAME = "woosh-fs-db";
const STORE_NAME = "handles";
const KEY_DIR = "root-dir-handle";

/**
 * Opens or creates the IndexedDB database for Woosh directory handle storage.
 * @returns {Promise<IDBDatabase>}
 */
function getDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Retrieves the stored FileSystemDirectoryHandle from IndexedDB.
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
export async function getStoredDirHandle() {
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(KEY_DIR);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn("Failed to get stored dir handle:", err);
    return null;
  }
}

/**
 * Stores a FileSystemDirectoryHandle in IndexedDB.
 * @param {FileSystemDirectoryHandle} handle
 * @returns {Promise<void>}
 */
export async function storeDirHandle(handle) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(handle, KEY_DIR);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * Clears the stored directory handle from IndexedDB.
 * @returns {Promise<void>}
 */
export async function clearStoredDirHandle() {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(KEY_DIR);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * Verifies or requests permission for a directory handle.
 * @param {FileSystemDirectoryHandle} handle
 * @param {boolean} readWrite - Whether readwrite permission is required.
 * @returns {Promise<boolean>}
 */
export async function verifyDirPermission(handle, readWrite = true) {
  if (!handle) return false;
  const options = readWrite ? { mode: "readwrite" } : {};
  try {
    if ((await handle.queryPermission(options)) === "granted") {
      return true;
    }
    if ((await handle.requestPermission(options)) === "granted") {
      return true;
    }
  } catch (err) {
    console.warn("Error verifying directory permission:", err);
  }
  return false;
}
