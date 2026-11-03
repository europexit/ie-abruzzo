/**
 * historyStorage.js
 * ─────────────────
 * Manages WOOSH undo/version history stored in localStorage.
 *
 * localStorage key conventions:
 *   WooshUndo_<pagePath>     – JSON array of undo snapshots, each with a `timestamp` field
 *   WooshVersions_<pagePath> – JSON array of saved versions, each with a `timestamp` field
 */

const UNDO_PREFIX    = "WooshUndo_";
const VERSION_PREFIX = "WooshVersions_";

/**
 * Return an object describing current history storage usage.
 *
 * @returns {{ undoSize: number, versionSize: number, undoCount: number, versionCount: number, totalBytes: number, totalMB: string }}
 */
export function getStorageUsage() {
    let undoSize     = 0;
    let versionSize  = 0;
    let undoCount    = 0;
    let versionCount = 0;

    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        const val = localStorage.getItem(key);

        if (key.startsWith(UNDO_PREFIX)) {
            undoSize += val.length * 2; // rough UTF-16 byte estimate
            try {
                undoCount += JSON.parse(val).length;
            } catch (_) { /* ignore malformed */ }

        } else if (key.startsWith(VERSION_PREFIX)) {
            versionSize += val.length * 2;
            try {
                versionCount += JSON.parse(val).length;
            } catch (_) { /* ignore malformed */ }
        }
    }

    const totalBytes = undoSize + versionSize;

    return {
        undoSize,
        versionSize,
        undoCount,
        versionCount,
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

    for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (!key.startsWith(UNDO_PREFIX) && !key.startsWith(VERSION_PREFIX)) continue;

        const val = localStorage.getItem(key);
        try {
            let data = JSON.parse(val);
            const initialLen = data.length;

            data = data.filter(entry => (now - entry.timestamp) < maxAgeMs);

            if (data.length === 0) {
                localStorage.removeItem(key);
            } else {
                localStorage.setItem(key, JSON.stringify(data));
            }
            removedCount += initialLen - data.length;
        } catch (_) { /* ignore malformed */ }
    }

    return removedCount;
}

/**
 * Delete **all** undo and version history from localStorage.
 *
 * @returns {number} the number of localStorage keys removed
 */
export function clearAllHistory() {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key.startsWith(UNDO_PREFIX) || key.startsWith(VERSION_PREFIX)) {
            keysToRemove.push(key);
        }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
    return keysToRemove.length;
}
