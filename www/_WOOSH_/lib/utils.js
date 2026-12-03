/**
 * @file utils.js
 * @description Shared, zero-dependency helper utilities for WOOSH CMS.
 * @license AGPL-3.0-only
 */

/**
 * Escapes special HTML characters in a string to prevent HTML/attribute injection.
 * @param {*} unsafe - Value to escape.
 * @returns {string} HTML-escaped string.
 */
export function escapeHtml(unsafe) {
  if (unsafe === null || unsafe === undefined) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Escapes special XML characters in a string.
 * @param {*} unsafe - Value to escape.
 * @returns {string} XML-escaped string.
 */
export function escapeXml(unsafe) {
  if (unsafe === null || unsafe === undefined) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Formats a date/ISO string into a readable US-English medium date & short time string.
 * @param {string|number|Date} dateInput - Input date value.
 * @param {string} [fallback=""] - Value returned if dateInput is empty or invalid.
 * @returns {string}
 */
export function formatReadableDate(dateInput, fallback = "") {
  if (!dateInput) return fallback;
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return fallback || String(dateInput);
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  } catch {
    return fallback || String(dateInput);
  }
}

/**
 * Derives the site base URL from a site configuration object.
 * Prefers `config.baseUrl`, falling back to `https://<config.domain>`.
 * Returns an empty string if neither is set.
 *
 * @param {Object} config - Site configuration object.
 * @returns {string} Resolved base URL (without trailing slash), or "".
 */
export function resolveBaseUrl(config) {
  if (!config) return "";
  if (config.baseUrl) return String(config.baseUrl).trim().replace(/\/+$/, "");
  if (config.domain) {
    const cleanDomain = String(config.domain).trim().replace(/\/+$/, "");
    if (!cleanDomain) return "";
    return /^https?:\/\//i.test(cleanDomain) ? cleanDomain : `https://${cleanDomain}`;
  }
  return "";
}

/**
 * Extracts a clean hostname from a URL string.
 * @param {string} urlStr
 * @returns {string}
 */
export function extractDomainFromUrl(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return "";
  const trimmed = urlStr.trim();
  if (!trimmed) return "";
  try {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(normalized).hostname || "";
  } catch {
    return "";
  }
}

/**
 * Sanitizes a user-entered domain string (strips protocol, path, query, whitespace).
 * @param {string} domainStr
 * @returns {string}
 */
export function sanitizeDomain(domainStr) {
  if (!domainStr || typeof domainStr !== "string") return "";
  let clean = domainStr.trim();
  if (!clean) return "";
  clean = clean.replace(/^https?:\/\//i, "");
  clean = clean.split("/")[0].split("?")[0].split("#")[0];
  return clean.trim();
}

/**
 * Tests if a Web Storage object is available and writable.
 * @param {Storage|null|undefined} storage - The storage object to test.
 * @param {string} [testKey="__storage_test__"] - Probe key name.
 * @returns {boolean} True if available and writable.
 */
export function testStorage(storage, testKey = "__storage_test__") {
  if (!storage) return false;
  try {
    storage.setItem(testKey, testKey);
    storage.removeItem(testKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates shared JSON get/set/clear accessors for namespaced storage wrappers.
 * @param {Object} opts
 * @param {Storage|null|undefined} opts.storage
 * @param {boolean} opts.storageAvailable
 * @param {string} opts.namespace
 * @param {Map<string, Object>} opts.fallbackMap
 * @param {string} [opts.warnPrefix="[createNSStore]"]
 */
export function createStorageAccessors({
  storage,
  storageAvailable,
  namespace,
  fallbackMap,
  warnPrefix = "[createNSStore]",
}) {
  const getStore = () => {
    if (!storageAvailable || !storage) {
      return fallbackMap.get(namespace) || {};
    }
    try {
      const raw = storage.getItem(namespace);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  };

  const setStore = (data) => {
    if (!storageAvailable || !storage) {
      fallbackMap.set(namespace, data);
      return;
    }
    try {
      storage.setItem(namespace, JSON.stringify(data));
    } catch (e) {
      console.warn(`${warnPrefix} Failed to write to namespace "${namespace}":`, e);
      fallbackMap.set(namespace, data);
    }
  };

  const clearStore = () => {
    if (storageAvailable && storage) {
      try {
        storage.removeItem(namespace);
      } catch {
        // Ignore storage removal errors
      }
    }
    fallbackMap.delete(namespace);
  };

  return { getStore, setStore, clearStore };
}

/**
 * Returns the primary `<block-editor>` editable container on the active document.
 * @param {Document} [doc]
 * @returns {HTMLElement|null}
 */
export function getEditableContent(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return null;
  return doc.getElementById("woosh-editable-content") || doc.querySelector("block-editor");
}

/**
 * Derives a sensible download/save filename from the canonical `<link>` or pathname.
 * @param {Document} [doc]
 * @param {Location|{ pathname?: string }} [loc]
 * @returns {string}
 */
export function getSuggestedFilename(
  doc = typeof document !== "undefined" ? document : null,
  loc = typeof location !== "undefined" ? location : null
) {
  const canonicalLink = doc?.head?.querySelector?.('link[rel="canonical"]');
  if (canonicalLink) {
    const href = canonicalLink.getAttribute("href");
    if (href) {
      try {
        return new URL(href).pathname.split("/").pop() || "index.html";
      } catch {
        return href.split("/").pop() || "index.html";
      }
    }
  }
  return String(loc?.pathname || "").split("/").pop() || "index.html";
}
