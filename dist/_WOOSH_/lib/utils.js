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

function normalizeLocationParts(locationLike) {
  if (!locationLike) {
    return { protocol: "", hostname: "", origin: "" };
  }
  if (typeof locationLike === "string") {
    const trimmed = locationLike.trim();
    if (!trimmed) return { protocol: "", hostname: "", origin: "" };
    try {
      const parsed = new URL(trimmed);
      const origin = parsed.origin && parsed.origin !== "null" ? parsed.origin.replace(/\/+$/, "") : "";
      return {
        protocol: (parsed.protocol || "").toLowerCase(),
        hostname: (parsed.hostname || "").toLowerCase().replace(/^\[|\]$/g, ""),
        origin,
      };
    } catch {
      return { protocol: "", hostname: "", origin: "" };
    }
  }
  const protocol = String(locationLike.protocol || "").toLowerCase();
  const rawHost = String(locationLike.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  let origin = String(locationLike.origin || "");
  if (origin === "null") origin = "";
  origin = origin.replace(/\/+$/, "");
  if (!origin && protocol && locationLike.host && protocol !== "file:") {
    origin = `${protocol}//${locationLike.host}`.replace(/\/+$/, "");
  }
  return { protocol, hostname: rawHost, origin };
}

/**
 * Checks whether a URL or Location-like object points to a local development,
 * loopback, `.local`, private RFC1918/CGNAT LAN, or `file:` origin.
 *
 * @param {string|Location|Object|null|undefined} locationLike
 * @returns {boolean}
 */
export function isLocalOrPrivateOrigin(locationLike) {
  const { protocol, hostname } = normalizeLocationParts(locationLike);
  if (protocol === "file:") return true;
  if (!hostname) return false;
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    return true;
  }
  // Private RFC1918 & link-local IPv4 ranges
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  // IPv6 ULA / link-local
  if (/^(fc|fd|fe80:)/i.test(hostname)) return true;
  return false;
}

/**
 * Examines the current URL/location alongside the active site configuration to determine
 * whether WOOSH is editing at the site's own live address or on a local dev / preview server.
 *
 * @param {Object|null} [config=null]
 * @param {string|Location|Object|null} [locationLike]
 * @returns {{
 *   mode: "own-address"|"local-dev"|"unknown",
 *   isOwnAddress: boolean,
 *   isLocalDev: boolean,
 *   isLoopbackHost: boolean,
 *   matchesConfiguredOrigin: boolean,
 *   currentOrigin: string,
 *   currentHostname: string,
 *   configuredBaseUrl: string,
 *   configuredOrigin: string,
 *   configuredDomain: string
 * }}
 */
export function detectEditingOriginContext(
  config = null,
  locationLike = typeof window !== "undefined" ? window.location : null
) {
  const { protocol, hostname: currentHostname, origin: currentOrigin } = normalizeLocationParts(locationLike);
  const configuredBaseUrl = resolveBaseUrl(config);
  const configuredDomain = sanitizeDomain(config?.domain || "")
    .split(":")[0]
    .toLowerCase();

  let configuredOrigin = "";
  let configuredHostname = configuredDomain;
  if (configuredBaseUrl) {
    try {
      const parsedCfg = new URL(configuredBaseUrl);
      if (parsedCfg.origin && parsedCfg.origin !== "null") {
        configuredOrigin = parsedCfg.origin.replace(/\/+$/, "");
      }
      if (parsedCfg.hostname) {
        configuredHostname = parsedCfg.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      }
    } catch {}
  }

  const hasCurrentHost = Boolean(currentOrigin || currentHostname || protocol === "file:");
  if (!hasCurrentHost) {
    return {
      mode: "unknown",
      isOwnAddress: false,
      isLocalDev: false,
      isLoopbackHost: false,
      matchesConfiguredOrigin: false,
      currentOrigin: "",
      currentHostname: "",
      configuredBaseUrl,
      configuredOrigin,
      configuredDomain,
    };
  }

  const isLoopbackHost = isLocalOrPrivateOrigin({ protocol, hostname: currentHostname, origin: currentOrigin });

  let matchesConfiguredOrigin = false;
  if (configuredOrigin && currentOrigin) {
    if (configuredOrigin.toLowerCase() === currentOrigin.toLowerCase()) {
      matchesConfiguredOrigin = true;
    } else if (!isLoopbackHost && configuredHostname && configuredHostname === currentHostname) {
      matchesConfiguredOrigin = true;
    }
  } else if (configuredHostname && currentHostname) {
    if (configuredHostname === currentHostname && (!isLoopbackHost || isLocalOrPrivateOrigin(configuredBaseUrl))) {
      matchesConfiguredOrigin = true;
    }
  } else if (!configuredBaseUrl && !configuredDomain && !isLoopbackHost) {
    matchesConfiguredOrigin = true;
  }

  const hasRemoteTargetMismatch =
    Boolean(configuredOrigin || configuredHostname) && !matchesConfiguredOrigin;
  const isLocalDev = isLoopbackHost || hasRemoteTargetMismatch;
  const isOwnAddress = !isLocalDev && matchesConfiguredOrigin;

  return {
    mode: isLocalDev ? "local-dev" : "own-address",
    isOwnAddress,
    isLocalDev,
    isLoopbackHost,
    matchesConfiguredOrigin,
    currentOrigin,
    currentHostname,
    configuredBaseUrl,
    configuredOrigin,
    configuredDomain,
  };
}

/**
 * Resolves the canonical base URL taking origin context into account:
 * - If a non-local production `baseUrl` or `domain` is configured, always prefers it.
 * - On Own Live Address without explicit `baseUrl`, falls back to current origin.
 * - On Local Dev Server without explicit production `baseUrl`, returns explicit config
 *   `baseUrl` if set or `""` (never fabricating `localhost` into SEO artifacts).
 *
 * @param {Object|null} [config=null]
 * @param {string|Location|Object|null} [locationLike]
 * @returns {string}
 */
export function resolveCanonicalBaseUrl(
  config = null,
  locationLike = typeof window !== "undefined" ? window.location : null
) {
  const configured = resolveBaseUrl(config);
  const ctx = detectEditingOriginContext(config, locationLike);

  if (configured && !isLocalOrPrivateOrigin(configured)) {
    return configured;
  }
  if (ctx.isOwnAddress && ctx.currentOrigin) {
    return ctx.currentOrigin;
  }
  return configured || "";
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

const isTestEnv = typeof process !== "undefined" && Boolean(process.versions?.node);

/**
 * Creates shared JSON get/set/clear accessors for namespaced storage wrappers.
 * In-memory `fallbackMap` is strictly limited to Node test runs; browsers throw on write failure.
 * @param {Object} opts
 * @param {Storage|null|undefined} opts.storage
 * @param {boolean} opts.storageAvailable
 * @param {string} opts.namespace
 * @param {Map<string, Object>|null} [opts.fallbackMap]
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
      if (isTestEnv && fallbackMap) {
        return fallbackMap.get(namespace) || {};
      }
      return {};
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
      if (isTestEnv && fallbackMap) {
        fallbackMap.set(namespace, data);
        return;
      }
      throw new Error(`${warnPrefix} Web Storage is unavailable for namespace "${namespace}".`);
    }
    try {
      storage.setItem(namespace, JSON.stringify(data));
    } catch (e) {
      console.warn(`${warnPrefix} Failed to write to namespace "${namespace}":`, e);
      if (isTestEnv && fallbackMap) {
        fallbackMap.set(namespace, data);
        return;
      }
      throw e;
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
    if (isTestEnv && fallbackMap) {
      fallbackMap.delete(namespace);
    }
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
