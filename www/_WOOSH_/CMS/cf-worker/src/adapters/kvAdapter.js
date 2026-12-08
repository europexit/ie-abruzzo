/**
 * @file kvAdapter.js
 * @description Cloudflare Workers KV storage adapter (+ optional Workers Assets Direct Upload API).
 * Minimizes KV operations and CPU time for the Cloudflare Free tier:
 *  - Single `__woosh_index__` key for O(1) `wget -i` URL export
 *  - Automatic chunking above 20 MiB to bypass KV's 25 MiB per-value cap
 *  - Native KV `expirationTtl` for automatic backup cleanup with zero Worker CPU
 * @license AGPL-3.0-only
 */

import {
  DEFAULT_KV_CHUNK_BYTES,
  classifyAssetTier,
  splitIntoChunks,
  toBase64Url,
} from "../core.js";

const INDEX_KEY = "__woosh_index__";

/**
 * Computes SHA-256 hex digest truncated to 32 hex chars (Cloudflare Assets manifest hash format).
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
async function cfAssetHashHex(bytes) {
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(hashBuf);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += arr[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function cfDirectFetchWithTimeout(url, init = {}, timeoutMs = 10000) {
  if (typeof AbortController !== "function") {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Optional: pushes a static-tier file into Cloudflare Workers Static Assets
 * via the Workers Assets Direct Upload API when CF_API_TOKEN / CF_ACCOUNT_ID / CF_SCRIPT_NAME exist.
 * Returns structured status so callers can observe partial static sync issues cleanly.
 */
async function trySyncToCloudflareStaticAssets({ path, bytes, contentType, env }) {
  const token = env?.CF_API_TOKEN;
  const accountId = env?.CF_ACCOUNT_ID;
  const scriptName = env?.CF_SCRIPT_NAME;
  if (!token || !accountId || !scriptName) {
    return { synced: false, error: null };
  }

  try {
    const leadingPath = "/" + path.replace(/^\/+/, "");
    const hash = await cfAssetHashHex(bytes);
    const manifest = {
      [leadingPath]: { hash, size: bytes.byteLength },
    };

    const sessionRes = await cfDirectFetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptName)}/assets-upload-session`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ manifest }),
      }
    );

    if (!sessionRes.ok) {
      return { synced: false, error: `CF Assets session HTTP ${sessionRes.status}` };
    }
    const sessionJson = await sessionRes.json();
    const jwt = sessionJson?.result?.jwt;
    const buckets = sessionJson?.result?.buckets || [];

    let completionJwt = jwt;
    if (buckets.length > 0 && jwt) {
      const form = new FormData();
      form.append(hash, new Blob([bytes], { type: contentType || "application/octet-stream" }), hash);
      const uploadRes = await cfDirectFetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/assets/upload?base64=false`,
        {
          method: "POST",
          headers: { "Authorization": `Bearer ${jwt}` },
          body: form,
        },
        15000
      );
      if (!uploadRes.ok) {
        return { synced: false, error: `CF Assets upload HTTP ${uploadRes.status}` };
      }
      const uploadJson = await uploadRes.json();
      if (uploadJson?.result?.jwt) completionJwt = uploadJson.result.jwt;
    }

    return { synced: Boolean(completionJwt), error: completionJwt ? null : "Missing completion JWT" };
  } catch (err) {
    return { synced: false, error: err?.message || "CF Assets sync failed" };
  }
}

/**
 * Creates a KV-backed storage adapter compatible with `createPublisherHandler`.
 * @param {KVNamespace} kv - Cloudflare KV namespace binding (`env.WOOSH_KV`).
 * @param {Object} [opts={}]
 * @returns {Object}
 */
export function createKvAdapter(kv, opts = {}) {
  const chunkBytes = opts.chunkBytes || DEFAULT_KV_CHUNK_BYTES;
  const env = opts.env || {};

  async function readIndexMap() {
    const raw = await kv.get(INDEX_KEY, "json");
    return raw && typeof raw === "object" ? raw : {};
  }

  async function writeIndexMap(map) {
    await kv.put(INDEX_KEY, JSON.stringify(map));
  }

  async function readMeta(path) {
    return await kv.get(`meta:${path}`, "json");
  }

  async function readPayloadBytes(meta) {
    if (!meta) return null;
    if ((meta.chunkCount || 1) <= 1) {
      const buf = await kv.get(`data:${meta.path}`, "arrayBuffer");
      return buf ? new Uint8Array(buf) : null;
    }
    const parts = [];
    let total = 0;
    for (let i = 0; i < meta.chunkCount; i++) {
      const buf = await kv.get(`chunk:${meta.path}:${i}`, "arrayBuffer");
      if (!buf) return null;
      const u8 = new Uint8Array(buf);
      parts.push(u8);
      total += u8.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }

  function streamPayload(meta) {
    if ((meta.chunkCount || 1) <= 1) {
      return kv.get(`data:${meta.path}`, "stream");
    }
    let idx = 0;
    return new ReadableStream({
      async pull(controller) {
        if (idx >= meta.chunkCount) {
          controller.close();
          return;
        }
        const buf = await kv.get(`chunk:${meta.path}:${idx}`, "arrayBuffer");
        idx += 1;
        if (!buf) {
          controller.error(new Error(`Missing chunk ${idx - 1} for ${meta.path}`));
          return;
        }
        controller.enqueue(new Uint8Array(buf));
      },
    });
  }

  return {
    async getAsset(path, { headOnly = false } = {}) {
      const meta = await readMeta(path);
      if (!meta) return null;
      if (headOnly) {
        return { meta, body: null };
      }
      const body = await streamPayload(meta);
      if (!body) return null;
      return { meta, body };
    },

    async putAsset({ path, bytes, contentType, tier, sha256, updatedAt, keyId }) {
      const chunks = splitIntoChunks(bytes, chunkBytes);
      const chunkCount = chunks.length;
      const writtenKeys = [];
      let wroteMeta = false;

      // Clean up old chunks if shrinking
      const prevMeta = await readMeta(path);
      if (prevMeta && prevMeta.chunkCount > chunkCount) {
        for (let i = chunkCount; i < prevMeta.chunkCount; i++) {
          await kv.delete(`chunk:${path}:${i}`);
        }
      }

      try {
        if (chunkCount <= 1) {
          const key = `data:${path}`;
          await kv.put(key, bytes);
          writtenKeys.push(key);
        } else {
          for (let i = 0; i < chunkCount; i++) {
            const key = `chunk:${path}:${i}`;
            await kv.put(key, chunks[i]);
            writtenKeys.push(key);
          }
        }

        const meta = {
          path,
          tier,
          size: bytes.byteLength,
          contentType,
          sha256,
          updatedAt,
          keyId,
          chunkCount,
        };
        await kv.put(`meta:${path}`, JSON.stringify(meta));
        wroteMeta = true;

        const index = await readIndexMap();
        index[path] = {
          path,
          tier,
          size: bytes.byteLength,
          contentType,
          sha256,
          updatedAt,
        };
        await writeIndexMap(index);
      } catch (err) {
        // Roll back orphaned data/chunk/meta keys if this was a new asset, or restore prevMeta
        if (!prevMeta) {
          for (const key of writtenKeys) {
            await kv.delete(key).catch(() => {});
          }
          if (wroteMeta) {
            await kv.delete(`meta:${path}`).catch(() => {});
          }
        } else if (wroteMeta) {
          await kv.put(`meta:${path}`, JSON.stringify(prevMeta)).catch(() => {});
        }
        throw err;
      }

      let staticSynced = false;
      let staticSyncError = null;
      if (tier === "static") {
        const syncRes = await trySyncToCloudflareStaticAssets({
          path,
          bytes,
          contentType,
          env,
        });
        staticSynced = Boolean(syncRes?.synced);
        staticSyncError = syncRes?.error || null;
      }

      return { staticSynced, ...(staticSyncError ? { staticSyncError } : {}) };
    },

    async deleteAsset(path) {
      const meta = await readMeta(path);
      if (!meta) return false;

      if ((meta.chunkCount || 1) <= 1) {
        await kv.delete(`data:${path}`);
      } else {
        for (let i = 0; i < meta.chunkCount; i++) {
          await kv.delete(`chunk:${path}:${i}`);
        }
      }
      await kv.delete(`meta:${path}`);

      const index = await readIndexMap();
      if (index[path]) {
        delete index[path];
        await writeIndexMap(index);
      }
      return true;
    },

    async backupIfExists(path, ttlSeconds) {
      const meta = await readMeta(path);
      if (!meta) return null;

      // Keep single-value backups under KV 25 MiB limit (skip chunked >24MiB binary backups if oversized)
      const bytes = await readPayloadBytes(meta);
      if (!bytes) return null;

      const versionId = `${Date.now()}-${toBase64Url(crypto.getRandomValues(new Uint8Array(4)))}`;
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
      const backupMeta = {
        versionId,
        path,
        size: meta.size,
        contentType: meta.contentType,
        sha256: meta.sha256,
        createdAt: new Date().toISOString(),
        expiresAt,
        originalUpdatedAt: meta.updatedAt,
        chunkCount: meta.chunkCount || 1,
      };

      const verChunks = splitIntoChunks(bytes, chunkBytes);
      backupMeta.chunkCount = verChunks.length;

      if (verChunks.length <= 1) {
        await kv.put(`verdata:${path}:${versionId}`, bytes, { expirationTtl: ttlSeconds });
      } else {
        for (let i = 0; i < verChunks.length; i++) {
          await kv.put(`verchunk:${path}:${versionId}:${i}`, verChunks[i], {
            expirationTtl: ttlSeconds,
          });
        }
      }
      await kv.put(`vermeta:${path}:${versionId}`, JSON.stringify(backupMeta), {
        expirationTtl: ttlSeconds,
      });

      const listKey = `verlist:${path}`;
      const existingList = (await kv.get(listKey, "json")) || [];
      const now = Date.now();
      const pruned = existingList.filter((v) => Date.parse(v.expiresAt) > now);
      pruned.unshift(backupMeta);
      await kv.put(listKey, JSON.stringify(pruned.slice(0, 50)), {
        expirationTtl: ttlSeconds,
      });

      return backupMeta;
    },

    async listVersions(filterPath = null) {
      const now = Date.now();
      if (filterPath) {
        const list = (await kv.get(`verlist:${filterPath}`, "json")) || [];
        return list.filter((v) => Date.parse(v.expiresAt) > now);
      }

      const index = await readIndexMap();
      const all = [];
      for (const p of Object.keys(index)) {
        const list = (await kv.get(`verlist:${p}`, "json")) || [];
        for (const item of list) {
          if (Date.parse(item.expiresAt) > now) all.push(item);
        }
      }
      all.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return all;
    },

    async restoreVersion({ path, versionId, backupRetentionSeconds, sizeThresholdBytes, keyId }) {
      const verMeta = await kv.get(`vermeta:${path}:${versionId}`, "json");
      if (!verMeta || Date.parse(verMeta.expiresAt) <= Date.now()) {
        return null;
      }

      let bytes;
      if ((verMeta.chunkCount || 1) <= 1) {
        const buf = await kv.get(`verdata:${path}:${versionId}`, "arrayBuffer");
        if (!buf) return null;
        bytes = new Uint8Array(buf);
      } else {
        const parts = [];
        let total = 0;
        for (let i = 0; i < verMeta.chunkCount; i++) {
          const buf = await kv.get(`verchunk:${path}:${versionId}:${i}`, "arrayBuffer");
          if (!buf) return null;
          const u8 = new Uint8Array(buf);
          parts.push(u8);
          total += u8.byteLength;
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const p of parts) {
          bytes.set(p, offset);
          offset += p.byteLength;
        }
      }

      const previousBackup = await this.backupIfExists(path, backupRetentionSeconds);
      const tier = classifyAssetTier(bytes.byteLength, sizeThresholdBytes);
      const updatedAt = new Date().toISOString();

      await this.putAsset({
        path,
        bytes,
        contentType: verMeta.contentType,
        tier,
        sha256: verMeta.sha256,
        updatedAt,
        keyId,
      });

      return {
        path,
        restoredVersionId: versionId,
        tier,
        size: bytes.byteLength,
        updatedAt,
        previousBackup,
      };
    },

    async listIndex() {
      const index = await readIndexMap();
      return Object.values(index);
    },
  };
}
