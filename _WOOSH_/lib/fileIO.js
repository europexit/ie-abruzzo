/**
 * @file fileIO.js
 * @description File System Access API helpers for Woosh SmartPage.
 * Centralises save-via-FS-API, direct directory file write/read, and download-as-blob patterns.
 */

import { getStoredDirHandle, verifyDirPermission } from "./dirStore.js";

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
  if (!path || path === "/") return "index.html";
  let clean = path.startsWith("/") ? path.substring(1) : path;
  if (!clean || clean === "/") return "index.html";
  if (clean.endsWith("/")) {
    return clean + "index.html";
  }
  const lastPart = clean.split("/").pop();
  if (lastPart && !lastPart.includes(".")) {
    return clean + "/index.html";
  }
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
 * Attempts to save content to a target path using the stored Directory Handle if permitted.
 * If no stored directory handle exists, falls back to showSaveFilePicker or blob download.
 *
 * @param {string} path - Target site-relative path (e.g. "/notizie/my-article.html")
 * @param {string} content - HTML or text content to save.
 * @param {string} suggestedName - Fallback suggested filename for file picker/download.
 * @param {Object[]} types - File types descriptor for picker.
 * @returns {Promise<{savedDirectly: boolean, handle?: FileSystemFileHandle}>}
 */
export async function saveFileSmart(path, content, suggestedName, types) {
  const cleanPath = normalizeFilePath(path);
  const rootDirHandle = await getStoredDirHandle();

  if (rootDirHandle && (await verifyDirPermission(rootDirHandle, true))) {
    const handle = await writeFileToDir(rootDirHandle, cleanPath, content);
    return { savedDirectly: true, handle };
  }

  // Fallback 1: showSaveFilePicker
  if ("showSaveFilePicker" in window) {
    const handle = await window.showSaveFilePicker({ suggestedName, types });
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    return { savedDirectly: false, handle };
  }

  // Fallback 2: Download blob
  downloadAsBlob(content, suggestedName);
  return { savedDirectly: false };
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
