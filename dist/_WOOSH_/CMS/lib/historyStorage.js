/**
 * @file historyStorage.js
 * @module woosh/cms/lib/historyStorage
 * @description Manages IndexedDB per-page undo/redo & version history.
 * @license AGPL-3.0-only
 */

import {
  clearAllIdbHistory,
  listAllIdbPageHistories,
  pruneIdbHistory,
} from '../../lib/idbStore.js';

const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function estimateJsonBytes(value) {
  try {
    return new Blob([JSON.stringify(value)]).size;
  } catch {
    return 0;
  }
}

/**
 * Calculates IndexedDB history footprint.
 * @returns {Promise<{ pageCount: number, undoEntries: number, versionCount: number, totalBytes: number, totalKB: string }>}
 */
export async function getStorageUsageAsync() {
  const pages = await listAllIdbPageHistories().catch(() => []);
  let undoEntries = 0;
  let versionCount = 0;
  let totalBytes = 0;

  for (const rec of pages) {
    undoEntries += Array.isArray(rec.undoStack) ? rec.undoStack.length : 0;
    versionCount += Array.isArray(rec.versions) ? rec.versions.length : 0;
    totalBytes += estimateJsonBytes(rec);
  }

  return {
    pageCount: pages.length,
    undoEntries,
    versionCount,
    totalBytes,
    totalKB: (totalBytes / 1024).toFixed(2),
  };
}

/**
 * Removes IndexedDB history entries older than `maxAgeMs`.
 * @param {number} [maxAgeMs=DEFAULT_MAX_AGE_MS]
 */
export async function pruneHistory(maxAgeMs = DEFAULT_MAX_AGE_MS) {
  return await pruneIdbHistory(maxAgeMs).catch(() => 0);
}

/**
 * Clears all stored undo/redo history and versions from IndexedDB.
 */
export async function clearAllHistory() {
  await clearAllIdbHistory().catch(() => {});
}

/**
 * Returns formatted string representation of IndexedDB undo/version history usage.
 * @returns {Promise<string>}
 */
export async function formatStorageInfoAsync() {
  const usage = await getStorageUsageAsync();
  return `${usage.totalKB} KB across ${usage.pageCount} page(s) (${usage.undoEntries} undo snapshots, ${usage.versionCount} saved versions)`;
}
