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

function resolveEndpoint(overrideEndpoint) {
  const raw = (overrideEndpoint ?? loadCfWorkerPrefs().endpoint ?? "").trim();
  if (!raw) {
    throw new Error("CF Worker endpoint is not configured. Set it in Site Configuration.");
  }
  const clean = raw.replace(/\/+$/, "");
  if (clean.startsWith("/")) {
    return `${window.location.origin}${clean}`;
  }
  return clean;
}

function normalizeClientPath(rawPath) {
  let p = String(rawPath || "").trim().replace(/^\/+/, "");
  if (!p) return "index.html";
  if (p.endsWith("/")) p += "index.html";
  return p;
}

async function toUint8Array(content) {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (typeof Blob !== "undefined" && content instanceof Blob) {
    return new Uint8Array(await content.arrayBuffer());
  }
  return new TextEncoder().encode(String(content ?? ""));
}

async function parseJsonOrThrow(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text || res.statusText}`);
  }
  return data;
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
}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to Publish to CF Worker" }));
  const cleanPath = normalizeClientPath(path);
  const url = `${base}/_woosh_publish?path=${encodeURIComponent(cleanPath)}`;
  const bodyBytes = await toUint8Array(content);

  const authHeaders = await signWorkerRequest({
    method: "PUT",
    url,
    bodyBytes,
    keypair: activeKeypair,
  });

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": contentType,
      ...authHeaders,
    },
    body: bodyBytes,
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

  const res = await fetch(url, {
    method: "GET",
    headers: authHeaders,
  });

  if (!res.ok) {
    const errText = await res.text();
    let msg = errText;
    try {
      msg = JSON.parse(errText)?.error || errText;
    } catch {}
    throw new Error(msg || `HTTP ${res.status}`);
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
} = {}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to List CF Worker Backups" }));
  const query = path ? `?path=${encodeURIComponent(normalizeClientPath(path))}` : "";
  const url = `${base}/_woosh_versions${query}`;

  const authHeaders = await signWorkerRequest({
    method: "GET",
    url,
    bodyBytes: new Uint8Array(0),
    keypair: activeKeypair,
  });

  const res = await fetch(url, { method: "GET", headers: authHeaders });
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
}) {
  const base = resolveEndpoint(endpoint);
  const activeKeypair = keypair || (await ensureUnlockedKeypair({ promptTitle: "Unlock Keypair to Restore CF Worker Backup" }));
  const url = `${base}/_woosh_versions/restore`;
  const bodyBytes = new TextEncoder().encode(
    JSON.stringify({ path: normalizeClientPath(path), versionId })
  );

  const authHeaders = await signWorkerRequest({
    method: "POST",
    url,
    bodyBytes,
    keypair: activeKeypair,
  });

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: bodyBytes,
  });

  return parseJsonOrThrow(res);
}

/**
 * Checks `/_woosh_health` on the target Worker / VPS endpoint.
 */
export async function checkCfWorkerHealth(endpoint) {
  const base = resolveEndpoint(endpoint);
  const res = await fetch(`${base}/_woosh_health`);
  return parseJsonOrThrow(res);
}
