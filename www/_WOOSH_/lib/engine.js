/**
 * @file engine.js
 * @module woosh/lib/engine
 * @description Core runtime Base Engine for WOOSH CMS.
 *
 * Responsibilities:
 * - Standardizes the DOM CustomEvent bus ({@link WOOSH_EVENTS}) used by Vanilla Site,
 *   WOOSH Hybrid, and CMS Web Component plugins to communicate without tight coupling.
 * - Maintains the runtime `Orig` serialization flag (`data-woosh-orig` attribute on `<html>`).
 * - Applies `?woosh_base_test=...` preview `<base>` overrides.
 * - Keeps the Service Worker active when OPFS or SW Cache persistence is enabled.
 * - Ensures structural fallback CSS so `<block-editor>` regions render cleanly even when
 *   `/_WOOSH_/CMS` is deleted in production.
 * - Dynamically boots `/_WOOSH_/CMS/cms.js` only when Edit Mode is enabled, failing
 *   gracefully if `_WOOSH_/CMS` has been removed from a production deployment.
 *
 * @license AGPL-3.0-only
 */

import { createNSStore } from "./nsstore.js";
import { loadPersistPrefs, syncServiceWorkerWithPrefs } from "./persistStore.js";

const wooshStore = createNSStore({
  storage: typeof localStorage !== "undefined" ? localStorage : null,
  namespace: "woosh",
});
const PLUGIN_REGISTRY_KEY = "__wooshPluginRegistry";

/**
 * Canonical DOM CustomEvent names used across the Woosh Base Engine and all three
 * plugin tiers (`site`, `woosh` hybrid, and `cms`).
 *
 * @readonly
 * @enum {string}
 */
export const WOOSH_EVENTS = Object.freeze({
  // Lifecycle & state events
  BEFORE_SAVE: "woosh:before-save",
  SERIALIZED: "woosh:serialized",
  AFTER_SAVE: "woosh:after-save",
  BEFORE_PUBLISH: "woosh:before-publish",
  AFTER_PUBLISH: "woosh:after-publish",
  BEFORE_DOWNLOAD: "woosh:before-download",
  AFTER_DOWNLOAD: "woosh:after-download",
  BEFORE_CREATE_PAGE: "woosh:before-create-page",
  AFTER_CREATE_PAGE: "woosh:after-create-page",
  BEFORE_IMPORT: "woosh:before-import",
  BEFORE_DELETE: "woosh:before-delete",
  AFTER_DELETE: "woosh:after-delete",
  SAVE_ERROR: "woosh:save-error",
  SITEMAP_GENERATED: "woosh:sitemap-generated",
  EDIT_MODE_CHANGE: "woosh:edit-mode-change",
  ORIG_CHANGE: "woosh:orig-change",
  EDIT_ROLE_CHANGE: "woosh:edit-role-change",
  CMS_READY: "woosh:cms-ready",
  PLUGIN_REGISTERED: "woosh:plugin-registered",
  FLASH: "woosh:flash",
  CONTENT_DIRTY: "woosh:content-dirty",
  CONTENT_CLEAN: "woosh:content-clean",
  PENDING_UPDATED: "woosh:pending-updated",
  ONLINE_CONFLICT: "woosh:online-conflict",
  KEYPAIR_STATE_CHANGED: "woosh:keypair-state-changed",
  BODY_SOURCE_UPDATED: "woosh:body-source-updated",
  FRAGMENT_UPDATED: "woosh:fragment-updated",
  CSS_UPDATED: "woosh:css-updated",

  // Decoupled CMS Plugin Action & Persistence Events
  OPEN_META_EDITOR: "woosh:open-meta-editor",
  OPEN_SOURCE_STUDIO: "woosh:open-source-studio",
  OPEN_PAGE_CREATOR: "woosh:open-page-creator",
  OPEN_FORM_EDITOR: "woosh:open-form-editor",
  OPEN_SITEMAP_EDITOR: "woosh:open-sitemap-editor",
  OPEN_BASE_EDITOR: "woosh:open-base-editor",
  OPEN_PUBLISH: "woosh:open-publish",
  OPEN_ASSET_UPLOADER: "woosh:open-asset-uploader",
  ASSET_UPLOADED: "woosh:asset-uploaded",
  TRIGGER_IMPORT: "woosh:trigger-import",
  TRIGGER_DOWNLOAD: "woosh:trigger-download",
  TRIGGER_DELETE: "woosh:trigger-delete",
  PROMOTE_DRAFT: "woosh:promote-draft",
  PERSIST_COMMIT: "woosh:persist-commit",
  QUERY_PUBLISH_TARGETS: "woosh:query-publish-targets",
  PUBLISH_BATCH_TARGET: "woosh:publish-batch-target",
  REQUEST_CLEAN_HTML: "woosh:request-clean-html",
  DELETE_FILE: "woosh:delete-file",
});

/**
 * Returns the shared in-memory plugin registry map stored on `globalThis`.
 * @private
 * @returns {Map<string, Object>}
 */
function getPluginRegistry() {
  const root = typeof globalThis !== "undefined" ? globalThis : window;
  if (!root[PLUGIN_REGISTRY_KEY]) {
    root[PLUGIN_REGISTRY_KEY] = new Map();
  }
  return root[PLUGIN_REGISTRY_KEY];
}

export const STATIC_EXPORT_WINDOW_NAME = "__woosh_static_export__";

/**
 * Returns true when running inside the temporary hidden iframe used for Admin static export.
 * Prevents Edit Mode authoring chrome from booting during clean static hydration.
 *
 * @returns {boolean}
 */
export function isStaticExportContext() {
  if (typeof window === "undefined") return false;
  try {
    if (window.name === STATIC_EXPORT_WINDOW_NAME) return true;
    const params = new URLSearchParams(window.location.search || "");
    return params.get("woosh_export_static") === "1";
  } catch {
    return false;
  }
}

/**
 * Checks whether Woosh Edit Mode is enabled in `localStorage` (`woosh.editMode`).
 * Automatically returns false inside isolated static-export iframe runs.
 *
 * @returns {boolean} True when authoring mode is enabled.
 */
export function isEditMode(storage = null) {
  if (isStaticExportContext()) return false;
  try {
    const adapter = storage || (typeof localStorage !== "undefined" ? localStorage : null);
    if (adapter) {
      const raw = adapter.getItem("woosh.editMode") ?? wooshStore.getItem("editMode");
      if (raw && String(raw).startsWith('"')) {
        try {
          return String(JSON.parse(raw)).toLowerCase() === "true";
        } catch {}
      }
      return String(raw || "").toLowerCase() === "true";
    }
    return String(wooshStore.getItem("editMode") || "").toLowerCase() === "true";
  } catch {
    return false;
  }
}

/**
 * Normalizes a CMS role string to `"social"`, `"editor"`, or `"admin"` (defaults cleanly to `"editor"`).
 *
 * @param {unknown} rawRole
 * @returns {"social"|"editor"|"admin"}
 */
export function normalizeEditRole(rawRole) {
  const val = String(rawRole || "").trim().toLowerCase();
  if (val === "admin") return "admin";
  if (val === "social") return "social";
  return "editor";
}

/**
 * Reads the active CMS capability role (`"social"`, `"editor"`, or `"admin"`) from storage.
 * Safe-by-default: returns `"editor"` unless explicitly set.
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null] - Optional Storage override for tests.
 * @returns {"social"|"editor"|"admin"}
 */
export function getEditRole(storage = null) {
  try {
    if (storage) {
      const raw = storage.getItem("woosh.editRole") ?? storage.getItem("editRole");
      if (raw && raw.startsWith('"')) {
        try {
          return normalizeEditRole(JSON.parse(raw));
        } catch {}
      }
      return normalizeEditRole(raw);
    }
    return normalizeEditRole(wooshStore.getItem("editRole"));
  } catch {
    return "editor";
  }
}

/**
 * Returns true when Admin Mode (`editRole === "admin"`) is active.
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null] - Optional Storage override for tests.
 * @returns {boolean}
 */
export function isAdminMode(storage = null) {
  return getEditRole(storage) === "admin";
}

/**
 * Returns true when Social Mode (`editRole === "social"`) is active.
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null] - Optional Storage override for tests.
 * @returns {boolean}
 */
export function isSocialMode(storage = null) {
  return getEditRole(storage) === "social";
}

/**
 * Persists the active CMS capability role (`"social"` | `"editor"` | `"admin"`) and broadcasts `woosh:edit-role-change`.
 *
 * @param {"social"|"editor"|"admin"} role
 * @param {{ storage?: Pick<Storage, "setItem">|null }} [opts]
 * @returns {"social"|"editor"|"admin"}
 */
export function setEditRole(role, { storage = null } = {}) {
  const normalized = normalizeEditRole(role);
  try {
    if (storage) {
      storage.setItem("woosh.editRole", JSON.stringify(normalized));
    } else {
      wooshStore.setItem("editRole", normalized);
    }
  } catch {}

  emitWooshEvent(WOOSH_EVENTS.EDIT_ROLE_CHANGE, {
    role: normalized,
    isAdmin: normalized === "admin",
    isSocial: normalized === "social",
  });
  return normalized;
}

function normalizeOrigFlag(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === "") return true;
  if (typeof rawVal === "boolean") return rawVal;
  const s = String(rawVal).trim().toLowerCase();
  if (s === "false" || s === '"false"' || s === "0") return false;
  return true;
}

/**
 * Reads the persisted global `Orig` setting (`woosh.renderOriginal`), defaulting cleanly to `true`.
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null] - Optional Storage override for tests.
 * @returns {boolean} True when original pre-hydration dynamic markup should be preserved on save.
 */
export function getOrigSetting(storage = null) {
  try {
    if (storage) {
      const raw = storage.getItem("woosh.renderOriginal") ?? storage.getItem("renderOriginal");
      if (raw && raw.startsWith('"')) {
        try {
          return normalizeOrigFlag(JSON.parse(raw));
        } catch {}
      }
      return normalizeOrigFlag(raw);
    }
    return normalizeOrigFlag(wooshStore.getItem("renderOriginal"));
  } catch {
    return true;
  }
}

/**
 * Persists the global `Orig` setting (`woosh.renderOriginal`), updates `<html data-woosh-orig>`,
 * and broadcasts `woosh:orig-change`.
 *
 * @param {boolean} enabled
 * @param {{ storage?: Pick<Storage, "setItem">|null }} [opts]
 * @returns {boolean}
 */
export function setOrigSetting(enabled, { storage = null } = {}) {
  const val = Boolean(enabled);
  try {
    if (storage) {
      storage.setItem("woosh.renderOriginal", JSON.stringify(val));
    } else {
      wooshStore.setItem("renderOriginal", val);
    }
  } catch {}

  setOrigMode(val);
  return val;
}

/**
 * Reads the current `Orig` serialization flag from `document.documentElement`.
 *
 * @returns {boolean} True when original pre-hydration structural tags should be preserved.
 */
export function isOrigMode() {
  if (typeof document === "undefined") return true;
  return document.documentElement?.getAttribute("data-woosh-orig") !== "false";
}

/**
 * Sets `data-woosh-orig` on `document.documentElement` and notifies listeners
 * via `woosh:orig-change`.
 *
 * @param {boolean} enabled
 */
export function setOrigMode(enabled) {
  if (typeof document === "undefined") return;
  const val = Boolean(enabled);
  document.documentElement?.setAttribute("data-woosh-orig", String(val));
  emitWooshEvent(WOOSH_EVENTS.ORIG_CHANGE, { orig: val, renderOriginal: val });
}

/**
 * Dispatches a standard bubbling, composed DOM `CustomEvent` on `target` (default `document`).
 * Supports `cancelable` events and synchronous `waitUntil(promise)` barriers collected on `detail`.
 *
 * @param {string} eventName - Event name from {@link WOOSH_EVENTS} or custom plugin event.
 * @param {Object} [detail={}] - Event payload object.
 * @param {Object} [options={}]
 * @param {EventTarget} [options.target=document] - Target DOM element or document.
 * @param {boolean} [options.cancelable=false] - Whether listeners can call `preventDefault()`.
 * @returns {{ event: CustomEvent, notCanceled: boolean, pendingPromises: Promise<any>[] }}
 */
export function emitWooshEvent(eventName, detail = {}, { target = null, cancelable = false } = {}) {
  const host = target || (typeof document !== "undefined" ? document : null);
  const pendingPromises = [];
  const payload = {
    ...detail,
    waitUntil: (promise) => {
      if (promise && typeof promise.then === "function") {
        pendingPromises.push(Promise.resolve(promise));
      }
    },
  };

  if (!host || typeof CustomEvent === "undefined") {
    return { event: null, notCanceled: true, pendingPromises };
  }

  const event = new CustomEvent(eventName, {
    bubbles: true,
    composed: true,
    cancelable: Boolean(cancelable),
    detail: payload,
  });

  const notCanceled = host.dispatchEvent(event);
  return { event, notCanceled, pendingPromises };
}

/**
 * Subscribes to a Woosh DOM event on `target` (default `document`) and returns an unsubscribe handle.
 *
 * @param {string} eventName - Event name to listen for.
 * @param {(event: CustomEvent) => void} handler - Event handler callback.
 * @param {Object} [options={}]
 * @param {EventTarget} [options.target=document] - EventTarget to attach listener to.
 * @param {AddEventListenerOptions} [options.listenerOptions] - Native listener options.
 * @returns {() => void} Cleanup function that removes the listener.
 */
export function onWooshEvent(eventName, handler, { target = null, listenerOptions = undefined } = {}) {
  const host = target || (typeof document !== "undefined" ? document : null);
  if (!host || typeof handler !== "function") return () => {};
  host.addEventListener(eventName, handler, listenerOptions);
  return () => host.removeEventListener(eventName, handler, listenerOptions);
}

/**
 * Registers plugin metadata with the Base Engine and emits `woosh:plugin-registered`
 * so both built-site hybrid components and CMS plugins can announce availability via DOM events.
 *
 * @param {Object} meta
 * @param {string} meta.id - Unique plugin identifier (e.g. "woosh-git-persister").
 * @param {"site"|"woosh"|"cms"} meta.category - Plugin tier classification.
 * @param {string} [meta.tagName] - Custom element tag name if UI/element-backed.
 * @param {string} [meta.description] - Short human-readable description.
 * @returns {Object} Normalized plugin descriptor.
 */
export function registerWooshPlugin(meta = {}) {
  const id = String(meta.id || meta.tagName || "").trim();
  if (!id) throw new Error("registerWooshPlugin requires `id` or `tagName`.");
  const entry = {
    id,
    category: meta.category || "site",
    tagName: meta.tagName || null,
    description: meta.description || "",
    registeredAt: new Date().toISOString(),
  };
  getPluginRegistry().set(id, entry);
  emitWooshEvent(WOOSH_EVENTS.PLUGIN_REGISTERED, entry);
  return entry;
}

/**
 * Returns metadata descriptors of all currently registered Web Component plugins,
 * optionally filtered by category (`"site"`, `"woosh"`, or `"cms"`).
 *
 * @param {"site"|"woosh"|"cms"} [category]
 * @returns {Array<Object>}
 */
export function getRegisteredPlugins(category = null) {
  const all = Array.from(getPluginRegistry().values());
  return category ? all.filter((p) => p.category === category) : all;
}

/**
 * Injects minimal structural fallback styles so `<block-editor>` regions display
 * cleanly as standard block containers even when `_WOOSH_/CMS` is deleted on production.
 */
export function ensureStructuralFallbackStyles() {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById("woosh-structural-fallback-css")) return;
  const style = document.createElement("style");
  style.id = "woosh-structural-fallback-css";
  style.textContent =
    "block-editor { display: block; }\n" +
    'block-editor [data-social="body"] { white-space: pre-wrap; word-break: break-word; }\n' +
    'block-editor [data-social="hero"] { margin: 0 0 1rem 0; }\n' +
    'block-editor [data-social="hero"] img { max-width: 100%; height: auto; display: block; border-radius: 8px; }\n' +
    'block-editor [data-social="attachments"] { margin-top: 1.25rem; display: flex; flex-direction: column; gap: 0.75rem; }\n' +
    'block-editor [data-social="attachments-images"] { display: flex; flex-wrap: wrap; gap: 0.75rem; }\n' +
    'block-editor [data-social="attachments-images"] img { max-width: 100%; height: auto; display: block; border-radius: 6px; }\n' +
    'block-editor [data-social="attachments-files"] { display: flex; flex-direction: column; gap: 0.4rem; }\n';
  document.head.appendChild(style);
}

/**
 * Applies `?woosh_base_test=<url>` preview `<base>` tag if specified in query parameters.
 */
export function applyBaseTestParam() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const testBase = urlParams.get("woosh_base_test");
    if (testBase && document.head) {
      let baseEl = document.head.querySelector("base");
      if (!baseEl) {
        baseEl = document.createElement("base");
        document.head.insertBefore(baseEl, document.head.firstChild);
      }
      baseEl.setAttribute("href", testBase);
    }
  } catch {}
}

/**
 * Initializes the shared Woosh Base Engine:
 * 1. Injects lightweight fallback block styles (`<block-editor>` safe in production).
 * 2. Keeps Service Worker registration active when OPFS or SW Cache preview is configured.
 * 3. Applies `?woosh_base_test=...` preview `<base>` override if requested.
 * 4. Lazily imports the optional CMS subsystem (`cmsEntryUrl`) only when Edit Mode is active,
 *    failing silently if `_WOOSH_/CMS` has been deleted on a production deployment.
 *
 * @param {Object} [options={}]
 * @param {string} [options.cmsEntryUrl="../CMS/cms.js"] - Relative or absolute module URL for CMS bootstrapper.
 * @returns {Promise<{ editMode: boolean, cmsLoaded: boolean }>}
 */
export async function initWooshEngine({ cmsEntryUrl = "../CMS/cms.js" } = {}) {
  ensureStructuralFallbackStyles();
  applyBaseTestParam();
  setOrigMode(isStaticExportContext() ? false : getOrigSetting());

  try {
    const persistPrefs = loadPersistPrefs();
    if (persistPrefs.useOpfs || persistPrefs.useSwCache) {
      syncServiceWorkerWithPrefs(persistPrefs).catch(() => {});
    }
  } catch {}

  const editMode = isEditMode();
  let cmsLoaded = false;

  if (editMode && cmsEntryUrl) {
    try {
      const resolvedUrl =
        typeof import.meta?.url === "string"
          ? new URL(cmsEntryUrl, import.meta.url).href
          : cmsEntryUrl;
      const cmsMod = await import(/* @vite-ignore */ resolvedUrl);
      if (typeof cmsMod?.initWooshCms === "function") {
        await cmsMod.initWooshCms();
      }
      cmsLoaded = true;
    } catch {
      // Production-safe graceful fallback: _WOOSH_/CMS may be intentionally deleted
      cmsLoaded = false;
    }
  }

  return { editMode, cmsLoaded };
}
