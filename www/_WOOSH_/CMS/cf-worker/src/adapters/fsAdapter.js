/**
 * @file fsAdapter.js
 * @description Node.js filesystem & in-memory storage adapters implementing the exact
 * same contract as `kvAdapter.js`, enabling zero-rewrite migration from Cloudflare
 * Workers Free tier to a self-hosted VPS (or local preview/unit testing).
 * @license AGPL-3.0-only
 */

import fs from "node:fs/promises";
import path from "node:path";
import { classifyAssetTier, splitIntoChunks, toBase64Url } from "../core.js";

function confinePath(baseDir, relPath) {
  const baseResolved = path.resolve(baseDir);
  const full = path.resolve(baseResolved, relPath);
  if (full !== baseResolved && !full.startsWith(baseResolved + path.sep)) {
    throw new Error("Path escapes storage root.");
  }
  return full;
}

/**
 * Creates a disk-backed VPS storage adapter:
 * - Normal assets ("static") -> `<rootDir>/public/<path>`
 * - Big assets ("kv")        -> `<rootDir>/kv/<path>`
 * - Backups                  -> `<rootDir>/versions/<path>/<versionId>.json` + `.bin`
 * - Active index             -> `<rootDir>/woosh-index.json`
 *
 * @param {string} rootDir
 * @returns {Object}
 */
async function atomicWriteFile(targetPath, data, encoding = undefined) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    if (encoding) {
      await fs.writeFile(tmpPath, data, encoding);
    } else {
      await fs.writeFile(tmpPath, data);
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export function createFsAdapter(rootDir) {
  const publicDir = path.resolve(rootDir, "public");
  const kvDir = path.resolve(rootDir, "kv");
  const metaDir = path.resolve(rootDir, "meta");
  const versionsDir = path.resolve(rootDir, "versions");
  const indexPath = path.resolve(rootDir, "woosh-index.json");

  let writeTail = Promise.resolve();
  function enqueueWrite(fn) {
    const next = writeTail.then(fn, fn);
    writeTail = next.catch(() => {});
    return next;
  }

  async function readIndexMap() {
    try {
      const text = await fs.readFile(indexPath, "utf8");
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async function writeIndexMap(map) {
    await atomicWriteFile(indexPath, JSON.stringify(map, null, 2), "utf8");
  }

  async function readMeta(assetPath) {
    try {
      const mPath = confinePath(metaDir, `${assetPath}.json`);
      return JSON.parse(await fs.readFile(mPath, "utf8"));
    } catch {
      return null;
    }
  }

  function dataFileForTier(assetPath, tier) {
    return confinePath(tier === "static" ? publicDir : kvDir, assetPath);
  }

  async function backupIfExistsUnlocked(assetPath, ttlSeconds) {
    const meta = await readMeta(assetPath);
    if (!meta) return null;

    let bytes;
    try {
      bytes = await fs.readFile(dataFileForTier(assetPath, meta.tier));
    } catch {
      return null;
    }

    const versionId = `${Date.now()}-${toBase64Url(crypto.getRandomValues(new Uint8Array(4)))}`;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    const backupMeta = {
      versionId,
      path: assetPath,
      size: meta.size,
      contentType: meta.contentType,
      sha256: meta.sha256,
      createdAt: new Date().toISOString(),
      expiresAt,
      originalUpdatedAt: meta.updatedAt,
    };

    const verFolder = confinePath(versionsDir, assetPath);
    await atomicWriteFile(confinePath(verFolder, `${versionId}.bin`), bytes);
    await atomicWriteFile(confinePath(verFolder, `${versionId}.json`), JSON.stringify(backupMeta, null, 2), "utf8");

    return backupMeta;
  }

  async function putAssetUnlocked({ path: assetPath, bytes, contentType, tier, sha256, updatedAt, keyId }) {
    const prevMeta = await readMeta(assetPath);
    if (prevMeta && prevMeta.tier !== tier) {
      await fs.rm(dataFileForTier(assetPath, prevMeta.tier), { force: true });
    }

    const dataFile = dataFileForTier(assetPath, tier);
    await atomicWriteFile(dataFile, bytes);

    const meta = {
      path: assetPath,
      tier,
      size: bytes.byteLength,
      contentType,
      sha256,
      updatedAt,
      keyId,
    };
    const metaFile = confinePath(metaDir, `${assetPath}.json`);
    await atomicWriteFile(metaFile, JSON.stringify(meta, null, 2), "utf8");

    const index = await readIndexMap();
    index[assetPath] = {
      path: assetPath,
      tier,
      size: bytes.byteLength,
      contentType,
      sha256,
      updatedAt,
    };
    await writeIndexMap(index);

    return { staticSynced: tier === "static" };
  }

  return {
    async getAsset(assetPath, { headOnly = false } = {}) {
      const meta = await readMeta(assetPath);
      if (!meta) return null;
      const file = dataFileForTier(assetPath, meta.tier);
      try {
        if (headOnly) {
          await fs.access(file);
          return { meta, body: null };
        }
        const buf = await fs.readFile(file);
        return { meta, body: new Uint8Array(buf) };
      } catch {
        return null;
      }
    },

    async putAsset(opts) {
      return enqueueWrite(() => putAssetUnlocked(opts));
    },

    async deleteAsset(assetPath) {
      return enqueueWrite(async () => {
        const meta = await readMeta(assetPath);
        if (!meta) return false;
        await fs.rm(dataFileForTier(assetPath, meta.tier), { force: true });
        await fs.rm(confinePath(metaDir, `${assetPath}.json`), { force: true });

        const index = await readIndexMap();
        if (index[assetPath]) {
          delete index[assetPath];
          await writeIndexMap(index);
        }
        return true;
      });
    },

    async backupIfExists(assetPath, ttlSeconds) {
      return enqueueWrite(() => backupIfExistsUnlocked(assetPath, ttlSeconds));
    },

    async listVersions(filterPath = null) {
      const now = Date.now();
      const results = [];

      async function collectDir(dir) {
        let entries;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            await collectDir(full);
          } else if (ent.name.endsWith(".json")) {
            try {
              const info = JSON.parse(await fs.readFile(full, "utf8"));
              if (Date.parse(info.expiresAt) > now) {
                results.push(info);
              } else {
                // Lazy prune expired backup
                const binPath = full.replace(/\.json$/, ".bin");
                await fs.rm(full, { force: true });
                await fs.rm(binPath, { force: true });
              }
            } catch {}
          }
        }
      }

      if (filterPath) {
        await collectDir(confinePath(versionsDir, filterPath));
      } else {
        await collectDir(versionsDir);
      }

      results.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return results;
    },

    async restoreVersion({ path: assetPath, versionId, backupRetentionSeconds, sizeThresholdBytes, keyId }) {
      return enqueueWrite(async () => {
        const verFolder = confinePath(versionsDir, assetPath);
        let verMeta;
        let bytes;
        try {
          verMeta = JSON.parse(await fs.readFile(confinePath(verFolder, `${versionId}.json`), "utf8"));
          if (Date.parse(verMeta.expiresAt) <= Date.now()) return null;
          bytes = new Uint8Array(await fs.readFile(confinePath(verFolder, `${versionId}.bin`)));
        } catch {
          return null;
        }

        const previousBackup = await backupIfExistsUnlocked(assetPath, backupRetentionSeconds);
        const tier = classifyAssetTier(bytes.byteLength, sizeThresholdBytes);
        const updatedAt = new Date().toISOString();

        await putAssetUnlocked({
          path: assetPath,
          bytes,
          contentType: verMeta.contentType,
          tier,
          sha256: verMeta.sha256,
          updatedAt,
          keyId,
        });

        return {
          path: assetPath,
          restoredVersionId: versionId,
          tier,
          size: bytes.byteLength,
          updatedAt,
          previousBackup,
        };
      });
    },

    async listIndex() {
      const index = await readIndexMap();
      return Object.values(index);
    },
  };
}

/**
 * Creates a lightweight in-memory KV-compatible storage adapter (useful for unit tests
 * and non-destructive local dev preview in server.js).
 */
export function createMemoryKvNamespace({ nowFn = () => Date.now() } = {}) {
  const store = new Map();

  function getEntry(key) {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs && entry.expiresAtMs <= nowFn()) {
      store.delete(key);
      return null;
    }
    return entry;
  }

  return {
    _rawStore: store,
    async put(key, value, options = {}) {
      let buf;
      if (typeof value === "string") {
        buf = new TextEncoder().encode(value);
      } else if (value instanceof Uint8Array) {
        buf = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        buf = new Uint8Array(value);
      } else {
        buf = new TextEncoder().encode(String(value));
      }
      const expiresAtMs = options?.expirationTtl
        ? nowFn() + options.expirationTtl * 1000
        : null;
      store.set(key, { buf, expiresAtMs });
    },
    async get(key, type = "text") {
      const entry = getEntry(key);
      if (!entry) return null;
      if (type === "arrayBuffer") {
        return entry.buf.slice().buffer;
      }
      if (type === "stream") {
        const copy = entry.buf.slice();
        return new ReadableStream({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        });
      }
      const text = new TextDecoder().decode(entry.buf);
      if (type === "json") {
        return JSON.parse(text);
      }
      return text;
    },
    async delete(key) {
      store.delete(key);
    },
  };
}
