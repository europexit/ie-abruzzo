/**
 * @file server.test.js
 * @description Security & robustness tests for `_WOOSH_/server.js` (port validation,
 * symlink realpath confinement, precache discovery confinement, and client stream abort safety).
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { startWooshServer } from "./server.js";

test("startWooshServer rejects invalid ports and serves static files while blocking symlink escapes", async () => {
  await assert.rejects(() => startWooshServer({ port: NaN, silent: true }), /Invalid port/);
  await assert.rejects(() => startWooshServer({ port: 70000, silent: true }), /Invalid port/);

  const parentTmp = await fs.mkdtemp(path.join(os.tmpdir(), "woosh-srv-test-"));
  const siteRoot = path.join(parentTmp, "www");
  const outsideFile = path.join(parentTmp, "secret.txt");
  const cachedDir = path.join(siteRoot, "_WOOSH_", "cached");

  let running = null;
  try {
    await fs.mkdir(cachedDir, { recursive: true });
    await fs.writeFile(path.join(siteRoot, "index.html"), "<h1>Home</h1>", "utf8");
    await fs.writeFile(path.join(cachedDir, "app.css"), "body{}", "utf8");
    await fs.writeFile(outsideFile, "TOP_SECRET", "utf8");

    // Attempt symlink escape both at site root and inside precache folder
    await fs.symlink(outsideFile, path.join(siteRoot, "escape.txt"));
    await fs.symlink(outsideFile, path.join(cachedDir, "leak.txt"));

    running = await startWooshServer({ rootDir: siteRoot, port: 0, host: "127.0.0.1", silent: true });
    const base = `http://127.0.0.1:${running.port}`;

    // 1. Valid page serves 200 with CORS headers for cross-origin SRI & module loading
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get("access-control-allow-origin"), "*");
    assert.equal(homeRes.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.equal(await homeRes.text(), "<h1>Home</h1>");

    const optRes = await fetch(`${base}/_WOOSH_/cached/app.css`, { method: "OPTIONS" });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("access-control-allow-origin"), "*");
    assert.match(optRes.headers.get("access-control-allow-methods") || "", /GET/);

    // 2. Symlink escaping root is blocked with 403
    const escRes = await fetch(`${base}/escape.txt`);
    assert.equal(escRes.status, 403);
    assert.notEqual(await escRes.text(), "TOP_SECRET");

    // 3. Precache list skips escaping symlink and only lists safe internal file
    const preRes = await fetch(`${base}/_woosh_sw_precache_list`);
    assert.equal(preRes.status, 200);
    const preJson = await preRes.json();
    assert.deepEqual(preJson.files, ["/_WOOSH_/cached/app.css"]);

    // 4. Aborting a client connection mid-transfer does not crash server
    await new Promise((resolve) => {
      const req = http.get(`${base}/index.html`, (res) => {
        res.destroy();
        resolve();
      });
      req.on("error", () => resolve());
    });
    const postAbortRes = await fetch(`${base}/index.html`);
    assert.equal(postAbortRes.status, 200);
  } finally {
    if (running?.server) {
      await new Promise((r) => running.server.close(r));
    }
    await fs.rm(parentTmp, { recursive: true, force: true });
  }
});

test("_woosh_ai_proxy forwards requests to configured upstream and enforces URL/Origin guards", async () => {
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          echoedUrl: req.url,
          apiKeyHeader: req.headers["x-api-key"] || null,
          model: body.model || null,
        })
      );
    });
  });

  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;

  let running = null;
  try {
    running = await startWooshServer({ port: 0, host: "127.0.0.1", silent: true });
    const base = `http://127.0.0.1:${running.port}`;

    // Valid upstream forward
    const okRes = await fetch(`${base}/_woosh_ai_proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${upstreamPort}/v1/messages`,
        headers: { "x-api-key": "sk-ant-proxy-test", "anthropic-version": "2023-06-01" },
        body: { model: "claude-sonnet-4-5" },
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("x-woosh-ai-proxy"), "1");
    const okData = await okRes.json();
    assert.equal(okData.echoedUrl, "/v1/messages");
    assert.equal(okData.apiKeyHeader, "sk-ant-proxy-test");
    assert.equal(okData.model, "claude-sonnet-4-5");

    // Valid GET upstream forward (e.g. OpenAI /v1/models)
    const getRes = await fetch(`${base}/_woosh_ai_proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        method: "GET",
        url: `http://127.0.0.1:${upstreamPort}/v1/models`,
        headers: { Authorization: "Bearer sk-unsloth-test" },
      }),
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.echoedUrl, "/v1/models");

    // Unsupported proxy method rejected
    const badMethodRes = await fetch(`${base}/_woosh_ai_proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        method: "DELETE",
        url: `http://127.0.0.1:${upstreamPort}/v1/models`,
      }),
    });
    assert.equal(badMethodRes.status, 400);

    // Non-HTTP(S) URL rejected
    const badProtoRes = await fetch(`${base}/_woosh_ai_proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "file:///etc/passwd", body: {} }),
    });
    assert.equal(badProtoRes.status, 400);

    // Cross-origin request rejected
    const crossOriginRes = await fetch(`${base}/_woosh_ai_proxy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({
        url: `http://127.0.0.1:${upstreamPort}/v1/messages`,
        body: {},
      }),
    });
    assert.equal(crossOriginRes.status, 403);
  } finally {
    if (running?.server) {
      await new Promise((r) => running.server.close(r));
    }
    await new Promise((r) => upstream.close(r));
  }
});
