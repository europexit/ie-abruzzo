/**
 * @file historyStorage.js
 * @module woosh/cms/lib/historyStorage
 * @description Manages WOOSH undo/version history stored via nsstore.
 * Encapsulates snapshots and versions into dedicated namespaces ('woosh-undo', 'woosh-versions', 'woosh-form-undo')
 * to eliminate localStorage namespace pollution.
 *
 * @license AGPL-3.0-only
 */

import { createNSStore } from "../../lib/nsstore.js";

const undoStore = createNSStore({ storage: localStorage, namespace: "woosh-undo" });
const versionStore = createNSStore({ storage: localStorage, namespace: "woosh-versions" });
const formUndoStore = createNSStore({ storage: localStorage, namespace: "woosh-form-undo" });

const UNDO_STORES = [undoStore, formUndoStore];
const ALL_STORES = [undoStore, versionStore, formUndoStore];

function measureStoreGroup(stores) {
    let count = 0;
    let size = 0;
    for (const store of stores) {
        const data = store.getAll();
        for (const entries of Object.values(data)) {
            if (Array.isArray(entries)) {
                count += entries.length;
                size += JSON.stringify(entries).length * 2;
            }
        }
    }
    return { count, size };
}

/**
 * Return an object describing current history storage usage.
 *
 * @returns {{ undoSize: number, versionSize: number, undoCount: number, versionCount: number, totalBytes: number, totalMB: string }}
 */
export function getStorageUsage() {
    const undoMetrics = measureStoreGroup(UNDO_STORES);
    const versionMetrics = measureStoreGroup([versionStore]);
    const totalBytes = undoMetrics.size + versionMetrics.size;

    return {
        undoSize: undoMetrics.size,
        versionSize: versionMetrics.size,
        undoCount: undoMetrics.count,
        versionCount: versionMetrics.count,
        totalBytes,
        totalMB: (totalBytes / (1024 * 1024)).toFixed(2),
    };
}

/**
 * Build an HTML snippet that summarises the current storage usage.
 *
 * @returns {string} HTML string safe for `.innerHTML`
 */
export function formatStorageInfo() {
    const u = getStorageUsage();
    return `
        <strong>Total History Data:</strong> ${u.totalMB} MB<br>
        <strong>Undo Snapshots:</strong> ${u.undoCount} (across all pages)<br>
        <strong>Versions Saved:</strong> ${u.versionCount}
    `.trim();
}

/**
 * Remove history entries older than `maxAgeMs` milliseconds.
 *
 * @param {number} maxAgeMs  – maximum age in milliseconds (e.g. 24 * 60 * 60 * 1000 for 1 day)
 * @returns {number} the number of individual entries removed
 */
export function pruneHistory(maxAgeMs) {
    const now = Date.now();
    let removedCount = 0;

    for (const store of ALL_STORES) {
        const data = store.getAll();
        for (const [key, entries] of Object.entries(data)) {
            if (!Array.isArray(entries)) continue;
            const initialLen = entries.length;
            const filtered = entries.filter(entry => (now - (entry.timestamp || 0)) < maxAgeMs);
            if (filtered.length !== initialLen) {
                removedCount += initialLen - filtered.length;
                if (filtered.length === 0) {
                    store.removeItem(key);
                } else {
                    store.setItem(key, filtered);
                }
            }
        }
    }

    return removedCount;
}

/**
 * Delete **all** undo and version history from nsstore.
 *
 * @returns {number} the number of removed namespace keys
 */
export function clearAllHistory() {
    let count = 0;
    for (const store of ALL_STORES) {
        count += store.keys().length;
        store.clear();
    }
    return count;
}
