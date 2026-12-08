/**
 * @file fileIO.js
 * @description File System Access API helpers for WOOSH CMS.
 * Centralises save-via-FS-API, direct directory file write/read, and download-as-blob patterns.
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";
import {
  loadPersistPrefs,
  probeOpfsSupport,
  writeToOpfs,
  deleteFromOpfs,
  writeToSwCache,
  deleteFromSwCache,
  saveLocalPayload,
  deleteLocalPayloads,
  removePendingChanges,
  syncServiceWorkerWithPrefs,
  recordPendingChange,
  guessContentTypeForPath,
  inferChangeKind,
  setLastOpfsFallbackAlert,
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
 * Checks whether a file exists in the directory handle.
 * @param {FileSystemDirectoryHandle} rootDirHandle
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function fileExistsInDir(rootDirHandle, path) {
  try {
    await getFileHandleFromPath(rootDirHandle, path);
    return true;
  } catch (e) {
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
  const normalizedPath = normalizeFilePath(path);
  const parts = normalizedPath.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  try {
    let currentHandle = rootDirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      currentHandle = await currentHandle.getDirectoryHandle(parts[i], { create: false });
    }
    await currentHandle.removeEntry(parts[parts.length - 1]);
    return true;
  } catch {
    return false;
  }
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
  const cleanPath = normalizeFilePath(path);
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
 * Unified multi-target persistence helper honoring user Configuration preferences:
 * - OPFS via Service Worker (with automatic fallback to SW Cache Storage + alert)
 * - Service Worker Cache Storage
 * - File System Access API (connected Master Directory, or showSaveFilePicker fallback)
 * - Browser Download
 * Also stores a local payload copy and records the file in `woosh:pendingChanges`.
 *
 * @param {Object} params
 * @param {string} params.path
 * @param {string} params.content
 * @param {string} [params.suggestedName]
 * @param {Object[]} [params.types]
 * @param {string} [params.kind]
 * @param {boolean} [params.isDependent=false]
 * @param {boolean} [params.trackPending=true]
 * @returns {Promise<{savedDirectly: boolean, handle?: FileSystemFileHandle, path: string, targets: string[], opfsFallbackAlert?: string|null}>}
 */
export async function persistFile({
  path,
  content,
  suggestedName,
  types,
  kind = null,
  isDependent = false,
  trackPending = true,
}) {
  const cleanPath = normalizeFilePath(path);
  const resolvedName = suggestedName || cleanPath.split("/").pop() || "index.html";
  const resolvedKind = kind || inferChangeKind(cleanPath);
  const mimeType = guessContentTypeForPath(cleanPath).split(";")[0];
  const prefs = loadPersistPrefs();

  const targetsUsed = [];
  let savedDirectly = false;
  let handle;
  let opfsFallbackAlert = null;
  let wroteSwCache = false;
  let effectiveSwPrefs = null;

  // 1. OPFS via Service Worker (auto-fallback to SW Cache if unsupported)
  if (prefs.useOpfs) {
    const probe = await probeOpfsSupport();
    if (probe.supported) {
      await writeToOpfs(cleanPath, content);
      targetsUsed.push("opfs");
      effectiveSwPrefs = { ...prefs, useOpfs: true };
    } else {
      opfsFallbackAlert =
        `OPFS is unsupported in this browser (${probe.reason}). ` +
        `Persisted "${cleanPath}" to Service Worker Cache only.`;
      setLastOpfsFallbackAlert(opfsFallbackAlert);
      await writeToSwCache(cleanPath, content);
      wroteSwCache = true;
      targetsUsed.push("sw-cache-fallback");
      effectiveSwPrefs = { ...prefs, useOpfs: false, useSwCache: true };
    }
  }

  // 2. Service Worker Cache Storage
  if (prefs.useSwCache && !wroteSwCache) {
    await writeToSwCache(cleanPath, content);
    wroteSwCache = true;
    targetsUsed.push("sw-cache");
    if (!effectiveSwPrefs) effectiveSwPrefs = { ...prefs, useSwCache: true };
  }

  if (effectiveSwPrefs) {
    try {
      await syncServiceWorkerWithPrefs(effectiveSwPrefs);
    } catch (swErr) {
      console.warn("SW sync warning during persist:", swErr);
    }
  }

  // 3. File System Access API (connected Master Directory or single-file picker fallback)
  let needsSinglePicker = false;
  if (prefs.useFsApi) {
    const rootDirHandle = await getStoredDirHandle();
    if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
      handle = await writeFileToDir(rootDirHandle, cleanPath, content);
      savedDirectly = true;
      targetsUsed.push("fsapi");
    } else if (!prefs.useOpfs && !prefs.useSwCache && !prefs.useDownload) {
      // Only prompt interactive picker when FS API is the sole selected persistence target
      needsSinglePicker = true;
    }
  }

  // 4. Download Edits
  if (prefs.useDownload) {
    downloadAsBlob(content, resolvedName, mimeType);
    targetsUsed.push("download");
  }

  // Fallback if no target has succeeded yet (e.g. FS API unconnected without OPFS/Cache/Download, or all unchecked)
  if (targetsUsed.length === 0) {
    if ((needsSinglePicker || (!isDependent && prefs.useFsApi)) && "showSaveFilePicker" in window) {
      try {
        handle = await window.showSaveFilePicker({ suggestedName: resolvedName, types });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
        targetsUsed.push("fsapi-picker");
      } catch (pickerErr) {
        if (pickerErr?.name === "AbortError") {
          throw pickerErr;
        }
        downloadAsBlob(content, resolvedName, mimeType);
        targetsUsed.push("download");
      }
    } else {
      downloadAsBlob(content, resolvedName, mimeType);
      targetsUsed.push("download");
    }
  }

  await saveLocalPayload(cleanPath, content);
  recordGitBatchFile(cleanPath, content);
  if (trackPending) {
    recordPendingChange({
      path: cleanPath,
      kind: resolvedKind,
      content,
      targets: targetsUsed,
    });
  }

  return {
    savedDirectly,
    handle,
    path: cleanPath,
    targets: targetsUsed,
    opfsFallbackAlert,
  };
}

/**
 * Persists content to a target path using enabled persistence options (OPFS, SW Cache,
 * Download, and/or connected File System API directory) and records it for batch CF publish.
 *
 * @param {string} path - Target site-relative path (e.g. "/notizie/my-article.html")
 * @param {string} content - HTML or text content to save.
 * @param {string} suggestedName - Fallback suggested filename for file picker/download.
 * @param {Object[]} types - File types descriptor for picker.
 * @param {Object} [meta={}] - Optional metadata ({ kind, isDependent, trackPending }).
 * @returns {Promise<{savedDirectly: boolean, handle?: FileSystemFileHandle, path: string, targets: string[], opfsFallbackAlert?: string|null}>}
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
  });
}

/**
 * Deletes a file across all active local persistence layers (connected FS API directory,
 * OPFS, Service Worker Cache, IndexedDB payload cache, active Git batch, and pending changes).
 *
 * @param {string} path - Target site-relative path (e.g. "/about.html_pm.json")
 * @param {Object} [options={}]
 * @param {boolean} [options.removePending=true] - Remove path from `woosh:pendingChanges`.
 * @returns {Promise<{deleted: boolean, deletedFromFs: boolean, path: string, targets: string[]}>}
 */
export async function deleteFileSmart(path, options = {}) {
  const cleanPath = normalizeFilePath(path);
  const targetsUsed = [];
  let deletedFromFs = false;

  if (await deleteFromOpfs(cleanPath)) {
    targetsUsed.push("opfs");
  }

  if (await deleteFromSwCache(cleanPath)) {
    targetsUsed.push("sw-cache");
  }

  try {
    const rootDirHandle = await getStoredDirHandle();
    if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
      if (await deleteFileFromDir(rootDirHandle, cleanPath)) {
        deletedFromFs = true;
        targetsUsed.push("fsapi");
      }
    }
  } catch {}

  if (activeGitBatch) {
    activeGitBatch.delete(cleanPath);
  }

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
