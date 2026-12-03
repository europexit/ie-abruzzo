/**
 * @file git-worker.test.js
 * @description Unit & integration tests for shared encrypted publisher keypairs,
 * Git Worker core validation, GitHub/GitLab/Codeberg/Plain-Git atomic commits,
 * and disabled-by-default gitWorkerClient prefs.
 *
 * Run:
 *   node --test _WOOSH_/CMS/git-worker/git-worker.test.js
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  generatePublisherKeypair,
  encryptKeypairWithPassword,
  decryptKeypairWithPassword,
  isEncryptedKeypairEnvelope,
  saveStoredKeypair,
  saveStoredKeypairEncrypted,
  loadStoredKeypair,
  getStoredKeypairInfo,
  unlockStoredKeypair,
  lockStoredKeypair,
  validateAndImportKeypair,
  signWorkerRequest,
} from "../lib/cfWorkerAuth.js";
import { loadGitWorkerPrefs, saveGitWorkerPrefs } from "../lib/gitWorkerClient.js";
import { verifySignedRequest as verifyCfWorkerSig } from "../cf-worker/src/core.js";
import {
  normalizeRepoFilePath,
  validateBranchName,
  validateRemoteUrl,
  normalizeCommitFiles,
} from "./src/core.js";
import { createGitWorkerHandler } from "./src/router.js";
import { createMemoryGitSandbox } from "./src/providers/sandbox.js";

test("Encrypted keypair lifecycle: encrypt, lock/unlock, wrong password reject, cross-worker shared signature", async () => {
  const kp = await generatePublisherKeypair("test-shared");
  assert.ok(kp.keyId && kp.privateKeyJwk && kp.publicKeyJwk);

  const envelope = await encryptKeypairWithPassword(kp, "s3cr3t-pass!");
  assert.equal(isEncryptedKeypairEnvelope(envelope), true);
  assert.equal(envelope.privateKeyJwk, undefined);
  assert.equal(envelope.keyId, kp.keyId);
  assert.deepEqual(envelope.publicKeyJwk, kp.publicKeyJwk);

  // Wrong password must fail
  await assert.rejects(
    () => decryptKeypairWithPassword(envelope, "wrong-pass"),
    /Incorrect password/i
  );

  // Correct password decrypts cleanly
  const decrypted = await decryptKeypairWithPassword(envelope, "s3cr3t-pass!");
  assert.equal(decrypted.keyId, kp.keyId);
  assert.deepEqual(decrypted.privateKeyJwk, kp.privateKeyJwk);

  // Validate import of encrypted envelope
  await assert.rejects(
    () => validateAndImportKeypair(JSON.stringify(envelope)),
    (err) => err.code === "KEYPAIR_PASSWORD_REQUIRED"
  );
  const imported = await validateAndImportKeypair(JSON.stringify(envelope), "s3cr3t-pass!");
  assert.equal(imported.keyId, kp.keyId);

  // In-memory store encrypt/lock/unlock lifecycle
  await saveStoredKeypairEncrypted(kp, "vault-pass-123");
  let info = getStoredKeypairInfo();
  assert.equal(info.encrypted, true);
  assert.equal(info.unlocked, true);
  assert.ok(loadStoredKeypair());

  lockStoredKeypair();
  info = getStoredKeypairInfo();
  assert.equal(info.encrypted, true);
  assert.equal(info.unlocked, false);
  assert.equal(loadStoredKeypair(), null);

  await assert.rejects(() => unlockStoredKeypair("bad-pass"), /Incorrect password/i);
  const unlocked = await unlockStoredKeypair("vault-pass-123");
  assert.equal(unlocked.keyId, kp.keyId);
  assert.ok(loadStoredKeypair());

  // Same keypair signs valid requests accepted by BOTH CF Static Assets Worker & Git Worker
  const authorizedKeys = { [kp.keyId]: kp.publicKeyJwk };
  const payload = new TextEncoder().encode(JSON.stringify({ provider: "github", repo: "a/b" }));
  const reqUrl = "https://worker.example.com/_woosh_git_test";
  const headers = await signWorkerRequest({
    method: "POST",
    url: reqUrl,
    bodyBytes: payload,
    keypair: unlocked,
  });

  const webReq = new Request(reqUrl, { method: "POST", headers, body: payload });
  const cfCheck = await verifyCfWorkerSig(webReq.clone(), payload, authorizedKeys);
  assert.equal(cfCheck.ok, true);
  assert.equal(cfCheck.keyId, kp.keyId);

  saveStoredKeypair(null);
});

test("Git Worker core security validation: paths, branches, and SSRF remote URLs", () => {
  assert.equal(normalizeRepoFilePath("/notizie/post.html", "public"), "public/notizie/post.html");
  assert.equal(normalizeRepoFilePath("/", ""), "index.html");
  assert.throws(() => normalizeRepoFilePath("../secret.txt"), /Invalid file path segment/);
  assert.throws(() => normalizeRepoFilePath(".git/config"), /Invalid file path segment/);
  assert.throws(() => normalizeRepoFilePath("foo\\bar.html"), /illegal characters/);
  assert.throws(() => normalizeRepoFilePath("index.html", "../outside"), /Invalid basePath/);

  assert.equal(validateBranchName("main"), "main");
  assert.equal(validateBranchName("refs/heads/release/v2"), "release/v2");
  assert.throws(() => validateBranchName("main..evil"), /Invalid Git branch/);
  assert.throws(() => validateBranchName("bad branch"), /Invalid Git branch/);
  assert.throws(() => validateBranchName("refs/foo.lock"), /Invalid Git branch/);

  assert.equal(validateRemoteUrl("https://api.github.com/"), "https://api.github.com");
  assert.throws(() => validateRemoteUrl("http://api.github.com"), /HTTPS is required/);
  assert.throws(() => validateRemoteUrl("https://127.0.0.1/git"), /blocked/);
  assert.throws(() => validateRemoteUrl("https://169.254.169.254/latest"), /blocked/);
  assert.throws(() => validateRemoteUrl("https://user:pass@github.com/a/b.git"), /embedded credentials/);
  assert.equal(validateRemoteUrl("http://localhost:8080/repo.git", { allowLocal: true }), "http://localhost:8080/repo.git");

  const files = normalizeCommitFiles([
    { path: "/index.html", content: "v1" },
    { path: "index.html", content: "v2" },
    { path: "_WOOSH_/sitemap.html", content: "<map/>" },
  ]);
  assert.equal(files.length, 2);
  assert.equal(new TextDecoder().decode(files[0].bytes), "v2");
});

test("GitHub adapter sends ONE single atomic commit for multiple files", async () => {
  const kp = await generatePublisherKeypair("gh-test");
  const authorizedKeys = { [kp.keyId]: kp.publicKeyJwk };

  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.endsWith("/git/ref/heads/main") && opts.method === "GET") {
      return new Response(JSON.stringify({ object: { sha: "1111111111111111111111111111111111111111" } }), { status: 200 });
    }
    if (url.endsWith("/git/commits/1111111111111111111111111111111111111111") && opts.method === "GET") {
      return new Response(JSON.stringify({ tree: { sha: "2222222222222222222222222222222222222222" } }), { status: 200 });
    }
    if (url.endsWith("/git/blobs") && opts.method === "POST") {
      return new Response(JSON.stringify({ sha: `blob_${calls.length}` }), { status: 201 });
    }
    if (url.endsWith("/git/trees") && opts.method === "POST") {
      return new Response(JSON.stringify({ sha: "3333333333333333333333333333333333333333" }), { status: 201 });
    }
    if (url.endsWith("/git/commits") && opts.method === "POST") {
      return new Response(JSON.stringify({ sha: "4444444444444444444444444444444444444444", html_url: "https://github.com/acme/site/commit/4444" }), { status: 201 });
    }
    if (url.endsWith("/git/refs/heads/main") && opts.method === "PATCH") {
      return new Response(JSON.stringify({ ref: "refs/heads/main" }), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const handler = createGitWorkerHandler({ fetchImpl: mockFetch });
  const bodyObj = {
    provider: "github",
    repo: "acme/site",
    branch: "main",
    message: "Atomic save",
    files: [
      { path: "index.html", content: "<h1>Home</h1>" },
      { path: "sitemap.xml", content: "<urlset/>" },
      { path: "feed.xml", content: "<feed/>" },
    ],
  };
  const bodyBytes = new TextEncoder().encode(JSON.stringify(bodyObj));
  const reqUrl = "https://git.example.com/_woosh_git_commit";
  const headers = await signWorkerRequest({ method: "POST", url: reqUrl, bodyBytes, keypair: kp });

  const res = await handler(
    new Request(reqUrl, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: bodyBytes }),
    { AUTHORIZED_KEYS: authorizedKeys, GIT_TOKEN: "ghp_secret_token_never_leaked" }
  );
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.filesCommitted, 3);
  assert.equal(json.commitSha, "4444444444444444444444444444444444444444");

  const commitPosts = calls.filter((c) => c.url.endsWith("/git/commits") && c.method === "POST");
  assert.equal(commitPosts.length, 1);
  const treePost = calls.find((c) => c.url.endsWith("/git/trees") && c.method === "POST");
  assert.equal(treePost.body.tree.length, 3);
  assert.equal(treePost.body.base_tree, "2222222222222222222222222222222222222222");
});

test("GitLab and Codeberg adapters send ONE atomic multi-file commit payload", async () => {
  const kp = await generatePublisherKeypair("gl-cb-test");
  const env = { AUTHORIZED_KEYS: { [kp.keyId]: kp.publicKeyJwk }, GIT_TOKEN: "tok_secret_123" };

  // GitLab
  let glCommitBody = null;
  const glHandler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (url.includes("/repository/branches/") && opts.method === "GET") {
        return new Response(JSON.stringify({ name: "main", commit: { id: "abc" } }), { status: 200 });
      }
      if (url.includes("/repository/files/") && opts.method === "HEAD") {
        return new Response(null, { status: url.includes("index.html") ? 200 : 404 });
      }
      if (url.endsWith("/repository/commits") && opts.method === "POST") {
        glCommitBody = JSON.parse(opts.body);
        return new Response(JSON.stringify({ id: "gl_commit_1", web_url: "https://gitlab.com/c/1" }), { status: 201 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const glPayload = new TextEncoder().encode(
    JSON.stringify({
      provider: "gitlab",
      repo: "group/site",
      branch: "main",
      files: [
        { path: "index.html", content: "updated" },
        { path: "new.html", content: "created" },
      ],
    })
  );
  const glUrl = "https://git.example.com/_woosh_git_commit";
  const glSig = await signWorkerRequest({ method: "POST", url: glUrl, bodyBytes: glPayload, keypair: kp });
  const glRes = await glHandler(new Request(glUrl, { method: "POST", headers: glSig, body: glPayload }), env);
  assert.equal(glRes.status, 200);
  assert.equal(glCommitBody.actions.length, 2);
  assert.equal(glCommitBody.actions[0].action, "update");
  assert.equal(glCommitBody.actions[1].action, "create");

  // Codeberg
  let cbBatchBody = null;
  const cbHandler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (url.includes("/contents/") && opts.method === "GET") {
        return url.includes("index.html")
          ? new Response(JSON.stringify({ sha: "old_blob_sha" }), { status: 200 })
          : new Response("Not Found", { status: 404 });
      }
      if (url.endsWith("/contents") && opts.method === "POST") {
        cbBatchBody = JSON.parse(opts.body);
        return new Response(JSON.stringify({ commit: { sha: "cb_commit_1" } }), { status: 201 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const cbPayload = new TextEncoder().encode(
    JSON.stringify({
      provider: "codeberg",
      repo: "team/site",
      branch: "main",
      files: [
        { path: "index.html", content: "updated" },
        { path: "sitemap.xml", content: "<xml/>" },
      ],
    })
  );
  const cbSig = await signWorkerRequest({ method: "POST", url: glUrl, bodyBytes: cbPayload, keypair: kp });
  const cbRes = await cbHandler(new Request(glUrl, { method: "POST", headers: cbSig, body: cbPayload }), env);
  assert.equal(cbRes.status, 200);
  assert.equal(cbBatchBody.files.length, 2);
  assert.equal(cbBatchBody.files[0].operation, "update");
  assert.equal(cbBatchBody.files[0].sha, "old_blob_sha");
  assert.equal(cbBatchBody.files[1].operation, "create");
});

test("Plain Git Smart HTTP adapter creates valid PACK v2 and pushes single atomic commit", async () => {
  const kp = await generatePublisherKeypair("plain-git-test");
  const env = { AUTHORIZED_KEYS: { [kp.keyId]: kp.publicKeyJwk }, GIT_TOKEN: "plain_tok" };

  let pushedBody = null;
  const handler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (url.endsWith("/info/refs?service=git-receive-pack")) {
        const line = "0000000000000000000000000000000000000000 capabilities^{}\0report-status\n";
        const pkt = (s) => (s.length + 4).toString(16).padStart(4, "0") + s;
        return new Response(pkt("# service=git-receive-pack\n") + "0000" + pkt(line) + "0000", { status: 200 });
      }
      if (url.endsWith("/git-receive-pack") && opts.method === "POST") {
        pushedBody = new Uint8Array(await opts.body);
        return new Response("000eunpack ok\n0018ok refs/heads/main\n0000", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const payload = new TextEncoder().encode(
    JSON.stringify({
      provider: "plain-git",
      repo: "https://git.example.com/team/site.git",
      branch: "main",
      files: [
        { path: "index.html", content: "<h1>Hello</h1>" },
        { path: "assets/app.js", content: "console.log(1);" },
      ],
    })
  );
  const url = "https://worker.example.com/_woosh_git_commit";
  const sig = await signWorkerRequest({ method: "POST", url, bodyBytes: payload, keypair: kp });
  const res = await handler(new Request(url, { method: "POST", headers: sig, body: payload }), env);
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.ok, true);
  assert.match(json.commitSha, /^[0-9a-f]{40}$/);
  assert.ok(pushedBody && pushedBody.length > 40);
  const pushedText = new TextDecoder().decode(pushedBody);
  assert.ok(pushedText.includes(`refs/heads/main`));
  assert.ok(pushedText.includes("PACK"));
});

test("Git Worker health check never leaks GIT_TOKEN and gitWorkerClient defaults are disabled", async () => {
  const defaults = loadGitWorkerPrefs();
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.useOnPersist, false);

  const saved = saveGitWorkerPrefs({ enabled: true, repo: "owner/repo" });
  assert.equal(saved.enabled, true);
  saveGitWorkerPrefs({ enabled: false, useOnPersist: false, endpoint: "", repo: "" });

  const sandbox = createMemoryGitSandbox();
  const handler = createGitWorkerHandler({
    sandbox,
    config: { sandboxMode: "true", gitToken: "ULTRA_SECRET_GIT_TOKEN_999" },
  });
  const res = await handler(new Request("https://git.example.com/_woosh_git_health"));
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.equal(text.includes("ULTRA_SECRET_GIT_TOKEN_999"), false);
  const json = JSON.parse(text);
  assert.equal(json.tokenConfigured, true);
});

test("Codeberg _woosh_git_test calls testCodebergConnection, upstream 503/429 propagate, and GET retries recover", async () => {
  const kp = await generatePublisherKeypair("cb-test-route");
  const env = { AUTHORIZED_KEYS: { [kp.keyId]: kp.publicKeyJwk }, GIT_TOKEN: "cb_tok" };

  let repoGetCount = 0;
  let postContentsCalled = false;
  const handler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (url.endsWith("/repos/team/site") && opts.method === "GET") {
        repoGetCount++;
        if (repoGetCount === 1) {
          return new Response("Temporarily overloaded", { status: 503 });
        }
        return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
      }
      if (url.includes("/branches/main") && opts.method === "GET") {
        return new Response(JSON.stringify({ commit: { id: "cb_head_sha" } }), { status: 200 });
      }
      if (url.endsWith("/contents") && opts.method === "POST") {
        postContentsCalled = true;
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const payload = new TextEncoder().encode(
    JSON.stringify({ provider: "codeberg", repo: "team/site", branch: "main" })
  );
  const testUrl = "https://git.example.com/_woosh_git_test";
  const headers = await signWorkerRequest({ method: "POST", url: testUrl, bodyBytes: payload, keypair: kp });
  const res = await handler(new Request(testUrl, { method: "POST", headers, body: payload }), env);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.provider, "codeberg");
  assert.equal(json.headSha, "cb_head_sha");
  assert.equal(repoGetCount, 2); // recovered on retry
  assert.equal(postContentsCalled, false); // did NOT run commitToCodeberg!

  // Persistent upstream 429 on commit must propagate 429 (not 400) and NOT retry POST
  let postCommitAttempts = 0;
  const rateLimitHandler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (opts.method === "GET" && url.includes("/branches/main")) {
        return new Response(JSON.stringify({ name: "main", commit: { id: "abc" } }), { status: 200 });
      }
      if (opts.method === "HEAD") {
        return new Response(null, { status: 200 });
      }
      if (opts.method === "POST" && url.endsWith("/repository/commits")) {
        postCommitAttempts++;
        return new Response(JSON.stringify({ message: "Rate limit exceeded" }), { status: 429 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const glCommitPayload = new TextEncoder().encode(
    JSON.stringify({
      provider: "gitlab",
      repo: "group/site",
      branch: "main",
      files: [{ path: "index.html", content: "hi" }],
    })
  );
  const commitUrl = "https://git.example.com/_woosh_git_commit";
  const commitHdr = await signWorkerRequest({ method: "POST", url: commitUrl, bodyBytes: glCommitPayload, keypair: kp });
  const rateRes = await rateLimitHandler(
    new Request(commitUrl, { method: "POST", headers: commitHdr, body: glCommitPayload }),
    env
  );
  assert.equal(rateRes.status, 429);
  assert.equal(postCommitAttempts, 1);

  // GitLab 500 on HEAD file check fails with 500 instead of silently assuming action: "create"
  let glCommitCalledOnHead500 = false;
  const headFailHandler = createGitWorkerHandler({
    fetchImpl: async (url, opts) => {
      if (opts.method === "GET" && url.includes("/branches/main")) {
        return new Response(JSON.stringify({ name: "main", commit: { id: "abc" } }), { status: 200 });
      }
      if (opts.method === "HEAD") {
        return new Response(null, { status: 500 });
      }
      if (opts.method === "POST" && url.endsWith("/repository/commits")) {
        glCommitCalledOnHead500 = true;
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const headFailRes = await headFailHandler(
    new Request(commitUrl, { method: "POST", headers: commitHdr, body: glCommitPayload }),
    env
  );
  assert.equal(headFailRes.status, 500);
  assert.equal(glCommitCalledOnHead500, false);
});
