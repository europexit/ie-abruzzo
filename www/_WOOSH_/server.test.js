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

    // 1. Valid page serves 200
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(await homeRes.text(), "<h1>Home</h1>");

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
