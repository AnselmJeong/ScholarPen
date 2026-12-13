import { preparePunctuationMessages } from "../ai/writing-preferences";
import { claudeClient } from "../claude/client";
import { codexClient } from "../codex/client";
import { openAIImageMessages } from "../../shared/agent-images";
import type { AgentThinkingLevel, AppSettings, LLMProvider, OllamaMessage } from "../../shared/rpc-types";
import { agentThinkingConfig } from "../../shared/agent-thinking";
import { resolveOllamaConnection } from "../../shared/ollama-connection";

export interface AgentStreamRequest {
  provider: LLMProvider;
  model: string;
  messages: OllamaMessage[];
  think?: boolean;
  thinkingLevel?: AgentThinkingLevel;
  signal?: AbortSignal;
}

export interface AgentCompletionRequest {
  onOutput?: (characters: number) => void;
  /** The answer so far, while it is written; set, an HTTP provider is asked to stream. */
  onText?: (text: string) => void;
  provider: LLMProvider;
  model: string;
  messages: OllamaMessage[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

function ensureApiKey(provider: string, apiKey: string): string {
  if (!apiKey.trim()) throw new Error(`${provider} API key is not configured in Settings.`);
  return apiKey.trim();
}

async function* streamSse(response: Response): AsyncGenerator<Record<string, any>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Provider returned an empty response body.");
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";
    for (const event of events) {
      for (const line of event.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        yield JSON.parse(data);
      }
    }
  }
}

/** Reads a streamed chat completion to its end, reporting the text so far. */
async function streamedText(response: Response, onText: (text: string) => void) {
  let text = "";
  for await (const json of streamSse(response)) {
    const delta = json.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) { text += delta; onText(text); }
  }
  return text;
}

export async function completeAgentModel(
  request: AgentCompletionRequest,
  settings: AppSettings,
): Promise<string> {
  request = { ...request, messages: await preparePunctuationMessages(request.messages) };
  if (request.provider === "codex" || request.provider === "anthropic") {
    const client = request.provider === "codex" ? codexClient : claudeClient;
    let text = "";
    for await (const chunk of client.stream(request)) { text += chunk; request.onOutput?.(text.length); if (chunk) request.onText?.(text); }
    return text;
  }
  const maxTokens = request.maxTokens ?? 256;
  const temperature = request.temperature ?? 0;

  if (request.provider === "ollama") {
    const apiKey = ensureApiKey("Ollama", settings.ollamaApiKey);
    const connection = resolveOllamaConnection(settings.ollamaBaseUrl, apiKey);
    const res = await fetch(`${connection.openAIBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...connection.authorizationHeaders,
      },
      body: JSON.stringify({
        model: request.model || settings.ollamaDefaultModel,
        messages: openAIImageMessages(request.messages),
        stream: !!request.onText,
        ...agentThinkingConfig("ollama", request.model || settings.ollamaDefaultModel).fields,
        max_tokens: maxTokens,
        options: { temperature },
      }),
      signal: request.signal,
    });
    if (!res.ok) throw new Error(`Ollama completion error: HTTP ${res.status} ${await res.text()}`);
    if (request.onText) return streamedText(res, request.onText);
    const json = await res.json();
    return json.choices?.[0]?.message?.content ?? "";
  }

  const isDeepSeek = request.provider === "deepseek";
  const apiKey = ensureApiKey(
    isDeepSeek ? "DeepSeek" : "OpenAI",
    isDeepSeek ? settings.deepseekApiKey : settings.openaiApiKey,
  );
  const baseUrl = (
    isDeepSeek
      ? settings.deepseekBaseUrl
      : settings.openaiBaseUrl || "https://api.openai.com/v1"
  ).replace(/\/$/, "");
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: request.model || (isDeepSeek ? settings.deepseekDefaultModel : settings.openaiDefaultModel),
      messages: openAIImageMessages(request.messages),
      temperature,
      max_tokens: maxTokens,
      ...(request.onText ? { stream: true } : {}),
    }),
    signal: request.signal,
  });
  if (!res.ok) {
    throw new Error(`${isDeepSeek ? "DeepSeek" : "OpenAI"} completion error: HTTP ${res.status} ${await res.text()}`);
  }
  if (request.onText) return streamedText(res, request.onText);
  const json = await res.json();
  return json.choices?.[0]?.message?.content ?? "";
}

export async function* streamAgentModel(
  request: AgentStreamRequest,
  settings: AppSettings,
): AsyncGenerator<string> {
  request = { ...request, messages: await preparePunctuationMessages(request.messages) };
  if (request.provider === "codex" || request.provider === "anthropic") {
    const client = request.provider === "codex" ? codexClient : claudeClient;
    yield* client.stream(request);
    return;
  }
  const model = request.model || ({
    ollama: settings.ollamaDefaultModel,
    deepseek: settings.deepseekDefaultModel,
    openai: settings.openaiDefaultModel,
  }[request.provider]);
  const thinking = agentThinkingConfig(request.provider, model, request.thinkingLevel ?? (request.think ? "medium" : "none"));
  if (request.provider === "ollama") {
    const apiKey = ensureApiKey("Ollama", settings.ollamaApiKey);
    const connection = resolveOllamaConnection(settings.ollamaBaseUrl, apiKey);
    const res = await fetch(`${connection.openAIBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...connection.authorizationHeaders,
      },
      body: JSON.stringify({
        model: request.model || settings.ollamaDefaultModel,
        messages: openAIImageMessages(request.messages),
        stream: true,
        ...thinking.fields,
      }),
      signal: request.signal,
    });
    if (!res.ok) throw new Error(`Ollama error: HTTP ${res.status} ${await res.text()}`);
    for await (const json of streamSse(res)) {
      const text = json.choices?.[0]?.delta?.content;
      yield text || "";
    }
    return;
  }

  const isDeepSeek = request.provider === "deepseek";
  const apiKey = ensureApiKey(isDeepSeek ? "DeepSeek" : "OpenAI", isDeepSeek ? settings.deepseekApiKey : settings.openaiApiKey);
  const baseUrl = (isDeepSeek ? settings.deepseekBaseUrl : settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: request.model || (isDeepSeek ? settings.deepseekDefaultModel : settings.openaiDefaultModel),
      messages: openAIImageMessages(request.messages),
      stream: true,
      ...thinking.fields,
    }),
    signal: request.signal,
  });
  if (!res.ok) throw new Error(`${isDeepSeek ? "DeepSeek" : "OpenAI"} API error: HTTP ${res.status} ${await res.text()}`);
  for await (const json of streamSse(res)) {
    const text = json.choices?.[0]?.delta?.content;
    yield text || "";
  }
}

function normalizeModelIds(json: any): string[] {
  const data = Array.isArray(json?.data) ? json.data : [];
  return data
    .map((item: { id?: unknown }) => item?.id)
    .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
    .sort((a: string, b: string) => a.localeCompare(b));
}

export async function listProviderModels(provider: LLMProvider, settings: AppSettings): Promise<string[]> {
  if (provider === "codex") return (await codexClient.models()).map(model => model.id);
  if (provider === "ollama") {
    const apiKey = ensureApiKey("Ollama", settings.ollamaApiKey);
    const connection = resolveOllamaConnection(settings.ollamaBaseUrl, apiKey);
    const res = await fetch(`${connection.openAIBaseUrl}/models`, {
      headers: connection.authorizationHeaders,
    });
    if (!res.ok) throw new Error(`Ollama model list error: HTTP ${res.status} ${await res.text()}`);
    return normalizeModelIds(await res.json());
  }

  if (provider === "anthropic") return claudeClient.models();

  const isDeepSeek = provider === "deepseek";
  const apiKey = ensureApiKey(isDeepSeek ? "DeepSeek" : "OpenAI", isDeepSeek ? settings.deepseekApiKey : settings.openaiApiKey);
  const baseUrl = (isDeepSeek ? settings.deepseekBaseUrl : settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${baseUrl}/models`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });
  if (!res.ok) throw new Error(`${isDeepSeek ? "DeepSeek" : "OpenAI"} model list error: HTTP ${res.status} ${await res.text()}`);
  return normalizeModelIds(await res.json());
}
