/**
 * @file codeberg.js
 * @description Zero-dependency Codeberg / Forgejo / Gitea Contents API adapter
 * for atomic multi-file commits (`POST /api/v1/repos/{owner}/{repo}/contents`).
 * @license AGPL-3.0-only
 */

import {
  bytesToBase64,
  providerFetchJson,
  runPool,
  validateBranchName,
  validateRemoteUrl,
} from "../core.js";

function parseCodebergSlug(rawRepo) {
  let clean = String(rawRepo || "").trim();
  if (/^https?:\/\//i.test(clean)) {
    clean = new URL(clean).pathname;
  }
  clean = clean.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new Error('Codeberg / Forgejo repo must be "owner/repo" or a repository URL.');
  }
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error(`Invalid repository slug "${owner}/${repo}".`);
  }
  return { owner, repo, slug: `${owner}/${repo}` };
}

function resolveCodebergApiBase(apiBaseUrl, allowLocal) {
  const raw = String(apiBaseUrl || "").trim() || "https://codeberg.org";
  const clean = validateRemoteUrl(raw, { allowLocal });
  return clean.endsWith("/api/v1") ? clean : `${clean}/api/v1`;
}

function codebergHeaders(token) {
  return {
    Authorization: `token ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "Woosh-Git-Worker/1.0",
  };
}

export async function testCodebergConnection({
  repo,
  branch = "main",
  apiBaseUrl = "",
  token,
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const { owner, repo: repoName, slug } = parseCodebergSlug(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveCodebergApiBase(apiBaseUrl, allowLocal);
  const headers = codebergHeaders(token);

  const repoInfo = await providerFetchJson(
    fetchImpl,
    `${apiBase}/repos/${owner}/${repoName}`,
    { method: "GET", headers },
    "Codeberg/Forgejo API"
  );

  let headSha = null;
  let branchExists = false;
  try {
    const branchData = await providerFetchJson(
      fetchImpl,
      `${apiBase}/repos/${owner}/${repoName}/branches/${encodeURIComponent(cleanBranch)}`,
      { method: "GET", headers },
      "Codeberg/Forgejo API"
    );
    headSha = branchData?.commit?.id || null;
    branchExists = Boolean(headSha);
  } catch (err) {
    if (err.status !== 404) throw err;
  }

  return {
    ok: true,
    provider: "codeberg",
    repo: slug,
    branch: cleanBranch,
    branchExists,
    headSha,
    defaultBranch: repoInfo?.default_branch || cleanBranch,
  };
}

export async function commitToCodeberg({
  repo,
  branch = "main",
  message,
  author,
  files,
  apiBaseUrl = "",
  token,
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const { owner, repo: repoName, slug } = parseCodebergSlug(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveCodebergApiBase(apiBaseUrl, allowLocal);
  const headers = codebergHeaders(token);
  const repoApi = `${apiBase}/repos/${owner}/${repoName}`;

  const fileOps = await runPool(
    files,
    async (file) => {
      const encodedPath = file.path.split("/").map(encodeURIComponent).join("/");
      let existingSha = null;
      try {
        const existing = await providerFetchJson(
          fetchImpl,
          `${repoApi}/contents/${encodedPath}?ref=${encodeURIComponent(cleanBranch)}`,
          { method: "GET", headers },
          "Codeberg/Forgejo API"
        );
        if (existing && typeof existing.sha === "string") {
          existingSha = existing.sha;
        }
      } catch (err) {
        if (err.status !== 404) throw err;
      }

      const op = {
        operation: existingSha ? "update" : "create",
        path: file.path,
        content: bytesToBase64(file.bytes),
      };
      if (existingSha) op.sha = existingSha;
      return op;
    },
    4
  );

  const res = await providerFetchJson(
    fetchImpl,
    `${repoApi}/contents`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        branch: cleanBranch,
        message,
        author: { name: author.name, email: author.email },
        committer: { name: author.name, email: author.email },
        files: fileOps,
      }),
    },
    "Codeberg/Forgejo API"
  );

  const commitSha = res?.commit?.sha || res?.commit?.id || null;
  return {
    ok: true,
    provider: "codeberg",
    repo: slug,
    branch: cleanBranch,
    commitSha,
    filesCommitted: files.length,
    url: res?.commit?.html_url || null,
  };
}
