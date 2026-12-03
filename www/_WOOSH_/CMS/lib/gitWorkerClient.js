/**
 * @file gitWorkerClient.js
 * @module woosh/cms/lib/gitWorkerClient
 * @description Client API & disabled-by-default preferences store for committing atomic
 * multi-file batches to the dedicated Woosh Git Persistence Worker (or self-hosted VPS server).
 * @license AGPL-3.0-only
 */

import { getWooshLocalStore } from "../../lib/nsstore.js";
import {
  ensureUnlockedKeypair,
  signWorkerRequest,
  toBase64Url,
} from "./cfWorkerAuth.js";
import { normalizeSiteRelativePath } from "../../lib/persistStore.js";
import { fetchWithRetry, fetchWithTimeout, parseJsonOrThrow } from "../../lib/net.js";

const GIT_PREFS_KEY = "gitWorkerPrefs";

const getStore = () => getWooshLocalStore("woosh");

export const SUPPORTED_GIT_PROVIDERS = Object.freeze([
  { id: "github", label: "GitHub (Git Data API)" },
  { id: "gitlab", label: "GitLab (Repository Commits API)" },
  { id: "codeberg", label: "Codeberg / Forgejo / Gitea (Contents API)" },
  { id: "plain-git", label: "Plain Git (Smart HTTP)" },
]);

export const DEFAULT_GIT_WORKER_PREFS = Object.freeze({
  enabled: false,
  useOnPersist: false,
  provider: "github",
  endpoint: "",
  repo: "",
  apiBaseUrl: "",
  branch: "main",
  basePath: "",
  authorName: "Woosh Publisher",
  authorEmail: "woosh@localhost",
});

function sanitizeProvider(raw) {
  const val = String(raw || "github").trim().toLowerCase();
  if (val === "github" || val === "gitlab" || val === "codeberg" || val === "plain-git") {
    return val;
  }
  return "github";
}

/**
 * Loads Git Worker preferences. All Git persistence flags default to disabled.
 */
export function loadGitWorkerPrefs() {
  const raw = getStore().getItem(GIT_PREFS_KEY) || {};
  return {
    enabled: Boolean(raw.enabled),
    useOnPersist: Boolean(raw.useOnPersist),
    provider: sanitizeProvider(raw.provider),
    endpoint: typeof raw.endpoint === "string" ? raw.endpoint.trim() : "",
    repo: typeof raw.repo === "string" ? raw.repo.trim() : "",
    apiBaseUrl: typeof raw.apiBaseUrl === "string" ? raw.apiBaseUrl.trim() : "",
    branch: typeof raw.branch === "string" && raw.branch.trim() ? raw.branch.trim() : "main",
    basePath: typeof raw.basePath === "string" ? raw.basePath.trim().replace(/^\/+|\/+$/g, "") : "",
    authorName:
      typeof raw.authorName === "string" && raw.authorName.trim()
        ? raw.authorName.trim()
        : DEFAULT_GIT_WORKER_PREFS.authorName,
    authorEmail:
      typeof raw.authorEmail === "string" && raw.authorEmail.trim()
        ? raw.authorEmail.trim()
        : DEFAULT_GIT_WORKER_PREFS.authorEmail,
  };
}

/**
 * Saves Git Worker preferences into Woosh namespaced localStorage.
 */
export function saveGitWorkerPrefs(prefs) {
  const current = loadGitWorkerPrefs();
  const merged = { ...current, ...(prefs || {}) };
  const clean = {
    enabled: Boolean(merged.enabled),
    useOnPersist: Boolean(merged.useOnPersist),
    provider: sanitizeProvider(merged.provider),
    endpoint: String(merged.endpoint || "").trim().replace(/\/+$/, ""),
    repo: String(merged.repo || "").trim(),
    apiBaseUrl: String(merged.apiBaseUrl || "").trim().replace(/\/+$/, ""),
    branch: String(merged.branch || "main").trim() || "main",
    basePath: String(merged.basePath || "").trim().replace(/^\/+|\/+$/g, ""),
    authorName: String(merged.authorName || DEFAULT_GIT_WORKER_PREFS.authorName).trim() || DEFAULT_GIT_WORKER_PREFS.authorName,
    authorEmail: String(merged.authorEmail || DEFAULT_GIT_WORKER_PREFS.authorEmail).trim() || DEFAULT_GIT_WORKER_PREFS.authorEmail,
  };
  getStore().setItem(GIT_PREFS_KEY, clean);
  return clean;
}

function resolveGitEndpoint(overrideEndpoint) {
  const raw = String(overrideEndpoint ?? loadGitWorkerPrefs().endpoint ?? "").trim();
  if (!raw) {
    throw new Error("Git Worker endpoint URL is not configured. Set it in Git Worker Configuration.");
  }
  const clean = raw.replace(/\/+$/, "");
  if (clean.startsWith("/") && typeof window !== "undefined") {
    return `${window.location.origin}${clean}`;
  }
  return clean;
}

async function serializeCommitFile(entry) {
  const cleanPath = normalizeSiteRelativePath(entry.path);
  const content = entry.content;
  if (typeof content === "string") {
    return { path: cleanPath, content };
  }
  let bytes;
  if (content instanceof Uint8Array) {
    bytes = content;
  } else if (content instanceof ArrayBuffer) {
    bytes = new Uint8Array(content);
  } else if (typeof Blob !== "undefined" && content instanceof Blob) {
    bytes = new Uint8Array(await content.arrayBuffer());
  } else {
    return { path: cleanPath, content: String(content ?? "") };
  }
  // Standard base64 via base64url normalization for binary payloads
  const b64 = toBase64Url(bytes).replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (b64.length % 4)) % 4;
  return { path: cleanPath, contentBase64: b64 + "=".repeat(pad) };
}

/**
 * Checks `/_woosh_git_health` on the configured Git Worker / VPS endpoint.
 */
export async function checkGitWorkerHealth(endpoint, { timeoutMs = 8000, signal = null } = {}) {
  const base = resolveGitEndpoint(endpoint);
  const res = await fetchWithRetry(`${base}/_woosh_git_health`, {
    method: "GET",
    timeoutMs,
    retries: 1,
    signal,
  });
  return parseJsonOrThrow(res);
}

/**
 * Tests repository connectivity and branch lookup via signed `POST /_woosh_git_test`.
 */
export async function testGitWorkerConnection({ prefsOverride = null, keypair = null, timeoutMs = 15000, signal = null } = {}) {
  const prefs = prefsOverride ? { ...loadGitWorkerPrefs(), ...prefsOverride } : loadGitWorkerPrefs();
  const base = resolveGitEndpoint(prefs.endpoint);
  const activeKeypair =
    keypair ||
    (await ensureUnlockedKeypair({
      promptTitle: "Unlock Keypair to Test Git Worker",
    }));

  const url = `${base}/_woosh_git_test`;
  const bodyBytes = new TextEncoder().encode(
    JSON.stringify({
      provider: prefs.provider,
      repo: prefs.repo,
      apiBaseUrl: prefs.apiBaseUrl,
      branch: prefs.branch,
    })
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
 * Commits a batch of files into ONE single atomic Git commit via the Git Worker.
 *
 * @param {Object} opts
 * @param {Array<{ path: string, content: string|Uint8Array|ArrayBuffer|Blob }>} opts.files
 * @param {string} [opts.message]
 * @param {Object} [opts.prefsOverride]
 * @param {Object} [opts.keypair]
 * @param {number} [opts.timeoutMs=30000]
 * @param {AbortSignal|null} [opts.signal=null]
 */
export async function commitToGitWorker({
  files,
  message = "",
  prefsOverride = null,
  keypair = null,
  timeoutMs = 30000,
  signal = null,
} = {}) {
  const prefs = prefsOverride ? { ...loadGitWorkerPrefs(), ...prefsOverride } : loadGitWorkerPrefs();
  if (!prefs.enabled && !prefsOverride?.enabled) {
    throw new Error("Git persistence is disabled in Git Worker Configuration.");
  }
  const base = resolveGitEndpoint(prefs.endpoint);

  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("No files supplied for Git commit.");
  }

  // Deduplicate by normalized site path, keeping the latest content for each path
  const dedup = new Map();
  for (const item of files) {
    if (!item?.path) continue;
    const serialized = await serializeCommitFile(item);
    dedup.set(serialized.path, serialized);
  }
  const uniqueFiles = Array.from(dedup.values());
  if (uniqueFiles.length === 0) {
    throw new Error("No valid files to commit.");
  }

  const activeKeypair =
    keypair ||
    (await ensureUnlockedKeypair({
      promptTitle: "Unlock Keypair to Commit to Git",
    }));

  const url = `${base}/_woosh_git_commit`;
  const bodyBytes = new TextEncoder().encode(
    JSON.stringify({
      provider: prefs.provider,
      repo: prefs.repo,
      apiBaseUrl: prefs.apiBaseUrl,
      branch: prefs.branch,
      basePath: prefs.basePath,
      authorName: prefs.authorName,
      authorEmail: prefs.authorEmail,
      message:
        String(message || "").trim() ||
        `WOOSH CMS update (${uniqueFiles.length} file${uniqueFiles.length === 1 ? "" : "s"})`,
      files: uniqueFiles,
    })
  );

  const authHeaders = await signWorkerRequest({
    method: "POST",
    url,
    bodyBytes,
    keypair: activeKeypair,
  });

  // Never auto-retry POST commit to avoid duplicate commits if server committed before connection dropped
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
