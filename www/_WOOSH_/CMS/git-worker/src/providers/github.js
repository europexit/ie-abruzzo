/**
 * @file github.js
 * @description Zero-dependency GitHub Git Data API adapter for atomic multi-file commits.
 * @license AGPL-3.0-only
 */

import {
  bytesToBase64,
  providerFetchJson,
  runPool,
  validateBranchName,
  validateRemoteUrl,
} from "../core.js";

function parseGithubRepoSlug(rawRepo) {
  let clean = String(rawRepo || "").trim();
  if (/^https?:\/\//i.test(clean)) {
    const u = new URL(clean);
    clean = u.pathname;
  }
  clean = clean.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new Error('GitHub repo must be "owner/repo" or a GitHub repository URL.');
  }
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error(`Invalid GitHub repository slug "${owner}/${repo}".`);
  }
  return { owner, repo, slug: `${owner}/${repo}` };
}

function resolveGithubApiBase(apiBaseUrl, allowLocal) {
  const raw = String(apiBaseUrl || "").trim() || "https://api.github.com";
  return validateRemoteUrl(raw, { allowLocal });
}

function githubHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "Woosh-Git-Worker/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function testGithubConnection({
  repo,
  branch = "main",
  apiBaseUrl = "",
  token,
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const { owner, repo: repoName, slug } = parseGithubRepoSlug(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveGithubApiBase(apiBaseUrl, allowLocal);
  const headers = githubHeaders(token);

  const repoInfo = await providerFetchJson(
    fetchImpl,
    `${apiBase}/repos/${owner}/${repoName}`,
    { method: "GET", headers },
    "GitHub API"
  );

  let headSha = null;
  let branchExists = false;
  try {
    const refData = await providerFetchJson(
      fetchImpl,
      `${apiBase}/repos/${owner}/${repoName}/git/ref/heads/${encodeURIComponent(cleanBranch)}`,
      { method: "GET", headers },
      "GitHub API"
    );
    headSha = refData?.object?.sha || null;
    branchExists = Boolean(headSha);
  } catch (err) {
    if (err.status !== 404 && err.status !== 409) throw err;
  }

  return {
    ok: true,
    provider: "github",
    repo: slug,
    branch: cleanBranch,
    branchExists,
    headSha,
    defaultBranch: repoInfo?.default_branch || cleanBranch,
  };
}

export async function commitToGithub({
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
  const { owner, repo: repoName, slug } = parseGithubRepoSlug(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveGithubApiBase(apiBaseUrl, allowLocal);
  const headers = githubHeaders(token);
  const repoApi = `${apiBase}/repos/${owner}/${repoName}`;

  let headSha = null;
  let baseTreeSha = null;

  try {
    const refData = await providerFetchJson(
      fetchImpl,
      `${repoApi}/git/ref/heads/${encodeURIComponent(cleanBranch)}`,
      { method: "GET", headers },
      "GitHub API"
    );
    headSha = refData?.object?.sha || null;
    if (headSha) {
      const commitData = await providerFetchJson(
        fetchImpl,
        `${repoApi}/git/commits/${headSha}`,
        { method: "GET", headers },
        "GitHub API"
      );
      baseTreeSha = commitData?.tree?.sha || null;
    }
  } catch (err) {
    if (err.status !== 404 && err.status !== 409) throw err;
  }

  // Create blobs for every file in this atomic commit with bounded concurrency
  const treeEntries = await runPool(
    files,
    async (file) => {
      const blob = await providerFetchJson(
        fetchImpl,
        `${repoApi}/git/blobs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            content: bytesToBase64(file.bytes),
            encoding: "base64",
          }),
        },
        "GitHub API"
      );
      return {
        path: file.path,
        mode: "100644",
        type: "blob",
        sha: blob.sha,
      };
    },
    4
  );

  const treePayload = baseTreeSha
    ? { base_tree: baseTreeSha, tree: treeEntries }
    : { tree: treeEntries };
  const createdTree = await providerFetchJson(
    fetchImpl,
    `${repoApi}/git/trees`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(treePayload),
    },
    "GitHub API"
  );

  const createdCommit = await providerFetchJson(
    fetchImpl,
    `${repoApi}/git/commits`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        message,
        tree: createdTree.sha,
        parents: headSha ? [headSha] : [],
        author: {
          name: author.name,
          email: author.email,
          date: new Date().toISOString(),
        },
      }),
    },
    "GitHub API"
  );

  if (headSha) {
    await providerFetchJson(
      fetchImpl,
      `${repoApi}/git/refs/heads/${encodeURIComponent(cleanBranch)}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ sha: createdCommit.sha, force: false }),
      },
      "GitHub API"
    );
  } else {
    await providerFetchJson(
      fetchImpl,
      `${repoApi}/git/refs`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ref: `refs/heads/${cleanBranch}`,
          sha: createdCommit.sha,
        }),
      },
      "GitHub API"
    );
  }

  return {
    ok: true,
    provider: "github",
    repo: slug,
    branch: cleanBranch,
    commitSha: createdCommit.sha,
    treeSha: createdTree.sha,
    filesCommitted: files.length,
    url: createdCommit.html_url || null,
  };
}
