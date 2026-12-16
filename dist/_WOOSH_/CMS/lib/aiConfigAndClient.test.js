/**
 * @file aiConfigAndClient.test.js
 * @description Unit tests for WOOSH AI provider config persistence, Gemini & generic
 * Anthropic request/response builders, proxy->direct fallback, and multi-step tool loops.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_AI_CONFIG,
  normalizeAiConfig,
  loadAiConfig,
  saveAiConfig,
  clearAiApiKeys,
  maskApiKey,
  hasProviderKey,
  resolveGeminiGenerateUrl,
  resolveAnthropicMessagesUrl,
  resolveOpenAiChatCompletionsUrl,
  resolveOpenAiModelsUrl,
} from "./aiConfigStore.js";

import {
  buildGeminiRequestSpec,
  buildAnthropicRequestSpec,
  buildOpenAiRequestSpec,
  parseGeminiResponse,
  parseAnthropicResponse,
  parseOpenAiResponse,
  parseOpenAiModelsResponse,
  formatProviderErrorMessage,
  callAiProvider,
  listOpenAiModels,
  runAiAgentTurn,
} from "./aiClient.js";

function createMemoryStorage() {
  const map = new Map();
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
  };
}

test("aiConfigStore persists Gemini and generic Anthropic settings & masks keys", () => {
  const storage = createMemoryStorage();

  const initial = loadAiConfig(storage);
  assert.equal(initial.provider, "gemini");
  assert.equal(initial.geminiModel, DEFAULT_AI_CONFIG.geminiModel);

  const saved = saveAiConfig(
    {
      provider: "anthropic",
      transport: "auto",
      geminiApiKey: "AIzaSyTest1234567890",
      geminiModel: "models/gemini-4-neon",
      anthropicApiKey: "sk-ant-api03-abcdef1234",
      anthropicBaseUrl: "https://proxy.example.com/v1/",
      anthropicModel: "claude-sonnet-4-5",
      anthropicAuthHeader: "bearer",
      confirmEdits: true,
      maxOutputTokens: 2048,
    },
    storage
  );

  assert.equal(saved.provider, "anthropic");
  assert.equal(saved.geminiModel, "gemini-4-neon");
  assert.equal(saved.anthropicBaseUrl, "https://proxy.example.com/v1");
  assert.equal(saved.anthropicAuthHeader, "bearer");
  assert.equal(saved.confirmEdits, true);
  assert.equal(saved.maxOutputTokens, 2048);

  const reloaded = loadAiConfig(storage);
  assert.equal(reloaded.geminiApiKey, "AIzaSyTest1234567890");
  assert.equal(reloaded.anthropicApiKey, "sk-ant-api03-abcdef1234");
  assert.equal(hasProviderKey(reloaded, "gemini"), true);
  assert.equal(hasProviderKey(reloaded, "anthropic"), true);
  assert.equal(maskApiKey("AIzaSyTest1234567890"), "AIza••••7890");

  const cleared = clearAiApiKeys(storage);
  assert.equal(hasProviderKey(cleared, "gemini"), false);
  assert.equal(hasProviderKey(cleared, "anthropic"), false);
  assert.equal(cleared.anthropicBaseUrl, "https://proxy.example.com/v1");
});

test("endpoint resolvers handle official, versioned, and full custom paths", () => {
  assert.equal(
    resolveGeminiGenerateUrl("https://generativelanguage.googleapis.com", "gemini-4-hydrogen"),
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent"
  );
  assert.equal(
    resolveGeminiGenerateUrl("https://custom.gemini.local/v1beta", "models/gemini-4-neon"),
    "https://custom.gemini.local/v1beta/models/gemini-4-neon:generateContent"
  );

  assert.equal(
    resolveAnthropicMessagesUrl("https://api.anthropic.com"),
    "https://api.anthropic.com/v1/messages"
  );
  assert.equal(
    resolveAnthropicMessagesUrl("https://litellm.local/v1"),
    "https://litellm.local/v1/messages"
  );
  assert.equal(
    resolveAnthropicMessagesUrl("https://gateway.local/anthropic/v1/messages"),
    "https://gateway.local/anthropic/v1/messages"
  );

  const invalidNormalized = normalizeAiConfig({
    anthropicBaseUrl: "javascript:alert(1)",
    openaiBaseUrl: "ftp://invalid.local",
  });
  assert.equal(invalidNormalized.anthropicBaseUrl, DEFAULT_AI_CONFIG.anthropicBaseUrl);
  assert.equal(invalidNormalized.openaiBaseUrl, DEFAULT_AI_CONFIG.openaiBaseUrl);

  assert.equal(
    resolveOpenAiChatCompletionsUrl("https://api.openai.com"),
    "https://api.openai.com/v1/chat/completions"
  );
  assert.equal(
    resolveOpenAiChatCompletionsUrl("http://localhost:8888"),
    "http://localhost:8888/v1/chat/completions"
  );
  assert.equal(
    resolveOpenAiChatCompletionsUrl("http://localhost:8888/v1/"),
    "http://localhost:8888/v1/chat/completions"
  );
  assert.equal(
    resolveOpenAiChatCompletionsUrl("https://gateway.local/openai/v1/chat/completions"),
    "https://gateway.local/openai/v1/chat/completions"
  );

  assert.equal(
    resolveOpenAiModelsUrl("https://api.openai.com"),
    "https://api.openai.com/v1/models"
  );
  assert.equal(
    resolveOpenAiModelsUrl("http://localhost:8888"),
    "http://localhost:8888/v1/models"
  );
  assert.equal(
    resolveOpenAiModelsUrl("http://localhost:8888/v1/chat/completions"),
    "http://localhost:8888/v1/models"
  );
  assert.equal(
    resolveOpenAiModelsUrl("https://gateway.local/openai/v1/models"),
    "https://gateway.local/openai/v1/models"
  );
});

test("request builders validate keys and format Gemini & Anthropic payloads accurately", () => {
  assert.throws(
    () => buildGeminiRequestSpec({ config: { geminiApiKey: "" }, contents: [] }),
    (err) => err.code === "MISSING_API_KEY"
  );
  assert.throws(
    () => buildAnthropicRequestSpec({ config: { anthropicApiKey: "" }, messages: [] }),
    (err) => err.code === "MISSING_API_KEY"
  );

  const sampleTools = [
    {
      name: "update_page_block",
      description: "Updates block",
      parameters: { type: "object", properties: { action: { type: "string" } } },
    },
  ];

  const gemSpec = buildGeminiRequestSpec({
    config: {
      geminiApiKey: "gem-key-123",
      geminiModel: "gemini-4-hydrogen",
    },
    contents: [{ role: "user", parts: [{ text: "Edit hero" }] }],
    systemInstruction: "Be concise.",
    tools: sampleTools,
  });

  assert.equal(gemSpec.headers["x-goog-api-key"], "gem-key-123");
  assert.ok(gemSpec.url.includes("gemini-4-hydrogen:generateContent"));
  assert.equal(gemSpec.body.systemInstruction.parts[0].text, "Be concise.");
  assert.equal(gemSpec.body.tools[0].functionDeclarations[0].name, "update_page_block");

  const antSpec = buildAnthropicRequestSpec({
    config: {
      anthropicApiKey: "ant-key-456",
      anthropicBaseUrl: "https://custom.anthropic.example/v1",
      anthropicAuthHeader: "bearer",
      anthropicModel: "claude-sonnet-4-5",
      anthropicVersion: "2023-06-01",
    },
    messages: [{ role: "user", content: "Edit meta" }],
    systemInstruction: "Follow HTML5.",
    tools: sampleTools,
  });

  assert.equal(antSpec.url, "https://custom.anthropic.example/v1/messages");
  assert.equal(antSpec.headers.Authorization, "Bearer ant-key-456");
  assert.equal(antSpec.headers["x-api-key"], undefined);
  assert.equal(antSpec.headers["anthropic-version"], "2023-06-01");
  assert.equal(antSpec.body.system, "Follow HTML5.");
  assert.equal(antSpec.body.tools[0].input_schema.type, "object");

  assert.throws(
    () => buildOpenAiRequestSpec({ config: { openaiApiKey: "" }, messages: [] }),
    (err) => err.code === "MISSING_API_KEY"
  );

  const oaiSpec = buildOpenAiRequestSpec({
    config: {
      openaiApiKey: "sk-unsloth-789",
      openaiBaseUrl: "http://localhost:8888",
      openaiModel: "unsloth/Qwen3-32B-GGUF",
    },
    messages: [{ role: "user", content: "Edit hero" }],
    systemInstruction: "Be brief.",
    tools: sampleTools,
  });

  assert.equal(oaiSpec.url, "http://localhost:8888/v1/chat/completions");
  assert.equal(oaiSpec.headers.Authorization, "Bearer sk-unsloth-789");
  assert.equal(oaiSpec.body.model, "unsloth/Qwen3-32B-GGUF");
  assert.equal(oaiSpec.body.max_tokens, 4096);
  assert.equal(oaiSpec.body.messages[0].role, "system");
  assert.equal(oaiSpec.body.messages[0].content, "Be brief.");
  assert.equal(oaiSpec.body.tools[0].type, "function");
  assert.equal(oaiSpec.body.tools[0].function.name, "update_page_block");

  const reasoningSpec = buildOpenAiRequestSpec({
    config: {
      openaiApiKey: "sk-openai-test",
      openaiBaseUrl: "https://api.openai.com",
      openaiModel: "o4-mini",
    },
    messages: [{ role: "user", content: "Plan SEO" }],
  });
  assert.equal(reasoningSpec.body.max_completion_tokens, 4096);
  assert.equal(reasoningSpec.body.max_tokens, undefined);
});

test("response parsers handle native functionCall and Anthropic tool_use", () => {
  const g = parseGeminiResponse({
    candidates: [
      {
        finishReason: "STOP",
        content: {
          parts: [
            { thought: true, text: "internal reasoning" },
            { text: "Updating now." },
            { functionCall: { name: "update_page_metadata", args: { title: "New Title" } } },
          ],
        },
      },
    ],
  });
  assert.equal(g.text, "Updating now.");
  assert.equal(g.toolCalls.length, 1);
  assert.equal(g.toolCalls[0].name, "update_page_metadata");
  assert.equal(g.toolCalls[0].args.title, "New Title");

  const a = parseAnthropicResponse({
    stop_reason: "tool_use",
    content: [
      { type: "text", text: "Let me update block 0." },
      { type: "tool_use", id: "toolu_1", name: "update_page_block", input: { action: "replace", index: 0, html: "<h1>Hi</h1>" } },
    ],
  });
  assert.equal(a.text, "Let me update block 0.");
  assert.equal(a.toolCalls.length, 1);
  assert.equal(a.toolCalls[0].id, "toolu_1");
  assert.equal(a.toolCalls[0].args.index, 0);

  assert.equal(
    formatProviderErrorMessage(401, { error: { message: "Invalid API key" } }, "", "anthropic"),
    "Anthropic API (401): Invalid API key"
  );
  assert.equal(
    formatProviderErrorMessage(401, { error: { message: "Bad token" } }, "", "openai"),
    "OpenAI API (401): Bad token"
  );

  const o = parseOpenAiResponse({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "Calling tool.",
          tool_calls: [
            {
              id: "call_oai_1",
              type: "function",
              function: {
                name: "update_page_block",
                arguments: '{"action":"replace","index":1,"html":"<p>Ok</p>"}',
              },
            },
          ],
        },
      },
    ],
  });
  assert.equal(o.text, "Calling tool.");
  assert.equal(o.toolCalls.length, 1);
  assert.equal(o.toolCalls[0].id, "call_oai_1");
  assert.equal(o.toolCalls[0].args.index, 1);
});

test("callAiProvider uses proxy when marked and falls back cleanly on static 404", async () => {
  const spec = buildAnthropicRequestSpec({
    config: { anthropicApiKey: "sk-ant-test" },
    messages: [{ role: "user", content: "hi" }],
  });

  // 1. Proxy present with X-Woosh-Ai-Proxy header
  const proxyRes = await callAiProvider({
    config: { transport: "auto" },
    requestSpec: spec,
    fetchImpl: async (url) => {
      assert.equal(url, "/_woosh_ai_proxy");
      return new Response(JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "ok" }] }), {
        status: 200,
        headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(proxyRes.via, "proxy");
  assert.equal(proxyRes.data.id, "msg_1");

  // 2. Static host returns plain 404 for proxy -> falls back to direct browser fetch
  const seenCalls = [];
  const directRes = await callAiProvider({
    config: { transport: "auto" },
    requestSpec: spec,
    fetchImpl: async (url, init) => {
      seenCalls.push({ url, headers: init.headers });
      if (url === "/_woosh_ai_proxy") {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(JSON.stringify({ id: "msg_2", content: [{ type: "text", text: "direct ok" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(directRes.via, "direct");
  assert.equal(directRes.data.id, "msg_2");
  assert.equal(seenCalls[1].headers["anthropic-dangerous-direct-browser-access"], "true");

  // 3. Auto transport from non-loopback page targeting localhost bypasses remote proxy
  const localSpec = buildOpenAiRequestSpec({
    config: { openaiApiKey: "sk-unsloth-123", openaiBaseUrl: "http://localhost:8888" },
    messages: [{ role: "user", content: "hi" }],
  });
  const localDirectRes = await callAiProvider({
    config: { transport: "auto" },
    requestSpec: localSpec,
    pageHostname: "ais-dev-example.run.app",
    fetchImpl: async (url) => {
      assert.equal(url, "http://localhost:8888/v1/chat/completions");
      return new Response(JSON.stringify({ choices: [{ message: { content: "local ok" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(localDirectRes.via, "direct");
  assert.equal(localDirectRes.data.choices[0].message.content, "local ok");

  // 4. Upstream error through proxy is propagated without falling back to direct
  await assert.rejects(
    () =>
      callAiProvider({
        config: { transport: "auto" },
        requestSpec: spec,
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: "bad key" } }), {
            status: 401,
            headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
          }),
      }),
    /Anthropic API \(401\): bad key/
  );
});

test("runAiAgentTurn completes multi-step tool loops for Gemini and generic Anthropic API", async () => {
  // Gemini 2-step turn (functionCall -> final text)
  let gemTurn = 0;
  const gemResult = await runAiAgentTurn({
    config: { provider: "gemini", geminiApiKey: "gem-test", geminiModel: "gemini-4-hydrogen" },
    history: [{ role: "user", text: "Change heading" }],
    systemInstruction: "Assist",
    tools: [{ name: "update_page_block", description: "Edit", parameters: { type: "object", properties: {} } }],
    onToolCall: async (name, args) => ({ ok: true, mutated: true, summary: `Executed ${name} #${args.index}` }),
    fetchImpl: async () => {
      gemTurn += 1;
      const body =
        gemTurn === 1
          ? {
              candidates: [
                {
                  content: {
                    parts: [{ functionCall: { name: "update_page_block", args: { action: "replace", index: 0, html: "<h1>Updated</h1>" } } }],
                  },
                },
              ],
            }
          : {
              candidates: [{ content: { parts: [{ text: "Updated the heading block." }] } }],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
      });
    },
  });

  assert.equal(gemResult.steps, 2);
  assert.equal(gemResult.operations.length, 1);
  assert.equal(gemResult.operations[0].summary, "Executed update_page_block #0");
  assert.equal(gemResult.text, "Updated the heading block.");

  // Anthropic 2-step turn (tool_use -> final text)
  let antTurn = 0;
  const antResult = await runAiAgentTurn({
    config: { provider: "anthropic", anthropicApiKey: "ant-test", anthropicModel: "claude-sonnet-4-5" },
    history: [{ role: "user", text: "Update title" }],
    systemInstruction: "Assist",
    tools: [{ name: "update_page_metadata", description: "Meta", parameters: { type: "object", properties: {} } }],
    onToolCall: async (name, args) => ({ ok: true, mutated: true, summary: `Meta: ${args.title}` }),
    fetchImpl: async (_url, init) => {
      antTurn += 1;
      const payload = JSON.parse(init.body);
      if (antTurn === 2) {
        // Verify tool_result was passed back in messages
        const lastMsg = payload.body.messages.at(-1);
        assert.equal(lastMsg.role, "user");
        assert.equal(lastMsg.content[0].type, "tool_result");
        assert.equal(lastMsg.content[0].tool_use_id, "call_ant_1");
      }
      const body =
        antTurn === 1
          ? {
              stop_reason: "tool_use",
              content: [{ type: "tool_use", id: "call_ant_1", name: "update_page_metadata", input: { title: "AI Title" } }],
            }
          : {
              stop_reason: "end_turn",
              content: [{ type: "text", text: "Updated page metadata title." }],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
      });
    },
  });

  assert.equal(antResult.steps, 2);
  assert.equal(antResult.provider, "anthropic");
  assert.equal(antResult.operations.length, 1);
  assert.equal(antResult.operations[0].summary, "Meta: AI Title");
  assert.equal(antResult.text, "Updated page metadata title.");

  // OpenAI 2-step turn (tool_calls -> final text)
  let oaiTurn = 0;
  const oaiResult = await runAiAgentTurn({
    config: {
      provider: "openai",
      openaiApiKey: "sk-unsloth-test",
      openaiBaseUrl: "http://localhost:8888",
      openaiModel: "local-gguf",
    },
    history: [{ role: "user", text: "Update title" }],
    systemInstruction: "Assist",
    tools: [{ name: "update_page_metadata", description: "Meta", parameters: { type: "object", properties: {} } }],
    onToolCall: async (name, args) => ({ ok: true, mutated: true, summary: `Meta: ${args.title}` }),
    fetchImpl: async (_url, init) => {
      oaiTurn += 1;
      const payload = JSON.parse(init.body);
      if (oaiTurn === 2) {
        const lastMsg = payload.body.messages.at(-1);
        assert.equal(lastMsg.role, "tool");
        assert.equal(lastMsg.tool_call_id, "call_oai_1");
      }
      const body =
        oaiTurn === 1
          ? {
              choices: [
                {
                  finish_reason: "tool_calls",
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_oai_1",
                        type: "function",
                        function: {
                          name: "update_page_metadata",
                          arguments: JSON.stringify({ title: "Local AI Title" }),
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : {
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: "Updated page metadata via OpenAI.",
                  },
                },
              ],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
      });
    },
  });

  assert.equal(oaiResult.steps, 2);
  assert.equal(oaiResult.provider, "openai");
  assert.equal(oaiResult.model, "local-gguf");
  assert.equal(oaiResult.operations.length, 1);
  assert.equal(oaiResult.operations[0].summary, "Meta: Local AI Title");
  assert.equal(oaiResult.text, "Updated page metadata via OpenAI.");
});

test("listOpenAiModels parses /v1/models and routes GET via proxy or direct loopback", async () => {
  assert.deepEqual(
    parseOpenAiModelsResponse({
      data: [
        { id: "unsloth/Qwen3-32B-GGUF" },
        { id: "unsloth/Qwen3-32B-GGUF" },
        { id: "unsloth/gemma-3-27b-it-GGUF" },
      ],
    }),
    ["unsloth/Qwen3-32B-GGUF", "unsloth/gemma-3-27b-it-GGUF"]
  );
  assert.deepEqual(
    parseOpenAiModelsResponse({ models: [{ name: "llama3.2:latest" }] }),
    ["llama3.2:latest"]
  );

  // Via proxy on same-origin localhost
  const proxyList = await listOpenAiModels({
    config: {
      transport: "auto",
      openaiBaseUrl: "http://localhost:8888",
      openaiApiKey: "sk-unsloth-123",
    },
    pageHostname: "localhost",
    fetchImpl: async (url, init) => {
      assert.equal(url, "/_woosh_ai_proxy");
      const parsed = JSON.parse(init.body);
      assert.equal(parsed.method, "GET");
      assert.equal(parsed.url, "http://localhost:8888/v1/models");
      assert.equal(parsed.headers.Authorization, "Bearer sk-unsloth-123");
      assert.equal(parsed.body, undefined);
      return new Response(
        JSON.stringify({ data: [{ id: "unsloth/Qwen3-32B-GGUF" }] }),
        {
          status: 200,
          headers: { "X-Woosh-Ai-Proxy": "1", "Content-Type": "application/json" },
        }
      );
    },
  });
  assert.equal(proxyList.via, "proxy");
  assert.deepEqual(proxyList.models, ["unsloth/Qwen3-32B-GGUF"]);

  // Direct GET bypassing remote proxy when targeting localhost from remote host
  const directList = await listOpenAiModels({
    config: {
      transport: "auto",
      openaiBaseUrl: "http://127.0.0.1:8888/v1",
      openaiApiKey: "",
    },
    pageHostname: "ais-dev-example.run.app",
    fetchImpl: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8888/v1/models");
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
      return new Response(
        JSON.stringify({ data: [{ id: "local-gguf-1" }, { id: "local-gguf-2" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });
  assert.equal(directList.via, "direct");
  assert.deepEqual(directList.models, ["local-gguf-1", "local-gguf-2"]);
});
