/**
 * @file assetUploaderCore.js
 * @module woosh/cms/lib/assetUploaderCore
 * @description Pure validation, path-normalization, MIME/size warning rules, and
 * active persistence-target detection for WOOSH CMS asset uploads.
 *
 * Persistence rules:
 * - OPFS Local Staging is enabled by default for instant serverless preview before publishing.
 * - File System Access API (connected Master Directory), Git Worker API, and
 *   Cloudflare Worker API remain optional immediate-publish targets.
 *
 * @license AGPL-3.0-only
 */

import { getStoredDirHandle } from "../../lib/dirStore.js";
import { loadPersistPrefs, probeOpfsSupport } from "../../lib/persistStore.js";
import { getStoredKeypairInfo, loadCfWorkerPrefs } from "./cfWorkerAuth.js";
import { loadGitWorkerPrefs } from "./gitWorkerClient.js";

/** 5 MiB soft threshold for web image assets. */
export const IMAGE_WARNING_BYTES = 5 * 1024 * 1024;

/** 25 MiB Cloudflare Workers KV single-value cap for non-image assets. */
export const CF_KV_LIMIT_BYTES = 25 * 1024 * 1024;

/**
 * Traditional web markup, stylesheet, script, data, font, document, and media
 * extensions widely served cleanly by static servers/CDNs without MIME issues.
 */
export const TRADITIONAL_WEB_EXTENSIONS = new Set([
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "json",
  "xml",
  "atom",
  "rss",
  "svg",
  "txt",
  "md",
  "webmanifest",
  "csv",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
  "pdf",
  "wasm",
]);

/** Extensions treated as image assets for the 5 MiB image size warning. */
export const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "svg",
  "ico",
  "bmp",
  "tif",
  "tiff",
]);

/** Reserved WOOSH worker route prefixes that uploaded assets cannot target. */
export const RESERVED_UPLOAD_PREFIXES = new Set([
  "_woosh_publish",
  "_woosh_export",
  "_woosh_versions",
  "_woosh_health",
  "_woosh_manifest.json",
  "_woosh_git_health",
  "_woosh_git_test",
  "_woosh_git_commit",
  "_woosh_cf_sandbox",
  "_woosh_git_sandbox",
]);

const EXTENSION_MIME_MAP = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  atom: "application/atom+xml; charset=utf-8",
  rss: "application/rss+xml; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  wasm: "application/wasm",
};

/**
 * Extracts lowercase extension (without dot) from a filename or path.
 * @param {string} filename
 * @returns {string}
 */
export function extractExtension(filename) {
  const clean = String(filename || "").split("?")[0].split("#")[0].trim();
  const base = clean.split("/").pop() || "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx + 1).toLowerCase();
}

/**
 * Returns true if extension is among traditional web markup & media extensions.
 * @param {string} ext
 * @returns {boolean}
 */
export function isTraditionalWebExtension(ext) {
  const clean = String(ext || "").trim().replace(/^\./, "").toLowerCase();
  return clean.length > 0 && TRADITIONAL_WEB_EXTENSIONS.has(clean);
}

/**
 * Returns true when an asset is an image based on extension or MIME type.
 * @param {string} filename
 * @param {string} [mimeType=""]
 * @returns {boolean}
 */
export function isImageAsset(filename, mimeType = "") {
  const mime = String(mimeType || "").trim().toLowerCase();
  if (mime.startsWith("image/")) return true;
  const ext = extractExtension(filename);
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Resolves a safe Content-Type string for Cloudflare Worker asset uploads.
 * @param {string} path
 * @param {string} [browserMimeType=""]
 * @returns {string}
 */
export function inferAssetContentType(path, browserMimeType = "") {
  const ext = extractExtension(path);
  if (ext && EXTENSION_MIME_MAP[ext]) {
    return EXTENSION_MIME_MAP[ext];
  }
  const cleanBrowserMime = String(browserMimeType || "").trim();
  if (cleanBrowserMime) {
    return cleanBrowserMime;
  }
  return "application/octet-stream";
}

/**
 * Formats byte counts cleanly with binary MiB/KiB units for UI & warnings.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) return "0 B";
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KiB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Computes the default destination folder path for asset uploads:
 * - From the main toolbar: `/assets/<current-year>/`
 * - From `<block-editor>`: same folder as the currently edited page (e.g. `/notizie/`, or `/`).
 *
 * @param {"toolbar"|"block-editor"|string} [source="toolbar"]
 * @param {string} [currentPathname="/"]
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function getDefaultAssetDir(source = "toolbar", currentPathname = "/", now = new Date()) {
  if (source === "block-editor") {
    let clean = String(currentPathname || "/").split("?")[0].split("#")[0].trim();
    if (!clean || clean === "/") return "/";
    if (clean.includes("\\") || /[\x00-\x1f\x7f]/.test(clean)) return "/";
    if (!clean.startsWith("/")) clean = `/${clean}`;

    const endsWithSlash = clean.endsWith("/");
    const parts = clean.split("/").filter(Boolean);
    if (parts.some((seg) => seg === "." || seg === "..")) {
      return "/";
    }
    if (!endsWithSlash && parts.length > 0 && parts[parts.length - 1].includes(".")) {
      parts.pop();
    }
    return parts.length > 0 ? `/${parts.join("/")}/` : "/";
  }

  const year = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getFullYear() : new Date().getFullYear();
  return `/assets/${year}/`;
}

/**
 * Normalizes and validates a site-relative folder path for asset upload.
 * Always begins and ends with `/` (e.g. `/assets/2026/`, `/`).
 * Rejects path traversal (`..`), backslashes, query/hash injection, control chars, and reserved prefixes.
 *
 * @param {string} rawDir
 * @returns {{ ok: boolean, dir?: string, error?: string }}
 */
export function normalizeAssetFolder(rawDir) {
  if (typeof rawDir !== "string") {
    return { ok: false, error: "Destination folder must be text." };
  }
  const trimmed = rawDir.trim();
  if (!trimmed || trimmed === "/") {
    return { ok: true, dir: "/" };
  }
  if (/[\x00-\x1f\x7f\\]/.test(trimmed) || trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, error: "Destination folder contains invalid characters." };
  }

  const parts = trimmed.split("/").filter((seg) => seg.length > 0);
  if (parts.length === 0) {
    return { ok: true, dir: "/" };
  }

  for (const seg of parts) {
    if (seg === "." || seg === "..") {
      return { ok: false, error: `Invalid folder segment "${seg}".` };
    }
    if (seg.startsWith(".")) {
      return { ok: false, error: `Hidden dot-segment "${seg}" is not allowed.` };
    }
  }

  if (RESERVED_UPLOAD_PREFIXES.has(parts[0])) {
    return { ok: false, error: `Folder "${parts[0]}" is reserved by WOOSH CMS.` };
  }

  return { ok: true, dir: `/${parts.join("/")}/` };
}

/**
 * Sanitizes and validates the target asset filename (without directories).
 *
 * @param {string} rawFilename
 * @returns {{ ok: boolean, filename?: string, error?: string }}
 */
export function sanitizeAssetFilename(rawFilename) {
  if (typeof rawFilename !== "string") {
    return { ok: false, error: "Filename is required." };
  }
  const trimmed = rawFilename.trim();
  if (!trimmed) {
    return { ok: false, error: "Filename is required." };
  }
  if (
    /[\x00-\x1f\x7f\\/]/.test(trimmed) ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return { ok: false, error: "Filename contains invalid path characters." };
  }
  if (trimmed === "." || trimmed === "..") {
    return { ok: false, error: `Invalid filename "${trimmed}".` };
  }
  if (trimmed.startsWith(".")) {
    return { ok: false, error: "Hidden dotfile names are not allowed." };
  }
  if (RESERVED_UPLOAD_PREFIXES.has(trimmed)) {
    return { ok: false, error: `Filename "${trimmed}" is reserved by WOOSH CMS.` };
  }
  return { ok: true, filename: trimmed };
}

/**
 * Combines folder + filename into a validated root-relative URI (`/assets/2026/photo.png`)
 * and site-relative target path (`assets/2026/photo.png`).
 *
 * @param {string} rawDir
 * @param {string} rawFilename
 * @returns {{ ok: boolean, uri?: string, siteRelPath?: string, dir?: string, filename?: string, error?: string }}
 */
export function buildAssetTargetPath(rawDir, rawFilename) {
  const dirCheck = normalizeAssetFolder(rawDir ?? "/");
  if (!dirCheck.ok) return { ok: false, error: dirCheck.error };

  const nameCheck = sanitizeAssetFilename(rawFilename ?? "");
  if (!nameCheck.ok) return { ok: false, error: nameCheck.error };

  const uri = `${dirCheck.dir}${nameCheck.filename}`;
  const siteRelPath = uri.replace(/^\/+/, "");
  const firstSegment = siteRelPath.split("/")[0];
  if (RESERVED_UPLOAD_PREFIXES.has(firstSegment)) {
    return { ok: false, error: `Target path "${firstSegment}" is reserved by WOOSH CMS.` };
  }

  return {
    ok: true,
    uri,
    siteRelPath,
    dir: dirCheck.dir,
    filename: nameCheck.filename,
  };
}

/**
 * Evaluates non-blocking pre-upload warnings for MIME compatibility and file size thresholds:
 * 1. Non-standard extension (outside traditional web markup & media extensions).
 * 2. Image file exceeding 5 MiB (`5 * 1024 * 1024` bytes).
 * 3. Non-image file exceeding Cloudflare Workers KV value limit (`25 * 1024 * 1024` bytes).
 *
 * @param {Object} params
 * @param {string} params.filename
 * @param {number} params.size
 * @param {string} [params.mimeType=""]
 * @returns {Array<{ code: "NON_STANDARD_EXTENSION"|"IMAGE_TOO_LARGE"|"CF_KV_LIMIT_EXCEEDED", severity: "warning", title: string, detail: string }>}
 */
export function evaluateAssetWarnings({ filename, size = 0, mimeType = "" } = {}) {
  const warnings = [];
  const cleanName = String(filename || "").trim();
  if (!cleanName) return warnings;

  const ext = extractExtension(cleanName);
  if (!isTraditionalWebExtension(ext)) {
    const extLabel = ext ? `.${ext}` : "no extension";
    warnings.push({
      code: "NON_STANDARD_EXTENSION",
      severity: "warning",
      title: `Non-standard file extension (${extLabel})`,
      detail:
        "This extension is not among traditional web markup or media types and may be served as application/octet-stream or face MIME-type issues on static hosts.",
    });
  }

  const byteSize = Number(size) || 0;
  const isImage = isImageAsset(cleanName, mimeType);
  if (isImage && byteSize > IMAGE_WARNING_BYTES) {
    warnings.push({
      code: "IMAGE_TOO_LARGE",
      severity: "warning",
      title: `Large image (${formatBytes(byteSize)} > 5.00 MiB)`,
      detail:
        "Image files larger than 5 MiB can slow down page loads and exceed typical static image optimization budgets.",
    });
  } else if (!isImage && byteSize > CF_KV_LIMIT_BYTES) {
    warnings.push({
      code: "CF_KV_LIMIT_EXCEEDED",
      severity: "warning",
      title: `Exceeds Cloudflare KV limit (${formatBytes(byteSize)} > 25.00 MiB)`,
      detail:
        "This file exceeds Cloudflare Workers KV's 25 MiB per-value ceiling; upload may require chunking or fail on external limits.",
    });
  }

  return warnings;
}

/**
 * Pure computation of active persistence targets eligible for asset uploads.
 * OPFS Local Staging is active by default for instant preview, while File System Access API,
 * Git Worker API, and Cloudflare Worker API are available for direct/explicit publishing.
 *
 * @param {Object} inputs
 * @param {Object} [inputs.persistPrefs]
 * @param {unknown} [inputs.dirHandle]
 * @param {Object} [inputs.gitPrefs]
 * @param {Object} [inputs.cfPrefs]
 * @param {Object|null} [inputs.cfKeypairInfo]
 * @param {boolean} [inputs.opfsSupported=true]
 * @returns {{
 *   hasAnyActive: boolean,
 *   activeIds: Array<"opfs"|"fsapi"|"git"|"cf">,
 *   targets: {
 *     opfs: { id: "opfs", label: string, enabled: boolean, available: boolean, detail: string },
 *     fsapi: { id: "fsapi", label: string, available: boolean, hasHandle: boolean, enabled: boolean, detail: string },
 *     git: { id: "git", label: string, available: boolean, endpoint: string, branch: string, detail: string },
 *     cf: { id: "cf", label: string, available: boolean, endpoint: string, unlocked: boolean, detail: string }
 *   }
 * }}
 */
export function computeAssetPersistenceState({
  persistPrefs = {},
  dirHandle = null,
  gitPrefs = {},
  cfPrefs = {},
  cfKeypairInfo = null,
  opfsSupported = true,
} = {}) {
  const opfsEnabled = persistPrefs?.useOpfs !== undefined ? Boolean(persistPrefs.useOpfs) : true;
  const opfsAvailable = opfsEnabled && Boolean(opfsSupported);

  const fsEnabled = persistPrefs?.useFsApi !== undefined ? Boolean(persistPrefs.useFsApi) : false;
  const hasHandle = Boolean(dirHandle);
  const fsAvailable = fsEnabled && hasHandle;

  const gitEnabled = Boolean(gitPrefs?.enabled);
  const gitEndpoint = String(gitPrefs?.endpoint || "").trim();
  const gitBranch = String(gitPrefs?.branch || "main").trim() || "main";
  const gitAvailable = gitEnabled && gitEndpoint.length > 0;

  const cfEndpoint = String(cfPrefs?.endpoint || "").trim();
  const cfEnabled = cfPrefs?.enabled !== undefined ? Boolean(cfPrefs.enabled) : cfEndpoint.length > 0;
  const cfHasKeypair = Boolean(cfKeypairInfo?.configured);
  const cfUnlocked = Boolean(cfKeypairInfo?.unlocked);
  const cfAvailable = cfEnabled && cfEndpoint.length > 0 && cfHasKeypair;

  const activeIds = [];
  if (opfsAvailable) activeIds.push("opfs");
  if (fsAvailable) activeIds.push("fsapi");
  if (gitAvailable) activeIds.push("git");
  if (cfAvailable) activeIds.push("cf");

  return {
    hasAnyActive: activeIds.length > 0,
    activeIds,
    targets: {
      opfs: {
        id: "opfs",
        label: "OPFS Local Staging",
        enabled: opfsEnabled,
        available: opfsAvailable,
        detail: !opfsEnabled
          ? "Local staging disabled"
          : opfsSupported
          ? "Stage in OPFS for instant preview before publishing"
          : "OPFS local browser staging unavailable",
      },
      fsapi: {
        id: "fsapi",
        label: "Local Folder (FS API)",
        enabled: fsEnabled,
        available: fsAvailable,
        hasHandle,
        detail: fsAvailable
          ? `Also write directly to ${dirHandle?.name || "Master Directory"}`
          : !fsEnabled
          ? "Disabled in Site Configuration"
          : "No Master Directory connected",
      },
      git: {
        id: "git",
        label: "Git Worker API",
        enabled: gitEnabled,
        available: gitAvailable,
        endpoint: gitEndpoint,
        branch: gitBranch,
        detail: gitAvailable
          ? `${gitPrefs?.provider || "git"} · ${gitPrefs?.repo || gitEndpoint} (${gitBranch})`
          : !gitEnabled
          ? "Disabled in Git Worker Configuration"
          : "Missing Git Worker endpoint",
      },
      cf: {
        id: "cf",
        label: "Cloudflare Worker API",
        enabled: cfEnabled,
        available: cfAvailable,
        endpoint: cfEndpoint,
        unlocked: cfUnlocked,
        detail: !cfEnabled
          ? "Disabled in CF Worker Configuration"
          : cfAvailable
          ? `${cfEndpoint}${cfUnlocked ? "" : " (will prompt to unlock keypair)"}`
          : !cfEndpoint
          ? "Missing CF Worker endpoint"
          : "No publisher keypair configured",
      },
    },
  };
}

/**
 * Returns enabled upload persistence targets for CMS UI rendering (OPFS staging first).
 *
 * @param {ReturnType<typeof computeAssetPersistenceState>} persistenceState
 * @returns {Array<{ id: string, label: string, enabled: boolean, available: boolean, detail: string }>}
 */
export function getEnabledAssetTargets(persistenceState) {
  const targets = persistenceState?.targets || {};
  return ["opfs", "fsapi", "git", "cf"]
    .map((id) => targets[id])
    .filter((t) => Boolean(t && t.enabled && !t.disabled));
}

/**
 * Reads live browser/CMS configuration & IndexedDB directory handle to evaluate
 * which asset upload targets are active right now.
 *
 * @returns {Promise<ReturnType<typeof computeAssetPersistenceState>>}
 */
export async function detectActiveAssetTargets() {
  const persistPrefs = loadPersistPrefs();
  const gitPrefs = loadGitWorkerPrefs();
  const cfPrefs = loadCfWorkerPrefs();
  const cfKeypairInfo = getStoredKeypairInfo();

  let opfsSupported = true;
  try {
    const probe = await probeOpfsSupport();
    opfsSupported = Boolean(probe.supported);
  } catch {
    opfsSupported = false;
  }

  let dirHandle = null;
  if (persistPrefs.useFsApi && typeof indexedDB !== "undefined") {
    try {
      dirHandle = await getStoredDirHandle();
    } catch {
      dirHandle = null;
    }
  }

  return computeAssetPersistenceState({
    persistPrefs,
    dirHandle,
    gitPrefs,
    cfPrefs,
    cfKeypairInfo,
    opfsSupported,
  });
}
