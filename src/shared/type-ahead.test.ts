import { describe, expect, test } from "bun:test";
import type { AppSettings } from "./rpc-types";
import { cleanCompletion, nextWord, normalizeTypeAhead, resolveTypeAhead, sentenceEnds } from "./type-ahead";

const base = {
  sidebarAgentProvider: "anthropic",
  sidebarAgentModel: "sonnet",
  ollamaApiKey: "",
  openaiApiKey: "",
  deepseekApiKey: "",
  ollamaDefaultModel: "qwen3.5:397b",
  openaiDefaultModel: "gpt-5.2",
  deepseekDefaultModel: "deepseek-chat",
  anthropicDefaultModel: "sonnet",
  modelProviders: { codex: { provider: "codex", model: "", enabled: true } },
} as unknown as AppSettings;

describe("settings", () => {
  test("missing or invalid fields fall back to the defaults", () => {
    expect(normalizeTypeAhead(undefined)).toEqual({ enabled: true, trigger: "auto", provider: "sidebar", model: "", delayMs: 900, useProject: true });
    expect(normalizeTypeAhead({ trigger: "manual", provider: "nope", delayMs: 50, model: " m " })).toMatchObject({ trigger: "manual", provider: "sidebar", delayMs: 300, model: "m" });
  });

  test("a fast sidebar provider answers type-ahead with the sidebar model", () => {
    const resolved = resolveTypeAhead({ ...base, sidebarAgentProvider: "ollama", sidebarAgentModel: "qwen3:8b", ollamaApiKey: "k" });
    expect(resolved).toMatchObject({ resolvedProvider: "ollama", resolvedModel: "qwen3:8b", autoAllowed: true });
  });

  test("with Claude as the sidebar agent, a configured API answers instead", () => {
    expect(resolveTypeAhead({ ...base, openaiApiKey: "k" })).toMatchObject({ resolvedProvider: "openai", resolvedModel: "gpt-5.2", autoAllowed: true });
  });

  test("with only a CLI provider, type-ahead answers ⌘J alone", () => {
    expect(resolveTypeAhead(base)).toMatchObject({ resolvedProvider: "anthropic", resolvedModel: "sonnet", autoAllowed: false });
  });

  test("an explicit provider and model win", () => {
    const resolved = resolveTypeAhead({ ...base, ollamaApiKey: "k", typeAhead: { ...normalizeTypeAhead({}), provider: "deepseek", model: "deepseek-v4" } });
    expect(resolved).toMatchObject({ resolvedProvider: "deepseek", resolvedModel: "deepseek-v4" });
  });
});

describe("cleanCompletion", () => {
  test("keeps one sentence for an automatic suggestion", () => {
    expect(cleanCompletion(" that the effect grows with load. A second sentence follows.", "The results show"))
      .toBe(" that the effect grows with load.");
  });

  test("keeps two sentences for a requested one", () => {
    expect(cleanCompletion(" that the effect grows with load. It is smaller at rest. And more.", "The results show", "", true))
      .toBe(" that the effect grows with load. It is smaller at rest.");
  });

  test("drops reasoning, labels, quotation marks and Markdown", () => {
    expect(cleanCompletion("<think>plan</think>Continuation: \"**that** it grows.\"", "The results show ")).toBe("that it grows.");
    expect(cleanCompletion("<think>still thinking", "x")).toBe("");
  });

  test("drops citation keys the model made up", () => {
    expect(cleanCompletion(" as shown before [@kim2020; @lee2021].", "This holds")).toBe(" as shown before.");
  });

  test("removes words the author already wrote", () => {
    expect(cleanCompletion("The results show that it grows.", "Overall, the results show")).toBe(" that it grows.");
    expect(cleanCompletion("results show that it grows.", "Overall, the results show")).toBe(" that it grows.");
  });

  test("finishes a word without a space and adds one after a sentence end", () => {
    expect(cleanCompletion("at it grows.", "The results show th")).toBe("at it grows.");
    expect(cleanCompletion("Next, we test it.", "It grows.")).toBe(" Next, we test it.");
    expect(cleanCompletion(" Next, we test it.", "It grows. ")).toBe("Next, we test it.");
  });

  test("continues Korean as the model wrote it", () => {
    expect(cleanCompletion("는 과제 부하에 따라 달라졌다. 또한 회복도 느렸다.", "수면 박탈의 효과")).toBe("는 과제 부하에 따라 달라졌다.");
  });

  test("keeps the first paragraph only", () => {
    expect(cleanCompletion("\n first line.\n\nSecond paragraph.", "It")).toBe(" first line.");
  });

  test("drops a suggestion that repeats the text after the cursor", () => {
    expect(cleanCompletion(" the effect grows with load", "We find that", " the effect grows with load, as expected.")).toBe("");
  });

  test("abbreviations and decimals do not end a sentence", () => {
    const text = "as in Kim et al. (2020), e.g. p = 0.05 here. Next.";
    expect(sentenceEnds(text)).toEqual([text.indexOf("here.") + 5, text.length]);
  });

  test("nothing but punctuation is no suggestion", () => {
    expect(cleanCompletion(" ...", "It")).toBe("");
  });
});

test("nextWord takes the first word with its leading space", () => {
  expect(nextWord(" grows with load")).toBe(" grows");
  expect(nextWord("는 과제 부하")).toBe("는");
});
