import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { CitationMetadata, OllamaMessage } from "../../../shared/rpc-types";
import type { DraftLibrary } from "./draft-citations";

const dom = new Window();
mock.module("electrobun/view", () => ({ Electroview: class { static defineRPC(options: unknown) { return options; } } }));
const globals = ["window", "document", "navigator", "Node", "Element", "HTMLElement", "DocumentFragment", "MutationObserver", "DOMParser", "getComputedStyle"] as const;
const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? dom : Reflect.get(dom, key) });
afterAll(() => {
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  dom.happyDOM.abort();
});

const { getHeadlessEditor } = await import("../../../renderer/collab/collab-peer");
const { blocksToYDoc, yDocToBlocks } = await import("@blocknote/core/yjs");
const Y = await import("yjs");
const { CollabRegistry } = await import("../registry");
const { CollabAgent } = await import("./agent");
const { zoneEditMode, enqueueDraft, paragraphContent, parseDraftPlan, draftProse } = await import("./zones");
const { readDoc, findBlock, blockContent, anchorThread, threadRange, topLevel, writeBlock, writeTopLevel } = await import("./doc-model");
const { Slice } = await import("prosemirror-model");
const { schemaToSpecJSON } = await import("../../../shared/collab/schema-spec");
const { COLLAB_THREADS_MAP } = await import("../../../shared/collab/protocol");
const { createThread, readThreads } = await import("../../../shared/collab/threads");
const { ZONES_MAP } = await import("../../../shared/collab/zones");

const editor = getHeadlessEditor();
const schemaSpec = schemaToSpecJSON(editor.pmSchema);
const BLOCKS = [
  { id: "intro", type: "heading", props: { level: 1 }, content: "Introduction" },
  { id: "i1", type: "paragraph", content: "We recieve the claim that it works." },
  { id: "methods", type: "heading", props: { level: 1 }, content: "Methods" },
  { id: "m1", type: "bulletListItem", content: "n=40 adults, 2 sites [@kim2021]" },
  { id: "m2", type: "bulletListItem", content: "8-week RCT" },
  { id: "results", type: "heading", props: { level: 1 }, content: "Results" },
  { id: "r1", type: "paragraph", content: "The effect was large." },
];

let registry: InstanceType<typeof CollabRegistry>;
let agent: InstanceType<typeof CollabAgent>;
afterEach(async () => {
  agent?.dispose();
  await registry?.dispose();
});

async function setup(complete: (messages: OllamaMessage[]) => Promise<string>) {
  const seeded = blocksToYDoc(editor, BLOCKS as any, "document-store");
  registry = new CollabRegistry({
    read: async () => ({ state: Y.encodeStateAsUpdate(seeded), meta: { jsonHash: "h", updatedAt: 0 } }),
    write: async () => {},
    jsonHash: async () => "h",
  }, { update: () => {}, awareness: () => {} });
  await registry.open({ projectPath: "/p", filename: "doc.scholarpen.json", peerId: "editor", schema: schemaSpec });
  const session = registry.get("/p::doc.scholarpen.json")!;
  agent = new CollabAgent(registry, { complete: async (m) => complete(m), onActivity: () => {}, pollMs: 5, waitForAuthorMs: 20, editModeFor: zoneEditMode });
  return session;
}

function ask(session: any, blockId: string, text: string) {
  const threads = session.ydoc.getMap(COLLAB_THREADS_MAP);
  let id = "";
  session.ydoc.transact(() => { id = createThread(threads, "me", text, {}); }, "editor");
  anchorThread(session, blockId, id, "editor");
  return id;
}

const replace = (from: string, to: string) => async (messages: OllamaMessage[]) => {
  const passage = (messages[1].content as string).match(/<passage_to_edit>\n([\s\S]*?)\n<\/passage_to_edit>/)![1];
  return `<reply>Done.</reply><passage>${passage.replace(from, to)}</passage>`;
};

async function answered(session: any, id: string) {
  for (let i = 0; i < 200; i++) {
    const thread = readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).find((t) => t.id === id);
    if (thread && thread.comments.length > 1) return thread;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("no answer");
}

function markNames(session: any, blockId: string) {
  const names = new Set<string>();
  blockContent(findBlock(readDoc(session), blockId)!).node.descendants((node) => {
    node.marks.forEach((mark) => names.add(mark.type.name));
    return true;
  });
  return names;
}

test("observe zones get proposals, never text changes", async () => {
  const session = await setup(replace("recieve", "receive"));
  session.ydoc.getMap(ZONES_MAP).set("intro", { trust: "observe" });
  const thread = await answered(session, ask(session, "i1", "@AI typo"));
  expect(thread.meta.statusNote).toContain("Observe");
  expect(thread.comments[1].text).toContain("We receive the claim");
  expect(blockContent(findBlock(readDoc(session), "i1")!).node.textContent).toBe("We recieve the claim that it works.");
});

test("suggest zones turn even typo fixes into suggestions", async () => {
  const session = await setup(replace("recieve", "receive"));
  session.ydoc.getMap(ZONES_MAP).set("intro", { trust: "suggest" });
  await answered(session, ask(session, "i1", "@AI typo"));
  expect(markNames(session, "i1").has("insertion")).toBe(true);
});

test("edit zones apply content edits directly and mark them", async () => {
  const session = await setup(replace("The effect was large.", "The effect was moderate (d = 0.5)."));
  session.ydoc.getMap(ZONES_MAP).set("results", { trust: "edit" });
  await answered(session, ask(session, "r1", "@AI be precise"));
  expect(blockContent(findBlock(readDoc(session), "r1")!).node.textContent).toBe("The effect was moderate (d = 0.5).");
  expect(markNames(session, "r1").has("insertion")).toBe(false);
  expect(session.ydoc.getMap("aiEdits").has("r1")).toBe(true);
});

test("the AI drafts a section it owns from the author's notes", async () => {
  let prompt = "";
  const session = await setup(async (messages) => {
    prompt = messages[1].content as string;
    return "We enrolled 40 adults at two sites [@kim2021].\n\nThe trial ran for eight weeks [TODO: dates].";
  });
  await expect(enqueueDraft(agent, session.docKey, "m1", async () => "")).rejects.toThrow("AI drafts");
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit", brief: "Concise, past tense." });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 200 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(prompt).toContain("n=40 adults, 2 sites [@kim2021]");
  expect(prompt).toContain("Concise, past tense.");
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  // Drafted paragraphs follow the notes and precede the next section.
  const drafted = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  expect(drafted).toHaveLength(2);
  expect(drafted[0].content.map((part: any) => part.type)).toEqual(["text", "citation", "text"]);
  expect(drafted[0].content[1].props.citekey).toBe("kim2021");
  expect(blocks.find((block) => block.id === "m1")).toBeDefined();
  const thread = readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).find((t) => t.meta.category === "draft")!;
  expect(threadRange(readDoc(session), thread.id)).not.toBeNull();
  expect(agent.undoLast(session.docKey)).toBe(true);
  expect((yDocToBlocks(editor, session.ydoc, "document-store") as any[]).length).toBe(BLOCKS.length);
});

test("a draft reads the files its brief names and cites only works the project has", async () => {
  let system = "";
  let user = "";
  const session = await setup(async (messages) => {
    system = messages[0].content as string;
    user = messages[1].content as string;
    return "Berman showed a rapid effect [@berman2000; @made2099]. We enrolled adults [@kim2021].";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit", brief: "An older brief." });
  const asked: Array<{ brief: string; projectPath: string }> = [];
  const brief = "Explain the rapid-acting turn. Use @[resources/ketamine.qmd] for the history.";
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages), {
    brief,
    resolveReferences: async (text, projectPath) => {
      asked.push({ brief: text, projectPath });
      return [{ token: "resources/ketamine.qmd", filePath: "/p/resources/ketamine.qmd", fileName: "ketamine.qmd",
        displayPath: "resources/ketamine.qmd", content: "Ketamine lifted mood within hours [@berman2000].", truncated: false }];
    },
    library: async () => draftLibrary("@article{berman2000, title = {Antidepressant effects of ketamine}, author = {Berman, R.}, year = {2000}}").library,
  });
  for (let i = 0; i < 200 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(asked).toEqual([{ brief, projectPath: "/p" }]);
  expect(system).toContain("project_references");
  expect(user).toContain("Ketamine lifted mood within hours");
  expect(user).toContain(brief);
  expect(user).not.toContain("An older brief.");
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  const [drafted] = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  const parts = drafted.content.map((part: any) => part.type === "citation" ? `[${part.props.citekey}]` : part.text);
  // berman2000 is in references.bib, kim2021 in the author's notes; made2099 is neither.
  expect(parts).toEqual(["Berman showed a rapid effect ", "[berman2000]",
    "[TODO: @made2099 not in references.bib: the AI gave no details of this work]. We enrolled adults ", "[kim2021]", "."]);
  const thread = readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).find((t) => t.meta.category === "draft")!;
  expect(thread.comments[0].text).toContain("from your notes and 1 source file.");
});

test("a draft whose brief names a missing file is refused before it starts", async () => {
  const session = await setup(async () => "Never asked.");
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await expect(enqueueDraft(agent, session.docKey, "m2", async () => "Never asked.", {
    brief: "Use @[resources/gone.qmd].",
    resolveReferences: async () => { throw new Error("Referenced file or folder was not found in this project: resources/gone.qmd"); },
  })).rejects.toThrow("resources/gone.qmd");
  expect(agent.isBusy(session.docKey)).toBe(false);
});

test("citations in drafts become citation nodes", () => {
  const nodes = paragraphContent(editor.pmSchema, "As shown [@a; @b, p. 3].");
  expect(nodes.map((node) => node.type.name)).toEqual(["text", "citation", "citation", "text"]);
  expect(nodes[2].attrs).toMatchObject({ citekey: "b", locator: "p. 3" });
});

test("a planned draft shows its paragraphs first and follows the author's changes to the plan", async () => {
  const calls: string[] = [];
  let session: any;
  const placeholders = () => (yDocToBlocks(editor, session.ydoc, "document-store") as any[]).filter((block) => block.type === "aiPlaceholder");
  let seenWhileWriting: any[] = [];
  session = await setup(async (messages) => {
    const system = messages[0].content as string;
    const user = messages[1].content as string;
    if (system.includes("First plan the section")) {
      calls.push("plan");
      return '{"paragraphs":[{"intent":"Who took part"},{"intent":"How long it ran"},{"intent":"Ethics approval"}]}';
    }
    const paragraph = user.match(/<this_paragraph>([\s\S]*?)<\/this_paragraph>/)![1];
    calls.push(paragraph);
    if (calls.length === 2) {
      seenWhileWriting = placeholders().map((block) => ({ intent: block.props.intent, state: block.props.state }));
      // While the first paragraph is written, the author rewords the second and drops the third.
      const [, second, third] = placeholders();
      const doc = readDoc(session);
      const node = topLevel(doc, second.id)!.node;
      writeBlock(session, node.type.create(node.attrs, [node.firstChild!.type.create({ ...node.firstChild!.attrs, intent: "The eight-week schedule" })]), "editor");
      const after = readDoc(session);
      const drop = topLevel(after, third.id)!;
      writeTopLevel(session, after.replace(drop.pos, drop.pos + drop.node.nodeSize, Slice.empty), "editor");
      return "Forty adults took part at two sites [@kim2021].";
    }
    return "The trial ran for eight weeks.";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(seenWhileWriting).toEqual([
    { intent: "Who took part", state: "writing" },
    { intent: "How long it ran", state: "pending" },
    { intent: "Ethics approval", state: "pending" },
  ]);
  expect(calls).toEqual(["plan", "1. Who took part", "2. The eight-week schedule"]);
  expect(placeholders()).toHaveLength(0);
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  const drafted = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  expect(drafted.map((block) => block.type)).toEqual(["paragraph", "paragraph"]);
  expect(drafted[0].content[1].props.citekey).toBe("kim2021");
  expect(drafted[1].content[0].text).toBe("The trial ran for eight weeks.");
  expect(readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).some((t) => t.meta.category === "draft")).toBe(true);
  // One undo takes the whole draft back.
  expect(agent.undoLast(session.docKey)).toBe(true);
  expect((yDocToBlocks(editor, session.ydoc, "document-store") as any[]).map((block) => block.id)).toEqual(BLOCKS.map((block) => block.id));
});

test("a draft that stops part-way keeps what it wrote and clears its plan", async () => {
  let paragraphs = 0;
  const session = await setup(async (messages) => {
    if ((messages[0].content as string).includes("First plan the section")) return '{"paragraphs":["One","Two","Three"]}';
    if (++paragraphs === 2) throw new Error("model unavailable");
    return "The first paragraph.";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  expect(blocks.some((block) => block.type === "aiPlaceholder")).toBe(false);
  expect(blocks.filter((block) => block.content?.[0]?.text === "The first paragraph.")).toHaveLength(1);
});

/** references.bib in memory, with CrossRef and OpenAlex answering from `works`. */
function draftLibrary(initial: string, works: CitationMetadata[] = []) {
  let bibtex = initial;
  const saved: string[] = [];
  const library: DraftLibrary = {
    load: async () => bibtex,
    save: async (next, expected) => {
      if (expected !== bibtex) throw new Error("references.bib changed outside ScholarPen.");
      bibtex = next;
      saved.push(next);
    },
    resolveDOI: async (doi) => {
      const work = works.find((item) => item.doi === doi);
      if (!work) throw new Error(`CrossRef error: HTTP 404 for DOI ${doi}`);
      return work;
    },
    searchTitle: async (title) => works.filter((work) => work.title.toLowerCase() === title.toLowerCase()),
    otherBibliographies: async () => [],
  };
  return { library, saved, bibtex: () => bibtex };
}

test("a draft looks up the works it cites, adds them to references.bib first and cites them properly", async () => {
  const duman: CitationMetadata = {
    doi: "10.1001/archpsyc.1997.01830190015002", citekey: "duman1997a", title: "A molecular and cellular theory of depression",
    authors: ["Duman, Ronald S."], year: 1997,
    bibtex: "@article{duman1997a,\n  title = {A molecular and cellular theory of depression},\n  author = {Duman, Ronald S.},\n  year = {1997},\n  doi = {10.1001/archpsyc.1997.01830190015002}\n}",
  };
  const fake = draftLibrary("", [duman]);
  let system = "";
  let paragraphsWhenSaved = -1;
  let session: any;
  const draftedNow = () => {
    const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
    const ids = blocks.map((block) => block.id);
    return blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results")).filter((block) => block.type === "paragraph");
  };
  const save = fake.library.save;
  fake.library.save = async (next, expected) => { paragraphsWhenSaved = draftedNow().length; await save(next, expected); };
  session = await setup(async (messages) => {
    system = messages[0].content as string;
    if (system.includes("First plan the section")) return '{"paragraphs":["The neurotrophic turn"]}';
    return "Chronic stress lowered BDNF [@duman1999; @kim2021].\n\n" +
      '<cited_works>[{"key":"duman1999","title":"A molecular and cellular theory of depression","authors":["Duman, Ronald S."],"year":1997}]</cited_works>';
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages), { library: async () => fake.library });
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(system).toContain("<cited_works>");
  const [drafted] = draftedNow();
  expect(drafted.content.map((part: any) => part.type === "citation" ? `[${part.props.citekey}]` : part.text))
    .toEqual(["Chronic stress lowered BDNF ", "[duman1997a]", "[kim2021]", "."]);
  expect(JSON.stringify(draftedNow())).not.toContain("cited_works");
  expect(fake.bibtex()).toContain("@article{duman1997a,");
  // The entry exists before the paragraph that cites it.
  expect(paragraphsWhenSaved).toBe(0);
  const thread = readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).find((t) => t.meta.category === "draft")!;
  expect(thread.comments[0].text).toContain("I added 1 cited work to references.bib after checking it: @duman1997a (doi:10.1001/archpsyc.1997.01830190015002).");
});

// An answer seen in the app: the model broke off its plan mid-way and wrote it again.
const RESTARTED_PLAN = '{"paragraphs":[{"intent":"케타민이 지연된 항우울 효과에서 빠른 효과로 관심을 옮긴 과정을 설명하고, 그 전환이 정신약리학 연구의 시간 척도를 어떻게 바꾸었는지 Berman 등의 연구를 들어 길게 서술한다"},{"intent":"고전적 환각제와 케타민의 차이를 비교하며 NMDA 길항' +
  "\n\nI'll produce the plan again, keeping it to the brief JSON format requested.\n\n" +
  '```json\n{"paragraphs":[{"intent":"케타민이 빠른 항우울 효과로 관심을 옮긴 과정"},{"intent":"케타민과 고전적 환각제의 차이"}]}\n```';

test("a plan the model broke off and wrote again is read from its last version", () => {
  expect(parseDraftPlan(RESTARTED_PLAN)).toEqual(["케타민이 빠른 항우울 효과로 관심을 옮긴 과정", "케타민과 고전적 환각제의 차이"]);
  expect(parseDraftPlan('<think>{"paragraphs":["draft"]}</think>{"paragraphs":["One", {"intent":" Two "}]}')).toEqual(["One", "Two"]);
  expect(parseDraftPlan('{"paragraphs":[{"intent":"cut off')).toBeNull();
  expect(parseDraftPlan("We enrolled 40 adults {n = 40}.")).toBeNull();
});

test("only prose reaches the manuscript: JSON, plans, labels and remarks about the task are dropped", () => {
  expect(draftProse(RESTARTED_PLAN)).toEqual([]);
  expect(draftProse('{"paragraph":"Forty adults took part."}')).toEqual([]);
  expect(draftProse('"intent": "Who took part"},\n\n]}')).toEqual([]);
  expect(draftProse("Here is paragraph 2:\n\n**Paragraph 2 of 3** Forty adults took part.\n\n다음은 두 번째 문단입니다:")).toEqual(["Forty adults took part."]);
  expect(draftProse("I'm sorry, but I can't write this section.")).toEqual([]);
  // Prose may open with a citation, a placeholder or the first person.
  expect(draftProse("[@kim2021] enrolled adults.\n\n[TODO: dates] The trial ran.\n\nI will argue in this section that dose matters.")).toEqual([
    "[@kim2021] enrolled adults.", "[TODO: dates] The trial ran.", "I will argue in this section that dose matters."]);
});

test("a draft whose plan was broken off and restarted writes prose and never inserts the plan", async () => {
  let session: any;
  const written: string[] = [];
  session = await setup(async (messages) => {
    if ((messages[0].content as string).includes("First plan the section")) return RESTARTED_PLAN;
    const paragraph = (messages[1].content as string).match(/<this_paragraph>([\s\S]*?)<\/this_paragraph>/)![1];
    written.push(paragraph);
    return paragraph.startsWith("1.") ? "케타민은 수 시간 안에 우울 증상을 줄였다 [@kim2021]." : "케타민은 고전적 환각제와 작용 기전이 다르다.";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(written).toEqual(["1. 케타민이 빠른 항우울 효과로 관심을 옮긴 과정", "2. 케타민과 고전적 환각제의 차이"]);
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  const drafted = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  expect(drafted.map((block) => block.type)).toEqual(["paragraph", "paragraph"]);
  expect(drafted[1].content[0].text).toBe("케타민은 고전적 환각제와 작용 기전이 다르다.");
  expect(JSON.stringify(blocks)).not.toContain("intent");
});

test("a plan that cannot be read is never inserted: the section is written in one call instead", async () => {
  const systems: string[] = [];
  const session = await setup(async (messages) => {
    const system = messages[0].content as string;
    systems.push(system);
    if (system.includes("First plan the section")) return '{"paragraphs":[{"intent":"Who took part"},{"intent":"How long';
    return "Here is the section:\n\nForty adults took part at two sites [@kim2021].\n\nThe trial ran for eight weeks.";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(systems).toHaveLength(2);
  expect(systems[1]).toContain("Write the whole section now");
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  const drafted = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  expect(drafted.map((block) => block.content.map((part: any) => part.text ?? `[${part.props.citekey}]`).join(""))).toEqual([
    "Forty adults took part at two sites [kim2021].", "The trial ran for eight weeks."]);
});

test("a draft that gets no prose back inserts nothing and says why", async () => {
  let calls = 0;
  const session = await setup(async (messages) => {
    calls++;
    if ((messages[0].content as string).includes("First plan the section")) return "I'll write the plan as requested.";
    return '{"paragraphs":[{"intent":"Who took part"}]}';
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  // The plan, the section, and the section once more with a reminder.
  expect(calls).toBe(3);
  const job = agent.jobs(session.docKey).find((item) => item.kind === "draft")!;
  expect(job.state).toBe("failed");
  expect(job.detail).toContain("nothing was inserted");
  expect((yDocToBlocks(editor, session.ydoc, "document-store") as any[]).map((block) => block.id)).toEqual(BLOCKS.map((block) => block.id));
  expect(readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).some((t) => t.meta.category === "draft")).toBe(false);
});

test("a planned paragraph that comes back without prose twice is left out and reported", async () => {
  const session = await setup(async (messages) => {
    const system = messages[0].content as string;
    if (system.includes("First plan the section")) return '{"paragraphs":["Who took part","Ethics approval","How long it ran"]}';
    const paragraph = (messages[1].content as string).match(/<this_paragraph>([\s\S]*?)<\/this_paragraph>/)![1];
    if (paragraph.includes("Ethics")) return system.includes("no JSON, no plan or outline") ? "Here is the paragraph:" : '{"paragraph":"Approved."}';
    return paragraph.includes("Who") ? "Forty adults took part." : "The trial ran for eight weeks.";
  });
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  await enqueueDraft(agent, session.docKey, "m2", async (messages) => (agent as any).deps.complete(messages));
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const ids = blocks.map((block) => block.id);
  const drafted = blocks.slice(ids.indexOf("m2") + 1, ids.indexOf("results"));
  expect(drafted.map((block) => block.content[0].text)).toEqual(["Forty adults took part.", "The trial ran for eight weeks."]);
  const thread = readThreads(session.ydoc.getMap(COLLAB_THREADS_MAP)).find((t) => t.meta.category === "draft")!;
  expect(thread.comments[0].text).toContain("I left out 1 planned paragraph that came back without usable prose: “Ethics approval”.");
});

test("the AI's words carry the authorship mark, which never splits the text it edits next", async () => {
  const { captureBlock } = await import("./block-edit");
  const session = await setup(replace("The effect was large.", "The effect was moderate (d = 0.5)."));
  session.ydoc.getMap(ZONES_MAP).set("results", { trust: "edit" });
  await answered(session, ask(session, "r1", "@AI be precise"));
  const runs: string[] = [];
  blockContent(findBlock(readDoc(session), "r1")!).node.forEach((node) => {
    if (node.isText) runs.push(node.marks.some((mark) => mark.type.name === "aiAuthored") ? `[${node.text}]` : node.text!);
  });
  // Only the changed words are the AI's.
  expect(runs.join("")).toBe("The effect was [moderate (d = 0.5)].");
  expect(captureBlock(findBlock(readDoc(session), "r1")!).texts).toEqual(["The effect was moderate (d = 0.5)."]);
});

test("a planned paragraph streams into its placeholder through the AI's presence and keeps the placeholder's id", async () => {
  const session = await setup(async () => "");
  session.ydoc.getMap(ZONES_MAP).set("methods", { trust: "edit" });
  const states: Array<{ blockId: string; activity: string; draft: { blockId: string; text: string } | null }> = [];
  session.awareness.on("change", () => {
    const state = session.awareness.getLocalState();
    expect(state?.cursor).toBeUndefined(); // the AI's caret is its own widget, not a selection
    if (state?.scholarpenAI) states.push(state.scholarpenAI);
  });
  let placeholderId = "";
  await enqueueDraft(agent, session.docKey, "m2", async (messages, _signal, onText) => {
    if ((messages[0].content as string).includes("First plan the section")) return '{"paragraphs":[{"intent":"Who took part"}]}';
    placeholderId = (yDocToBlocks(editor, session.ydoc, "document-store") as any[]).find((block) => block.type === "aiPlaceholder").id;
    onText?.("Forty");
    onText?.("Forty adults"); // within the same moment: only the latest is sent
    await new Promise((r) => setTimeout(r, 150));
    onText?.("Forty adults took part.");
    await new Promise((r) => setTimeout(r, 150));
    return "Forty adults took part.";
  });
  for (let i = 0; i < 300 && agent.isBusy(session.docKey); i++) await new Promise((r) => setTimeout(r, 10));

  expect(states[0]).toMatchObject({ blockId: "methods", activity: "drafting" });
  expect(states).toContainEqual({ blockId: placeholderId, activity: "writing", draft: null });
  expect(states.filter((state) => state.draft).map((state) => state.draft)).toEqual([
    { blockId: placeholderId, text: "Forty adults" },
    { blockId: placeholderId, text: "Forty adults took part." },
  ]);
  const blocks = yDocToBlocks(editor, session.ydoc, "document-store") as any[];
  const drafted = blocks.find((block) => block.id === placeholderId);
  expect(drafted.type).toBe("paragraph");
  expect(drafted.content[0].text).toBe("Forty adults took part.");
  expect(session.awareness.getLocalState()).toBeNull();
});
