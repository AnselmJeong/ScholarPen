import { afterEach, expect, test } from "bun:test";
import type { AppSettings } from "../../shared/rpc-types";
import { completeAgentModel } from "./providers";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const settings = {
  ollamaApiKey: "k", ollamaBaseUrl: "http://ollama.test", ollamaDefaultModel: "qwen",
  openaiApiKey: "sk-test", openaiBaseUrl: "http://openai.test/v1", openaiDefaultModel: "gpt",
  deepseekApiKey: "", deepseekBaseUrl: "", deepseekDefaultModel: "",
} as unknown as AppSettings;

function sse(...deltas: string[]) {
  const body = deltas.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(new ReadableStream({
    start(controller) {
      // Split mid-event, as a network would.
      const bytes = new TextEncoder().encode(body);
      controller.enqueue(bytes.slice(0, 20));
      controller.enqueue(bytes.slice(20));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

for (const provider of ["ollama", "openai"] as const) {
  test(`${provider}: asked for the text as it comes, the completion streams`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return sse("Forty", " adults", " took part.");
    }) as typeof fetch;
    const seen: string[] = [];
    const text = await completeAgentModel({
      provider, model: "m", messages: [{ role: "user", content: "Write." }], maxTokens: 300, temperature: 0.2,
      onText: (sofar) => seen.push(sofar),
    }, settings);
    expect(text).toBe("Forty adults took part.");
    expect(seen).toEqual(["Forty", "Forty adults", "Forty adults took part."]);
    expect(bodies[0]).toMatchObject({ model: "m", stream: true, max_tokens: 300 });
  });

  test(`${provider}: without a listener, the completion arrives whole`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ choices: [{ message: { content: "Whole." } }] });
    }) as typeof fetch;
    const text = await completeAgentModel({ provider, model: "m", messages: [{ role: "user", content: "Write." }] }, settings);
    expect(text).toBe("Whole.");
    expect(bodies[0].stream ?? false).toBe(false);
  });
}
