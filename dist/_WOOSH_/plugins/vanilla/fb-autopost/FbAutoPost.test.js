import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_FB_TOKEN_STORAGE_KEY,
  DEFAULT_FB_STORAGE_MODE_KEY,
  DEFAULT_FB_GRAPH_VERSION,
  FbAutoPost,
  normalizeStorageMode,
  normalizeGraphVersion,
  normalizeFacebookPostId,
  maskFacebookToken,
  importFacebookTokenPayload,
  inspectFacebookTokenState,
  getStoredFacebookToken,
  saveFacebookToken,
  switchFacebookTokenStorage,
  clearFacebookToken,
  postFacebookComment,
  publishFacebookComment,
} from "./FbAutoPost.js";

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

test("importFacebookTokenPayload accepts raw, Bearer, JSON, and env token formats while rejecting invalid input", () => {
  assert.equal(importFacebookTokenPayload("Bearer EAAJ1234567890ABCD").token, "EAAJ1234567890ABCD");
  assert.equal(importFacebookTokenPayload('FB_PAGE_TOKEN="EAAJ_abcdef_123456"').token, "EAAJ_abcdef_123456");

  const jsonImport = importFacebookTokenPayload(
    JSON.stringify({ access_token: "EAAJ_json_token_987654", storage: "local" })
  );
  assert.equal(jsonImport.ok, true);
  assert.equal(jsonImport.token, "EAAJ_json_token_987654");
  assert.equal(jsonImport.storageMode, "local");

  assert.equal(importFacebookTokenPayload("").ok, false);
  assert.equal(importFacebookTokenPayload("short").ok, false);
  assert.equal(importFacebookTokenPayload("EAAJ bad whitespace token").ok, false);
  assert.equal(importFacebookTokenPayload("{bad json").ok, false);
});

test("normalizeFacebookPostId validates raw IDs and extracts IDs safely from Facebook post URLs", () => {
  assert.deepEqual(normalizeFacebookPostId("1029384756_9988776655"), {
    ok: true,
    postId: "1029384756_9988776655",
  });
  assert.deepEqual(
    normalizeFacebookPostId("https://www.facebook.com/mypage/posts/pfbid02XYZ12345"),
    { ok: true, postId: "pfbid02XYZ12345" }
  );
  assert.deepEqual(
    normalizeFacebookPostId("https://www.facebook.com/permalink.php?story_fbid=99887766&id=11223344"),
    { ok: true, postId: "11223344_99887766" }
  );

  assert.equal(normalizeFacebookPostId("").ok, false);
  assert.equal(normalizeFacebookPostId("https://evil.example/posts/123").ok, false);
  assert.equal(normalizeFacebookPostId("../etc/passwd").ok, false);
  assert.equal(normalizeFacebookPostId("123?access_token=leak").ok, false);
});

test("saveFacebookToken, switchFacebookTokenStorage, and clearFacebookToken manage sessionStorage & localStorage cleanly", () => {
  const sessionStorageRef = createMockStorage();
  const localStorageRef = createMockStorage();

  const savedSession = saveFacebookToken("EAAJ_SESSION_TOKEN_0001", {
    storageMode: "session",
    sessionStorageRef,
    localStorageRef,
  });
  assert.equal(savedSession.ok, true);
  assert.equal(savedSession.storageMode, "session");
  assert.equal(sessionStorageRef.getItem(DEFAULT_FB_TOKEN_STORAGE_KEY), "EAAJ_SESSION_TOKEN_0001");
  assert.equal(localStorageRef.getItem(DEFAULT_FB_TOKEN_STORAGE_KEY), null);
  assert.equal(localStorageRef.getItem(DEFAULT_FB_STORAGE_MODE_KEY), "session");

  const inspected = inspectFacebookTokenState({
    storageMode: "session",
    sessionStorageRef,
    localStorageRef,
  });
  assert.equal(inspected.hasToken, true);
  assert.equal(inspected.hasSessionToken, true);
  assert.equal(inspected.hasLocalToken, false);
  assert.equal(inspected.maskedToken, maskFacebookToken("EAAJ_SESSION_TOKEN_0001"));

  // Move to persistent localStorage and verify sessionStorage copy is cleared
  const switched = switchFacebookTokenStorage("local", {
    sessionStorageRef,
    localStorageRef,
  });
  assert.equal(switched.ok, true);
  assert.equal(switched.moved, true);
  assert.equal(switched.storageMode, "local");
  assert.equal(sessionStorageRef.getItem(DEFAULT_FB_TOKEN_STORAGE_KEY), null);
  assert.equal(localStorageRef.getItem(DEFAULT_FB_TOKEN_STORAGE_KEY), "EAAJ_SESSION_TOKEN_0001");
  assert.equal(
    getStoredFacebookToken({ storageMode: "local", sessionStorageRef, localStorageRef }),
    "EAAJ_SESSION_TOKEN_0001"
  );

  clearFacebookToken({ both: true, sessionStorageRef, localStorageRef });
  assert.equal(getStoredFacebookToken({ storageMode: "local", sessionStorageRef, localStorageRef }), null);
});

test("postFacebookComment & publishFacebookComment post Graph API v25.0 JSON requests and handle API errors", async () => {
  const calls = [];
  const mockFetchOk = async (url, init) => {
    calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: "1029384756_111222333" };
      },
    };
  };

  const sessionStorageRef = createMockStorage();
  const localStorageRef = createMockStorage({
    [DEFAULT_FB_TOKEN_STORAGE_KEY]: "EAAJ_LIVE_PAGE_TOKEN_XYZ",
  });

  const published = await publishFacebookComment({
    postId: "1029384756_9988776655",
    message: "Official contest update link inside!",
    storageMode: "local",
    fetchImpl: mockFetchOk,
    sessionStorageRef,
    localStorageRef,
  });

  assert.equal(published.ok, true);
  assert.equal(published.id, "1029384756_111222333");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://graph.facebook.com/${DEFAULT_FB_GRAPH_VERSION}/1029384756_9988776655/comments`
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(calls[0].init.body, {
    message: "Official contest update link inside!",
    access_token: "EAAJ_LIVE_PAGE_TOKEN_XYZ",
  });

  // Missing token throws clear storage message
  await assert.rejects(
    publishFacebookComment({
      postId: "1029384756_9988776655",
      message: "Hello",
      storageMode: "session",
      fetchImpl: mockFetchOk,
      sessionStorageRef: createMockStorage(),
      localStorageRef: createMockStorage(),
    }),
    /Missing Facebook Page Access Token in sessionStorage/
  );

  // Graph API error response surfaces Facebook error message
  const mockFetchErr = async () => ({
    ok: false,
    status: 400,
    async json() {
      return { error: { message: "Invalid OAuth access token - Cannot parse access token" } };
    },
  });
  await assert.rejects(
    postFacebookComment("1029384756_9988776655", "Hi", "EAAJ_INVALID_TOKEN_1234", {
      fetchImpl: mockFetchErr,
    }),
    /Invalid OAuth access token/
  );
});

test("FbAutoPost class and normalization helpers import cleanly in Node without DOM globals", () => {
  assert.equal(typeof FbAutoPost, "function");
  assert.equal(normalizeStorageMode("localStorage"), "local");
  assert.equal(normalizeStorageMode("unexpected"), "session");
  assert.equal(normalizeGraphVersion("V25.0"), "v25.0");
  assert.equal(normalizeGraphVersion("bad"), "v25.0");
});
