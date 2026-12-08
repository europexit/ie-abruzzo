/**
 * @file cfWorkerAuth.js
 * @module woosh/cms/lib/cfWorkerAuth
 * @description Client-side ECDSA P-256 asymmetric keypair generation, optional
 * PBKDF2 + AES-256-GCM symmetric password encryption at rest, in-memory unlock cache,
 * and stateless request signing shared across Woosh CF Static Assets & Git Workers.
 * @license AGPL-3.0-only
 */

import { getWooshLocalStore } from "../../lib/nsstore.js";

const PREFS_KEY = "cfWorkerPrefs";
const KEYPAIR_KEY = "cfWorkerKeypair";
export const KEYPAIR_PBKDF2_ITERATIONS = 310000;

const getStore = () => getWooshLocalStore("woosh");

let unlockedKeypairCache = null;

function emitKeypairStateChanged(detail = {}) {
  if (typeof document !== "undefined" && typeof CustomEvent !== "undefined") {
    document.dispatchEvent(
      new CustomEvent("woosh:keypair-state-changed", {
        bubbles: true,
        composed: true,
        detail,
      })
    );
  }
}

export function toBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(b64) {
  const normalized = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function sha256Base64Url(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return toBase64Url(hash);
}

export async function computeKeyId(publicJwk) {
  const canonical = JSON.stringify({
    crv: publicJwk.crv,
    kty: publicJwk.kty,
    x: publicJwk.x,
    y: publicJwk.y,
  });
  const digest = await sha256Base64Url(new TextEncoder().encode(canonical));
  return digest.slice(0, 16);
}

/**
 * Generates a fresh ECDSA P-256 keypair in the browser using WebCrypto.
 * Private key never leaves the browser; only the public key is added to Worker AUTHORIZED_KEYS.
 * @param {string} [label="default"]
 * @returns {Promise<{ keyId: string, label: string, createdAt: string, publicKeyJwk: JsonWebKey, privateKeyJwk: JsonWebKey }>}
 */
export async function generatePublisherKeypair(label = "default") {
  const kp = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );

  const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const keyId = await computeKeyId(publicKeyJwk);

  return {
    keyId,
    label: String(label || "default").trim() || "default",
    createdAt: new Date().toISOString(),
    publicKeyJwk,
    privateKeyJwk,
  };
}

/**
 * Formats the public key into the JSON snippet expected by Worker AUTHORIZED_KEYS secrets.
 * @param {{ keyId: string, publicKeyJwk: JsonWebKey }} keypair
 * @returns {string}
 */
export function formatWorkerAuthorizedKeysSnippet(keypair) {
  if (!keypair?.keyId || !keypair?.publicKeyJwk) return "{}";
  return JSON.stringify({ [keypair.keyId]: keypair.publicKeyJwk }, null, 2);
}

/**
 * Returns true if an object is a password-encrypted Woosh keypair envelope.
 * @param {unknown} obj
 * @returns {boolean}
 */
export function isEncryptedKeypairEnvelope(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      obj.encrypted === true &&
      typeof obj.salt === "string" &&
      typeof obj.iv === "string" &&
      typeof obj.ciphertext === "string" &&
      obj.publicKeyJwk &&
      obj.keyId
  );
}

async function deriveAesWrappingKey(password, saltBytes, iterations = KEYPAIR_PBKDF2_ITERATIONS) {
  const passBytes = new TextEncoder().encode(String(password));
  const baseKey = await crypto.subtle.importKey("raw", passBytes, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: saltBytes,
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function buildKeypairAad(keyId, publicKeyJwk) {
  return new TextEncoder().encode(
    JSON.stringify({
      keyId: String(keyId),
      kty: publicKeyJwk.kty,
      crv: publicKeyJwk.crv,
      x: publicKeyJwk.x,
      y: publicKeyJwk.y,
    })
  );
}

/**
 * Encrypts a publisher keypair symmetrically with a password using PBKDF2-SHA-256 + AES-256-GCM.
 * Preserves publicKeyJwk, keyId, label, and createdAt in cleartext metadata so AUTHORIZED_KEYS
 * remains accessible while locked.
 *
 * @param {Object} keypair
 * @param {string} password
 * @returns {Promise<Object>}
 */
export async function encryptKeypairWithPassword(keypair, password) {
  if (!keypair?.keyId || !keypair?.publicKeyJwk || !keypair?.privateKeyJwk) {
    throw new Error("Invalid keypair payload for encryption.");
  }
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password cannot be empty.");
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveAesWrappingKey(password, salt, KEYPAIR_PBKDF2_ITERATIONS);

  const plaintext = new TextEncoder().encode(
    JSON.stringify({ privateKeyJwk: keypair.privateKeyJwk })
  );
  const aad = buildKeypairAad(keypair.keyId, keypair.publicKeyJwk);

  const ciphertextBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey,
    plaintext
  );

  return {
    version: 1,
    encrypted: true,
    keyId: keypair.keyId,
    label: keypair.label || "default",
    createdAt: keypair.createdAt || new Date().toISOString(),
    publicKeyJwk: keypair.publicKeyJwk,
    kdf: "PBKDF2-SHA-256",
    iterations: KEYPAIR_PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    salt: toBase64Url(salt),
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(ciphertextBuf),
  };
}

/**
 * Decrypts a password-protected keypair envelope back into an active ECDSA keypair object.
 *
 * @param {Object} envelope
 * @param {string} password
 * @returns {Promise<{ keyId: string, label: string, createdAt: string, publicKeyJwk: JsonWebKey, privateKeyJwk: JsonWebKey }>}
 */
export async function decryptKeypairWithPassword(envelope, password) {
  if (!isEncryptedKeypairEnvelope(envelope)) {
    throw new Error("Invalid encrypted keypair envelope.");
  }
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password is required to decrypt keypair.");
  }

  const iterations =
    Number.isFinite(Number(envelope.iterations)) && Number(envelope.iterations) >= 10000
      ? Number(envelope.iterations)
      : KEYPAIR_PBKDF2_ITERATIONS;

  const salt = fromBase64Url(envelope.salt);
  const iv = fromBase64Url(envelope.iv);
  const ciphertext = fromBase64Url(envelope.ciphertext);
  const aesKey = await deriveAesWrappingKey(password, salt, iterations);
  const aad = buildKeypairAad(envelope.keyId, envelope.publicKeyJwk);

  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      aesKey,
      ciphertext
    );
  } catch {
    throw new Error("Incorrect password or corrupted encrypted keypair.");
  }

  const secret = JSON.parse(new TextDecoder().decode(plainBuf));
  if (!secret?.privateKeyJwk) {
    throw new Error("Decrypted payload is missing privateKeyJwk.");
  }

  // Validate imported keys and verify keyId fingerprint matches publicKeyJwk
  await crypto.subtle.importKey(
    "jwk",
    secret.privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  await crypto.subtle.importKey(
    "jwk",
    envelope.publicKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const derivedKeyId = await computeKeyId(envelope.publicKeyJwk);
  if (derivedKeyId !== envelope.keyId) {
    throw new Error("Keypair integrity check failed: keyId mismatch.");
  }

  return {
    keyId: derivedKeyId,
    label: envelope.label || "default",
    createdAt: envelope.createdAt || new Date().toISOString(),
    publicKeyJwk: envelope.publicKeyJwk,
    privateKeyJwk: secret.privateKeyJwk,
  };
}

/**
 * Returns non-secret metadata and lock status for the currently stored keypair.
 * Safe to call even when the keypair is encrypted & locked.
 */
export function getStoredKeypairInfo() {
  const raw = getStore().getItem(KEYPAIR_KEY);
  if (!raw || typeof raw !== "object") return null;

  if (isEncryptedKeypairEnvelope(raw)) {
    const unlocked = Boolean(
      unlockedKeypairCache &&
        unlockedKeypairCache.keyId === raw.keyId &&
        unlockedKeypairCache.privateKeyJwk
    );
    return {
      configured: true,
      encrypted: true,
      unlocked,
      keyId: raw.keyId,
      label: raw.label || "default",
      createdAt: raw.createdAt || "",
      publicKeyJwk: raw.publicKeyJwk,
    };
  }

  if (raw.keyId && raw.privateKeyJwk && raw.publicKeyJwk) {
    return {
      configured: true,
      encrypted: false,
      unlocked: true,
      keyId: raw.keyId,
      label: raw.label || "default",
      createdAt: raw.createdAt || "",
      publicKeyJwk: raw.publicKeyJwk,
    };
  }

  return null;
}

/**
 * Saves plaintext keypair to Woosh namespaced localStorage (or clears when null).
 * @param {Object|null} keypair
 */
export function saveStoredKeypair(keypair) {
  const store = getStore();
  if (!keypair) {
    unlockedKeypairCache = null;
    store.removeItem(KEYPAIR_KEY);
    emitKeypairStateChanged({ configured: false, unlocked: false });
    return;
  }
  store.setItem(KEYPAIR_KEY, keypair);
  unlockedKeypairCache = keypair;
  emitKeypairStateChanged({ configured: true, encrypted: false, unlocked: true, keyId: keypair.keyId });
}

/**
 * Encrypts the keypair with `password` and stores only the AES-256-GCM envelope in localStorage,
 * keeping the unlocked keypair strictly in active JS memory for the current session.
 *
 * @param {Object} keypair
 * @param {string} password
 */
export async function saveStoredKeypairEncrypted(keypair, password) {
  const envelope = await encryptKeypairWithPassword(keypair, password);
  getStore().setItem(KEYPAIR_KEY, envelope);
  unlockedKeypairCache = {
    keyId: keypair.keyId,
    label: keypair.label || "default",
    createdAt: keypair.createdAt || envelope.createdAt,
    publicKeyJwk: keypair.publicKeyJwk,
    privateKeyJwk: keypair.privateKeyJwk,
  };
  emitKeypairStateChanged({ configured: true, encrypted: true, unlocked: true, keyId: keypair.keyId });
  return getStoredKeypairInfo();
}

/**
 * Loads the currently unlocked keypair (from plaintext storage or active memory cache).
 * Returns null if missing or currently locked.
 * @returns {Object|null}
 */
export function loadStoredKeypair() {
  const raw = getStore().getItem(KEYPAIR_KEY);
  if (!raw || typeof raw !== "object") return null;

  if (isEncryptedKeypairEnvelope(raw)) {
    if (
      unlockedKeypairCache &&
      unlockedKeypairCache.keyId === raw.keyId &&
      unlockedKeypairCache.privateKeyJwk
    ) {
      return unlockedKeypairCache;
    }
    return null;
  }

  if (raw.keyId && raw.privateKeyJwk && raw.publicKeyJwk) {
    return raw;
  }
  return null;
}

/**
 * Decrypts and unlocks the stored encrypted keypair into JS memory only.
 * @param {string} password
 * @returns {Promise<Object>}
 */
export async function unlockStoredKeypair(password) {
  const raw = getStore().getItem(KEYPAIR_KEY);
  if (!raw || typeof raw !== "object") {
    throw new Error("No publisher keypair configured.");
  }

  if (isEncryptedKeypairEnvelope(raw)) {
    const decrypted = await decryptKeypairWithPassword(raw, password);
    unlockedKeypairCache = decrypted;
    emitKeypairStateChanged({ configured: true, encrypted: true, unlocked: true, keyId: decrypted.keyId });
    return decrypted;
  }

  if (raw.keyId && raw.privateKeyJwk && raw.publicKeyJwk) {
    unlockedKeypairCache = raw;
    return raw;
  }

  throw new Error("Stored keypair format is invalid.");
}

/**
 * Wipes the decrypted private key from JS memory without removing the encrypted envelope.
 */
export function lockStoredKeypair() {
  const info = getStoredKeypairInfo();
  unlockedKeypairCache = null;
  emitKeypairStateChanged({
    configured: Boolean(info),
    encrypted: Boolean(info?.encrypted),
    unlocked: info ? !info.encrypted : false,
    keyId: info?.keyId || null,
  });
}

/**
 * Validates and imports a plaintext or password-encrypted keypair JSON object.
 * Throws an error with `code === "KEYPAIR_PASSWORD_REQUIRED"` when an encrypted
 * envelope is provided without a password.
 *
 * @param {string|Object} jsonOrObj
 * @param {string|null} [password=null]
 * @returns {Promise<Object>}
 */
export async function validateAndImportKeypair(jsonOrObj, password = null) {
  const obj = typeof jsonOrObj === "string" ? JSON.parse(jsonOrObj) : jsonOrObj;
  if (!obj || typeof obj !== "object") {
    throw new Error("Invalid keypair JSON.");
  }

  if (isEncryptedKeypairEnvelope(obj)) {
    if (!password) {
      const err = new Error("This keypair file is encrypted. Enter its password to import.");
      err.code = "KEYPAIR_PASSWORD_REQUIRED";
      throw err;
    }
    return decryptKeypairWithPassword(obj, password);
  }

  if (!obj?.privateKeyJwk || !obj?.publicKeyJwk) {
    throw new Error("Keypair JSON must contain publicKeyJwk and privateKeyJwk.");
  }

  await crypto.subtle.importKey(
    "jwk",
    obj.privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  await crypto.subtle.importKey(
    "jwk",
    obj.publicKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );

  const keyId = await computeKeyId(obj.publicKeyJwk);
  return {
    keyId,
    label: obj.label || "imported",
    createdAt: obj.createdAt || new Date().toISOString(),
    publicKeyJwk: obj.publicKeyJwk,
    privateKeyJwk: obj.privateKeyJwk,
  };
}

/**
 * Displays an accessible in-page modal dialog (never native window.prompt) for password entry.
 * Returns null if the user cancels.
 *
 * @param {Object} opts
 * @param {string} opts.title
 * @param {string} [opts.description=""]
 * @param {string} [opts.confirmLabel="Confirm"]
 * @param {string} [opts.cancelLabel="Cancel"]
 * @param {boolean} [opts.confirmTwice=false]
 * @param {boolean} [opts.allowEmpty=false]
 * @param {string} [opts.emptyActionLabel=""] - Optional secondary button (e.g. "Export Unencrypted")
 * @param {(password: string) => Promise<boolean|string|void>|boolean|string|void} [opts.onValidate]
 * @returns {Promise<{ confirmed: boolean, password: string, secondaryAction?: boolean }>}
 */
export async function promptPasswordModal({
  title,
  description = "",
  confirmLabel,
  cancelLabel,
  confirmTwice = false,
  allowEmpty = false,
  emptyActionLabel = "",
  onValidate = null,
} = {}) {
  const { cmt } = await import("./cmsI18n.js");
  const resolvedConfirmLabel = confirmLabel || cmt("auth.confirm");
  const resolvedCancelLabel = cancelLabel || cmt("common.cancel");
  if (typeof document === "undefined") {
    return Promise.resolve({ confirmed: false, password: "" });
  }

  return new Promise((resolve) => {
    const isDark =
      document.documentElement?.dataset?.theme === "dark" ||
      (!document.documentElement?.dataset?.theme &&
        window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);

    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.dataset.wooshPasswordModal = "true";
    overlay.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:2147483000",
      "background:rgba(10,14,18,0.72)",
      "backdrop-filter:blur(6px)",
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "padding:20px",
      "font-family:'Iosevka Custom',system-ui,monospace",
    ].join(";");

    const bg = isDark ? "#121a16" : "#ffffff";
    const border = isDark ? "#283c31" : "#cfd9d2";
    const textCol = isDark ? "#dce7df" : "#1a251e";
    const inputBg = isDark ? "#0b110e" : "#f7faf8";
    const accentBg = isDark ? "#5fe082" : "#1b7a43";
    const accentFg = isDark ? "#0b1410" : "#ffffff";
    const errCol = isDark ? "#f87171" : "#b91c1c";

    const card = document.createElement("div");
    card.style.cssText = [
      `background:${bg}`,
      `border:1px solid ${border}`,
      `color:${textCol}`,
      "border-radius:8px",
      "max-width:440px",
      "width:100%",
      "padding:22px",
      "box-shadow:0 20px 50px rgba(0,0,0,0.4)",
    ].join(";");

    const heading = document.createElement("h3");
    heading.textContent = title || cmt("auth.enterPasswordTitle");
    heading.style.cssText = "margin:0 0 8px 0;font-size:1.05rem;font-weight:700;";

    const desc = document.createElement("p");
    desc.textContent = description;
    desc.style.cssText = `margin:0 0 14px 0;font-size:0.88rem;line-height:1.45;opacity:0.86;${description ? "" : "display:none;"}`;

    const form = document.createElement("form");
    form.autocomplete = "off";

    const passInput = document.createElement("input");
    passInput.type = "password";
    passInput.placeholder = cmt("auth.passwordPlaceholder");
    passInput.autocomplete = confirmTwice ? "new-password" : "current-password";
    passInput.style.cssText = [
      "width:100%",
      "box-sizing:border-box",
      "padding:10px 12px",
      `border:1px solid ${border}`,
      "border-radius:4px",
      `background:${inputBg}`,
      `color:${textCol}`,
      "font-family:inherit",
      "font-size:0.94rem",
      "margin-bottom:10px",
    ].join(";");

    const confirmInput = document.createElement("input");
    confirmInput.type = "password";
    confirmInput.placeholder = cmt("auth.confirmPlaceholder");
    confirmInput.autocomplete = "new-password";
    confirmInput.style.cssText = passInput.style.cssText + (confirmTwice ? "" : ";display:none;");

    const errorEl = document.createElement("div");
    errorEl.setAttribute("role", "alert");
    errorEl.style.cssText = `color:${errCol};font-size:0.84rem;min-height:1.1em;margin-bottom:10px;`;

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:6px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = resolvedCancelLabel;
    cancelBtn.style.cssText = [
      "padding:8px 14px",
      "border-radius:4px",
      `border:1px solid ${border}`,
      "background:transparent",
      `color:${textCol}`,
      "font-family:inherit",
      "font-weight:600",
      "cursor:pointer",
    ].join(";");

    let secondaryBtn = null;
    if (emptyActionLabel) {
      secondaryBtn = document.createElement("button");
      secondaryBtn.type = "button";
      secondaryBtn.textContent = emptyActionLabel;
      secondaryBtn.style.cssText = cancelBtn.style.cssText;
    }

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.textContent = resolvedConfirmLabel;
    submitBtn.style.cssText = [
      "padding:8px 16px",
      "border-radius:4px",
      `border:1px solid ${accentBg}`,
      `background:${accentBg}`,
      `color:${accentFg}`,
      "font-family:inherit",
      "font-weight:700",
      "cursor:pointer",
    ].join(";");

    btnRow.appendChild(cancelBtn);
    if (secondaryBtn) btnRow.appendChild(secondaryBtn);
    btnRow.appendChild(submitBtn);

    form.appendChild(passInput);
    if (confirmTwice) form.appendChild(confirmInput);
    form.appendChild(errorEl);
    form.appendChild(btnRow);

    card.appendChild(heading);
    card.appendChild(desc);
    card.appendChild(form);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const cleanup = () => {
      document.removeEventListener("keydown", onKeyDown, true);
      overlay.remove();
    };

    const finish = (result) => {
      cleanup();
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish({ confirmed: false, password: "" });
      }
    };
    document.addEventListener("keydown", onKeyDown, true);

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish({ confirmed: false, password: "" });
    });
    cancelBtn.addEventListener("click", () => finish({ confirmed: false, password: "" }));
    if (secondaryBtn) {
      secondaryBtn.addEventListener("click", () =>
        finish({ confirmed: true, password: "", secondaryAction: true })
      );
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorEl.textContent = "";
      const pwd = passInput.value;
      if (!allowEmpty && !pwd) {
        errorEl.textContent = cmt("auth.required");
        passInput.focus();
        return;
      }
      if (confirmTwice && pwd !== confirmInput.value) {
        errorEl.textContent = cmt("auth.mismatch");
        confirmInput.focus();
        return;
      }

      if (typeof onValidate === "function") {
        submitBtn.disabled = true;
        try {
          const check = await onValidate(pwd);
          if (check === false) {
            errorEl.textContent = cmt("auth.invalid");
            submitBtn.disabled = false;
            return;
          }
          if (typeof check === "string" && check.length > 0) {
            errorEl.textContent = check;
            submitBtn.disabled = false;
            return;
          }
        } catch (err) {
          errorEl.textContent = err?.message || cmt("auth.verifyFailed");
          submitBtn.disabled = false;
          passInput.focus();
          return;
        }
        submitBtn.disabled = false;
      }

      finish({ confirmed: true, password: pwd });
    });

    requestAnimationFrame(() => passInput.focus());
  });
}

let pendingUnlockPromise = null;

/**
 * Ensures the configured shared ECDSA publisher keypair is unlocked in memory.
 * If locked with a password in storage, displays an inline password unlock dialog.
 *
 * @param {Object} [opts={}]
 * @param {string} [opts.promptTitle]
 * @param {string} [opts.promptHint]
 * @returns {Promise<Object>} Unlocked keypair object containing privateKeyJwk
 */
export async function ensureUnlockedKeypair({
  promptTitle = "",
  promptHint = "",
} = {}) {
  const active = loadStoredKeypair();
  if (active) return active;

  const info = getStoredKeypairInfo();
  if (!info) {
    throw new Error("No publisher keypair configured. Generate one in CF Worker Configuration.");
  }

  if (!info.encrypted) {
    throw new Error("Stored publisher keypair is invalid or unreadable.");
  }

  if (typeof document === "undefined") {
    const err = new Error(`Publisher keypair (${info.keyId}) is locked.`);
    err.code = "KEYPAIR_LOCKED";
    throw err;
  }

  if (pendingUnlockPromise) {
    return pendingUnlockPromise;
  }

  pendingUnlockPromise = (async () => {
    const { cmt } = await import("./cmsI18n.js");
    const defaultHint = cmt("auth.unlockHint", { keyId: info.keyId });
    const res = await promptPasswordModal({
      title: promptTitle || cmt("auth.unlockTitle"),
      description: promptHint || defaultHint,
      confirmLabel: cmt("auth.unlockConfirm"),
      onValidate: async (pwd) => {
        await unlockStoredKeypair(pwd);
        return true;
      },
    });

    if (!res.confirmed) {
      const err = new Error("Keypair unlock canceled.");
      err.code = "KEYPAIR_UNLOCK_CANCELED";
      throw err;
    }

    const unlocked = loadStoredKeypair();
    if (!unlocked) {
      throw new Error("Failed to unlock publisher keypair.");
    }
    return unlocked;
  })();

  try {
    return await pendingUnlockPromise;
  } finally {
    pendingUnlockPromise = null;
  }
}

/**
 * Saves CF Worker preferences to Woosh namespaced localStorage.
 * @param {Object} prefs
 */
export function saveCfWorkerPrefs(prefs) {
  const store = getStore();
  const rawExisting = store.getItem(PREFS_KEY);
  const current = loadCfWorkerPrefs();
  const nextEndpoint = String(
    prefs?.endpoint !== undefined ? prefs.endpoint || "" : current.endpoint || ""
  )
    .trim()
    .replace(/\/+$/, "");
  const nextEnabled =
    prefs?.enabled !== undefined
      ? Boolean(prefs.enabled)
      : rawExisting && rawExisting.enabled !== undefined
      ? Boolean(rawExisting.enabled)
      : nextEndpoint.length > 0;
  const next = {
    ...current,
    ...(prefs || {}),
    enabled: nextEnabled,
    endpoint: nextEndpoint,
  };
  store.setItem(PREFS_KEY, next);
  return next;
}

/**
 * Loads CF Worker preferences with safe defaults.
 * @returns {{ enabled: boolean, endpoint: string, useAsDefaultSave: boolean, sizeThresholdBytes: number, backupRetentionDays: number }}
 */
export function loadCfWorkerPrefs() {
  const raw = getStore().getItem(PREFS_KEY) || {};
  const endpoint = typeof raw.endpoint === "string" ? raw.endpoint.trim() : "";
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : endpoint.length > 0;
  return {
    enabled,
    endpoint,
    useAsDefaultSave: Boolean(raw.useAsDefaultSave),
    sizeThresholdBytes: Number(raw.sizeThresholdBytes) > 0 ? Number(raw.sizeThresholdBytes) : 1048576,
    backupRetentionDays: Number(raw.backupRetentionDays) > 0 ? Number(raw.backupRetentionDays) : 30,
  };
}

/**
 * Signs an HTTP request for the CF Worker / Git Worker / VPS publisher.
 *
 * @param {Object} opts
 * @param {string} opts.method
 * @param {string} opts.url - Full request URL
 * @param {Uint8Array} [opts.bodyBytes]
 * @param {Object} opts.keypair
 * @returns {Promise<Record<string, string>>}
 */
export async function signWorkerRequest({ method, url, bodyBytes = new Uint8Array(0), keypair }) {
  if (!keypair?.privateKeyJwk || !keypair?.keyId) {
    throw new Error("No unlocked publisher keypair available. Generate or unlock your keypair first.");
  }

  const parsedUrl = new URL(url, typeof window !== "undefined" ? window.location.href : "http://localhost");
  const pathWithQuery = parsedUrl.pathname + parsedUrl.search;
  const timestamp = String(Date.now());
  const bytes = bodyBytes instanceof Uint8Array ? bodyBytes : new Uint8Array(bodyBytes);
  const contentSha256 = await sha256Base64Url(bytes);
  const canonical = `${String(method).toUpperCase()}\n${pathWithQuery}\n${timestamp}\n${contentSha256}`;

  const signingKey = await crypto.subtle.importKey(
    "jwk",
    keypair.privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  const sigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    new TextEncoder().encode(canonical)
  );

  return {
    "X-Woosh-Key-Id": keypair.keyId,
    "X-Woosh-Timestamp": timestamp,
    "X-Woosh-Content-Sha256": contentSha256,
    "X-Woosh-Signature": toBase64Url(sigBuffer),
  };
}
