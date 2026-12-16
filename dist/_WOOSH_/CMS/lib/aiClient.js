/**
 * @file aiClient.js
 * @module woosh/cms/lib/aiClient
 * @description Zero-dependency multi-provider AI client supporting Google Gemini
 * (`generateContent` + function calling), generic Anthropic Messages API
 * (`/v1/messages` + tool use), and OpenAI / compatible Chat Completions API
 * (`/v1/chat/completions` + tool calls), with automatic `/_woosh_ai_proxy`
 * fallback to direct browser fetch.
 *
 * @license AGPL-3.0-only
 */

import {
  normalizeAiConfig,
  resolveGeminiGenerateUrl,
  resolveAnthropicMessagesUrl,
  resolveOpenAiChatCompletionsUrl,
  resolveOpenAiModelsUrl,
} from "./aiConfigStore.js";

/**
 * Converts provider-agnostic tool definitions into Gemini `functionDeclarations`.
 * @param {Array<{ name: string, description: string, parameters: Record<string, unknown> }>} tools
 * @returns {Array<Record<string, unknown>>}
 */
export function toGeminiFunctionDeclarations(tools = []) {
  return (Array.isArray(tools) ? tools : []).map((t) => ({
    name: String(t.name || ""),
    description: String(t.description || ""),
    parameters: t.parameters || { type: "object", properties: {} },
  }));
}

/**
 * Converts provider-agnostic tool definitions into Anthropic `tools` array.
 * @param {Array<{ name: string, description: string, parameters: Record<string, unknown> }>} tools
 * @returns {Array<Record<string, unknown>>}
 */
export function toAnthropicTools(tools = []) {
  return (Array.isArray(tools) ? tools : []).map((t) => ({
    name: String(t.name || ""),
    description: String(t.description || ""),
    input_schema: t.parameters || { type: "object", properties: {} },
  }));
}

/**
 * Converts provider-agnostic tool definitions into OpenAI `tools` array.
 * @param {Array<{ name: string, description: string, parameters: Record<string, unknown> }>} tools
 * @returns {Array<Record<string, unknown>>}
 */
export function toOpenAiTools(tools = []) {
  return (Array.isArray(tools) ? tools : []).map((t) => ({
    type: "function",
    function: {
      name: String(t.name || ""),
      description: String(t.description || ""),
      parameters: t.parameters || { type: "object", properties: {} },
    },
  }));
}

/**
 * Builds an HTTP request specification (`url`, `headers`, `body`) for Gemini `generateContent`.
 * @param {Object} opts
 * @param {ReturnType<typeof normalizeAiConfig>} opts.config
 * @param {Array<Record<string, unknown>>} opts.contents
 * @param {string} [opts.systemInstruction=""]
 * @param {Array<Record<string, unknown>>} [opts.tools=[]]
 * @returns {{ provider: "gemini", url: string, headers: Record<string, string>, body: Record<string, unknown> }}
 */
export function buildGeminiRequestSpec({ config, contents, systemInstruction = "", tools = [] }) {
  const cfg = normalizeAiConfig(config);
  if (!cfg.geminiApiKey) {
    const err = new Error("Gemini API key is not set. Add it in Advanced Configuration.");
    err.code = "MISSING_API_KEY";
    throw err;
  }

  const url = resolveGeminiGenerateUrl(cfg.geminiBaseUrl, cfg.geminiModel);
  const body = {
    contents,
    generationConfig: {
      maxOutputTokens: cfg.maxOutputTokens,
    },
  };

  if (systemInstruction && String(systemInstruction).trim()) {
    body.systemInstruction = {
      parts: [{ text: String(systemInstruction).trim() }],
    };
  }

  const decls = toGeminiFunctionDeclarations(tools);
  if (decls.length > 0) {
    body.tools = [{ functionDeclarations: decls }];
  }

  return {
    provider: "gemini",
    url,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": cfg.geminiApiKey,
    },
    body,
  };
}

/**
 * Builds an HTTP request specification (`url`, `headers`, `body`) for a generic Anthropic Messages API.
 * @param {Object} opts
 * @param {ReturnType<typeof normalizeAiConfig>} opts.config
 * @param {Array<Record<string, unknown>>} opts.messages
 * @param {string} [opts.systemInstruction=""]
 * @param {Array<Record<string, unknown>>} [opts.tools=[]]
 * @returns {{ provider: "anthropic", url: string, headers: Record<string, string>, body: Record<string, unknown> }}
 */
export function buildAnthropicRequestSpec({ config, messages, systemInstruction = "", tools = [] }) {
  const cfg = normalizeAiConfig(config);
  if (!cfg.anthropicApiKey) {
    const err = new Error("Anthropic API key is not set. Add it in Advanced Configuration.");
    err.code = "MISSING_API_KEY";
    throw err;
  }

  const url = resolveAnthropicMessagesUrl(cfg.anthropicBaseUrl);
  const headers = {
    "Content-Type": "application/json",
    "anthropic-version": cfg.anthropicVersion || "2023-06-01",
  };

  if (cfg.anthropicAuthHeader === "bearer") {
    headers.Authorization = `Bearer ${cfg.anthropicApiKey}`;
  } else {
    headers["x-api-key"] = cfg.anthropicApiKey;
  }

  const body = {
    model: cfg.anthropicModel,
    max_tokens: cfg.maxOutputTokens,
    messages,
  };

  if (systemInstruction && String(systemInstruction).trim()) {
    body.system = String(systemInstruction).trim();
  }

  const anthropicTools = toAnthropicTools(tools);
  if (anthropicTools.length > 0) {
    body.tools = anthropicTools;
  }

  return {
    provider: "anthropic",
    url,
    headers,
    body,
  };
}

/**
 * Builds an HTTP request specification (`url`, `headers`, `body`) for an OpenAI or
 * OpenAI-compatible Chat Completions API (`/v1/chat/completions`).
 * @param {Object} opts
 * @param {ReturnType<typeof normalizeAiConfig>} opts.config
 * @param {Array<Record<string, unknown>>} opts.messages
 * @param {string} [opts.systemInstruction=""]
 * @param {Array<Record<string, unknown>>} [opts.tools=[]]
 * @returns {{ provider: "openai", url: string, headers: Record<string, string>, body: Record<string, unknown> }}
 */
export function buildOpenAiRequestSpec({ config, messages, systemInstruction = "", tools = [] }) {
  const cfg = normalizeAiConfig(config);
  if (!cfg.openaiApiKey) {
    const err = new Error("OpenAI API key is not set. Add it in Advanced Configuration.");
    err.code = "MISSING_API_KEY";
    throw err;
  }

  const url = resolveOpenAiChatCompletionsUrl(cfg.openaiBaseUrl);
  const fullMessages = [];
  if (systemInstruction && String(systemInstruction).trim()) {
    fullMessages.push({ role: "system", content: String(systemInstruction).trim() });
  }
  if (Array.isArray(messages)) {
    fullMessages.push(...messages);
  }

  const body = {
    model: cfg.openaiModel,
    messages: fullMessages,
  };

  let isOfficialOpenAiReasoning = false;
  try {
    const parsedUrl = new URL(url);
    if (
      parsedUrl.hostname === "api.openai.com" &&
      /^(o[134]|gpt-5)/i.test(String(cfg.openaiModel || ""))
    ) {
      isOfficialOpenAiReasoning = true;
    }
  } catch {}

  if (isOfficialOpenAiReasoning) {
    body.max_completion_tokens = cfg.maxOutputTokens;
  } else {
    body.max_tokens = cfg.maxOutputTokens;
  }

  const openaiTools = toOpenAiTools(tools);
  if (openaiTools.length > 0) {
    body.tools = openaiTools;
  }

  return {
    provider: "openai",
    url,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.openaiApiKey}`,
    },
    body,
  };
}

/**
 * Extracts text, tool calls, and raw parts from a Gemini `generateContent` JSON response.
 * @param {Record<string, any>} data
 * @returns {{ text: string, toolCalls: Array<{ id: string, name: string, args: Record<string, any> }>, rawParts: Array<Record<string, any>>, finishReason: string }}
 */
export function parseGeminiResponse(data) {
  const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
  const rawParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const textChunks = [];
  const toolCalls = [];

  rawParts.forEach((part, idx) => {
    if (typeof part?.text === "string" && part.text.length > 0 && !part.thought) {
      textChunks.push(part.text);
    }
    if (part?.functionCall && typeof part.functionCall.name === "string") {
      toolCalls.push({
        id: `gemini_call_${idx}_${part.functionCall.name}`,
        name: part.functionCall.name,
        args:
          part.functionCall.args && typeof part.functionCall.args === "object"
            ? part.functionCall.args
            : {},
      });
    }
  });

  return {
    text: textChunks.join("\n").trim(),
    toolCalls,
    rawParts,
    finishReason: String(candidate?.finishReason || ""),
  };
}

/**
 * Extracts text, tool calls, and raw content blocks from an Anthropic `/v1/messages` JSON response.
 * @param {Record<string, any>} data
 * @returns {{ text: string, toolCalls: Array<{ id: string, name: string, args: Record<string, any> }>, rawContent: Array<Record<string, any>>, stopReason: string }}
 */
export function parseAnthropicResponse(data) {
  const rawContent = Array.isArray(data?.content) ? data.content : [];
  const textChunks = [];
  const toolCalls = [];

  for (const block of rawContent) {
    if (block?.type === "text" && typeof block.text === "string") {
      textChunks.push(block.text);
    } else if (block?.type === "tool_use" && typeof block.name === "string") {
      toolCalls.push({
        id: String(block.id || `anthropic_call_${toolCalls.length}`),
        name: block.name,
        args: block.input && typeof block.input === "object" ? block.input : {},
      });
    }
  }

  return {
    text: textChunks.join("\n").trim(),
    toolCalls,
    rawContent,
    stopReason: String(data?.stop_reason || ""),
  };
}

/**
 * Extracts text, tool calls, and raw assistant message from an OpenAI `/v1/chat/completions` JSON response.
 * @param {Record<string, any>} data
 * @returns {{ text: string, toolCalls: Array<{ id: string, name: string, args: Record<string, any> }>, rawMessage: Record<string, any>, finishReason: string }}
 */
export function parseOpenAiResponse(data) {
  const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
  const rawMessage = choice?.message && typeof choice.message === "object" ? choice.message : {};
  let text = "";

  if (typeof rawMessage.content === "string") {
    text = rawMessage.content.trim();
  } else if (Array.isArray(rawMessage.content)) {
    text = rawMessage.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
      .trim();
  }

  const toolCalls = [];
  const rawToolCalls = Array.isArray(rawMessage.tool_calls) ? rawMessage.tool_calls : [];
  rawToolCalls.forEach((tc, idx) => {
    const fn = tc?.function;
    if (!fn || typeof fn.name !== "string" || !fn.name) return;
    let args = {};
    if (typeof fn.arguments === "string" && fn.arguments.trim()) {
      try {
        const parsed = JSON.parse(fn.arguments);
        if (parsed && typeof parsed === "object") args = parsed;
      } catch {}
    } else if (fn.arguments && typeof fn.arguments === "object") {
      args = fn.arguments;
    }
    toolCalls.push({
      id: String(tc.id || `openai_call_${idx}`),
      name: fn.name,
      args,
    });
  });

  return {
    text,
    toolCalls,
    rawMessage,
    finishReason: String(choice?.finish_reason || ""),
  };
}

/**
 * Extracts a human-readable error message from a failed Gemini, Anthropic, or OpenAI API response.
 * @param {number} status
 * @param {unknown} data
 * @param {string} rawText
 * @param {"gemini"|"anthropic"|"openai"} provider
 * @returns {string}
 */
export function formatProviderErrorMessage(status, data, rawText, provider) {
  const label =
    provider === "anthropic" ? "Anthropic API" : provider === "openai" ? "OpenAI API" : "Gemini API";
  const nestedMsg =
    data?.error?.message ||
    (typeof data?.error === "string" ? data.error : "") ||
    data?.message ||
    "";
  const detail = nestedMsg || (rawText ? rawText.slice(0, 260) : `HTTP ${status}`);
  return `${label} (${status}): ${detail}`;
}

function isLoopbackHostname(hostname) {
  const clean = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1" || clean === "0.0.0.0";
}

function shouldBypassRemoteProxyForLoopback(targetUrl, pageHostname) {
  if (!pageHostname || isLoopbackHostname(pageHostname)) return false;
  try {
    const parsed = new URL(targetUrl);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Extracts unique model IDs from an OpenAI-compatible `/v1/models` JSON response.
 * @param {unknown} data
 * @returns {string[]}
 */
export function parseOpenAiModelsResponse(data) {
  const rawList = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const seen = new Set();
  const ids = [];
  for (const item of rawList) {
    const id =
      typeof item === "string"
        ? item.trim()
        : typeof item?.id === "string"
          ? item.id.trim()
          : typeof item?.name === "string"
            ? item.name.trim()
            : "";
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Dispatches an AI provider request using local `/_woosh_ai_proxy` (when available)
 * or direct browser `fetch()`, according to `config.transport`.
 *
 * @param {Object} opts
 * @param {ReturnType<typeof normalizeAiConfig>} opts.config
 * @param {{ provider: "gemini"|"anthropic"|"openai", method?: "GET"|"POST", url: string, headers: Record<string, string>, body?: Record<string, unknown> }} opts.requestSpec
 * @param {AbortSignal|null} [opts.signal=null]
 * @param {typeof fetch|null} [opts.fetchImpl=null]
 * @param {string} [opts.proxyUrl="/_woosh_ai_proxy"]
 * @param {string|null} [opts.pageHostname=null]
 * @returns {Promise<{ data: any, via: "proxy"|"direct" }>}
 */
export async function callAiProvider({
  config,
  requestSpec,
  signal = null,
  fetchImpl = null,
  proxyUrl = "/_woosh_ai_proxy",
  pageHostname = null,
}) {
  const cfg = normalizeAiConfig(config);
  const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) {
    throw new Error("Fetch API is unavailable in this environment.");
  }

  const reqMethod = String(requestSpec.method || "POST").toUpperCase() === "GET" ? "GET" : "POST";
  const activeHost =
    pageHostname ??
    (typeof window !== "undefined" && window.location ? window.location.hostname : "");
  const bypassProxyForLoopback =
    cfg.transport === "auto" && shouldBypassRemoteProxyForLoopback(requestSpec.url, activeHost);
  const tryProxy = (cfg.transport === "auto" || cfg.transport === "proxy") && !bypassProxyForLoopback;
  const allowDirectFallback = cfg.transport === "auto" || cfg.transport === "direct";

  if (tryProxy) {
    try {
      const proxyPayload = {
        url: requestSpec.url,
        method: reqMethod,
        headers: requestSpec.headers,
      };
      if (reqMethod === "POST") {
        proxyPayload.body = requestSpec.body ?? {};
      }
      const proxyRes = await doFetch(proxyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(proxyPayload),
        signal,
      });

      const hasProxyMarker =
        proxyRes.headers?.get?.("x-woosh-ai-proxy") === "1" ||
        proxyRes.headers?.get?.("X-Woosh-Ai-Proxy") === "1";

      // If running on static hosting without WOOSH server.js proxy, fall back cleanly on 404/405
      if (
        !hasProxyMarker &&
        (proxyRes.status === 404 || proxyRes.status === 405) &&
        allowDirectFallback
      ) {
        // Fall through to direct browser fetch
      } else {
        const rawText = await proxyRes.text();
        let data = null;
        try {
          data = rawText ? JSON.parse(rawText) : null;
        } catch {}

        if (!proxyRes.ok) {
          const err = new Error(
            formatProviderErrorMessage(proxyRes.status, data, rawText, requestSpec.provider)
          );
          err.status = proxyRes.status;
          err.data = data;
          throw err;
        }
        return { data, via: "proxy" };
      }
    } catch (err) {
      if (err?.name === "AbortError" || err?.status) {
        throw err;
      }
      if (!allowDirectFallback) {
        throw new Error(`Local AI proxy request failed: ${err?.message || err}`);
      }
    }
  }

  // Direct browser fetch fallback
  const directHeaders = { ...requestSpec.headers };
  if (requestSpec.provider === "anthropic") {
    directHeaders["anthropic-dangerous-direct-browser-access"] = "true";
  }

  let directRes;
  try {
    const directOpts = {
      method: reqMethod,
      headers: directHeaders,
      signal,
    };
    if (reqMethod === "POST") {
      directOpts.body = JSON.stringify(requestSpec.body ?? {});
    }
    directRes = await doFetch(requestSpec.url, directOpts);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    let isTargetLoopback = false;
    try {
      isTargetLoopback = isLoopbackHostname(new URL(requestSpec.url).hostname);
    } catch {}
    if (isTargetLoopback) {
      throw new Error(
        `Direct request to ${requestSpec.url} failed (${err?.message || "network/CORS error"}). Verify the local server is running and allows browser CORS/Private Network Access, or expose it via HTTPS (e.g. "unsloth studio --secure").`
      );
    }
    throw err;
  }

  const rawText = await directRes.text();
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {}

  if (!directRes.ok) {
    const err = new Error(
      formatProviderErrorMessage(directRes.status, data, rawText, requestSpec.provider)
    );
    err.status = directRes.status;
    err.data = data;
    throw err;
  }

  return { data, via: "direct" };
}

/**
 * Queries the configured OpenAI / OpenAI-compatible `/v1/models` endpoint to list
 * available local or remote model IDs.
 *
 * @param {Object} opts
 * @param {Partial<ReturnType<typeof normalizeAiConfig>>} opts.config
 * @param {AbortSignal|null} [opts.signal=null]
 * @param {typeof fetch|null} [opts.fetchImpl=null]
 * @param {string} [opts.proxyUrl="/_woosh_ai_proxy"]
 * @param {string|null} [opts.pageHostname=null]
 * @returns {Promise<{ models: string[], via: "proxy"|"direct", url: string }>}
 */
export async function listOpenAiModels({
  config,
  signal = null,
  fetchImpl = null,
  proxyUrl = "/_woosh_ai_proxy",
  pageHostname = null,
}) {
  const cfg = normalizeAiConfig(config);
  const url = resolveOpenAiModelsUrl(cfg.openaiBaseUrl);
  const headers = { Accept: "application/json" };
  if (cfg.openaiApiKey) {
    headers.Authorization = `Bearer ${cfg.openaiApiKey}`;
  }
  const res = await callAiProvider({
    config: cfg,
    requestSpec: {
      provider: "openai",
      method: "GET",
      url,
      headers,
    },
    signal,
    fetchImpl,
    proxyUrl,
    pageHostname,
  });
  return {
    models: parseOpenAiModelsResponse(res.data),
    via: res.via,
    url,
  };
}

/**
 * Executes a multi-step conversational turn with native tool calling across
 * Gemini, generic Anthropic Messages API, or OpenAI Chat Completions API.
 *
 * @param {Object} opts
 * @param {ReturnType<typeof normalizeAiConfig>} opts.config
 * @param {Array<{ role: "user"|"assistant", text: string }>} opts.history
 * @param {string} opts.systemInstruction
 * @param {Array<Record<string, unknown>>} opts.tools
 * @param {(name: string, args: Record<string, any>, callMeta: { id: string, step: number }) => Promise<any>} opts.onToolCall
 * @param {AbortSignal|null} [opts.signal=null]
 * @param {typeof fetch|null} [opts.fetchImpl=null]
 * @param {string} [opts.proxyUrl="/_woosh_ai_proxy"]
 * @param {number} [opts.maxSteps=6]
 * @param {(status: { step: number, phase: string, toolName?: string }) => void} [opts.onProgress]
 * @returns {Promise<{ text: string, operations: Array<any>, steps: number, via: "proxy"|"direct", provider: "gemini"|"anthropic"|"openai", model: string }>}
 */
export async function runAiAgentTurn({
  config,
  history,
  systemInstruction = "",
  tools = [],
  onToolCall,
  signal = null,
  fetchImpl = null,
  proxyUrl = "/_woosh_ai_proxy",
  maxSteps = 6,
  onProgress = null,
}) {
  const cfg = normalizeAiConfig(config);
  const provider = cfg.provider;
  const model =
    provider === "anthropic"
      ? cfg.anthropicModel
      : provider === "openai"
        ? cfg.openaiModel
        : cfg.geminiModel;
  const operations = [];
  let lastVia = "proxy";
  let steps = 0;

  if (provider === "gemini") {
    const contents = (Array.isArray(history) ? history : []).map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: String(m.text || "") }],
    }));

    while (steps < maxSteps) {
      steps += 1;
      onProgress?.({ step: steps, phase: "request" });
      const requestSpec = buildGeminiRequestSpec({
        config: cfg,
        contents,
        systemInstruction,
        tools,
      });
      const res = await callAiProvider({ config: cfg, requestSpec, signal, fetchImpl, proxyUrl });
      lastVia = res.via;
      const parsed = parseGeminiResponse(res.data);
      const toolCalls = parsed.toolCalls;

      if (toolCalls.length === 0) {
        return {
          text: parsed.text || (operations.length > 0 ? "Completed page updates." : ""),
          operations,
          steps,
          via: lastVia,
          provider,
          model,
        };
      }

      contents.push({
        role: "model",
        parts:
          parsed.rawParts.length > 0
            ? parsed.rawParts
            : toolCalls.map((tc) => ({
                functionCall: { name: tc.name, args: tc.args },
              })),
      });

      const responseParts = [];
      for (const tc of toolCalls) {
        onProgress?.({ step: steps, phase: "tool", toolName: tc.name });
        const result = await onToolCall(tc.name, tc.args, { id: tc.id, step: steps });
        operations.push({ ...result, toolName: tc.name, args: tc.args, id: tc.id });
        responseParts.push({
          functionResponse: {
            name: tc.name,
            response: { result },
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    return {
      text: "Reached maximum operation steps for this request.",
      operations,
      steps,
      via: lastVia,
      provider,
      model,
    };
  }

  if (provider === "openai") {
    const messages = (Array.isArray(history) ? history : []).map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.text || ""),
    }));

    while (steps < maxSteps) {
      steps += 1;
      onProgress?.({ step: steps, phase: "request" });
      const requestSpec = buildOpenAiRequestSpec({
        config: cfg,
        messages,
        systemInstruction,
        tools,
      });
      const res = await callAiProvider({ config: cfg, requestSpec, signal, fetchImpl, proxyUrl });
      lastVia = res.via;
      const parsed = parseOpenAiResponse(res.data);
      const toolCalls = parsed.toolCalls;

      if (toolCalls.length === 0) {
        return {
          text: parsed.text || (operations.length > 0 ? "Completed page updates." : ""),
          operations,
          steps,
          via: lastVia,
          provider,
          model,
        };
      }

      const rawToolCalls = Array.isArray(parsed.rawMessage?.tool_calls)
        ? parsed.rawMessage.tool_calls
        : [];
      messages.push({
        role: "assistant",
        content: parsed.rawMessage?.content ?? "",
        tool_calls: toolCalls.map((tc, idx) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments:
              typeof rawToolCalls[idx]?.function?.arguments === "string"
                ? rawToolCalls[idx].function.arguments
                : JSON.stringify(tc.args || {}),
          },
        })),
      });

      for (const tc of toolCalls) {
        onProgress?.({ step: steps, phase: "tool", toolName: tc.name });
        const result = await onToolCall(tc.name, tc.args, { id: tc.id, step: steps });
        operations.push({ ...result, toolName: tc.name, args: tc.args, id: tc.id });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
    }

    return {
      text: "Reached maximum operation steps for this request.",
      operations,
      steps,
      via: lastVia,
      provider,
      model,
    };
  }

  // Generic Anthropic Messages API loop
  const messages = (Array.isArray(history) ? history : []).map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: String(m.text || ""),
  }));

  while (steps < maxSteps) {
    steps += 1;
    onProgress?.({ step: steps, phase: "request" });
    const requestSpec = buildAnthropicRequestSpec({
      config: cfg,
      messages,
      systemInstruction,
      tools,
    });
    const res = await callAiProvider({ config: cfg, requestSpec, signal, fetchImpl, proxyUrl });
    lastVia = res.via;
    const parsed = parseAnthropicResponse(res.data);
    const toolCalls = parsed.toolCalls;

    if (toolCalls.length === 0) {
      return {
        text: parsed.text || (operations.length > 0 ? "Completed page updates." : ""),
        operations,
        steps,
        via: lastVia,
        provider,
        model,
      };
    }

    messages.push({
      role: "assistant",
      content: parsed.rawContent,
    });

    const toolResults = [];
    for (const tc of toolCalls) {
      onProgress?.({ step: steps, phase: "tool", toolName: tc.name });
      const result = await onToolCall(tc.name, tc.args, { id: tc.id, step: steps });
      operations.push({ ...result, toolName: tc.name, args: tc.args, id: tc.id });
      toolResults.push({
        type: "tool_result",
        tool_use_id: tc.id,
        content: JSON.stringify(result),
      });
    }
    messages.push({ role: "user", content: toolResults });
  }

  return {
    text: "Reached maximum operation steps for this request.",
    operations,
    steps,
    via: lastVia,
    provider,
    model,
  };
}
