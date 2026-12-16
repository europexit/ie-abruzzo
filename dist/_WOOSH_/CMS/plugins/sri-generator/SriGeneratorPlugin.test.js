/**
 * @file SriGeneratorPlugin.test.js
 * @description Unit tests for the modular SRI Integrity Generator plugin (`cms-sri-generator`),
 * Web Crypto SHA-384 hashing parity against `node:crypto`, manual hash validation,
 * Import Map `"integrity"` generation, HTML escaping, and plugin manifest validity.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SRI_ALGORITHM,
  normalizeExternalModuleUri,
  parseSriString,
  validateSriHash,
  computeSriDigest,
  fetchAndComputeExternalSri,
  deriveDefaultSpecifier,
  buildModuleScriptTag,
  buildImportMapObject,
  buildExternalHeadSnippet,
} from "../../../engine/sriIntegrity.js";
import { validatePluginManifest } from "../../../engine/pluginManager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("computeSriDigest matches Node crypto SHA-384/256/512 ground truth", async () => {
  const sample = "export const WOOSH_VERSION = '3.0.0';\n";
  for (const alg of ["sha256", "sha384", "sha512"]) {
    const webHash = await computeSriDigest(sample, alg);
    const nodeDigest = crypto.createHash(alg).update(sample, "utf8").digest("base64");
    assert.equal(webHash, `${alg}-${nodeDigest}`);
    assert.equal(validateSriHash(webHash).valid, true);
  }
  assert.equal(DEFAULT_SRI_ALGORITHM, "sha384");
});

test("normalizeExternalModuleUri blocks dangerous protocols and flags insecure external http", () => {
  assert.equal(normalizeExternalModuleUri("javascript:alert(1)").ok, false);
  assert.equal(normalizeExternalModuleUri("data:text/javascript,1").ok, false);
  assert.equal(normalizeExternalModuleUri("//cdn.example.com/woosh.js").ok, false);

  const httpsRes = normalizeExternalModuleUri(
    "https://cms.example.com/_WOOSH_/woosh.js",
    "https://site.example"
  );
  assert.equal(httpsRes.ok, true);
  assert.equal(httpsRes.isCrossOrigin, true);
  assert.equal(httpsRes.isInsecureHttp, false);

  const httpRes = normalizeExternalModuleUri(
    "http://cms.example.com/_WOOSH_/woosh.js",
    "https://site.example"
  );
  assert.equal(httpRes.ok, true);
  assert.equal(httpRes.isInsecureHttp, true);

  const localHttpRes = normalizeExternalModuleUri(
    "http://127.0.0.1:3000/_WOOSH_/woosh.js",
    "http://localhost:3000"
  );
  assert.equal(localHttpRes.ok, true);
  assert.equal(localHttpRes.isCrossOrigin, true);
  assert.equal(localHttpRes.isInsecureHttp, false);
});

test("parseSriString validates algorithm prefixes and exact Base64 lengths", () => {
  const validSha384 = `sha384-${crypto.createHash("sha384").update("ok").digest("base64")}`;
  const parsed = parseSriString(validSha384);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.primaryAlgorithm, "sha384");
  assert.equal(parsed.normalized, validSha384);

  assert.equal(parseSriString("md5-1234").valid, false);
  assert.equal(parseSriString("sha384-tooshort").valid, false);
  assert.equal(parseSriString("").empty, true);
});

test("fetchAndComputeExternalSri computes checksum over CORS and handles blocked CORS cleanly", async () => {
  const payload = "export const testMod = 42;";
  const expected = `sha384-${crypto.createHash("sha384").update(payload).digest("base64")}`;

  const okRes = await fetchAndComputeExternalSri("https://cdn.example.com/mod.js", {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/javascript" },
      arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
    }),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.integrity, expected);
  assert.equal(okRes.bytes, payload.length);

  const corsErrRes = await fetchAndComputeExternalSri("https://blocked.example.com/mod.js", {
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(corsErrRes.ok, false);
  assert.equal(corsErrRes.isCorsOrNetworkError, true);
  assert.match(corsErrRes.error, /CORS|manually/i);
});

test("buildImportMapObject and buildExternalHeadSnippet produce valid import maps and escape HTML safely", () => {
  const sha384 = `sha384-${crypto.createHash("sha384").update("woosh").digest("base64")}`;
  const map = buildImportMapObject([
    {
      uri: "https://cms.example.com/_WOOSH_/woosh.js",
      specifier: "woosh",
      integrity: sha384,
    },
    {
      uri: "https://addons.example.com/chart-widget.js",
      integrity: sha384,
    },
  ]);

  assert.equal(map.imports.woosh, "https://cms.example.com/_WOOSH_/woosh.js");
  assert.equal(map.imports["chart-widget"], "https://addons.example.com/chart-widget.js");
  assert.equal(map.integrity["https://cms.example.com/_WOOSH_/woosh.js"], sha384);

  const xssAttemptUri = 'https://evil.example/a.js?x="><script>alert(1)</script>';
  const tag = buildModuleScriptTag({ src: xssAttemptUri, integrity: sha384 });
  assert.equal(tag.includes('"><script>'), false);
  assert.match(tag, /crossorigin="anonymous"/);

  const snippet = buildExternalHeadSnippet({
    entries: [
      { uri: "https://cms.example.com/_WOOSH_/woosh.js", specifier: "woosh", integrity: sha384 },
    ],
    includeImportMap: true,
    includeModuleScripts: true,
  });
  assert.match(snippet, /<script type="importmap">/);
  assert.match(snippet, /"integrity": \{/);
  assert.match(snippet, /<script type="module" src="https:\/\/cms\.example\.com\/_WOOSH_\/woosh\.js" integrity="sha384-/);
  assert.equal(deriveDefaultSpecifier("https://cdn.example.com/_WOOSH_/woosh.js"), "woosh");
});

test("cms-sri-generator plugin.json and SriGeneratorPlugin.js register valid plugin metadata", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "plugin.json"), "utf8"));
  const check = validatePluginManifest(manifest);
  assert.equal(check.ok, true, check.errors.join("; "));
  assert.equal(manifest.id, "cms-sri-generator");
  assert.equal(manifest.tier, "cms");
  assert.equal(manifest.tagName, "woosh-sri-generator");

  const code = fs.readFileSync(path.join(__dirname, "SriGeneratorPlugin.js"), "utf8");
  assert.match(code, /customElements\.define\("woosh-sri-generator"/);
  assert.match(code, /id:\s*"cms-sri-generator"/);
});
