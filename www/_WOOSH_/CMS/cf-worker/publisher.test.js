/**
 * @file publisher.test.js
 * @description Unit tests for portable CF Worker publisher cryptography, asset tiering, and adapters.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  classifyAssetTier,
  computeKeyId,
  normalizeAssetPath,
  sha256Base64Url,
  toBase64Url,
} from "./src/core.js";
import { createKvAdapter } from "./src/adapters/kvAdapter.js";
import { createFsAdapter, createMemoryKvNamespace } from "./src/adapters/fsAdapter.js";
import { createPublisherHandler } from "./src/router.js";

async function generateTestKeypair() {
  const kp = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const keyId = await computeKeyId(publicKeyJwk);
  return { keyId, publicKeyJwk, privateKey: kp.privateKey };
}

async function signRequest(url, method, bodyBytes, kp, timestamp = Date.now()) {
  const parsed = new URL(url);
  const pathWithQuery = parsed.pathname + parsed.search;
  const contentHash = await sha256Base64Url(bodyBytes);
  const canonical = `${method.toUpperCase()}\n${pathWithQuery}\n${timestamp}\n${contentHash}`;
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    kp.privateKey,
    new TextEncoder().encode(canonical)
  );
  return {
    "X-Woosh-Key-Id": kp.keyId,
    "X-Woosh-Timestamp": String(timestamp),
    "X-Woosh-Content-Sha256": contentHash,
    "X-Woosh-Signature": toBase64Url(sigBuf),
  };
}

test("normalizeAssetPath validates and blocks traversal or reserved paths", () => {
  assert.equal(normalizeAssetPath("/", { allowDirectoryIndex: true }), "index.html");
  assert.equal(normalizeAssetPath("/docs/", { allowDirectoryIndex: true }), "docs/index.html");
  assert.equal(normalizeAssetPath("assets/logo.svg"), "assets/logo.svg");

  assert.throws(() => normalizeAssetPath("../secret.txt"));
  assert.throws(() => normalizeAssetPath("docs/../../etc/passwd"));
  assert.throws(() => normalizeAssetPath("bad\\path.html"));
  assert.throws(() => normalizeAssetPath("_woosh_publish"));
  assert.throws(() => normalizeAssetPath("a\x00b.html"));
});

test("classifyAssetTier routes normal vs big assets by threshold", () => {
  assert.equal(classifyAssetTier(512, 1024), "static");
  assert.equal(classifyAssetTier(1024, 1024), "static");
  assert.equal(classifyAssetTier(1025, 1024), "kv");
});

test("stateless ECDSA auth rejects missing, tampered, wrong-key, and expired signatures", async () => {
  const kp = await generateTestKeypair();
  const otherKp = await generateTestKeypair();
  const kv = createMemoryKvNamespace();
  const handler = createPublisherHandler({
    storage: createKvAdapter(kv),
    config: {
      authorizedKeys: { [kp.keyId]: kp.publicKeyJwk },
      sizeThresholdBytes: 100,
    },
  });

  const targetUrl = "https://example.com/_woosh_publish?path=test.html";
  const body = new TextEncoder().encode("<h1>Hello</h1>");

  // 1. Missing headers -> 401
  const resNoAuth = await handler(new Request(targetUrl, { method: "PUT", body }));
  assert.equal(resNoAuth.status, 401);

  // 2. Wrong key -> 403
  const wrongHeaders = await signRequest(targetUrl, "PUT", body, otherKp);
  const resWrongKey = await handler(new Request(targetUrl, { method: "PUT", headers: wrongHeaders, body }));
  assert.equal(resWrongKey.status, 403);

  // 3. Expired timestamp -> 401
  const oldTs = Date.now() - 10 * 60 * 1000;
  const expiredHeaders = await signRequest(targetUrl, "PUT", body, kp, oldTs);
  const resExpired = await handler(new Request(targetUrl, { method: "PUT", headers: expiredHeaders, body }));
  assert.equal(resExpired.status, 401);

  // 4. Tampered payload -> 401
  const validHeaders = await signRequest(targetUrl, "PUT", body, kp);
  const tamperedBody = new TextEncoder().encode("<h1>Hacked</h1>");
  const resTampered = await handler(new Request(targetUrl, { method: "PUT", headers: validHeaders, body: tamperedBody }));
  assert.equal(resTampered.status, 401);

  // 5. Prototype property key ID -> 403
  const protoHeaders = { ...validHeaders, "X-Woosh-Key-Id": "toString" };
  const resProto = await handler(new Request(targetUrl, { method: "PUT", headers: protoHeaders, body }));
  assert.equal(resProto.status, 403);
});

test("KV publisher routes by dimension, chunks big assets, versions overwrites with TTL, and exports wget -i list", async () => {
  let fakeNow = 1_700_000_000_000;
  const kp = await generateTestKeypair();
  const kv = createMemoryKvNamespace({ nowFn: () => fakeNow });
  // Small threshold (100 bytes) & small chunk size (150 bytes) to test tiering and multi-chunk streaming
  const storage = createKvAdapter(kv, { chunkBytes: 150 });
  const handler = createPublisherHandler({
    storage,
    config: {
      authorizedKeys: { [kp.keyId]: kp.publicKeyJwk },
      sizeThresholdBytes: 100,
      backupRetentionDays: 2,
      siteOrigin: "https://site.example.com",
    },
  });

  // 1. Publish normal static-tier HTML page (<= 100 bytes)
  const v1Url = "https://site.example.com/_woosh_publish?path=index.html";
  const v1Bytes = new TextEncoder().encode("<h1>V1</h1>");
  const v1Headers = await signRequest(v1Url, "PUT", v1Bytes, kp);
  const r1 = await (await handler(new Request(v1Url, { method: "PUT", headers: v1Headers, body: v1Bytes }))).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.tier, "static");
  assert.equal(r1.backup, null);

  // 2. Overwrite index.html -> creates naive backup version
  const v2Bytes = new TextEncoder().encode("<h1>V2 updated</h1>");
  const v2Headers = await signRequest(v1Url, "PUT", v2Bytes, kp);
  const r2 = await (await handler(new Request(v1Url, { method: "PUT", headers: v2Headers, body: v2Bytes }))).json();
  assert.equal(r2.ok, true);
  assert.ok(r2.backup?.versionId);

  // Verify live page serves V2 unprocessed
  const liveRes = await handler(new Request("https://site.example.com/index.html"));
  assert.equal(liveRes.status, 200);
  assert.equal(await liveRes.text(), "<h1>V2 updated</h1>");
  assert.equal(liveRes.headers.get("X-Content-Type-Options"), "nosniff");

  // 3. Publish big chunked asset (> 100 bytes threshold and > 150 bytes chunkBytes)
  const bigUrl = "https://site.example.com/_woosh_publish?path=media/big.bin";
  const bigBytes = new Uint8Array(400);
  for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = i % 251;
  const bigHeaders = await signRequest(bigUrl, "PUT", bigBytes, kp);
  const rBig = await (await handler(new Request(bigUrl, { method: "PUT", headers: bigHeaders, body: bigBytes }))).json();
  assert.equal(rBig.ok, true);
  assert.equal(rBig.tier, "kv");

  const servedBig = new Uint8Array(await (await handler(new Request("https://site.example.com/media/big.bin"))).arrayBuffer());
  assert.deepEqual(servedBig, bigBytes);

  // 4. Export plain URL list for `wget -i`
  const exportUrl = "https://site.example.com/_woosh_export";
  const exportHeaders = await signRequest(exportUrl, "GET", new Uint8Array(0), kp);
  const exportRes = await handler(new Request(exportUrl, { method: "GET", headers: exportHeaders }));
  assert.equal(exportRes.status, 200);
  assert.match(exportRes.headers.get("Content-Type"), /text\/plain/);
  const urlList = (await exportRes.text()).trim().split("\n");
  assert.deepEqual(urlList, [
    "https://site.example.com/index.html",
    "https://site.example.com/media/big.bin",
  ]);

  // 5. Restore V1 from backup version
  const restoreUrl = "https://site.example.com/_woosh_versions/restore";
  const restoreBody = new TextEncoder().encode(JSON.stringify({
    path: "index.html",
    versionId: r2.backup.versionId,
  }));
  const restoreHeaders = await signRequest(restoreUrl, "POST", restoreBody, kp);
  const restoreRes = await handler(new Request(restoreUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...restoreHeaders },
    body: restoreBody,
  }));
  assert.equal(restoreRes.status, 200);

  const restoredLive = await handler(new Request("https://site.example.com/index.html"));
  assert.equal(await restoredLive.text(), "<h1>V1</h1>");

  // 6. Advance clock past 2-day retention -> expired backups disappear
  fakeNow += 3 * 86400 * 1000;
  const verUrl = "https://site.example.com/_woosh_versions?path=index.html";
  const verHeaders = await signRequest(verUrl, "GET", new Uint8Array(0), kp);
  const verJson = await (await handler(new Request(verUrl, { method: "GET", headers: verHeaders }))).json();
  assert.equal(verJson.versions.length, 0);
});

test("VPS fsAdapter writes static assets to public/, big assets to kv/, and versions to disk", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "woosh-vps-test-"));
  try {
    const kp = await generateTestKeypair();
    const storage = createFsAdapter(tmpDir);
    const handler = createPublisherHandler({
      storage,
      config: {
        authorizedKeys: { [kp.keyId]: kp.publicKeyJwk },
        sizeThresholdBytes: 50,
        backupRetentionDays: 7,
        siteOrigin: "https://vps.example.com",
      },
    });

    const smallUrl = "https://vps.example.com/_woosh_publish?path=about.html";
    const smallBytes = new TextEncoder().encode("<p>About</p>");
    const smallHdr = await signRequest(smallUrl, "PUT", smallBytes, kp);
    const rSmall = await (await handler(new Request(smallUrl, { method: "PUT", headers: smallHdr, body: smallBytes }))).json();
    assert.equal(rSmall.tier, "static");
    assert.equal(await fs.readFile(path.join(tmpDir, "public", "about.html"), "utf8"), "<p>About</p>");

    const bigUrl = "https://vps.example.com/_woosh_publish?path=assets/large.txt";
    const bigBytes = new TextEncoder().encode("A".repeat(120));
    const bigHdr = await signRequest(bigUrl, "PUT", bigBytes, kp);
    const rBig = await (await handler(new Request(bigUrl, { method: "PUT", headers: bigHdr, body: bigBytes }))).json();
    assert.equal(rBig.tier, "kv");
    assert.equal(await fs.readFile(path.join(tmpDir, "kv", "assets", "large.txt"), "utf8"), "A".repeat(120));

    const exportUrl = "https://vps.example.com/_woosh_export";
    const expHdr = await signRequest(exportUrl, "GET", new Uint8Array(0), kp);
    const expText = await (await handler(new Request(exportUrl, { method: "GET", headers: expHdr }))).text();
    assert.equal(expText, "https://vps.example.com/about.html\nhttps://vps.example.com/assets/large.txt\n");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("VPS fsAdapter serializes concurrent putAsset writes so woosh-index.json never drops entries", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "woosh-vps-race-"));
  try {
    const storage = createFsAdapter(tmpDir);
    const paths = ["a.html", "b.html", "c.html", "d.html", "e.html"];
    await Promise.all(
      paths.map((p) =>
        storage.putAsset({
          path: p,
          bytes: new TextEncoder().encode(`<p>${p}</p>`),
          contentType: "text/html",
          tier: "static",
          sha256: "deadbeef",
          updatedAt: new Date().toISOString(),
          keyId: "test-key",
        })
      )
    );
    const list = await storage.listIndex();
    assert.deepEqual(
      list.map((e) => e.path).sort(),
      paths
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("KV adapter rolls back orphaned chunk keys if index write fails and router preserves CORS on storage failure", async () => {
  const underlying = new Map();
  let failIndexWrite = true;
  const flakyKv = {
    get: async (k, opts) => {
      const val = underlying.get(k) ?? null;
      if (!val) return null;
      if (opts === "json" || opts?.type === "json") return JSON.parse(val);
      if (opts === "arrayBuffer" || opts?.type === "arrayBuffer") {
        return new TextEncoder().encode(val).buffer;
      }
      return val;
    },
    put: async (k, v) => {
      if (failIndexWrite && k === "__woosh_index__") {
        throw new Error("Simulated KV index write outage");
      }
      underlying.set(
        k,
        v instanceof ArrayBuffer || v instanceof Uint8Array
          ? new TextDecoder().decode(v)
          : String(v)
      );
    },
    delete: async (k) => {
      underlying.delete(k);
    },
  };

  const kvStorage = createKvAdapter(flakyKv, { chunkBytes: 10 });
  await assert.rejects(
    () =>
      kvStorage.putAsset({
        path: "big.txt",
        bytes: new TextEncoder().encode("0123456789ABCDEF"),
        contentType: "text/plain",
        tier: "kv",
        sha256: "deadbeef",
        updatedAt: new Date().toISOString(),
        keyId: "test-key",
      }),
    /Simulated KV index write outage/
  );
  // Chunk and meta keys must have been rolled back
  assert.equal(underlying.size, 0);

  // Router top-level error still returns JSON + CORS headers
  const kp = await generateTestKeypair();
  const handler = createPublisherHandler({
    storage: {
      listIndex: async () => {
        throw new Error("Storage backend crashed");
      },
    },
    config: {
      authorizedKeys: { [kp.keyId]: kp.publicKeyJwk },
      allowedOrigins: ["https://cms.example.com"],
    },
  });
  const exportUrl = "https://api.example.com/_woosh_export";
  const hdr = await signRequest(exportUrl, "GET", new Uint8Array(0), kp);
  const res = await handler(
    new Request(exportUrl, {
      method: "GET",
      headers: { Origin: "https://cms.example.com", ...hdr },
    })
  );
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://cms.example.com");
  const json = await res.json();
  assert.equal(json.ok, false);
  assert.match(json.error, /Storage backend crashed/);
});
