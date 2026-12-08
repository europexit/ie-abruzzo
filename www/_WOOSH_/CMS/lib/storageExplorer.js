/**
 * @file storageExplorer.js
 * @module woosh/cms/lib/storageExplorer
 * @description Multi-backend arbitrary accessible storage explorer and raw I/O adapter
 * for WOOSH Source Studio (Local Master Directory via FS API, OPFS root, SW Cache buckets,
 * and IndexedDB payload store). Preserves dotfiles and extensionless files while rejecting
 * traversal (`..`) and binary payloads.
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import {
  IGNORED_DIR_NAMES,
} from "./sourceStudioCore.js";
import {
  sanitizeArbitraryStoragePath,
  isLikelyBinaryData,
  guessContentTypeForPath,
  listOpfsTreeEntries,
  readOpfsRawFile,
  writeOpfsRawFile,
  listAllSwCacheBuckets,
  readSwCacheEntry,
  writeSwCacheEntry,
  listLocalPayloadEntries,
  readRawLocalPayload,
  saveRawLocalPayload,
  SW_EDITS_CACHE,
} from "../../lib/persistStore.js";

export const STORAGE_BACKENDS = Object.freeze({
  FS: "fs",
  OPFS: "opfs",
  SW_CACHE: "swcache",
  IDB: "idb",
});

/**
 * Formats byte count compactly for tabular-nums display.
 * @param {number} bytes
 * @returns {string}
 */
export function formatStorageBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Builds canonical composite key for Source Studio storage buffers.
 * @param {"fs"|"opfs"|"swcache"|"idb"} backend
 * @param {string} scope
 * @param {string} storagePath
 * @returns {string}
 */
export function formatStorageResourceKey(backend, scope, storagePath) {
  const safeScope = String(scope || "default");
  const cleanPath = String(storagePath || "/").startsWith("/")
    ? String(storagePath || "/")
    : `/${storagePath}`;
  return `storage:${backend}:${safeScope}:${cleanPath}`;
}

/**
 * Parses a composite storage key back into `{ backend, scope, path }`.
 * @param {string} key
 * @returns {{ backend: string, scope: string, path: string } | null}
 */
export function parseStorageResourceKey(key) {
  const raw = String(key || "");
  if (!raw.startsWith("storage:")) return null;
  const parts = raw.split(":");
  if (parts.length < 4) return null;
  const [, backend, scope, ...rest] = parts;
  return {
    backend,
    scope,
    path: rest.join(":"),
  };
}

/**
 * Organizes flat storage entries into a recursive hierarchical folder/file tree.
 * Folders sort alphabetically before files at each depth.
 *
 * @param {Array<{ path: string, [key: string]: unknown }>} entries
 * @returns {{ name: string, path: string, folders: Array, files: Array }}
 */
export function buildStorageFolderTree(entries = []) {
  const root = {
    name: "/",
    path: "/",
    foldersMap: new Map(),
    files: [],
  };

  for (const entry of entries || []) {
    if (!entry?.path) continue;
    const normPath = String(entry.path).startsWith("/")
      ? String(entry.path)
      : `/${entry.path}`;
    const segments = normPath.replace(/^\/+/, "").split("/").filter(Boolean);
    if (segments.length === 0) continue;

    let node = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const folderPath = `${node.path === "/" ? "" : node.path}/${seg}`;
      if (!node.foldersMap.has(seg)) {
        node.foldersMap.set(seg, {
          name: seg,
          path: folderPath,
          foldersMap: new Map(),
          files: [],
        });
      }
      node = node.foldersMap.get(seg);
    }

    node.files.push({
      ...entry,
      name: entry.name || segments[segments.length - 1],
      path: normPath,
    });
  }

  function finalize(node) {
    const folders = Array.from(node.foldersMap.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(finalize);
    const files = node.files.sort((a, b) => a.name.localeCompare(b.name));
    return {
      name: node.name,
      path: node.path,
      folders,
      files,
    };
  }

  return finalize(root);
}

/**
 * Recursively lists files in the connected Local Master Directory without hiding dotfiles
 * or extensionless files (skipping only `.git` and `node_modules`).
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {{ maxEntries?: number }} [opts]
 * @returns {Promise<Array<{ path: string, relPath: string, name: string, size: number, lastModified: number }>>}
 */
export async function listMasterDirRawEntries(dirHandle, { maxEntries = 1000 } = {}) {
  if (!dirHandle || typeof dirHandle.values !== "function") return [];
  const results = [];

  async function walk(handle, prefix) {
    for await (const entry of handle.values()) {
      if (results.length >= maxEntries) return;
      if (!entry?.name) continue;
      if (IGNORED_DIR_NAMES.has(entry.name)) continue;

      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === "directory") {
        await walk(entry, rel);
      } else if (entry.kind === "file") {
        let size = 0;
        let lastModified = 0;
        try {
          const f = await entry.getFile();
          size = f.size;
          lastModified = f.lastModified;
        } catch {}
        results.push({
          path: `/${rel}`,
          relPath: rel,
          name: entry.name,
          size,
          lastModified,
        });
      }
    }
  }

  await walk(dirHandle, "");
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

/**
 * Reads an arbitrary file path from a `FileSystemDirectoryHandle` using exact path segments
 * (preserving extensionless filenames like `CNAME` and root dotfiles like `.htaccess`).
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, path?: string, text?: string, isBinary?: boolean, size?: number, contentType?: string, error?: string }>}
 */
export async function readMasterDirRawFile(dirHandle, rawPath) {
  if (!dirHandle) {
    return { ok: false, error: "No Local Master Directory connected." };
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) return { ok: false, error: clean.error };

  try {
    let dir = dirHandle;
    const parts = clean.segments;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    const fh = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    const file = await fh.getFile();
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const contentType = file.type || guessContentTypeForPath(clean.path);

    if (isLikelyBinaryData(bytes, clean.path, contentType)) {
      return {
        ok: true,
        path: clean.path,
        isBinary: true,
        size: file.size,
        contentType,
      };
    }

    return {
      ok: true,
      path: clean.path,
      isBinary: false,
      size: file.size,
      contentType,
      text: new TextDecoder().decode(bytes),
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || `File not found in Master Directory: ${clean.path}`,
    };
  }
}

/**
 * Writes text content to an exact arbitrary path inside a `FileSystemDirectoryHandle`.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} rawPath
 * @param {string} content
 * @returns {Promise<{ ok: boolean, path: string }>}
 */
export async function writeMasterDirRawFile(dirHandle, rawPath, content) {
  if (!dirHandle) {
    throw new Error("No Local Master Directory connected.");
  }
  const clean = sanitizeArbitraryStoragePath(rawPath);
  if (!clean.ok) throw new Error(clean.error || "Invalid Master Directory path.");

  let dir = dirHandle;
  const parts = clean.segments;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fh.createWritable();
  await writable.write(typeof content === "string" ? content : String(content ?? ""));
  await writable.close();
  return { ok: true, path: clean.path };
}

/**
 * Discovers accessible entries across all 4 browser storage backends:
 * Local Master Directory (FS API), OPFS root, SW Cache buckets, and IndexedDB payloads.
 *
 * @param {{ maxEntries?: number }} [opts]
 * @returns {Promise<Object>}
 */
export async function discoverAllAccessibleStorage({ maxEntries = 1000 } = {}) {
  const snapshot = {
    fs: {
      supported: typeof window !== "undefined" && "showDirectoryPicker" in window,
      connected: false,
      needsPermission: false,
      dirName: "",
      entries: [],
    },
    opfs: {
      supported:
        typeof navigator !== "undefined" &&
        Boolean(navigator.storage?.getDirectory),
      entries: [],
    },
    swcache: {
      supported: typeof caches !== "undefined",
      buckets: [],
    },
    idb: {
      supported: true,
      entries: [],
    },
  };

  // 1. Master Directory
  try {
    const dirHandle = await getStoredDirHandle();
    if (dirHandle) {
      snapshot.fs.dirName = dirHandle.name || "Master Directory";
      const permitted = await verifyDirPermission(dirHandle, false);
      if (permitted) {
        snapshot.fs.connected = true;
        snapshot.fs.entries = await listMasterDirRawEntries(dirHandle, { maxEntries });
      } else {
        snapshot.fs.needsPermission = true;
      }
    }
  } catch {}

  // 2. OPFS + SW Cache + IDB in parallel
  const [opfsRes, swRes, idbRes] = await Promise.allSettled([
    listOpfsTreeEntries({ maxEntries }),
    listAllSwCacheBuckets(),
    listLocalPayloadEntries(),
  ]);

  if (opfsRes.status === "fulfilled" && Array.isArray(opfsRes.value)) {
    snapshot.opfs.entries = opfsRes.value;
  }
  if (swRes.status === "fulfilled" && Array.isArray(swRes.value)) {
    snapshot.swcache.buckets = swRes.value;
  }
  if (idbRes.status === "fulfilled" && Array.isArray(idbRes.value)) {
    snapshot.idb.entries = idbRes.value;
  }

  return snapshot;
}

/**
 * Reads a file from any accessible storage backend by descriptor.
 *
 * @param {{ backend: "fs"|"opfs"|"swcache"|"idb", scope?: string, path: string, dirHandle?: FileSystemDirectoryHandle|null }} spec
 * @returns {Promise<{ ok: boolean, path?: string, text?: string, isBinary?: boolean, size?: number, contentType?: string, error?: string }>}
 */
export async function readAccessibleStorageFile({ backend, scope = "default", path, dirHandle = null }) {
  const clean = sanitizeArbitraryStoragePath(path);
  if (!clean.ok) return { ok: false, error: clean.error };

  if (backend === STORAGE_BACKENDS.FS) {
    let handle = dirHandle;
    if (!handle) {
      handle = await getStoredDirHandle().catch(() => null);
      if (handle && !(await verifyDirPermission(handle, false).catch(() => false))) {
        return {
          ok: false,
          error: `Permission required to read Master Directory "${handle.name}". Re-authorize in Site Configuration.`,
        };
      }
    }
    return await readMasterDirRawFile(handle, clean.path);
  }

  if (backend === STORAGE_BACKENDS.OPFS) {
    return await readOpfsRawFile(clean.path);
  }

  if (backend === STORAGE_BACKENDS.SW_CACHE) {
    const bucket = scope && scope !== "default" ? scope : SW_EDITS_CACHE;
    return await readSwCacheEntry(bucket, clean.path);
  }

  if (backend === STORAGE_BACKENDS.IDB) {
    return await readRawLocalPayload(clean.path);
  }

  return { ok: false, error: `Unknown storage backend: "${backend}"` };
}

/**
 * Writes text content directly back into the specified accessible storage backend.
 *
 * @param {{ backend: "fs"|"opfs"|"swcache"|"idb", scope?: string, path: string, content: string, dirHandle?: FileSystemDirectoryHandle|null }} spec
 * @returns {Promise<{ ok: boolean, path: string, backend: string, scope: string }>}
 */
export async function writeAccessibleStorageFile({ backend, scope = "default", path, content, dirHandle = null }) {
  const clean = sanitizeArbitraryStoragePath(path);
  if (!clean.ok) throw new Error(clean.error || "Invalid storage path.");

  if (backend === STORAGE_BACKENDS.FS) {
    let handle = dirHandle;
    if (!handle) {
      handle = await getStoredDirHandle();
      if (!handle) {
        throw new Error("No Local Master Directory connected.");
      }
    }
    const granted = await verifyDirPermission(handle, true);
    if (!granted) {
      throw new Error(`Write permission denied for Master Directory "${handle.name}".`);
    }
    const res = await writeMasterDirRawFile(handle, clean.path, content);
    return { ...res, backend, scope: handle.name || "master" };
  }

  if (backend === STORAGE_BACKENDS.OPFS) {
    const res = await writeOpfsRawFile(clean.path, content);
    return { ...res, backend, scope: "root" };
  }

  if (backend === STORAGE_BACKENDS.SW_CACHE) {
    const bucket = scope && scope !== "default" ? scope : SW_EDITS_CACHE;
    const res = await writeSwCacheEntry(bucket, clean.path, content);
    return { ...res, backend, scope: bucket };
  }

  if (backend === STORAGE_BACKENDS.IDB) {
    const res = await saveRawLocalPayload(clean.path, content);
    return { ...res, backend, scope: "files" };
  }

  throw new Error(`Unsupported storage backend: "${backend}"`);
}
