import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppSettings, OllamaMessage } from "../../shared/rpc-types";
import { DEFAULT_TYPE_AHEAD } from "../../shared/type-ahead";
import { documentPassages, ProjectPassages, rankPassages, searchTerms, TypeAheadService, type TypeAheadDeps } from "./type-ahead";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text, styles: {} }] });
const heading = (text: string) => ({ type: "heading", props: { level: 2 }, content: [{ type: "text", text, styles: {} }] });

function project(files: Record<string, unknown[]>) {
  const root = mkdtempSync(join(tmpdir(), "scholarpen-type-ahead-"));
  roots.push(root);
  for (const [name, blocks] of Object.entries(files)) {
    const path = join(root, "documents", name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(blocks));
  }
  return root;
}

const methods = [
  heading("Participants"),
  paragraph("Forty healthy adults completed the working memory task after one night of total sleep deprivation."),
  heading("Analysis"),
  paragraph("Reaction times were analysed with linear mixed models including task load as a fixed effect."),
];
const discussion = [paragraph("Sleep deprivation slowed reaction times most under high task load in working memory.")];

describe("search", () => {
  test("Korean text is searched by character pairs, English by word stems", () => {
    expect([...searchTerms("수면 박탈은").keys()]).toEqual(["수면", "박탈", "탈은"]);
    expect([...searchTerms("The effects of loads").keys()]).toEqual(["effect", "load"]);
  });

  test("the passage that shares the paragraph's words ranks first", () => {
    const passages = [...documentPassages("methods.scholarpen.json", methods), ...documentPassages("discussion.scholarpen.json", discussion)];
    const df = new Map<string, number>();
    for (const passage of passages) for (const term of passage.terms.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    const ranked = rankPassages({ passages, df, avgLength: 10 }, { current: "We modelled reaction times with mixed models", previous: "" });
    expect(ranked[0]).toMatchObject({ filename: "methods.scholarpen.json", section: "Analysis" });
    expect(rankPassages({ passages, df, avgLength: 10 }, { current: "reaction times mixed models", previous: "", exclude: () => true })).toEqual([]);
  });
});

describe("project passages", () => {
  test("reads every manuscript under documents/, not response letters, and re-reads changed files", async () => {
    const root = project({
      "methods.scholarpen.json": methods,
      "part/discussion.scholarpen.json": discussion,
      "response-letters/response-2026-01-01-abcd1234.scholarpen.json": [paragraph("Dear editor, we thank the reviewers for their comments on this work.")],
    });
    const passages = new ProjectPassages({ refreshMs: 0 });
    const first = await passages.corpus(root);
    expect(first.passages.map(passage => passage.filename).sort()).toEqual(["methods.scholarpen.json", "methods.scholarpen.json", "part/discussion.scholarpen.json"]);

    writeFileSync(join(root, "documents", "part/discussion.scholarpen.json"), JSON.stringify([paragraph("A different discussion paragraph that is long enough to be indexed.")]));
    const second = await passages.corpus(root);
    expect(second.passages.find(passage => passage.filename === "part/discussion.scholarpen.json")?.text).toContain("different discussion");
  });
});

const settings = {
  sidebarAgentProvider: "ollama",
  sidebarAgentModel: "qwen3:8b",
  ollamaApiKey: "key",
  openaiApiKey: "",
  deepseekApiKey: "",
  ollamaDefaultModel: "qwen3:8b",
  anthropicDefaultModel: "sonnet",
  modelProviders: {},
  typeAhead: DEFAULT_TYPE_AHEAD,
} as unknown as AppSettings;

function service(root: string, overrides: Partial<TypeAheadDeps> = {}) {
  const calls: OllamaMessage[][] = [];
  const deps: TypeAheadDeps = {
    settings: async () => settings,
    complete: async (request) => { calls.push(request.messages); return " with task load as a fixed effect. More text."; },
    paused: () => false,
    resolveProject: async () => root,
    guide: async () => ({
      glossary: { entries: [{ term: "sleep deprivation", abbreviation: "SD" }] },
      map: { documents: { "methods.scholarpen.json": { filename: "methods.scholarpen.json", title: "Methods", summary: "Forty adults, mixed models.", claims: [], terms: [], numbers: [], hash: "", source: null, updatedAt: 0 } } },
    }) as never,
    style: async () => "Prefer short sentences.",
    passages: new ProjectPassages({ refreshMs: 0 }),
    ...overrides,
  };
  return { typeAhead: new TypeAheadService(deps), calls };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  requestId: "r1",
  projectPath: "/p",
  filename: "discussion.scholarpen.json",
  before: "## Results\n\nWe modelled reaction times with mixed models",
  after: "",
  section: ["Results"],
  manual: false,
  ...overrides,
});

describe("service", () => {
  test("asks the model with the cursor text, related passages and project context, and cleans the answer", async () => {
    const root = project({ "methods.scholarpen.json": methods, "discussion.scholarpen.json": discussion });
    const { typeAhead, calls } = service(root);
    const result = await typeAhead.suggest(request());
    expect(result).toEqual({ requestId: "r1", text: " with task load as a fixed effect." });
    const [system, user] = calls[0]!;
    expect(system!.content).toContain("sleep deprivation (SD)");
    expect(system!.content).toContain("Methods (methods.scholarpen.json): Forty adults, mixed models.");
    expect(system!.content).toContain("Prefer short sentences.");
    expect(user!.content).toContain("[methods.scholarpen.json › Analysis]");
    expect(user!.content).toContain("<before_cursor>\n## Results\n\nWe modelled reaction times with mixed models\n</before_cursor>");
    expect(user!.content).toContain('section="Results"');

    // The same spot again comes from the cache.
    expect((await typeAhead.suggest(request({ requestId: "r2" }))).text).toBe(" with task load as a fixed effect.");
    expect(calls).toHaveLength(1);
  });

  test("paused AI and slow providers answer nothing on their own", async () => {
    const root = project({ "methods.scholarpen.json": methods });
    const paused = service(root, { paused: () => true });
    expect(await paused.typeAhead.suggest(request({ manual: true }))).toMatchObject({ text: "", notice: expect.stringContaining("일시정지") });
    expect(paused.calls).toHaveLength(0);

    const cli = service(root, { settings: async () => ({ ...settings, sidebarAgentProvider: "anthropic", ollamaApiKey: "" }) as AppSettings });
    expect(await cli.typeAhead.suggest(request())).toEqual({ requestId: "r1", text: "" });
    expect(cli.calls).toHaveLength(0);
  });

  test("a newer request cancels the one still waiting", async () => {
    const root = project({ "methods.scholarpen.json": methods });
    const { typeAhead } = service(root, {
      complete: (completion) => completion.messages[1]!.content.includes("first")
        ? new Promise((_, reject) => completion.signal!.addEventListener("abort", () => reject(new Error("aborted"))))
        : Promise.resolve(" second answer."),
    });
    const first = typeAhead.suggest(request({ requestId: "a", before: "The first paragraph is here" }));
    await Bun.sleep(5);
    const second = await typeAhead.suggest(request({ requestId: "b", before: "The second paragraph is here" }));
    expect(second.text).toBe(" second answer.");
    expect(await first).toEqual({ requestId: "a", text: "" });
  });

  test("a requested suggestion that finds nothing says so", async () => {
    const root = project({ "methods.scholarpen.json": methods });
    const { typeAhead } = service(root, { complete: async () => "" });
    expect(await typeAhead.suggest(request({ manual: true }))).toMatchObject({ text: "", notice: "이어 쓸 말을 찾지 못했습니다." });
  });
});
