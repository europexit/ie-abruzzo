/**
 * @file sandbox.js
 * @description In-memory virtual Git repository store for testing Woosh Git persistence
 * safely inside local preview without mutating disk repositories or touching external remotes.
 * @license AGPL-3.0-only
 */

import { sha256Base64Url, validateBranchName } from "../core.js";

export function createMemoryGitSandbox() {
  const repos = new Map();

  function getBranchState(provider, repo, branch) {
    const key = `${provider}::${repo || "local/woosh-sandbox"}`;
    if (!repos.has(key)) {
      repos.set(key, new Map());
    }
    const branches = repos.get(key);
    if (!branches.has(branch)) {
      branches.set(branch, {
        headSha: null,
        commits: [],
        tree: new Map(),
      });
    }
    return branches.get(branch);
  }

  async function testConnection({ provider = "github", repo = "local/woosh-sandbox", branch = "main" }) {
    const cleanBranch = validateBranchName(branch);
    const cleanRepo = String(repo || "local/woosh-sandbox").trim() || "local/woosh-sandbox";
    const state = getBranchState(provider, cleanRepo, cleanBranch);
    return {
      ok: true,
      sandbox: true,
      provider,
      repo: cleanRepo,
      branch: cleanBranch,
      branchExists: Boolean(state.headSha),
      headSha: state.headSha,
      commitCount: state.commits.length,
    };
  }

  async function commitFiles({
    provider = "github",
    repo = "local/woosh-sandbox",
    branch = "main",
    message,
    author,
    files,
  }) {
    const cleanBranch = validateBranchName(branch);
    const cleanRepo = String(repo || "local/woosh-sandbox").trim() || "local/woosh-sandbox";
    const state = getBranchState(provider, cleanRepo, cleanBranch);

    const fileSummaries = [];
    for (const f of files) {
      state.tree.set(f.path, f.bytes);
      fileSummaries.push({ path: f.path, size: f.bytes.byteLength });
    }

    const commitMaterial = new TextEncoder().encode(
      JSON.stringify({
        parent: state.headSha,
        branch: cleanBranch,
        message,
        author,
        timestamp: Date.now(),
        paths: fileSummaries.map((f) => f.path),
      })
    );
    const commitSha = (await sha256Base64Url(commitMaterial))
      .replace(/[-_]/g, "a")
      .toLowerCase()
      .padEnd(40, "0")
      .slice(0, 40);

    const commitRecord = {
      commitSha,
      parentSha: state.headSha,
      branch: cleanBranch,
      message,
      author,
      timestamp: new Date().toISOString(),
      files: fileSummaries,
    };
    state.headSha = commitSha;
    state.commits.push(commitRecord);

    return {
      ok: true,
      sandbox: true,
      provider,
      repo: cleanRepo,
      branch: cleanBranch,
      commitSha,
      commitCount: state.commits.length,
      filesCommitted: files.length,
      files: fileSummaries.map((f) => f.path),
      url: null,
    };
  }

  function listCommits({ provider = "github", repo = "local/woosh-sandbox", branch = "main" } = {}) {
    const state = getBranchState(provider, repo, branch);
    return [...state.commits];
  }

  function readFile({ provider = "github", repo = "local/woosh-sandbox", branch = "main", path }) {
    const state = getBranchState(provider, repo, branch);
    return state.tree.get(path) || null;
  }

  return {
    testConnection,
    commitFiles,
    listCommits,
    readFile,
  };
}
