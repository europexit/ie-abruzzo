/**
 * @file cfWorkerClient.js
 * @module woosh/cms/lib/cfWorkerClient
 * @description Client API for publishing pages/assets to the Woosh CF Worker (or VPS),
 * listing/restoring naive version backups, and exporting `wget -i` URL lists.
 * @license AGPL-3.0-only
 */

import {
  ensureUnlockedKeypair,
  loadCfWorkerPrefs,
  signWorkerRequest,
} from "./cfWorkerAuth.js";
import { normalizeSiteRelativePath } from "../../lib/persistStore.js";
import { fetchWithRetry, fetchWithTimeout, parseJsonOrThrow } from "../../lib/net.js";

function resolveEndpoint(overrideEndpoint) {
  const prefs = loadCfWorkerPrefs();
  if (overrideEndpoint === undefined && !prefs.enabled) {
    throw new Error("CF Worker persistence is disabled in CF Worker Configuration.");
  }
  const raw = (overrideEndpoint ?? prefs.endpoint ?? "").trim();
  if (!raw) {
    throw new Error("CF Worker endpoint is not configured. Set it in Site Configuration.");
  }
  const clean = raw.replace(/\/+$/, "");
  if (clean.startsWith("/") && typeof window !== "undefined") {
    return `${window.location.origin}${clean}`;
  }
  return clean;
}

async function toUint8Array(content) {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (typeof Blob !== "undefined" && content instanceof Blob) {
    return new Uint8Array(await content.arrayBuffer());
  }
  return new TextEncoder().encode(String(content ?? ""));
}

/**
 * Publishes an HTML page or binary asset to the configured CF Worker / VPS endpoint.
 */
export async function publishToCfWorker({
  path,
  content,
  contentType = "text/html; charset=utf-8",
  endpoint,
  keypair,
  timeoutMs = 20000,
  signal = null,
}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to Publish to CF Worker" }));
  const cleanPath = normalizeSiteRelativePath(path);
  const url = `${base}/_woosh_publish?path=${encodeURIComponent(cleanPath)}`;
  const bodyBytes = await toUint8Array(content);

  const authHeaders = await signWorkerRequest({
    method: "PUT",
    url,
    bodyBytes,
    keypair: activeKeypair,
  });

  // PUT /_woosh_publish is safe to retry once on transient 5xx/network failures when keypair & content are unchanged
  const res = await fetchWithRetry(url, {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      ...authHeaders,
    },
    body: bodyBytes,
    timeoutMs,
    retries: 1,
    retryUnsafe: true,
    signal,
  });

  return parseJsonOrThrow(res);
}

/**
 * Fetches the plain URL list (for `wget -i`) or JSON manifest from `/_woosh_export`.
 */
export async function exportCfWorkerUrls({
  endpoint,
  keypair,
  format = "urls",
  timeoutMs = 12000,
  signal = null,
} = {}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to Export CF Worker URLs" }));
  const url = `${base}/_woosh_export${format === "json" ? "?format=json" : ""}`;

  const authHeaders = await signWorkerRequest({
    method: "GET",
    url,
    bodyBytes: new Uint8Array(0),
    keypair: activeKeypair,
  });

  const res = await fetchWithRetry(url, {
    method: "GET",
    headers: authHeaders,
    timeoutMs,
    retries: 2,
    signal,
  });

  if (!res.ok) {
    await parseJsonOrThrow(res);
  }

  return format === "json" ? res.json() : res.text();
}

/**
 * Lists non-expired backup versions stored for a path (or all paths).
 */
export async function listCfWorkerVersions({
  endpoint,
  keypair,
  path = "",
  timeoutMs = 10000,
  signal = null,
} = {}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to List CF Worker Backups" }));
  const query = path ? `?path=${encodeURIComponent(normalizeSiteRelativePath(path))}` : "";
  const url = `${base}/_woosh_versions${query}`;

  const authHeaders = await signWorkerRequest({
    method: "GET",
    url,
    bodyBytes: new Uint8Array(0),
    keypair: activeKeypair,
  });

  const res = await fetchWithRetry(url, {
    method: "GET",
    headers: authHeaders,
    timeoutMs,
    retries: 2,
    signal,
  });
  return parseJsonOrThrow(res);
}

/**
 * Restores a backed-up version of an overwritten page/asset.
 */
export async function restoreCfWorkerVersion({
  endpoint,
  keypair,
  path,
  versionId,
  timeoutMs = 15000,
  signal = null,
}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to Restore CF Worker Backup" }));
  const url = `${base}/_woosh_versions/restore`;
  const bodyBytes = new TextEncoder().encode(
    JSON.stringify({ path: normalizeSiteRelativePath(path), versionId })
  );

  const authHeaders = await signWorkerRequest({
    method: "POST",
    url,
    bodyBytes,
    keypair: activeKeypair,
  });

  const res = await fetchWithTimeout(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: bodyBytes,
    timeoutMs,
    signal,
  });

  return parseJsonOrThrow(res);
}

/**
 * Checks `/_woosh_health` on the target Worker / VPS endpoint.
 */
export async function checkCfWorkerHealth(endpoint, { timeoutMs = 8000, signal = null } = {}) {
  const base = resolveEndpoint(endpoint);
  const res = await fetchWithRetry(`${base}/_woosh_health`, {
    method: "GET",
    timeoutMs,
    retries: 1,
    signal,
  });
  return parseJsonOrThrow(res);
}
