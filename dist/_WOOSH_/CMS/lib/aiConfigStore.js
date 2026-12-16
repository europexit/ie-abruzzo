/**
 * @file aiConfigStore.js
 * @module woosh/cms/lib/aiConfigStore
 * @description Namespaced browser localStorage configuration store for WOOSH CMS AI Panel.
 * Stores user-provided Gemini & generic Anthropic API keys, model selections,
 * custom endpoint URLs, and transport preferences strictly on the client.
 *
 * @license AGPL-3.0-only
 */

import { getWooshLocalStore } from "../../lib/nsstore.js";

export const AI_CONFIG_STORAGE_KEY = "aiConfig";
export const AI_CONFIG_CHANGED_EVENT = "woosh:ai-config-changed";

export const GEMINI_MODEL_PRESETS = Object.freeze([
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-3.5-flash-lite",
]);

export const ANTHROPIC_MODEL_PRESETS = Object.freeze([
  "claude-sonnet-4-5",
  "claude-3-7-sonnet-latest",
  "claude-3-5-haiku-latest",
  "claude-opus-4-1",
]);

export const OPENAI_MODEL_PRESETS = Object.freeze([
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4o",
  "o4-mini",
]);

export const DEFAULT_AI_CONFIG = Object.freeze({
  provider: "gemini", // "gemini" | "anthropic" | "openai"
  transport: "auto", // "auto" | "proxy" | "direct"
  geminiApiKey: "",
  geminiModel: "gemini-4-hydrogen",
  geminiBaseUrl: "https://generativelanguage.googleapis.com",
  anthropicApiKey: "",
  anthropicModel: "claude-sonnet-4-5",
  anthropicBaseUrl: "https://api.anthropic.com",
  anthropicVersion: "2023-06-01",
  anthropicAuthHeader: "x-api-key", // "x-api-key" | "bearer"
  openaiApiKey: "",
  openaiModel: "gpt-4.1-mini",
  openaiBaseUrl: "https://api.openai.com",
  systemPrompt: "",
  confirmEdits: false,
  maxOutputTokens: 4096,
});

function getStore(storageOverride = null) {
  if (storageOverride) {
    return {
      getItem(key) {
        const raw = storageOverride.getItem(`woosh.${key}`) ?? storageOverride.getItem(key);
        if (!raw) return null;
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      },
      setItem(key, val) {
        storageOverride.setItem(`woosh.${key}`, JSON.stringify(val));
      },
    };
  }
  return getWooshLocalStore("woosh");
}

/**
 * Normalizes a provider identifier to `"gemini"`, `"anthropic"`, or `"openai"`.
 * @param {unknown} raw
 * @returns {"gemini"|"anthropic"|"openai"}
 */
export function normalizeAiProvider(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "anthropic") return "anthropic";
  if (val === "openai") return "openai";
  return "gemini";
}

/**
 * Normalizes transport mode to `"auto"`, `"proxy"`, or `"direct"`.
 * @param {unknown} raw
 * @returns {"auto"|"proxy"|"direct"}
 */
export function normalizeAiTransport(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "proxy" || val === "direct") return val;
  return "auto";
}

/**
 * Normalizes Anthropic auth header mode (`"x-api-key"` or `"bearer"`).
 * @param {unknown} raw
 * @returns {"x-api-key"|"bearer"}
 */
export function normalizeAnthropicAuthHeader(raw) {
  const val = String(raw || "").trim().toLowerCase();
  return val === "bearer" ? "bearer" : "x-api-key";
}

/**
 * Sanitizes an HTTP/HTTPS endpoint base URL, falling back to `fallbackUrl` if empty.
 * @param {unknown} rawUrl
 * @param {string} fallbackUrl
 * @returns {string}
 */
export function sanitizeEndpointBaseUrl(rawUrl, fallbackUrl) {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return fallbackUrl;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return fallbackUrl;
}

/**
 * Normalizes an arbitrary partial AI configuration object against defaults.
 * @param {Record<string, unknown>} [raw={}]
 * @returns {typeof DEFAULT_AI_CONFIG}
 */
export function normalizeAiConfig(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const maxTokensNum = Number(src.maxOutputTokens);
  const maxOutputTokens =
    Number.isFinite(maxTokensNum) && maxTokensNum >= 256 && maxTokensNum <= 32768
      ? Math.round(maxTokensNum)
      : DEFAULT_AI_CONFIG.maxOutputTokens;

  return {
    provider: normalizeAiProvider(src.provider),
    transport: normalizeAiTransport(src.transport),
    geminiApiKey: typeof src.geminiApiKey === "string" ? src.geminiApiKey.trim() : "",
    geminiModel:
      typeof src.geminiModel === "string" && src.geminiModel.trim()
        ? src.geminiModel.trim().replace(/^models\//i, "")
        : DEFAULT_AI_CONFIG.geminiModel,
    geminiBaseUrl: sanitizeEndpointBaseUrl(src.geminiBaseUrl, DEFAULT_AI_CONFIG.geminiBaseUrl),
    anthropicApiKey: typeof src.anthropicApiKey === "string" ? src.anthropicApiKey.trim() : "",
    anthropicModel:
      typeof src.anthropicModel === "string" && src.anthropicModel.trim()
        ? src.anthropicModel.trim()
        : DEFAULT_AI_CONFIG.anthropicModel,
    anthropicBaseUrl: sanitizeEndpointBaseUrl(
      src.anthropicBaseUrl,
      DEFAULT_AI_CONFIG.anthropicBaseUrl
    ),
    anthropicVersion:
      typeof src.anthropicVersion === "string" && src.anthropicVersion.trim()
        ? src.anthropicVersion.trim()
        : DEFAULT_AI_CONFIG.anthropicVersion,
    anthropicAuthHeader: normalizeAnthropicAuthHeader(src.anthropicAuthHeader),
    openaiApiKey: typeof src.openaiApiKey === "string" ? src.openaiApiKey.trim() : "",
    openaiModel:
      typeof src.openaiModel === "string" && src.openaiModel.trim()
        ? src.openaiModel.trim()
        : DEFAULT_AI_CONFIG.openaiModel,
    openaiBaseUrl: sanitizeEndpointBaseUrl(src.openaiBaseUrl, DEFAULT_AI_CONFIG.openaiBaseUrl),
    systemPrompt: typeof src.systemPrompt === "string" ? src.systemPrompt.trim() : "",
    confirmEdits: Boolean(src.confirmEdits),
    maxOutputTokens,
  };
}

/**
 * Loads AI configuration from `woosh.aiConfig` in localStorage.
 * @param {Pick<Storage, "getItem">|null} [storageOverride=null]
 * @returns {typeof DEFAULT_AI_CONFIG}
 */
export function loadAiConfig(storageOverride = null) {
  try {
    const raw = getStore(storageOverride).getItem(AI_CONFIG_STORAGE_KEY);
    return normalizeAiConfig(raw || {});
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

/**
 * Saves partial or full AI configuration to `woosh.aiConfig` and dispatches change event.
 * @param {Partial<typeof DEFAULT_AI_CONFIG>} [patch={}]
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {typeof DEFAULT_AI_CONFIG}
 */
export function saveAiConfig(patch = {}, storageOverride = null) {
  const current = loadAiConfig(storageOverride);
  const next = normalizeAiConfig({ ...current, ...(patch || {}) });
  try {
    getStore(storageOverride).setItem(AI_CONFIG_STORAGE_KEY, next);
  } catch {}
  if (typeof document !== "undefined" && typeof CustomEvent === "function") {
    document.dispatchEvent(
      new CustomEvent(AI_CONFIG_CHANGED_EVENT, {
        bubbles: true,
        composed: true,
        detail: { config: next },
      })
    );
  }
  return next;
}

/**
 * Clears stored Gemini, Anthropic, and OpenAI API keys while keeping model/endpoint preferences.
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {typeof DEFAULT_AI_CONFIG}
 */
export function clearAiApiKeys(storageOverride = null) {
  return saveAiConfig({ geminiApiKey: "", anthropicApiKey: "", openaiApiKey: "" }, storageOverride);
}

/**
 * Returns a masked representation of an API key for safe display.
 * @param {string} key
 * @returns {string}
 */
export function maskApiKey(key) {
  const clean = String(key || "").trim();
  if (!clean) return "";
  if (clean.length <= 10) return "••••" + clean.slice(-2);
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Checks whether the given (or active) provider has an API key configured.
 * @param {typeof DEFAULT_AI_CONFIG} config
 * @param {"gemini"|"anthropic"|"openai"} [provider]
 * @returns {boolean}
 */
export function hasProviderKey(config, provider = null) {
  const cfg = normalizeAiConfig(config);
  const p = provider ? normalizeAiProvider(provider) : cfg.provider;
  if (p === "anthropic") return Boolean(cfg.anthropicApiKey);
  if (p === "openai") return Boolean(cfg.openaiApiKey);
  return Boolean(cfg.geminiApiKey);
}

/**
 * Resolves the full Gemini `generateContent` endpoint URL.
 * @param {string} baseUrl
 * @param {string} model
 * @returns {string}
 */
export function resolveGeminiGenerateUrl(baseUrl, model) {
  const cleanBase = sanitizeEndpointBaseUrl(baseUrl, DEFAULT_AI_CONFIG.geminiBaseUrl);
  const cleanModel = String(model || DEFAULT_AI_CONFIG.geminiModel)
    .trim()
    .replace(/^models\//i, "");
  if (/\/models\/[^/]+:generateContent$/i.test(cleanBase)) {
    return cleanBase;
  }
  if (/\/v1beta$/i.test(cleanBase) || /\/v1$/i.test(cleanBase)) {
    return `${cleanBase}/models/${encodeURIComponent(cleanModel)}:generateContent`;
  }
  return `${cleanBase}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
}

/**
 * Resolves the full Anthropic Messages API endpoint URL (`.../v1/messages`).
 * Supports base domains (`https://api.anthropic.com`), versioned bases (`.../v1`),
 * or full `/messages` endpoints for generic Anthropic-compatible proxies.
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveAnthropicMessagesUrl(baseUrl) {
  const cleanBase = sanitizeEndpointBaseUrl(baseUrl, DEFAULT_AI_CONFIG.anthropicBaseUrl);
  if (/\/messages$/i.test(cleanBase)) {
    return cleanBase;
  }
  if (/\/v1$/i.test(cleanBase)) {
    return `${cleanBase}/messages`;
  }
  return `${cleanBase}/v1/messages`;
}

/**
 * Resolves the full OpenAI Chat Completions endpoint URL (`.../v1/chat/completions`).
 * Supports base domains (`https://api.openai.com`, `http://localhost:8888`),
 * versioned bases (`.../v1`), or full `/chat/completions` endpoints for compatible servers.
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveOpenAiChatCompletionsUrl(baseUrl) {
  const cleanBase = sanitizeEndpointBaseUrl(baseUrl, DEFAULT_AI_CONFIG.openaiBaseUrl);
  if (/\/chat\/completions$/i.test(cleanBase)) {
    return cleanBase;
  }
  if (/\/v1$/i.test(cleanBase)) {
    return `${cleanBase}/chat/completions`;
  }
  return `${cleanBase}/v1/chat/completions`;
}

/**
 * Resolves the OpenAI Models listing endpoint URL (`.../v1/models`).
 * Handles base domains (`http://localhost:8888`, `https://api.openai.com`),
 * versioned bases (`.../v1`), full `/chat/completions`, or full `/models` URLs.
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveOpenAiModelsUrl(baseUrl) {
  const cleanBase = sanitizeEndpointBaseUrl(baseUrl, DEFAULT_AI_CONFIG.openaiBaseUrl);
  if (/\/models$/i.test(cleanBase)) {
    return cleanBase;
  }
  const withoutCompletions = cleanBase.replace(/\/chat\/completions$/i, "");
  if (/\/v1$/i.test(withoutCompletions)) {
    return `${withoutCompletions}/models`;
  }
  return `${withoutCompletions}/v1/models`;
}
