/**
 * @file router.js
 * @description Runtime-agnostic HTTP request handler for the Woosh asset publisher.
 * Handles stateless ECDSA signature verification, size-based routing (static vs KV),
 * naive TTL-backed versioning on overwrites, plain URL list export for `wget -i`,
 * and zero-processing asset serving.
 *
 * Portable across Cloudflare Workers, Node.js VPS, Deno, and Bun.
 * @license AGPL-3.0-only
 */

import {
  DEFAULT_BACKUP_RETENTION_DAYS,
  DEFAULT_SIZE_THRESHOLD_BYTES,
  classifyAssetTier,
  formatWgetUrlList,
  guessContentType,
  normalizeAssetPath,
  parseAuthorizedKeys,
  sha256Base64Url,
  verifySignedRequest,
} from "./core.js";

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function buildCorsHeaders(request, allowedOrigins) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const list = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : String(allowedOrigins || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  // Never emit wildcard CORS on authenticated endpoints; allow explicit allowlist or same-origin
  let reqOrigin = "";
  try {
    reqOrigin = new URL(request.url).origin;
  } catch {}
  if (origin === reqOrigin || list.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, HEAD, PUT, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Woosh-Key-Id, X-Woosh-Timestamp, X-Woosh-Content-Sha256, X-Woosh-Signature, X-Woosh-Path",
      "Access-Control-Max-Age": "600",
    };
  }
  return {};
}

/**
 * Creates a portable Fetch handler for Woosh publishing & asset serving.
 *
 * @param {Object} opts
 * @param {Object} opts.storage - Storage adapter implementing getAsset, putAsset, deleteAsset, backupIfExists, listVersions, restoreVersion, listIndex.
 * @param {Object} [opts.assetsBinding=null] - Optional Cloudflare Workers ASSETS binding.
 * @param {Object} [opts.config={}] - Runtime configuration.
 * @returns {(request: Request, envCtx?: Object) => Promise<Response>}
 */
export function createPublisherHandler({ storage, assetsBinding = null, config = {} }) {
  const keyCache = new Map();
  const basePrefix = String(config.basePathPrefix || "").replace(/\/+$/, "");

  const getRuntimeConfig = (envOverride = {}) => {
    const threshold = Number(
      envOverride.ASSET_SIZE_THRESHOLD_BYTES ??
        config.sizeThresholdBytes ??
        DEFAULT_SIZE_THRESHOLD_BYTES
    );
    const retentionDays = Number(
      envOverride.BACKUP_RETENTION_DAYS ??
        config.backupRetentionDays ??
        DEFAULT_BACKUP_RETENTION_DAYS
    );
    const authorizedKeys = parseAuthorizedKeys(
      envOverride.AUTHORIZED_KEYS ?? config.authorizedKeys
    );
    const siteOrigin = String(envOverride.SITE_ORIGIN ?? config.siteOrigin ?? "").replace(/\/+$/, "");
    const allowedOrigins = envOverride.ALLOWED_ORIGINS ?? config.allowedOrigins ?? "";
    const allowPublicExport =
      String(envOverride.ALLOW_PUBLIC_EXPORT ?? config.allowPublicExport ?? "false").toLowerCase() === "true";

    return {
      sizeThresholdBytes: Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_SIZE_THRESHOLD_BYTES,
      backupRetentionSeconds: Math.max(
        60,
        Math.round((Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : DEFAULT_BACKUP_RETENTION_DAYS) * 86400)
      ),
      authorizedKeys,
      siteOrigin,
      allowedOrigins,
      allowPublicExport,
    };
  };

  return async function handleRequest(request, envOverride = {}) {
    let corsHeaders = {};
    try {
      const url = new URL(request.url);
      const rt = getRuntimeConfig(envOverride);
      corsHeaders = buildCorsHeaders(request, rt.allowedOrigins);

      let pathname = url.pathname;
      if (basePrefix && pathname.startsWith(basePrefix)) {
        pathname = pathname.slice(basePrefix.length) || "/";
      }

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      // ── Health check (lightweight, zero KV ops) ──
      if (pathname === "/_woosh_health" && request.method === "GET") {
        return jsonResponse(
          {
            ok: true,
            sizeThresholdBytes: rt.sizeThresholdBytes,
            backupRetentionDays: Math.round(rt.backupRetentionSeconds / 86400),
            configuredKeys: Object.keys(rt.authorizedKeys),
          },
          200,
          corsHeaders
        );
      }

      // ── Helper: authenticate request against canonical pathname (with or without basePrefix) ──
      const authenticate = async (bodyBytes) => {
        return verifySignedRequest(request, bodyBytes, rt.authorizedKeys, { keyCache });
      };

      // ── Publish / Upload asset: PUT or POST /_woosh_publish ──
      if (pathname === "/_woosh_publish" && (request.method === "PUT" || request.method === "POST")) {
        const bodyBytes = new Uint8Array(await request.arrayBuffer());
        const auth = await authenticate(bodyBytes);
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        const rawPath = url.searchParams.get("path") || request.headers.get("X-Woosh-Path") || "";
        let canonicalPath;
        try {
          canonicalPath = normalizeAssetPath(rawPath, { allowDirectoryIndex: true });
        } catch (err) {
          return jsonResponse({ ok: false, error: err.message }, 400, corsHeaders);
        }

        const contentType =
          request.headers.get("Content-Type")?.split(";")[0]?.trim() ||
          guessContentType(canonicalPath);
        const finalContentType = contentType === "application/octet-stream"
          ? guessContentType(canonicalPath)
          : (request.headers.get("Content-Type") || guessContentType(canonicalPath));

        const tier = classifyAssetTier(bodyBytes.byteLength, rt.sizeThresholdBytes);
        const sha256 = await sha256Base64Url(bodyBytes);
        const nowIso = new Date().toISOString();

        // Naive versioning: back up existing asset if overwritten
        const backup = await storage.backupIfExists(canonicalPath, rt.backupRetentionSeconds);

        const putResult = await storage.putAsset({
          path: canonicalPath,
          bytes: bodyBytes,
          contentType: finalContentType,
          tier,
          sha256,
          updatedAt: nowIso,
          keyId: auth.keyId,
        });

        const origin = rt.siteOrigin || url.origin;
        const publicUrl = `${origin}${basePrefix}/${canonicalPath}`;

        const resBody = {
          ok: true,
          path: canonicalPath,
          url: publicUrl,
          tier,
          size: bodyBytes.byteLength,
          contentType: finalContentType,
          sha256,
          updatedAt: nowIso,
          staticSynced: Boolean(putResult?.staticSynced),
          backup: backup || null,
        };
        if (putResult?.staticSyncError) {
          resBody.staticSyncWarning = putResult.staticSyncError;
        }
        return jsonResponse(resBody, 200, corsHeaders);
      }

      // ── Delete asset (creates version backup before removing): DELETE /_woosh_publish ──
      if (pathname === "/_woosh_publish" && request.method === "DELETE") {
        const bodyBytes = new Uint8Array(await request.arrayBuffer());
        const auth = await authenticate(bodyBytes);
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        const rawPath = url.searchParams.get("path") || request.headers.get("X-Woosh-Path") || "";
        let canonicalPath;
        try {
          canonicalPath = normalizeAssetPath(rawPath, { allowDirectoryIndex: true });
        } catch (err) {
          return jsonResponse({ ok: false, error: err.message }, 400, corsHeaders);
        }

        const backup = await storage.backupIfExists(canonicalPath, rt.backupRetentionSeconds);
        const deleted = await storage.deleteAsset(canonicalPath);

        return jsonResponse(
          { ok: true, path: canonicalPath, deleted, backup: backup || null },
          200,
          corsHeaders
        );
      }

      // ── Export URL list for `wget -i`: GET /_woosh_export ──
      if (pathname === "/_woosh_export" && request.method === "GET") {
        if (!rt.allowPublicExport) {
          const auth = await authenticate(new Uint8Array(0));
          if (!auth.ok) {
            return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
          }
        }

        const items = await storage.listIndex();
        const origin = (rt.siteOrigin || url.origin) + basePrefix;
        const format = url.searchParams.get("format") || "urls";

        if (format === "json") {
          return jsonResponse(
            {
              ok: true,
              origin,
              count: items.length,
              items: items.map((item) => ({
                ...item,
                url: `${origin}/${item.path}`,
              })),
            },
            200,
            corsHeaders
          );
        }

        const textList = formatWgetUrlList(origin, items);
        return new Response(textList, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": 'attachment; filename="woosh-urls.txt"',
            "Cache-Control": "no-store",
            ...corsHeaders,
          },
        });
      }

      // ── List naive backups: GET /_woosh_versions?path=... ──
      if (pathname === "/_woosh_versions" && request.method === "GET") {
        const auth = await authenticate(new Uint8Array(0));
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        const rawPath = url.searchParams.get("path");
        let filterPath = null;
        if (rawPath) {
          try {
            filterPath = normalizeAssetPath(rawPath, { allowDirectoryIndex: true });
          } catch (err) {
            return jsonResponse({ ok: false, error: err.message }, 400, corsHeaders);
          }
        }

        const versions = await storage.listVersions(filterPath);
        return jsonResponse({ ok: true, path: filterPath, versions }, 200, corsHeaders);
      }

      // ── Restore naive backup: POST /_woosh_versions/restore ──
      if (pathname === "/_woosh_versions/restore" && request.method === "POST") {
        const bodyBytes = new Uint8Array(await request.arrayBuffer());
        const auth = await authenticate(bodyBytes);
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        let payload;
        try {
          payload = JSON.parse(new TextDecoder().decode(bodyBytes));
        } catch {
          return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400, corsHeaders);
        }

        let canonicalPath;
        try {
          canonicalPath = normalizeAssetPath(payload?.path || "", { allowDirectoryIndex: true });
        } catch (err) {
          return jsonResponse({ ok: false, error: err.message }, 400, corsHeaders);
        }

        const versionId = String(payload?.versionId || "").trim();
        if (!versionId) {
          return jsonResponse({ ok: false, error: "Missing versionId." }, 400, corsHeaders);
        }

        const restored = await storage.restoreVersion({
          path: canonicalPath,
          versionId,
          backupRetentionSeconds: rt.backupRetentionSeconds,
          sizeThresholdBytes: rt.sizeThresholdBytes,
          keyId: auth.keyId,
        });

        if (!restored) {
          return jsonResponse({ ok: false, error: "Backup version not found or expired." }, 404, corsHeaders);
        }

        return jsonResponse({ ok: true, restored }, 200, corsHeaders);
      }

      // ── Serve published assets (KV / static fallback, zero SSI or template processing) ──
      if (request.method === "GET" || request.method === "HEAD") {
        let canonicalPath;
        try {
          canonicalPath = normalizeAssetPath(pathname, { allowDirectoryIndex: true });
        } catch {
          return new Response("Invalid asset path", { status: 400, headers: corsHeaders });
        }

        // 1. If a Workers ASSETS binding was provided and invoked, check it first
        if (assetsBinding && typeof assetsBinding.fetch === "function") {
          const assetRes = await assetsBinding.fetch(request);
          if (assetRes && assetRes.status !== 404) {
            return assetRes;
          }
        }

        // 2. Serve from KV / FS storage (big assets or newly published assets)
        const asset = await storage.getAsset(canonicalPath, { headOnly: request.method === "HEAD" });
        if (!asset) {
          return new Response("Not Found", { status: 404, headers: corsHeaders });
        }

        const headers = new Headers({
          "Content-Type": asset.meta.contentType || guessContentType(canonicalPath),
          "ETag": `"${asset.meta.sha256 || ""}"`,
          "Cache-Control": asset.meta.tier === "kv"
            ? "public, max-age=3600"
            : "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
          "X-Woosh-Storage-Tier": asset.meta.tier || "kv",
          ...corsHeaders,
        });

        if (asset.meta.size !== undefined) {
          headers.set("Content-Length", String(asset.meta.size));
        }

        return new Response(request.method === "HEAD" ? null : asset.body, {
          status: 200,
          headers,
        });
      }

      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
      return jsonResponse(
        { ok: false, error: err?.message || "Publisher internal error." },
        status,
        corsHeaders
      );
    }
  };
}
