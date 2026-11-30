/**
 * @file gitlab.js
 * @description Zero-dependency GitLab Repository Commits API adapter for atomic multi-file commits.
 * @license AGPL-3.0-only
 */

import { bytesToBase64, validateBranchName, validateRemoteUrl } from "../core.js";

function parseGitlabProject(rawRepo) {
  let clean = String(rawRepo || "").trim();
  if (/^https?:\/\//i.test(clean)) {
    clean = new URL(clean).pathname;
  }
  clean = clean.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!clean || !clean.includes("/")) {
    throw new Error('GitLab project must be "namespace/project" (or URL).');
  }
  return clean;
}

function resolveGitlabApiBase(apiBaseUrl, allowLocal) {
  const raw = String(apiBaseUrl || "").trim() || "https://gitlab.com";
  const clean = validateRemoteUrl(raw, { allowLocal });
  return clean.endsWith("/api/v4") ? clean : `${clean}/api/v4`;
}

function gitlabHeaders(token) {
  return {
    "PRIVATE-TOKEN": token,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "Woosh-Git-Worker/1.0",
  };
}

async function glFetchJson(fetchImpl, url, opts) {
  const res = await fetchImpl(url, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    const msg =
      (typeof data?.message === "string" ? data.message : JSON.stringify(data?.message)) ||
      data?.error ||
      `GitLab API error (${res.status}): ${text || res.statusText}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function testGitlabConnection({
  repo,
  branch = "main",
  apiBaseUrl = "",
  token,
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const projectPath = parseGitlabProject(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveGitlabApiBase(apiBaseUrl, allowLocal);
  const projectId = encodeURIComponent(projectPath);
  const headers = gitlabHeaders(token);

  const projectInfo = await glFetchJson(fetchImpl, `${apiBase}/projects/${projectId}`, {
    method: "GET",
    headers,
  });

  let headSha = null;
  let branchExists = false;
  try {
    const branchData = await glFetchJson(
      fetchImpl,
      `${apiBase}/projects/${projectId}/repository/branches/${encodeURIComponent(cleanBranch)}`,
      { method: "GET", headers }
    );
    headSha = branchData?.commit?.id || null;
    branchExists = Boolean(headSha);
  } catch (err) {
    if (err.status !== 404) throw err;
  }

  return {
    ok: true,
    provider: "gitlab",
    repo: projectPath,
    branch: cleanBranch,
    branchExists,
    headSha,
    defaultBranch: projectInfo?.default_branch || cleanBranch,
  };
}

export async function commitToGitlab({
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
  const projectPath = parseGitlabProject(repo);
  const cleanBranch = validateBranchName(branch);
  const apiBase = resolveGitlabApiBase(apiBaseUrl, allowLocal);
  const projectId = encodeURIComponent(projectPath);
  const headers = gitlabHeaders(token);

  let startBranch;
  let branchExists = false;
  try {
    await glFetchJson(
      fetchImpl,
      `${apiBase}/projects/${projectId}/repository/branches/${encodeURIComponent(cleanBranch)}`,
      { method: "GET", headers }
    );
    branchExists = true;
  } catch (err) {
    if (err.status !== 404) throw err;
    startBranch = undefined;
  }

  const actions = [];
  for (const file of files) {
    let exists = false;
    if (branchExists) {
      const checkRes = await fetchImpl(
        `${apiBase}/projects/${projectId}/repository/files/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(cleanBranch)}`,
        { method: "HEAD", headers }
      );
      exists = checkRes.ok;
    }
    actions.push({
      action: exists ? "update" : "create",
      file_path: file.path,
      content: bytesToBase64(file.bytes),
      encoding: "base64",
    });
  }

  const payload = {
    branch: cleanBranch,
    commit_message: message,
    author_name: author.name,
    author_email: author.email,
    actions,
  };
  if (!branchExists && startBranch) {
    payload.start_branch = startBranch;
  }

  const commit = await glFetchJson(fetchImpl, `${apiBase}/projects/${projectId}/repository/commits`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  return {
    ok: true,
    provider: "gitlab",
    repo: projectPath,
    branch: cleanBranch,
    commitSha: commit.id,
    filesCommitted: files.length,
    url: commit.web_url || null,
  };
}
