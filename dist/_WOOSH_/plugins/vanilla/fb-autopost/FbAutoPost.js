/**
 * @file FbAutoPost.js
 * @module woosh/plugins/vanilla/fb-autopost/FbAutoPost
 * @description Standalone zero-dependency Vanilla Web Component (`<fb-autopost>`)
 * for importing a Facebook Page Access Token into `sessionStorage` or `localStorage`
 * and publishing comments to a Facebook Page post via Graph API v25.0.
 *
 * @customElement fb-autopost
 * @example
 * <fb-autopost storage="session" post-id="1234567890_9876543210"></fb-autopost>
 *
 * @fires CustomEvent#fb-token-change - Fired when stored token or storage target changes.
 * @fires CustomEvent#fb-post-success - Fired after Graph API comment creation succeeds (`detail: { id, postId, message, storageMode, data }`).
 * @fires CustomEvent#fb-post-error - Fired when Graph API comment creation or validation fails (`detail: { error, postId, storageMode }`).
 * @license AGPL-3.0-only
 */

export const DEFAULT_FB_TOKEN_STORAGE_KEY = "woosh.fbPageToken";
export const DEFAULT_FB_STORAGE_MODE_KEY = "woosh.fbTokenStorageMode";
export const DEFAULT_FB_GRAPH_VERSION = "v25.0";
export const FB_GRAPH_BASE_URL = "https://graph.facebook.com";
export const ALLOWED_STORAGE_MODES = Object.freeze(["session", "local"]);

const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

/**
 * Normalizes storage target selection to `"session"` or `"local"`.
 * Defaults to `"session"` so tokens expire when the tab closes unless explicitly persisted.
 * @param {unknown} rawMode
 * @returns {"session"|"local"}
 */
export function normalizeStorageMode(rawMode) {
  const val = String(rawMode || "").trim().toLowerCase();
  if (val === "local" || val === "localstorage" || val === "persistent") {
    return "local";
  }
  return "session";
}

/**
 * Normalizes a Facebook Graph API version string (e.g. `"v25.0"`).
 * @param {unknown} rawVersion
 * @returns {string}
 */
export function normalizeGraphVersion(rawVersion) {
  const clean = String(rawVersion || DEFAULT_FB_GRAPH_VERSION).trim();
  return /^v\d+\.\d+$/i.test(clean) ? clean.toLowerCase() : DEFAULT_FB_GRAPH_VERSION;
}

/**
 * Safely masks an access token for UI display without leaking the raw secret.
 * @param {string} token
 * @returns {string}
 */
export function maskFacebookToken(token) {
  const clean = String(token || "").trim();
  if (!clean) return "";
  if (clean.length <= 10) {
    return `${"*".repeat(Math.max(4, clean.length))} (${clean.length} chars)`;
  }
  return `${clean.slice(0, 4)}...${clean.slice(-4)} (${clean.length} chars)`;
}

/**
 * Parses and validates a raw token string or pasted JSON token payload.
 * Accepts:
 * - Raw access token string (with optional `"Bearer "` prefix)
 * - JSON object (`{ access_token | token | pageAccessToken | fbToken, storage | storageMode | scope }`)
 * - `.env`-style single line (`FB_PAGE_TOKEN=...` or `ACCESS_TOKEN=...`)
 *
 * @param {unknown} rawInput
 * @returns {{ ok: boolean, token: string, storageMode: "session"|"local"|null, error?: string }}
 */
export function importFacebookTokenPayload(rawInput) {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const candidate =
      rawInput.access_token ??
      rawInput.pageAccessToken ??
      rawInput.fbToken ??
      rawInput.token ??
      "";
    const modeHint = rawInput.storageMode ?? rawInput.storage ?? rawInput.scope ?? null;
    const inner = importFacebookTokenPayload(candidate);
    if (!inner.ok) return inner;
    return {
      ok: true,
      token: inner.token,
      storageMode: modeHint ? normalizeStorageMode(modeHint) : null,
    };
  }

  let text = String(rawInput ?? "").trim();
  if (!text) {
    return { ok: false, token: "", storageMode: null, error: "Enter or paste a Facebook Page Access Token." };
  }

  // Try JSON object import if user pasted exported credentials JSON
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return importFacebookTokenPayload(parsed);
      }
      return { ok: false, token: "", storageMode: null, error: "JSON payload must contain a token field." };
    } catch {
      return { ok: false, token: "", storageMode: null, error: "Invalid JSON token payload." };
    }
  }

  // Support simple KEY=VALUE token snippets
  const envMatch = text.match(/^(?:FB_[A-Z0-9_]*TOKEN|PAGE_ACCESS_TOKEN|ACCESS_TOKEN)\s*=\s*["']?([^"'\r\n]+)["']?$/i);
  if (envMatch) {
    text = envMatch[1].trim();
  }

  // Strip accidental "Bearer " header prefix or surrounding quotes
  text = text.replace(/^Bearer\s+/i, "").replace(/^["']|["']$/g, "").trim();

  if (!text) {
    return { ok: false, token: "", storageMode: null, error: "Token value is empty." };
  }
  if (/[\s\u0000-\u001F\u007F]/.test(text)) {
    return {
      ok: false,
      token: "",
      storageMode: null,
      error: "Access token cannot contain whitespace or control characters.",
    };
  }
  if (text.length < 12) {
    return {
      ok: false,
      token: "",
      storageMode: null,
      error: "Token looks too short to be a valid Facebook Access Token.",
    };
  }

  return { ok: true, token: text, storageMode: null };
}

/**
 * Extracts and validates a Facebook target post/object ID from a raw ID or Facebook post URL.
 * Prevents path traversal or query injection against `graph.facebook.com`.
 *
 * @param {unknown} rawInput
 * @returns {{ ok: boolean, postId: string, error?: string }}
 */
export function normalizeFacebookPostId(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    return { ok: false, postId: "", error: "Target Facebook Post ID is required." };
  }

  let candidate = trimmed;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!/(^|\.)(facebook|fb)\.com$/i.test(parsed.hostname)) {
        return { ok: false, postId: "", error: "URL must point to facebook.com or pass a raw Post ID." };
      }
      const storyFbid = parsed.searchParams.get("story_fbid") || parsed.searchParams.get("fbid");
      const pageIdParam = parsed.searchParams.get("id");
      if (storyFbid && pageIdParam && /^\d+$/.test(pageIdParam) && /^[A-Za-z0-9_.-]+$/.test(storyFbid)) {
        candidate = `${pageIdParam}_${storyFbid}`;
      } else if (storyFbid) {
        candidate = storyFbid.trim();
      } else {
        const pathMatch =
          parsed.pathname.match(/\/(?:posts|videos|photos|permalink)\/(?:[^/]+\/)?([A-Za-z0-9_.-]+)/i) ||
          parsed.pathname.match(/\/([0-9]+_[0-9]+)\/?$/);
        if (pathMatch?.[1]) {
          candidate = pathMatch[1];
        } else {
          return { ok: false, postId: "", error: "Could not extract Post ID from Facebook URL." };
        }
      }
    } catch {
      return { ok: false, postId: "", error: "Invalid Facebook URL or Post ID." };
    }
  }

  if (!/^[A-Za-z0-9_.-]+$/.test(candidate) || candidate.includes("..")) {
    return {
      ok: false,
      postId: "",
      error: "Post ID may only contain letters, digits, underscores, hyphens, or dots.",
    };
  }

  return { ok: true, postId: candidate };
}

/**
 * Resolves `sessionStorage` or `localStorage` safely (returning null if unavailable).
 * @param {"session"|"local"} storageMode
 * @param {{ sessionStorageRef?: Storage|null, localStorageRef?: Storage|null }} [refs={}]
 * @returns {Storage|null}
 */
export function resolveStorageAdapter(storageMode, refs = {}) {
  const mode = normalizeStorageMode(storageMode);
  if (mode === "local") {
    if (refs.localStorageRef !== undefined) return refs.localStorageRef;
    try {
      return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
      return null;
    }
  }
  if (refs.sessionStorageRef !== undefined) return refs.sessionStorageRef;
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Reads the persisted storage mode preference from `localStorage` (falling back to fallbackMode).
 * @param {string} [modePrefKey=DEFAULT_FB_STORAGE_MODE_KEY]
 * @param {"session"|"local"} [fallbackMode="session"]
 * @param {{ localStorageRef?: Storage|null }} [refs={}]
 * @returns {"session"|"local"}
 */
export function readSavedStorageMode(
  modePrefKey = DEFAULT_FB_STORAGE_MODE_KEY,
  fallbackMode = "session",
  refs = {}
) {
  const localAdapter = resolveStorageAdapter("local", refs);
  try {
    const raw = localAdapter?.getItem(modePrefKey);
    if (raw === "local" || raw === "session") return raw;
  } catch {}
  return normalizeStorageMode(fallbackMode);
}

/**
 * Inspects both `sessionStorage` and `localStorage` for an active Facebook token.
 * @param {Object} [options={}]
 * @returns {{
 *   hasToken: boolean,
 *   token: string|null,
 *   maskedToken: string,
 *   storageMode: "session"|"local",
 *   hasSessionToken: boolean,
 *   hasLocalToken: boolean,
 *   storageKey: string
 * }}
 */
export function inspectFacebookTokenState({
  storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
  storageMode = "session",
  sessionStorageRef,
  localStorageRef,
} = {}) {
  const cleanKey = String(storageKey || DEFAULT_FB_TOKEN_STORAGE_KEY).trim() || DEFAULT_FB_TOKEN_STORAGE_KEY;
  const preferredMode = normalizeStorageMode(storageMode);
  const sess = resolveStorageAdapter("session", { sessionStorageRef });
  const loc = resolveStorageAdapter("local", { localStorageRef });

  let sessionToken = null;
  let localToken = null;
  try {
    sessionToken = String(sess?.getItem(cleanKey) || "").trim() || null;
  } catch {}
  try {
    localToken = String(loc?.getItem(cleanKey) || "").trim() || null;
  } catch {}

  const activeToken =
    preferredMode === "local"
      ? (localToken || sessionToken || null)
      : (sessionToken || localToken || null);
  const effectiveMode =
    preferredMode === "local"
      ? (localToken ? "local" : sessionToken ? "session" : "local")
      : (sessionToken ? "session" : localToken ? "local" : "session");

  return {
    hasToken: Boolean(activeToken),
    token: activeToken,
    maskedToken: activeToken ? maskFacebookToken(activeToken) : "",
    storageMode: effectiveMode,
    hasSessionToken: Boolean(sessionToken),
    hasLocalToken: Boolean(localToken),
    storageKey: cleanKey,
  };
}

/**
 * Reads the stored Facebook Page Access Token from the configured storage backend.
 * @param {Object} [options={}]
 * @returns {string|null}
 */
export function getStoredFacebookToken({
  storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
  storageMode = "session",
  sessionStorageRef,
  localStorageRef,
} = {}) {
  const state = inspectFacebookTokenState({
    storageKey,
    storageMode,
    sessionStorageRef,
    localStorageRef,
  });
  return state.token;
}

/**
 * Validates and imports a Facebook Page Access Token into `sessionStorage` or `localStorage`.
 * Clears any stale copy in the opposite storage backend when `clearOtherStorage` is true.
 *
 * @param {unknown} rawTokenOrPayload
 * @param {Object} [options={}]
 * @returns {{ ok: boolean, storageMode: "session"|"local", maskedToken: string, storageKey: string, error?: string }}
 */
export function saveFacebookToken(
  rawTokenOrPayload,
  {
    storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
    storageMode = "session",
    modePrefKey = DEFAULT_FB_STORAGE_MODE_KEY,
    clearOtherStorage = true,
    sessionStorageRef,
    localStorageRef,
  } = {}
) {
  const cleanKey = String(storageKey || DEFAULT_FB_TOKEN_STORAGE_KEY).trim() || DEFAULT_FB_TOKEN_STORAGE_KEY;
  const parsed = importFacebookTokenPayload(rawTokenOrPayload);
  if (!parsed.ok) {
    return {
      ok: false,
      storageMode: normalizeStorageMode(storageMode),
      maskedToken: "",
      storageKey: cleanKey,
      error: parsed.error,
    };
  }

  const targetMode = parsed.storageMode || normalizeStorageMode(storageMode);
  const targetStorage = resolveStorageAdapter(targetMode, { sessionStorageRef, localStorageRef });
  const otherMode = targetMode === "local" ? "session" : "local";
  const otherStorage = resolveStorageAdapter(otherMode, { sessionStorageRef, localStorageRef });

  if (!targetStorage || typeof targetStorage.setItem !== "function") {
    return {
      ok: false,
      storageMode: targetMode,
      maskedToken: "",
      storageKey: cleanKey,
      error: `${targetMode === "local" ? "localStorage" : "sessionStorage"} is unavailable in this environment.`,
    };
  }

  targetStorage.setItem(cleanKey, parsed.token);
  if (clearOtherStorage && otherStorage && typeof otherStorage.removeItem === "function") {
    try {
      otherStorage.removeItem(cleanKey);
    } catch {}
  }

  const localAdapter = resolveStorageAdapter("local", { localStorageRef });
  try {
    localAdapter?.setItem(modePrefKey, targetMode);
  } catch {}

  return {
    ok: true,
    storageMode: targetMode,
    maskedToken: maskFacebookToken(parsed.token),
    storageKey: cleanKey,
  };
}

/**
 * Moves an already-stored Facebook token between `sessionStorage` and `localStorage` cleanly.
 * @param {"session"|"local"} nextMode
 * @param {Object} [options={}]
 * @returns {{ ok: boolean, moved: boolean, storageMode: "session"|"local", maskedToken: string, error?: string }}
 */
export function switchFacebookTokenStorage(
  nextMode,
  {
    storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
    modePrefKey = DEFAULT_FB_STORAGE_MODE_KEY,
    sessionStorageRef,
    localStorageRef,
  } = {}
) {
  const targetMode = normalizeStorageMode(nextMode);
  const state = inspectFacebookTokenState({
    storageKey,
    storageMode: targetMode,
    sessionStorageRef,
    localStorageRef,
  });

  const localAdapter = resolveStorageAdapter("local", { localStorageRef });
  try {
    localAdapter?.setItem(modePrefKey, targetMode);
  } catch {}

  if (!state.token) {
    return { ok: true, moved: false, storageMode: targetMode, maskedToken: "" };
  }

  const saved = saveFacebookToken(state.token, {
    storageKey,
    storageMode: targetMode,
    modePrefKey,
    clearOtherStorage: true,
    sessionStorageRef,
    localStorageRef,
  });
  return { ...saved, moved: saved.ok };
}

/**
 * Clears any stored Facebook Page Access Token from `sessionStorage` and/or `localStorage`.
 * @param {Object} [options={}]
 */
export function clearFacebookToken({
  storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
  storageMode = "session",
  both = true,
  sessionStorageRef,
  localStorageRef,
} = {}) {
  const cleanKey = String(storageKey || DEFAULT_FB_TOKEN_STORAGE_KEY).trim() || DEFAULT_FB_TOKEN_STORAGE_KEY;
  const sess = resolveStorageAdapter("session", { sessionStorageRef });
  const loc = resolveStorageAdapter("local", { localStorageRef });

  if (both || normalizeStorageMode(storageMode) === "session") {
    try {
      sess?.removeItem(cleanKey);
    } catch {}
  }
  if (both || normalizeStorageMode(storageMode) === "local") {
    try {
      loc?.removeItem(cleanKey);
    } catch {}
  }
}

/**
 * Posts a comment on a Facebook Page post using the Graph API `POST /{postId}/comments`.
 * Matches the standard Graph API v25.0 JSON POST contract while validating inputs safely.
 *
 * @param {string} postId
 * @param {string} message
 * @param {string} pageAccessToken
 * @param {{ fetchImpl?: typeof fetch, graphVersion?: string }} [options={}]
 * @returns {Promise<{ id: string, [key: string]: any }>}
 */
export async function postFacebookComment(
  postId,
  message,
  pageAccessToken,
  {
    fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
    graphVersion = DEFAULT_FB_GRAPH_VERSION,
  } = {}
) {
  const postCheck = normalizeFacebookPostId(postId);
  if (!postCheck.ok) {
    throw new Error(postCheck.error);
  }

  const cleanMessage = String(message ?? "").trim();
  if (!cleanMessage) {
    throw new Error("Comment message cannot be empty.");
  }

  const tokenCheck = importFacebookTokenPayload(pageAccessToken);
  if (!tokenCheck.ok) {
    throw new Error(tokenCheck.error || "Missing valid Facebook Page Access Token.");
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch API is unavailable in this environment.");
  }

  const version = normalizeGraphVersion(graphVersion);
  const endpoint = `${FB_GRAPH_BASE_URL}/${version}/${encodeURIComponent(postCheck.postId)}/comments`;

  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: cleanMessage,
      access_token: tokenCheck.token,
    }),
  });

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok || data?.error) {
    throw new Error(data?.error?.message || `Facebook API error (${res.status})`);
  }

  return data;
}

/**
 * Resolves the stored token from `sessionStorage` or `localStorage` and publishes
 * the comment to the target Facebook Post ID.
 *
 * @param {Object} params
 * @returns {Promise<{ ok: true, id: string|null, postId: string, storageMode: "session"|"local", data: Object }>}
 */
export async function publishFacebookComment({
  postId,
  message,
  storageKey = DEFAULT_FB_TOKEN_STORAGE_KEY,
  storageMode = "session",
  graphVersion = DEFAULT_FB_GRAPH_VERSION,
  fetchImpl,
  sessionStorageRef,
  localStorageRef,
} = {}) {
  const state = inspectFacebookTokenState({
    storageKey,
    storageMode,
    sessionStorageRef,
    localStorageRef,
  });

  if (!state.token) {
    const storeName = normalizeStorageMode(storageMode) === "local" ? "localStorage" : "sessionStorage";
    throw new Error(`Missing Facebook Page Access Token in ${storeName}. Import a token first.`);
  }

  const data = await postFacebookComment(postId, message, state.token, {
    fetchImpl,
    graphVersion,
  });

  return {
    ok: true,
    id: data?.id || null,
    postId: normalizeFacebookPostId(postId).postId,
    storageMode: state.storageMode,
    data,
  };
}

/**
 * Standalone `<fb-autopost>` Custom Element for managing a user-imported Facebook Page
 * Access Token in `sessionStorage` or `localStorage` and posting comments via Graph API.
 *
 * @extends HTMLElement
 */
export class FbAutoPost extends BaseHTMLElement {
  static get observedAttributes() {
    return ["storage", "storage-key", "post-id", "message", "graph-version", "heading", "compact"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._tokenVisible = false;
    this._busy = false;
    this._statusMessage = "";
    this._statusKind = "info";
    this._draftPostId = null;
    this._draftMessage = null;
    this._onStorageSync = () => {
      if (this.isConnected) this._refreshTokenSection();
    };
  }

  get storageKey() {
    return (
      String(this.getAttribute("storage-key") || DEFAULT_FB_TOKEN_STORAGE_KEY).trim() ||
      DEFAULT_FB_TOKEN_STORAGE_KEY
    );
  }

  get graphVersion() {
    return normalizeGraphVersion(this.getAttribute("graph-version"));
  }

  getStorageMode() {
    const attr = this.getAttribute("storage");
    if (attr) return normalizeStorageMode(attr);
    return readSavedStorageMode(DEFAULT_FB_STORAGE_MODE_KEY, "session");
  }

  setStorageMode(mode) {
    const next = normalizeStorageMode(mode);
    const res = switchFacebookTokenStorage(next, { storageKey: this.storageKey });
    this.setAttribute("storage", next);
    this._emitTokenChange();
    this._refreshTokenSection();
    if (res.moved) {
      this._setStatus(
        "ok",
        `Moved token to ${next === "local" ? "localStorage (persistent)" : "sessionStorage (this tab only)"}.`
      );
    } else {
      this._setStatus(
        "info",
        `Storage target set to ${next === "local" ? "localStorage (persistent)" : "sessionStorage (this tab only)"}.`
      );
    }
    return next;
  }

  getToken() {
    return getStoredFacebookToken({
      storageKey: this.storageKey,
      storageMode: this.getStorageMode(),
    });
  }

  importToken(rawTokenOrPayload, storageMode = null) {
    const targetMode = storageMode ? normalizeStorageMode(storageMode) : this.getStorageMode();
    const res = saveFacebookToken(rawTokenOrPayload, {
      storageKey: this.storageKey,
      storageMode: targetMode,
      clearOtherStorage: true,
    });
    if (!res.ok) {
      this._setStatus("error", res.error || "Could not import token.");
      return res;
    }
    this._tokenVisible = false;
    this.setAttribute("storage", res.storageMode);
    const tokenInput = this.shadowRoot?.getElementById("fb-token-input");
    if (tokenInput) {
      tokenInput.value = "";
      tokenInput.type = "password";
    }
    const toggleBtn = this.shadowRoot?.getElementById("fb-toggle-vis");
    if (toggleBtn) toggleBtn.textContent = "Show";

    this._refreshTokenSection();
    this._emitTokenChange();
    this._setStatus(
      "ok",
      `Imported token (${res.maskedToken}) into ${res.storageMode === "local" ? "localStorage" : "sessionStorage"}.`
    );
    return res;
  }

  clearToken() {
    clearFacebookToken({ storageKey: this.storageKey, both: true });
    const tokenInput = this.shadowRoot?.getElementById("fb-token-input");
    if (tokenInput) tokenInput.value = "";
    this._refreshTokenSection();
    this._emitTokenChange();
    this._setStatus("info", "Cleared Facebook Page Access Token from browser storage.");
  }

  async postComment(postIdOverride = null, messageOverride = null) {
    if (this._busy) return null;

    const postIdEl = this.shadowRoot?.getElementById("fb-post-id");
    const msgEl = this.shadowRoot?.getElementById("fb-comment-msg");
    const rawPostId = postIdOverride ?? postIdEl?.value ?? this.getAttribute("post-id") ?? "";
    const rawMsg = messageOverride ?? msgEl?.value ?? this.getAttribute("message") ?? "";

    this._busy = true;
    this._syncInteractiveState();
    this._setStatus("info", "Posting comment to Facebook Graph API...");

    try {
      const result = await publishFacebookComment({
        postId: rawPostId,
        message: rawMsg,
        storageKey: this.storageKey,
        storageMode: this.getStorageMode(),
        graphVersion: this.graphVersion,
      });
      this._setStatus(
        "ok",
        result.id
          ? `Comment published to post ${result.postId} (comment ID: ${result.id}).`
          : `Comment published to post ${result.postId}.`
      );
      this.dispatchEvent(
        new CustomEvent("fb-post-success", {
          bubbles: true,
          composed: true,
          detail: {
            id: result.id,
            postId: result.postId,
            message: String(rawMsg).trim(),
            storageMode: result.storageMode,
            data: result.data,
          },
        })
      );
      return result;
    } catch (err) {
      const msg = err?.message || "Failed to publish comment.";
      this._setStatus("error", msg);
      this.dispatchEvent(
        new CustomEvent("fb-post-error", {
          bubbles: true,
          composed: true,
          detail: {
            error: msg,
            postId: String(rawPostId || "").trim(),
            storageMode: this.getStorageMode(),
          },
        })
      );
      throw err;
    } finally {
      this._busy = false;
      this._syncInteractiveState();
    }
  }

  connectedCallback() {
    if (this._draftPostId === null) {
      this._draftPostId = this.getAttribute("post-id") || "";
    }
    if (this._draftMessage === null) {
      this._draftMessage = this.getAttribute("message") || "";
    }
    this.render();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", this._onStorageSync);
    }
  }

  disconnectedCallback() {
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", this._onStorageSync);
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (name === "post-id") this._draftPostId = newVal || "";
    if (name === "message") this._draftMessage = newVal || "";
    if (name === "storage" || name === "storage-key") {
      if (this.isConnected) this._refreshTokenSection();
      return;
    }
    if (this.isConnected) {
      this.render();
    }
  }

  _emitTokenChange() {
    const state = inspectFacebookTokenState({
      storageKey: this.storageKey,
      storageMode: this.getStorageMode(),
    });
    this.dispatchEvent(
      new CustomEvent("fb-token-change", {
        bubbles: true,
        composed: true,
        detail: {
          hasToken: state.hasToken,
          storageMode: state.storageMode,
          maskedToken: state.maskedToken,
          storageKey: state.storageKey,
        },
      })
    );
  }

  _setStatus(kind, message) {
    this._statusKind = kind || "info";
    this._statusMessage = String(message || "");
    const statusBox = this.shadowRoot?.getElementById("fb-status");
    if (!statusBox) return;
    if (!this._statusMessage) {
      statusBox.hidden = true;
      statusBox.textContent = "";
      statusBox.className = "fbap-status";
      return;
    }
    statusBox.hidden = false;
    statusBox.className = `fbap-status fbap-status--${this._statusKind}`;
    statusBox.textContent = this._statusMessage;
  }

  _refreshTokenSection() {
    const mode = this.getStorageMode();
    const state = inspectFacebookTokenState({
      storageKey: this.storageKey,
      storageMode: mode,
    });

    const btnSession = this.shadowRoot?.getElementById("fb-mode-session");
    const btnLocal = this.shadowRoot?.getElementById("fb-mode-local");
    if (btnSession) {
      btnSession.classList.toggle("is-active", mode === "session");
      btnSession.setAttribute("aria-pressed", String(mode === "session"));
    }
    if (btnLocal) {
      btnLocal.classList.toggle("is-active", mode === "local");
      btnLocal.setAttribute("aria-pressed", String(mode === "local"));
    }

    const tokenStateEl = this.shadowRoot?.getElementById("fb-token-status");
    const tokenReadoutEl = this.shadowRoot?.getElementById("fb-token-mask");
    const clearBtn = this.shadowRoot?.getElementById("fb-clear-token");
    if (tokenStateEl) {
      if (state.hasToken) {
        const where = state.storageMode === "local" ? "localStorage (persistent)" : "sessionStorage (this tab)";
        tokenStateEl.textContent = `Active token in ${where}`;
        tokenStateEl.className = "fbap-token-badge fbap-token-badge--ready";
      } else {
        const targetWhere = mode === "local" ? "localStorage" : "sessionStorage";
        tokenStateEl.textContent = `No token stored (${targetWhere} selected)`;
        tokenStateEl.className = "fbap-token-badge fbap-token-badge--empty";
      }
    }
    if (tokenReadoutEl) {
      tokenReadoutEl.textContent = state.hasToken ? state.maskedToken : "Not imported";
    }
    if (clearBtn) {
      clearBtn.disabled = !state.hasToken || this._busy;
    }
    this._syncInteractiveState();
  }

  _syncInteractiveState() {
    const state = inspectFacebookTokenState({
      storageKey: this.storageKey,
      storageMode: this.getStorageMode(),
    });
    const postBtn = this.shadowRoot?.getElementById("fb-post-submit");
    const importBtn = this.shadowRoot?.getElementById("fb-import-submit");
    const clearBtn = this.shadowRoot?.getElementById("fb-clear-token");
    if (postBtn) {
      postBtn.disabled = this._busy || !state.hasToken;
      postBtn.textContent = this._busy ? "Posting..." : "Post Comment";
    }
    if (importBtn) importBtn.disabled = this._busy;
    if (clearBtn) clearBtn.disabled = this._busy || !state.hasToken;
  }

  render() {
    if (!this.shadowRoot) return;
    const headingText = this.getAttribute("heading") || "Facebook Page Auto-Post";
    const compact = this.hasAttribute("compact");
    const postVal = this._draftPostId ?? this.getAttribute("post-id") ?? "";
    const msgVal = this._draftMessage ?? this.getAttribute("message") ?? "";

    this.shadowRoot.textContent = "";

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        color: var(--fb-ap-text, var(--text-color, #1e293b));
        font-family: var(--fb-ap-font, var(--font-family, system-ui, -apple-system, sans-serif));
        font-size: 14px;
        line-height: 1.5;
        margin: 1rem 0;
      }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }

      .fbap-panel {
        background: var(--fb-ap-surface, var(--surface-color, #ffffff));
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        border-radius: 10px;
        padding: ${compact ? "14px" : "18px"};
        display: flex;
        flex-direction: column;
        gap: ${compact ? "12px" : "16px"};
      }

      .fbap-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
      }

      .fbap-title {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 700;
        color: var(--fb-ap-heading, var(--heading-color, var(--text-color, #0f172a)));
      }

      .fbap-sub {
        margin: 2px 0 0;
        font-size: 12.5px;
        opacity: 0.84;
      }

      .fbap-mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-variant-numeric: tabular-nums;
      }

      .fbap-section {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .fbap-divider {
        height: 1px;
        background: var(--fb-ap-border, var(--border-color, #cbd5e1));
      }

      .fbap-row-between {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }

      .fbap-label {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--fb-ap-heading, var(--heading-color, inherit));
        display: block;
      }

      .fbap-hint {
        font-size: 12px;
        opacity: 0.8;
        margin: 0;
      }

      .fbap-segment {
        display: inline-grid;
        grid-template-columns: 1fr 1fr;
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        border-radius: 7px;
        overflow: hidden;
        background: var(--fb-ap-bg, var(--bg-color, #f8fafc));
      }

      .fbap-seg-btn {
        appearance: none;
        background: transparent;
        border: none;
        color: var(--fb-ap-text, var(--text-color, #334155));
        font: inherit;
        font-size: 12.5px;
        font-weight: 600;
        padding: 7px 12px;
        min-height: 36px;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }

      .fbap-seg-btn + .fbap-seg-btn {
        border-left: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
      }

      .fbap-seg-btn.is-active {
        background: var(--fb-ap-accent, var(--link-color, #1b7a43));
        color: var(--fb-ap-accent-text, var(--selection-text, #ffffff));
      }

      .fbap-token-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding: 8px 10px;
        border-radius: 7px;
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        background: var(--fb-ap-bg, var(--bg-color, #f8fafc));
        font-size: 12.5px;
      }

      .fbap-token-badge {
        font-weight: 700;
      }
      .fbap-token-badge--ready {
        color: var(--fb-ap-ok, #15803d);
      }
      .fbap-token-badge--empty {
        color: var(--fb-ap-warn, #b45309);
      }

      .fbap-input-row {
        display: flex;
        gap: 8px;
        align-items: stretch;
        flex-wrap: wrap;
      }

      .fbap-input, .fbap-textarea {
        width: 100%;
        font-family: inherit;
        font-size: 13.5px;
        color: var(--fb-ap-text, var(--text-color, #0f172a));
        background: var(--fb-ap-bg, var(--bg-color, #ffffff));
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        border-radius: 7px;
        padding: 8px 10px;
        min-height: 38px;
      }

      .fbap-input:focus, .fbap-textarea:focus {
        outline: 2px solid var(--fb-ap-accent, var(--link-color, #1b7a43));
        outline-offset: 1px;
      }

      .fbap-input-grow {
        flex: 1 1 220px;
        min-width: 0;
      }

      .fbap-textarea {
        min-height: 88px;
        resize: vertical;
        line-height: 1.45;
      }

      .fbap-btn-row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .fbap-btn {
        appearance: none;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        border-radius: 7px;
        padding: 8px 14px;
        min-height: 38px;
        cursor: pointer;
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        background: var(--fb-ap-btn-bg, var(--btn-bg, #f1f5f9));
        color: var(--fb-ap-text, var(--text-color, #0f172a));
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: opacity 0.15s ease, transform 0.1s ease;
      }

      .fbap-btn:hover:not(:disabled) {
        opacity: 0.92;
      }

      .fbap-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .fbap-btn--primary {
        background: var(--fb-ap-accent, var(--link-color, #1b7a43));
        border-color: var(--fb-ap-accent, var(--link-color, #1b7a43));
        color: var(--fb-ap-accent-text, var(--selection-text, #ffffff));
      }

      .fbap-btn--danger {
        color: #dc2626;
        border-color: rgba(220, 38, 38, 0.4);
      }

      .fbap-status {
        padding: 9px 11px;
        border-radius: 7px;
        font-size: 12.5px;
        font-weight: 600;
        border: 1px solid var(--fb-ap-border, var(--border-color, #cbd5e1));
        word-break: break-word;
      }
      .fbap-status--ok {
        border-color: #16a34a;
        background: rgba(22, 163, 74, 0.12);
        color: var(--fb-ap-ok, #16a34a);
      }
      .fbap-status--error {
        border-color: #dc2626;
        background: rgba(220, 38, 38, 0.12);
        color: #dc2626;
      }
      .fbap-status--info {
        background: var(--fb-ap-bg, var(--bg-color, #f8fafc));
      }

      @media (max-width: 600px) {
        .fbap-btn, .fbap-seg-btn, .fbap-input {
          min-height: 44px;
        }
        .fbap-segment {
          width: 100%;
        }
      }
    `;

    const panel = document.createElement("section");
    panel.className = "fbap-panel";
    panel.setAttribute("aria-label", headingText);

    // Header
    const header = document.createElement("header");
    header.className = "fbap-header";
    const titleWrap = document.createElement("div");
    const h3 = document.createElement("h3");
    h3.className = "fbap-title";
    h3.textContent = headingText;
    const sub = document.createElement("p");
    sub.className = "fbap-sub";
    sub.textContent = `Graph API ${this.graphVersion} · Token stored locally in browser storage only`;
    titleWrap.append(h3, sub);

    const segment = document.createElement("div");
    segment.className = "fbap-segment";
    segment.setAttribute("role", "group");
    segment.setAttribute("aria-label", "Token Storage Location");

    const btnSession = document.createElement("button");
    btnSession.type = "button";
    btnSession.id = "fb-mode-session";
    btnSession.className = "fbap-seg-btn";
    btnSession.textContent = "sessionStorage";
    btnSession.title = "Keep token for this browser tab session only";

    const btnLocal = document.createElement("button");
    btnLocal.type = "button";
    btnLocal.id = "fb-mode-local";
    btnLocal.className = "fbap-seg-btn";
    btnLocal.textContent = "localStorage";
    btnLocal.title = "Persist token across browser restarts on this origin";

    segment.append(btnSession, btnLocal);
    header.append(titleWrap, segment);
    panel.appendChild(header);

    // Section 1: Token Management
    const tokenSection = document.createElement("div");
    tokenSection.className = "fbap-section";

    const tokenBar = document.createElement("div");
    tokenBar.className = "fbap-token-bar";
    const tokenStatus = document.createElement("span");
    tokenStatus.id = "fb-token-status";
    tokenStatus.className = "fbap-token-badge";
    const tokenMask = document.createElement("span");
    tokenMask.id = "fb-token-mask";
    tokenMask.className = "fbap-mono";
    tokenBar.append(tokenStatus, tokenMask);
    tokenSection.appendChild(tokenBar);

    const tokenLabel = document.createElement("label");
    tokenLabel.className = "fbap-label";
    tokenLabel.setAttribute("for", "fb-token-input");
    tokenLabel.textContent = "Import Facebook Page Access Token (Raw Token or JSON)";

    const inputRow = document.createElement("div");
    inputRow.className = "fbap-input-row";

    const tokenInput = document.createElement("input");
    tokenInput.type = this._tokenVisible ? "text" : "password";
    tokenInput.id = "fb-token-input";
    tokenInput.className = "fbap-input fbap-input-grow fbap-mono";
    tokenInput.placeholder = 'Paste EAA... token or {"access_token":"..."}';
    tokenInput.autocomplete = "off";
    tokenInput.spellcheck = false;

    const btnVis = document.createElement("button");
    btnVis.type = "button";
    btnVis.id = "fb-toggle-vis";
    btnVis.className = "fbap-btn";
    btnVis.textContent = this._tokenVisible ? "Hide" : "Show";

    inputRow.append(tokenInput, btnVis);

    const tokenActions = document.createElement("div");
    tokenActions.className = "fbap-btn-row";

    const btnImport = document.createElement("button");
    btnImport.type = "button";
    btnImport.id = "fb-import-submit";
    btnImport.className = "fbap-btn fbap-btn--primary";
    btnImport.textContent = "Save Token";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.id = "fb-token-file";
    fileInput.accept = ".json,.txt,.env";
    fileInput.hidden = true;

    const btnImportFile = document.createElement("button");
    btnImportFile.type = "button";
    btnImportFile.id = "fb-import-file-btn";
    btnImportFile.className = "fbap-btn";
    btnImportFile.textContent = "Import Token File";

    const btnClear = document.createElement("button");
    btnClear.type = "button";
    btnClear.id = "fb-clear-token";
    btnClear.className = "fbap-btn fbap-btn--danger";
    btnClear.textContent = "Clear Token";

    tokenActions.append(btnImport, btnImportFile, fileInput, btnClear);
    tokenSection.append(tokenLabel, inputRow, tokenActions);
    panel.appendChild(tokenSection);

    const divider = document.createElement("div");
    divider.className = "fbap-divider";
    panel.appendChild(divider);

    // Section 2: Comment Auto-Post Form
    const postForm = document.createElement("form");
    postForm.className = "fbap-section";
    postForm.id = "fb-post-form";

    const postLabel = document.createElement("label");
    postLabel.className = "fbap-label";
    postLabel.setAttribute("for", "fb-post-id");
    postLabel.textContent = "Target Post ID or Facebook Post URL";

    const postIdInput = document.createElement("input");
    postIdInput.type = "text";
    postIdInput.id = "fb-post-id";
    postIdInput.className = "fbap-input fbap-mono";
    postIdInput.placeholder = "e.g. 1234567890_9876543210 or https://www.facebook.com/.../posts/...";
    postIdInput.value = postVal;

    const msgHeader = document.createElement("div");
    msgHeader.className = "fbap-row-between";
    const msgLabel = document.createElement("label");
    msgLabel.className = "fbap-label";
    msgLabel.setAttribute("for", "fb-comment-msg");
    msgLabel.textContent = "Comment Message";
    const msgCounter = document.createElement("span");
    msgCounter.id = "fb-msg-count";
    msgCounter.className = "fbap-hint fbap-mono";
    msgCounter.textContent = `${msgVal.length} chars`;
    msgHeader.append(msgLabel, msgCounter);

    const msgTextarea = document.createElement("textarea");
    msgTextarea.id = "fb-comment-msg";
    msgTextarea.className = "fbap-textarea";
    msgTextarea.placeholder = "Write the comment to publish to the Facebook Page post...";
    msgTextarea.value = msgVal;

    const submitRow = document.createElement("div");
    submitRow.className = "fbap-btn-row";
    const btnPost = document.createElement("button");
    btnPost.type = "submit";
    btnPost.id = "fb-post-submit";
    btnPost.className = "fbap-btn fbap-btn--primary";
    btnPost.textContent = "Post Comment";
    submitRow.appendChild(btnPost);

    const statusBox = document.createElement("div");
    statusBox.id = "fb-status";
    statusBox.className = "fbap-status";
    statusBox.setAttribute("role", "status");
    statusBox.setAttribute("aria-live", "polite");
    statusBox.hidden = true;

    postForm.append(postLabel, postIdInput, msgHeader, msgTextarea, submitRow, statusBox);
    panel.appendChild(postForm);

    this.shadowRoot.append(style, panel);

    // Event Bindings
    btnSession.addEventListener("click", () => this.setStorageMode("session"));
    btnLocal.addEventListener("click", () => this.setStorageMode("local"));

    btnVis.addEventListener("click", () => {
      this._tokenVisible = !this._tokenVisible;
      tokenInput.type = this._tokenVisible ? "text" : "password";
      btnVis.textContent = this._tokenVisible ? "Hide" : "Show";
    });

    btnImport.addEventListener("click", () => {
      this.importToken(tokenInput.value, this.getStorageMode());
    });

    tokenInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.importToken(tokenInput.value, this.getStorageMode());
      }
    });

    btnImportFile.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async (e) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        this.importToken(text, this.getStorageMode());
      } catch (err) {
        this._setStatus("error", err?.message || "Failed to read token file.");
      } finally {
        fileInput.value = "";
      }
    });

    btnClear.addEventListener("click", () => this.clearToken());

    postIdInput.addEventListener("input", () => {
      this._draftPostId = postIdInput.value;
    });

    msgTextarea.addEventListener("input", () => {
      this._draftMessage = msgTextarea.value;
      msgCounter.textContent = `${msgTextarea.value.length} chars`;
    });

    postForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await this.postComment(postIdInput.value, msgTextarea.value);
      } catch {
        // Error state & fb-post-error event already handled in postComment()
      }
    });

    this._refreshTokenSection();
    if (this._statusMessage) {
      this._setStatus(this._statusKind, this._statusMessage);
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("fb-autopost")) {
  customElements.define("fb-autopost", FbAutoPost);
}
