/**
 * @file fileIO.js
 * @description File System Access API helpers for WOOSH CMS.
 * Centralises save-via-FS-API, direct directory file write/read, and download-as-blob patterns.
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, storeDirHandle, verifyDirPermission } from "./dirStore.js";
import {
  loadPersistPrefs,
  probeOpfsSupport,
  writeToOpfs,
  deleteFromOpfs,
  writeToSwCache,
  deleteFromSwCache,
  saveLocalPayload,
  saveRawLocalPayload,
  deleteLocalPayloads,
  removePendingChanges,
  syncServiceWorkerWithPrefs,
  syncSwTombstonesCache,
  captureStagingBaseline,
  stageDeletionInOpfs,
  readPendingFileBinary,
  recordPendingChange,
  guessContentTypeForPath,
  inferChangeKind,
  normalizeSiteRelativePath,
} from "./persistStore.js";

/**
 * Returns true when the File System Access API save/directory pickers
 * are available in the current browser.
 * @returns {boolean}
 */
export function isFileSystemApiSupported() {
  return "showSaveFilePicker" in window || "showDirectoryPicker" in window;
}

/**
 * Resolves a base path and a relative path into a normalized path string without leading slashes.
 * e.g. resolvePath("/notizie/index.html", "../_WOOSH_/site-config.json") -> "_WOOSH_/site-config.json"
 * e.g. resolvePath("/notizie/index.html", "./2026.html") -> "notizie/2026.html"
 * @param {string} basePath - Current page or folder path (e.g. "/notizie/index.html" or "/notizie/").
 * @param {string} relativePath - Path to resolve.
 * @returns {string} Clean normalized relative path from site root.
 */
export function resolvePath(basePath, relativePath) {
  if (!relativePath) return "";
  if (relativePath.startsWith("/")) {
    return relativePath.substring(1);
  }
  const baseParts = basePath.split("/").filter(Boolean);
  // If basePath is a file (has extension or isn't ending with slash), pop file name
  if (!basePath.endsWith("/") && baseParts.length > 0 && baseParts[baseParts.length - 1].includes(".")) {
    baseParts.pop();
  }
  const relParts = relativePath.split("/").filter(Boolean);
  for (const part of relParts) {
    if (part === ".") continue;
    if (part === "..") {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join("/");
}

/**
 * Normalizes a raw path into a site-relative file path, converting folder paths to target index.html.
 * e.g. "/example/" -> "example/index.html"
 * e.g. "/example" -> "example/index.html"
 * e.g. "/" or "" -> "index.html"
 * e.g. "notizie/article.html" -> "notizie/article.html"
 * e.g. "_WOOSH_/site-config.json" -> "_WOOSH_/site-config.json"
 * @param {string} path - Input path.
 * @returns {string} Normalized site-relative file path.
 */
export function normalizeFilePath(path) {
  return normalizeSiteRelativePath(path);
}

function normalizeRawOrSitePath(path, rawPath = false) {
  if (!rawPath) return normalizeFilePath(path);
  let clean = String(path || "").split("?")[0].split("#")[0].trim().replace(/^\/+/, "");
  if (!clean) return "index.html";
  if (clean.endsWith("/")) return `${clean}index.html`;
  return clean;
}

/**
 * Retrieves a FileHandle inside a directory handle hierarchy for a given normalized path.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path - Relative path from root, e.g. "notizie/article.html" or "/example/"
 * @param {Object} [options={}] - Options e.g. { create: true }
 * @returns {Promise<FileSystemFileHandle>}
 */
export async function getFileHandleFromPath(rootDirHandle, path, options = {}) {
  const normalizedPath = normalizeFilePath(path);
  const parts = normalizedPath.split("/").filter(Boolean);
  let currentHandle = rootDirHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    currentHandle = await currentHandle.getDirectoryHandle(parts[i], { create: options.create || false });
  }
  return await currentHandle.getFileHandle(parts[parts.length - 1], { create: options.create || false });
}

/**
 * Reads a text file directly from the root directory handle.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path
 * @returns {Promise<string>}
 */
export async function readFileFromDir(rootDirHandle, path) {
  const fileHandle = await getFileHandleFromPath(rootDirHandle, path);
  const file = await fileHandle.getFile();
  return await file.text();
}

/**
 * Writes text content directly to a file under the root directory handle, creating directories if needed.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path
 * @param {string} content
 * @returns {Promise<FileSystemFileHandle>}
 */
export async function writeFileToDir(rootDirHandle, path, content) {
  const fileHandle = await getFileHandleFromPath(rootDirHandle, path, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
  return fileHandle;
}

/**
 * Writes any raw text or binary payload (`Uint8Array`, `Blob`, `File`, `string`) directly to the exact
 * relative path inside `rootDirHandle` without rewriting extensionless filenames to `/index.html`.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} siteRelPath
 * @param {Blob|File|Uint8Array|ArrayBuffer|string} content
 * @returns {Promise<FileSystemFileHandle>}
 */
export async function writeRawAssetToDir(rootDirHandle, siteRelPath, content) {
  const cleanRel = normalizeRawOrSitePath(siteRelPath, true);
  const parts = cleanRel.split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Invalid file path for File System API write.");
  }
  let current = rootDirHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    current = await current.getDirectoryHandle(parts[i], { create: true });
  }
  const fileHandle = await current.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
  return fileHandle;
}

/**
 * Checks whether a file exists in the directory handle.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function fileExistsInDir(rootDirHandle, path) {
  try {
    await getFileHandleFromPath(rootDirHandle, path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes a raw path directly inside `rootDirHandle` without converting extensionless paths.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} siteRelPath
 * @returns {Promise<boolean>}
 */
export async function deleteRawFileFromDir(rootDirHandle, siteRelPath) {
  const cleanRel = normalizeRawOrSitePath(siteRelPath, true);
  const parts = cleanRel.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  try {
    let current = rootDirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i], { create: false });
    }
    await current.removeEntry(parts[parts.length - 1]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes a file from the connected directory handle if it exists.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path
 * @returns {Promise<boolean>} True if the file was deleted.
 */
export async function deleteFileFromDir(rootDirHandle, path) {
  return deleteRawFileFromDir(rootDirHandle, normalizeFilePath(path));
}

let activeGitBatch = null;

/**
 * Starts collecting persisted files during a Save/Promote lifecycle into a single
 * atomic multi-file Git commit batch.
 */
export function beginGitPersistBatch() {
  activeGitBatch = new Map();
}

/**
 * Records a persisted file into the currently active Git batch, keeping latest content per path.
 */
export function recordGitBatchFile(path, content) {
  if (!activeGitBatch || !path) return;
  const cleanPath = normalizeRawOrSitePath(path, true);
  activeGitBatch.set(cleanPath, { path: cleanPath, content });
}

export function isGitPersistBatchActive() {
  return activeGitBatch !== null;
}

/**
 * Ends the active Git persist batch and returns deduplicated `{ path, content }[]` entries.
 */
export function endGitPersistBatch() {
  if (!activeGitBatch) return [];
  const files = Array.from(activeGitBatch.values());
  activeGitBatch = null;
  return files;
}

/**
 * Unified persistence helper:
 * During normal editing (`directPublish === false`), changes are written strictly to the
 * local OPFS staging layer (`woosh-site`) for instant, serverless preview via `/woosh-sw.js`
 * interception, without mutating the live server or connected local folder until explicit Publish.
 *
 * Passing `directPublish: true` additionally writes directly to the connected FS API folder
 * or triggers a browser file save when invoked by explicit publish/generator actions.
 *
 * @param {Object} params
 * @param {string} params.path
 * @param {string} params.content
 * @param {string} [params.suggestedName]
 * @param {Object[]} [params.types]
 * @param {string} [params.kind]
 * @param {boolean} [params.isDependent=false]
 * @param {boolean} [params.trackPending=true]
 * @param {boolean} [params.directPublish=false]
 * @param {boolean} [params.rawPath=false]
 * @returns {Promise<{savedDirectly: boolean, handle?: FileSystemFileHandle, path: string, targets: string[]}>}
 */
export async function persistFile({
  path,
  content,
  suggestedName,
  types,
  kind = null,
  isDependent = false,
  trackPending = true,
  directPublish = false,
  rawPath = false,
}) {
  const cleanPath = normalizeRawOrSitePath(path, rawPath);
  const resolvedName = suggestedName || cleanPath.split("/").pop() || "index.html";
  const resolvedKind = kind || inferChangeKind(cleanPath);
  const mimeType = guessContentTypeForPath(cleanPath).split(";")[0];
  const byteSize = typeof content === "string" ? new TextEncoder().encode(content).byteLength : 0;
  const prefs = loadPersistPrefs();

  const targetsUsed = [];
  let savedDirectly = false;
  let handle;
  let effectiveSwPrefs = null;

  // Capture original baseline before overwriting OPFS staged file (preserves original baseline on repeat edits)
  if (trackPending) {
    await captureStagingBaseline(cleanPath, {
      isBinary: false,
      contentType: mimeType,
      size: byteSize,
      rawPath,
    }).catch(() => {});
  }

  // 1. Primary Local Staging Layer: OPFS `woosh-site`
  const isNodeEnv = typeof process !== "undefined" && Boolean(process.versions?.node);
  const probe = await probeOpfsSupport();
  const hasSwCacheApi = typeof caches !== "undefined";
  if (probe.supported) {
    await writeToOpfs(cleanPath, content, { rawPath });
    targetsUsed.push("opfs");
    effectiveSwPrefs = { ...prefs, editModeActive: true, useOpfs: true };
  } else if (isNodeEnv) {
    // Non-browser unit-test runtime without OPFS
  } else if (!prefs.useSwCache && !directPublish) {
    throw new Error(probe.reason || "OPFS is unavailable in this browser.");
  }

  // Optional mirror to SW edits cache when explicitly requested
  if (prefs.useSwCache && hasSwCacheApi) {
    await writeToSwCache(cleanPath, content);
    targetsUsed.push("sw-cache");
    if (!effectiveSwPrefs) {
      effectiveSwPrefs = { ...prefs, editModeActive: true };
    }
  }

  if (effectiveSwPrefs) {
    try {
      await syncServiceWorkerWithPrefs(effectiveSwPrefs);
      await syncSwTombstonesCache();
    } catch (swErr) {
      console.warn("SW sync warning during staging:", swErr);
    }
  }

  // 2. Explicit Direct Publish (FS API / Download) only when explicitly requested
  if (directPublish) {
    if (prefs.useFsApi) {
      const rootDirHandle = await getStoredDirHandle();
      if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
        handle = await writeRawAssetToDir(rootDirHandle, cleanPath, content);
        savedDirectly = true;
        targetsUsed.push("fsapi");
      } else if (!isDependent && "showSaveFilePicker" in window) {
        try {
          handle = await window.showSaveFilePicker({ suggestedName: resolvedName, types });
          const writable = await handle.createWritable();
          await writable.write(content);
          await writable.close();
          savedDirectly = true;
          targetsUsed.push("fsapi-picker");
        } catch (pickerErr) {
          if (pickerErr?.name === "AbortError") throw pickerErr;
        }
      }
    }
    if (
      (prefs.useDownload || (!savedDirectly && !targetsUsed.includes("fsapi-picker"))) &&
      typeof Blob !== "undefined" &&
      typeof URL?.createObjectURL === "function"
    ) {
      downloadAsBlob(content, resolvedName, mimeType);
      targetsUsed.push("download");
    }
  }

  if (rawPath) {
    await saveRawLocalPayload(cleanPath, content);
  } else {
    await saveLocalPayload(cleanPath, content);
  }
  recordGitBatchFile(cleanPath, content);
  if (trackPending) {
    recordPendingChange({
      path: cleanPath,
      kind: resolvedKind,
      content,
      targets: targetsUsed,
      rawPath,
    });
  }

  return {
    savedDirectly,
    handle,
    path: cleanPath,
    targets: targetsUsed,
  };
}

/**
 * Stages a modified or newly created page/file locally in OPFS for instant preview.
 * Live servers and Local Folder stay untouched until explicit Publish.
 *
 * @param {string} path - Target site-relative path (e.g. "/notizie/my-article.html")
 * @param {string} content - HTML or text content to stage.
 * @param {string} suggestedName - Fallback suggested filename.
 * @param {Object[]} types - File types descriptor for picker.
 * @param {Object} [meta={}] - Optional metadata ({ kind, isDependent, trackPending, directPublish, rawPath }).
 * @returns {Promise<{savedDirectly: boolean, handle?: FileSystemFileHandle, path: string, targets: string[]}>}
 */
export async function saveFileSmart(path, content, suggestedName, types, meta = {}) {
  return persistFile({
    path,
    content,
    suggestedName,
    types,
    kind: meta?.kind || null,
    isDependent: Boolean(meta?.isDependent),
    trackPending: meta?.trackPending !== false,
    directPublish: Boolean(meta?.directPublish),
    rawPath: Boolean(meta?.rawPath),
  });
}

/**
 * Explicitly publishes staged OPFS items (writes files + binary uploads, executes deletions)
 * into a connected File System Access API Master Directory. Prompts the folder picker once if
 * no writable folder handle is stored yet.
 *
 * @param {Array<{ path: string, status?: string, kind?: string }>} items
 * @param {Object} [options={}]
 * @param {FileSystemDirectoryHandle|null} [options.dirHandle=null]
 * @param {(info: { index: number, total: number, path: string }) => void} [options.onProgress]
 * @returns {Promise<{ okCount: number, failCount: number, dirName: string, results: Array<{ path: string, ok: boolean, action: string, error?: string }> }>}
 */
export async function publishStagedToFsDir(items = [], { dirHandle = null, onProgress = null } = {}) {
  let rootHandle = dirHandle || (await getStoredDirHandle());
  if (!rootHandle) {
    if (typeof window === "undefined" || !("showDirectoryPicker" in window)) {
      throw new Error("No Master Directory is connected and Directory Picker is unavailable in this browser.");
    }
    rootHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await storeDirHandle(rootHandle);
  }
  const permitted = await verifyDirPermission(rootHandle, true);
  if (!permitted) {
    throw new Error("Write permission was denied for the connected Local Folder.");
  }

  const results = [];
  let okCount = 0;
  let failCount = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const relPath = normalizeRawOrSitePath(item?.path || "", true);
    onProgress?.({ index: i + 1, total: items.length, path: relPath });

    const isDeletion = item?.status === "deleted" || item?.kind === "deleted";
    try {
      if (isDeletion) {
        await deleteRawFileFromDir(rootHandle, relPath);
        results.push({ path: relPath, ok: true, action: "deleted" });
      } else {
        const payload = await readPendingFileBinary(relPath);
        await writeRawAssetToDir(rootHandle, relPath, payload.content);
        results.push({ path: relPath, ok: true, action: "written" });
      }
      okCount++;
    } catch (err) {
      failCount++;
      results.push({
        path: relPath,
        ok: false,
        action: isDeletion ? "delete" : "write",
        error: err?.message || "Local folder write failed.",
      });
    }
  }

  return {
    okCount,
    failCount,
    dirName: rootHandle.name || "Master Directory",
    results,
  };
}

/**
 * Stages a deletion in OPFS tombstones (or deletes immediately across FS API when `directPublish: true`).
 * When `removePending === true` and `directPublish === false`, removes any pending index file or stages a tombstone.
 *
 * @param {string} path - Target site-relative path (e.g. "/about.html_pm.json")
 * @param {Object} [options={}]
 * @param {boolean} [options.removePending=false] - Force removal of staged file without recording deletion tombstone.
 * @param {boolean} [options.directPublish=false] - Immediately delete from connected FS API directory as well.
 * @returns {Promise<{deleted: boolean, deletedFromFs: boolean, path: string, targets: string[]}>}
 */
export async function deleteFileSmart(path, options = {}) {
  const cleanPath = normalizeFilePath(path);
  const targetsUsed = [];
  let deletedFromFs = false;

  if (options.directPublish) {
    if (await deleteFromOpfs(cleanPath)) targetsUsed.push("opfs");
    if (await deleteFromSwCache(cleanPath)) targetsUsed.push("sw-cache");
    try {
      const rootDirHandle = await getStoredDirHandle();
      if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
        if (await deleteFileFromDir(rootDirHandle, cleanPath)) {
          deletedFromFs = true;
          targetsUsed.push("fsapi");
        }
      }
    } catch {}
    if (activeGitBatch) activeGitBatch.delete(cleanPath);
    await deleteLocalPayloads([cleanPath]);
    if (options.removePending !== false) {
      await removePendingChanges([cleanPath]);
    }
    return {
      deleted: targetsUsed.length > 0,
      deletedFromFs,
      path: cleanPath,
      targets: targetsUsed,
    };
  }

  // Default authoring behavior: stage deletion tombstone locally in OPFS without touching FS API
  if (options.removePending === true) {
    if (await deleteFromOpfs(cleanPath)) targetsUsed.push("opfs");
    if (await deleteFromSwCache(cleanPath)) targetsUsed.push("sw-cache");
    await deleteLocalPayloads([cleanPath]);
    await removePendingChanges([cleanPath]);
    return {
      deleted: targetsUsed.length > 0,
      deletedFromFs: false,
      path: cleanPath,
      targets: targetsUsed,
    };
  }

  await stageDeletionInOpfs(cleanPath);
  if (activeGitBatch) {
    activeGitBatch.delete(cleanPath);
  }
  return {
    deleted: true,
    deletedFromFs: false,
    path: cleanPath,
    targets: ["opfs-tombstone"],
  };
}

/**
 * Saves text content using the File System Access API (reused handle or file picker).
 * @param {string} content - Text content to write.
 * @param {string} suggestedName - Default filename for the picker.
 * @param {Object[]} types - Array of file-type descriptors for the picker.
 * @param {FileSystemFileHandle|null} [fileHandle=null] - Existing handle to reuse.
 * @returns {Promise<FileSystemFileHandle>}
 */
export async function saveWithFsApi(
  content,
  suggestedName,
  types,
  fileHandle = null,
) {
  if (!("showSaveFilePicker" in window)) {
    throw new Error("File System Access API is not available in this browser.");
  }

  const handle =
    fileHandle ||
    (await window.showSaveFilePicker({ suggestedName, types }));

  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
  return handle;
}

/**
 * Downloads text content as a Blob via a temporary anchor click.
 * @param {string} content - Text content to download.
 * @param {string} filename - Suggested download filename.
 * @param {string} [mimeType="text/html"] - MIME type for the Blob.
 */
export function downloadAsBlob(content, filename, mimeType = "text/html") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
