/**
 * Pure Subresource Integrity (SRI) and Import Map helpers for WOOSH.
 * Zero-build ES module compatible with both browsers and Node 20+ (Web Crypto SubtleCrypto).
 */

export const ALLOWED_SRI_ALGORITHMS = Object.freeze(["sha256", "sha384", "sha512"]);
export const DEFAULT_SRI_ALGORITHM = "sha384";

const WEB_CRYPTO_ALG = Object.freeze({
    sha256: "SHA-256",
    sha384: "SHA-384",
    sha512: "SHA-512",
});

const EXPECTED_BASE64_LENGTH = Object.freeze({
    sha256: 44,
    sha384: 64,
    sha512: 88,
});

const SRI_TOKEN_RE = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/;
const FORBIDDEN_PROTOCOL_RE = /^\s*(javascript|data|vbscript|file):/i;

function isLocalHostname(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

/**
 * Normalizes and validates an SRI algorithm identifier.
 * @param {string} algorithm
 * @returns {"sha256"|"sha384"|"sha512"}
 */
export function normalizeSriAlgorithm(algorithm = DEFAULT_SRI_ALGORITHM) {
    const clean = String(algorithm || DEFAULT_SRI_ALGORITHM).trim().toLowerCase();
    if (!ALLOWED_SRI_ALGORITHMS.includes(clean)) {
        throw new Error(`Unsupported SRI algorithm "${algorithm}". Use sha256, sha384, or sha512.`);
    }
    return /** @type {"sha256"|"sha384"|"sha512"} */ (clean);
}

/**
 * Validates and normalizes an external or relative module URI.
 * Rejects dangerous protocols such as javascript:, data:, vbscript:, and file:.
 * @param {string} rawUri
 * @param {string} [baseOrigin]
 */
export function normalizeExternalModuleUri(rawUri, baseOrigin = "") {
    const trimmed = String(rawUri || "").trim();
    if (!trimmed) {
        return {
            ok: false,
            uri: "",
            isCrossOrigin: false,
            isInsecureHttp: false,
            protocol: "",
            pathname: "",
            error: "Module URI is required.",
        };
    }

    if (FORBIDDEN_PROTOCOL_RE.test(trimmed)) {
        return {
            ok: false,
            uri: "",
            isCrossOrigin: false,
            isInsecureHttp: false,
            protocol: "",
            pathname: "",
            error: "Blocked unsupported URI scheme.",
        };
    }

    let parsed;
    let normalizedUri = trimmed;
    const hasExplicitBase = typeof baseOrigin === "string" && baseOrigin.trim().length > 0;
    const isAbsoluteHttp = /^https?:\/\//i.test(trimmed);

    try {
        if (isAbsoluteHttp) {
            parsed = new URL(trimmed);
            normalizedUri = parsed.href;
        } else if (trimmed.startsWith("//")) {
            return {
                ok: false,
                uri: "",
                isCrossOrigin: false,
                isInsecureHttp: false,
                protocol: "",
                pathname: "",
                error: "Use an explicit https:// URL or a root-relative path instead of protocol-relative //.",
            };
        } else if (hasExplicitBase) {
            parsed = new URL(trimmed, baseOrigin);
            normalizedUri = parsed.href;
        } else {
            // Preserve relative path cleanly when no baseOrigin is supplied (e.g. Node unit tests / relative import maps)
            parsed = new URL(trimmed, "https://woosh.local/");
            normalizedUri = trimmed;
        }
    } catch {
        return {
            ok: false,
            uri: "",
            isCrossOrigin: false,
            isInsecureHttp: false,
            protocol: "",
            pathname: "",
            error: "Invalid module URI syntax.",
        };
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return {
            ok: false,
            uri: "",
            isCrossOrigin: false,
            isInsecureHttp: false,
            protocol: parsed.protocol,
            pathname: parsed.pathname,
            error: `Unsupported protocol "${parsed.protocol}". Use https:// or a relative path.`,
        };
    }

    let isCrossOrigin = false;
    if (hasExplicitBase) {
        try {
            const baseParsed = new URL(baseOrigin);
            isCrossOrigin = parsed.origin !== baseParsed.origin;
        } catch {
            isCrossOrigin = false;
        }
    } else if (isAbsoluteHttp && typeof window !== "undefined" && window.location?.origin) {
        isCrossOrigin = parsed.origin !== window.location.origin;
    }

    const isInsecureHttp = parsed.protocol === "http:" && !isLocalHostname(parsed.hostname);

    return {
        ok: true,
        uri: normalizedUri,
        isCrossOrigin,
        isInsecureHttp,
        protocol: parsed.protocol,
        pathname: parsed.pathname,
        error: "",
    };
}

/**
 * Parses and validates one or more whitespace-separated SRI integrity tokens.
 * @param {string} rawHash
 */
export function parseSriString(rawHash) {
    const trimmed = String(rawHash || "").trim();
    if (!trimmed) {
        return {
            valid: false,
            empty: true,
            tokens: [],
            primaryAlgorithm: "",
            normalized: "",
            error: "",
        };
    }

    const parts = trimmed.split(/\s+/).filter(Boolean);
    const validTokens = [];

    for (const part of parts) {
        const match = SRI_TOKEN_RE.exec(part);
        if (!match) {
            return {
                valid: false,
                empty: false,
                tokens: [],
                primaryAlgorithm: "",
                normalized: "",
                error: "Expected SRI format like sha384-<base64>.",
            };
        }
        const alg = match[1];
        const b64 = match[2];
        if (b64.length !== EXPECTED_BASE64_LENGTH[alg]) {
            return {
                valid: false,
                empty: false,
                tokens: [],
                primaryAlgorithm: "",
                normalized: "",
                error: `Invalid ${alg.toUpperCase()} digest length (expected ${EXPECTED_BASE64_LENGTH[alg]} Base64 characters).`,
            };
        }
        validTokens.push({ algorithm: alg, digest: b64, token: `${alg}-${b64}` });
    }

    return {
        valid: true,
        empty: false,
        tokens: validTokens,
        primaryAlgorithm: validTokens[0].algorithm,
        normalized: validTokens.map((t) => t.token).join(" "),
        error: "",
    };
}

/**
 * Convenience alias returning validation result for manual SRI inputs.
 * @param {string} rawHash
 */
export function validateSriHash(rawHash) {
    return parseSriString(rawHash);
}

function uint8ToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}

async function toUint8Array(input) {
    if (typeof input === "string") {
        return new TextEncoder().encode(input);
    }
    if (input instanceof Uint8Array) {
        return input;
    }
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input instanceof ArrayBuffer) {
        return new Uint8Array(input);
    }
    if (input && typeof input.arrayBuffer === "function") {
        return new Uint8Array(await input.arrayBuffer());
    }
    throw new TypeError("computeSriDigest expects a string, ArrayBuffer, TypedArray, or Blob.");
}

/**
 * Computes a standard SRI digest token (default sha384-...) using SubtleCrypto.
 * @param {string|ArrayBuffer|ArrayBufferView|Blob} input
 * @param {string} [algorithm="sha384"]
 * @returns {Promise<string>}
 */
export async function computeSriDigest(input, algorithm = DEFAULT_SRI_ALGORITHM) {
    const alg = normalizeSriAlgorithm(algorithm);
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new Error("Web Crypto SubtleCrypto is unavailable in this environment.");
    }
    const bytes = await toUint8Array(input);
    const digestBuffer = await subtle.digest(WEB_CRYPTO_ALG[alg], bytes);
    const b64 = uint8ToBase64(new Uint8Array(digestBuffer));
    return `${alg}-${b64}`;
}

/**
 * Fetches an external (or same-origin) JS module over CORS and computes its SRI checksum.
 * Never throws raw stack traces for expected CORS/network failures; returns structured result.
 * @param {string} uri
 * @param {{ algorithm?: string, timeoutMs?: number, fetchImpl?: typeof fetch, baseOrigin?: string }} [options]
 */
export async function fetchAndComputeExternalSri(uri, options = {}) {
    const algorithm = normalizeSriAlgorithm(options.algorithm || DEFAULT_SRI_ALGORITHM);
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 8000;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const baseOrigin = options.baseOrigin || (typeof window !== "undefined" ? window.location.origin : "");

    const normalized = normalizeExternalModuleUri(uri, baseOrigin);
    if (!normalized.ok) {
        return {
            ok: false,
            uri: "",
            integrity: "",
            algorithm,
            bytes: 0,
            contentType: "",
            isCorsOrNetworkError: false,
            error: normalized.error,
        };
    }

    if (typeof fetchImpl !== "function") {
        return {
            ok: false,
            uri: normalized.uri,
            integrity: "",
            algorithm,
            bytes: 0,
            contentType: "",
            isCorsOrNetworkError: false,
            error: "Fetch API is unavailable in this environment.",
        };
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
        const response = await fetchImpl(normalized.uri, {
            method: "GET",
            mode: "cors",
            cache: "no-store",
            credentials: "omit",
            signal: controller ? controller.signal : undefined,
        });

        if (!response.ok) {
            return {
                ok: false,
                uri: normalized.uri,
                integrity: "",
                algorithm,
                bytes: 0,
                contentType: response.headers?.get?.("content-type") || "",
                isCorsOrNetworkError: false,
                error: `HTTP ${response.status} ${response.statusText || "Request failed"}`.trim(),
            };
        }

        const buffer = await response.arrayBuffer();
        const integrity = await computeSriDigest(buffer, algorithm);

        return {
            ok: true,
            uri: normalized.uri,
            integrity,
            algorithm,
            bytes: buffer.byteLength,
            contentType: response.headers?.get?.("content-type") || "",
            isCorsOrNetworkError: false,
            error: "",
        };
    } catch (err) {
        const isAbort = err && (err.name === "AbortError" || String(err.message || "").toLowerCase().includes("abort"));
        return {
            ok: false,
            uri: normalized.uri,
            integrity: "",
            algorithm,
            bytes: 0,
            contentType: "",
            isCorsOrNetworkError: !isAbort,
            error: isAbort
                ? `Timed out after ${timeoutMs}ms fetching module.`
                : "Could not fetch resource directly (remote server may block CORS). Paste the SHA-384 hash manually.",
        };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Derives a clean bare Import Map specifier from a module URI or fallback plugin ID.
 * @param {string} uri
 * @param {string} [fallbackId]
 * @returns {string}
 */
export function deriveDefaultSpecifier(uri, fallbackId = "") {
    const cleanFallback = String(fallbackId || "").trim().toLowerCase().replace(/[^a-z0-9/_-]+/g, "-").replace(/^-+|-+$/g, "");
    if (cleanFallback) return cleanFallback;

    const raw = String(uri || "").trim();
    if (!raw) return "woosh-module";

    let pathname = raw;
    try {
        pathname = new URL(raw, "https://woosh.local/").pathname;
    } catch {
        pathname = raw.split(/[?#]/)[0];
    }

    const file = pathname.split("/").filter(Boolean).pop() || "woosh-module";
    const stem = file.replace(/\.(?:m?js|cjs)$/i, "").toLowerCase();
    if (stem === "woosh") return "woosh";
    return stem.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "woosh-module";
}

function escapeHtmlAttr(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function serializeJsonForHtmlScript(obj) {
    return JSON.stringify(obj, null, 2)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026");
}

/**
 * Builds an explicit <script type="module" ...></script> HTML tag.
 * @param {{ src: string, integrity?: string, crossorigin?: string }} entry
 */
export function buildModuleScriptTag(entry) {
    const src = String(entry?.src || entry?.uri || "").trim();
    if (!src) return "";
    const parsedSri = parseSriString(entry?.integrity || "");
    const integrityAttr = parsedSri.valid ? parsedSri.normalized : String(entry?.integrity || "").trim();
    const hasCrossorigin = Boolean(integrityAttr) || entry?.crossorigin === "anonymous" || /^https?:\/\//i.test(src);

    let attrs = `type="module" src="${escapeHtmlAttr(src)}"`;
    if (integrityAttr) {
        attrs += ` integrity="${escapeHtmlAttr(integrityAttr)}"`;
    }
    if (hasCrossorigin) {
        attrs += ` crossorigin="${escapeHtmlAttr(entry?.crossorigin || "anonymous")}"`;
    }
    return `<script ${attrs}></script>`;
}

/**
 * Builds a WHATWG Import Map object containing `imports` and `integrity` maps.
 * @param {Array<{ uri: string, specifier?: string, integrity?: string, id?: string }>} entries
 */
export function buildImportMapObject(entries = []) {
    const imports = {};
    const integrity = {};
    const seenSpecifiers = new Set();

    for (let i = 0; i < entries.length; i += 1) {
        const item = entries[i];
        const uri = String(item?.uri || item?.src || "").trim();
        if (!uri) continue;

        let spec = String(item?.specifier || "").trim() || deriveDefaultSpecifier(uri, item?.id || "");
        if (seenSpecifiers.has(spec)) {
            let suffix = 2;
            while (seenSpecifiers.has(`${spec}-${suffix}`)) suffix += 1;
            spec = `${spec}-${suffix}`;
        }
        seenSpecifiers.add(spec);
        imports[spec] = uri;

        const parsedSri = parseSriString(item?.integrity || "");
        if (parsedSri.valid) {
            integrity[uri] = parsedSri.normalized;
        }
    }

    const map = { imports };
    if (Object.keys(integrity).length > 0) {
        map.integrity = integrity;
    }
    return map;
}

/**
 * Generates an embeddable HTML <head> snippet supporting Import Map integrity and/or
 * explicit <script type="module" integrity="..." crossorigin="anonymous"> tags.
 * @param {{
 *   entries: Array<{ uri: string, specifier?: string, integrity?: string, id?: string, enabled?: boolean }>,
 *   includeImportMap?: boolean,
 *   includeModuleScripts?: boolean,
 *   emitComments?: boolean
 * }} options
 */
export function buildExternalHeadSnippet({
    entries = [],
    includeImportMap = true,
    includeModuleScripts = true,
    emitComments = true,
} = {}) {
    const active = entries.filter((item) => item && item.enabled !== false && String(item.uri || item.src || "").trim());
    if (active.length === 0) return "";

    const parts = [];
    if (emitComments) {
        parts.push("<!-- WOOSH external modules (no custom site-host headers required) -->");
    }

    if (includeImportMap) {
        const mapObj = buildImportMapObject(active);
        const json = serializeJsonForHtmlScript(mapObj);
        parts.push(`<script type="importmap">\n${json}\n</script>`);
    }

    if (includeModuleScripts) {
        for (const item of active) {
            parts.push(
                buildModuleScriptTag({
                    src: item.uri || item.src,
                    integrity: item.integrity || "",
                })
            );
        }
    }

    return parts.join("\n");
}
