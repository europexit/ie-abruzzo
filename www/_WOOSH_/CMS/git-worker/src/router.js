/**
 * @file router.js
 * @description Runtime-agnostic HTTP request handler for the Woosh Git Persistence Worker & VPS server.
 * Handles stateless ECDSA signature verification (shared publisher keypair / AUTHORIZED_KEYS),
 * repository path/branch/SSRF validation, and atomic multi-file commits across
 * GitHub, GitLab, Codeberg/Forgejo, and Plain Git Smart HTTP.
 *
 * Zero external dependencies — portable across Cloudflare Workers, Node.js VPS, Deno, and Bun.
 * @license AGPL-3.0-only
 */

import {
  normalizeAuthor,
  normalizeCommitFiles,
  parseAuthorizedKeys,
  sanitizeCommitMessage,
  validateBranchName,
  validateProvider,
  verifySignedRequest,
} from "./core.js";
import { commitToGithub, testGithubConnection } from "./providers/github.js";
import { commitToGitlab, testGitlabConnection } from "./providers/gitlab.js";
import { commitToCodeberg, testCodebergConnection } from "./providers/codeberg.js";
import { commitToPlainGit, testPlainGitConnection } from "./providers/plainGit.js";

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

  let reqOrigin = "";
  try {
    reqOrigin = new URL(request.url).origin;
  } catch {
    return {};
  }

  if (origin === reqOrigin || list.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Woosh-Key-Id, X-Woosh-Timestamp, X-Woosh-Content-Sha256, X-Woosh-Signature",
      "Access-Control-Max-Age": "600",
    };
  }
  return {};
}

function mapUpstreamErrorStatus(err) {
  if (err?.isTimeout) return 504;
  if (err?.isUpstreamNetworkError) return 502;
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
    return err.status;
  }
  return 400;
}

const PROVIDER_ADAPTERS = {
  github: { test: testGithubConnection, commit: commitToGithub },
  gitlab: { test: testGitlabConnection, commit: commitToGitlab },
  codeberg: { test: testCodebergConnection, commit: commitToCodeberg },
  "plain-git": { test: testPlainGitConnection, commit: commitToPlainGit },
};

/**
 * Creates a portable Fetch handler for the Woosh Git Persistence Worker.
 *
 * @param {Object} [opts={}]
 * @param {Object} [opts.config={}]
 * @param {Object|null} [opts.sandbox=null] - Optional virtual sandbox provider for local preview
 * @param {typeof fetch} [opts.fetchImpl=fetch]
 * @returns {(request: Request, envOverride?: Object) => Promise<Response>}
 */
export function createGitWorkerHandler({ config = {}, sandbox = null, fetchImpl = fetch } = {}) {
  const keyCache = new Map();
  const basePrefix = String(config.basePathPrefix || "").replace(/\/+$/, "");

  const getRuntimeConfig = (envOverride = {}) => {
    const authorizedKeys = parseAuthorizedKeys(
      envOverride.AUTHORIZED_KEYS ?? config.authorizedKeys
    );
    const gitToken = String(envOverride.GIT_TOKEN ?? config.gitToken ?? "").trim();
    const gitUsername = String(envOverride.GIT_USERNAME ?? config.gitUsername ?? "x-access-token").trim();
    const allowedOrigins = envOverride.ALLOWED_ORIGINS ?? config.allowedOrigins ?? "";
    const defaultRepo = String(envOverride.DEFAULT_GIT_REPO ?? config.defaultRepo ?? "").trim();
    const defaultBranch = String(envOverride.DEFAULT_GIT_BRANCH ?? config.defaultBranch ?? "main").trim();
    const allowLocalGit =
      String(envOverride.ALLOW_LOCAL_GIT ?? config.allowLocalGit ?? "false").toLowerCase() === "true";
    const sandboxMode =
      Boolean(sandbox) &&
      String(envOverride.WOOSH_GIT_SANDBOX_MODE ?? config.sandboxMode ?? "false").toLowerCase() === "true";

    return {
      authorizedKeys,
      gitToken,
      gitUsername,
      allowedOrigins,
      defaultRepo,
      defaultBranch,
      allowLocalGit,
      sandboxMode,
    };
  };

  return async function handleRequest(request, envOverride = {}) {
    let corsHeaders = {};
    try {
      const rt = getRuntimeConfig(envOverride);
      corsHeaders = buildCorsHeaders(request, rt.allowedOrigins);
      const url = new URL(request.url);

      let pathname = url.pathname;
      if (basePrefix && pathname.startsWith(basePrefix)) {
        pathname = pathname.slice(basePrefix.length) || "/";
      }

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      // ── Health check (zero secrets exposed) ──
      if (pathname === "/_woosh_git_health" && request.method === "GET") {
        return jsonResponse(
          {
            ok: true,
            service: "woosh-git-worker",
            providers: Object.keys(PROVIDER_ADAPTERS),
            tokenConfigured: Boolean(rt.gitToken || rt.sandboxMode),
            sandboxMode: rt.sandboxMode,
            configuredKeys: Object.keys(rt.authorizedKeys),
          },
          200,
          corsHeaders
        );
      }

      const authenticate = async (bodyBytes) => {
        return verifySignedRequest(request, bodyBytes, rt.authorizedKeys, { keyCache });
      };

      // ── Test Git repository connectivity: POST /_woosh_git_test ──
      if (pathname === "/_woosh_git_test" && request.method === "POST") {
        const bodyBytes = new Uint8Array(await request.arrayBuffer());
        const auth = await authenticate(bodyBytes);
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        let payload;
        try {
          payload = bodyBytes.byteLength > 0 ? JSON.parse(new TextDecoder().decode(bodyBytes)) : {};
        } catch {
          return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, corsHeaders);
        }

        try {
          const provider = validateProvider(payload?.provider || "github");
          const repo = String(payload?.repo || rt.defaultRepo || "").trim();
          if (!repo && !rt.sandboxMode) {
            return jsonResponse({ ok: false, error: "Missing repository slug or URL." }, 400, corsHeaders);
          }
          const branch = validateBranchName(payload?.branch || rt.defaultBranch || "main");
          const apiBaseUrl = String(payload?.apiBaseUrl || "").trim();

          if (rt.sandboxMode) {
            const result = await sandbox.testConnection({ provider, repo: repo || "local/woosh-sandbox", branch });
            return jsonResponse(result, 200, corsHeaders);
          }

          const adapter = PROVIDER_ADAPTERS[provider];
          const result = await adapter.test({
            repo,
            branch,
            apiBaseUrl,
            token: rt.gitToken,
            username: rt.gitUsername,
            allowLocal: rt.allowLocalGit,
            fetchImpl,
          });
          return jsonResponse(result, 200, corsHeaders);
        } catch (err) {
          return jsonResponse({ ok: false, error: err.message }, mapUpstreamErrorStatus(err), corsHeaders);
        }
      }

      // ── Atomic multi-file commit: POST /_woosh_git_commit ──
      if (pathname === "/_woosh_git_commit" && request.method === "POST") {
        const bodyBytes = new Uint8Array(await request.arrayBuffer());
        const auth = await authenticate(bodyBytes);
        if (!auth.ok) {
          return jsonResponse({ ok: false, error: auth.error }, auth.status || 401, corsHeaders);
        }

        let payload;
        try {
          payload = JSON.parse(new TextDecoder().decode(bodyBytes));
        } catch {
          return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, corsHeaders);
        }

        try {
          const provider = validateProvider(payload?.provider || "github");
          const repo = String(payload?.repo || rt.defaultRepo || "").trim();
          if (!repo && !rt.sandboxMode) {
            return jsonResponse({ ok: false, error: "Missing repository slug or URL." }, 400, corsHeaders);
          }
          const branch = validateBranchName(payload?.branch || rt.defaultBranch || "main");
          const basePath = String(payload?.basePath || "");
          const apiBaseUrl = String(payload?.apiBaseUrl || "").trim();
          const files = normalizeCommitFiles(payload?.files, basePath);
          const author = normalizeAuthor({
            authorName: payload?.authorName,
            authorEmail: payload?.authorEmail,
          });
          const message = sanitizeCommitMessage(payload?.message, files.length);

          if (rt.sandboxMode) {
            const result = await sandbox.commitFiles({
              provider,
              repo: repo || "local/woosh-sandbox",
              branch,
              message,
              author,
              files,
            });
            return jsonResponse(result, 200, corsHeaders);
          }

          const adapter = PROVIDER_ADAPTERS[provider];
          const result = await adapter.commit({
            repo,
            branch,
            message,
            author,
            files,
            apiBaseUrl,
            token: rt.gitToken,
            username: rt.gitUsername,
            allowLocal: rt.allowLocalGit,
            fetchImpl,
          });
          return jsonResponse(result, 200, corsHeaders);
        } catch (err) {
          return jsonResponse({ ok: false, error: err.message }, mapUpstreamErrorStatus(err), corsHeaders);
        }
      }

      return jsonResponse({ ok: false, error: "Not Found" }, 404, corsHeaders);
    } catch (err) {
      const status =
        Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
      return jsonResponse({ ok: false, error: err?.message || "Internal Git worker error." }, status, corsHeaders);
    }
  };
}
