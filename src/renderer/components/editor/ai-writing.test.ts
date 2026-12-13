import { afterAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";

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

const Y = await import("yjs");
const { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } = await import("y-protocols/awareness");
const { EditorState } = await import("prosemirror-state");
const { getHeadlessEditor } = await import("../../collab/collab-peer");
const { aiPresenceKey, aiPresencePlugin, aiWritingKey, aiWritingPlugin, pacePieces, writtenPieces, REVEAL_PARAGRAPH_MAX_MS } = await import("./ai-writing");
const { draftPreviews, wasStreamed, watchAIPresence } = await import("../../collab/ai-presence");
const { AI_AUTHORED_MARK } = await import("../../../shared/collab/ai-authorship");
const { AI_PRESENCE_FIELD } = await import("../../../shared/collab/ai-presence");

const editor = getHeadlessEditor();
const schema = editor.pmSchema;
type PMNode = ReturnType<typeof schema.text>;
type State = InstanceType<typeof EditorState>;

const ai = () => schema.mark(AI_AUTHORED_MARK);
const para = (id: string, parts: PMNode[]) => schema.nodes.blockContainer.create({ id }, [schema.nodes.paragraph.create(null, parts)]);
const docOf = (...blocks: ReturnType<typeof para>[]) => schema.nodes.doc.create(null, [schema.nodes.blockGroup.create(null, blocks)]);
const BASE = () => docOf(para("p1", [schema.text("Sleep loss slowed responses.")]), para("p2", [schema.text("Load mattered.")]));

function writing(enabled = true) {
  const plugin = aiWritingPlugin({ enabled: () => enabled, settleMs: 0 });
  return EditorState.create({ schema, doc: BASE(), plugins: [plugin] });
}

/** A change from the shared Y.Doc: y-prosemirror replaces the whole document. */
const remote = (state: State, doc: ReturnType<typeof docOf>) =>
  state.apply(state.tr.replaceWith(0, state.doc.content.size, doc.content).setMeta("y-sync$", { isChangeOrigin: true }));

const revealed = (state: State) => {
  const set = aiWritingKey.getState(state)!.decorations;
  const found = set.find();
  return {
    words: found.filter((deco: any) => deco.type.attrs?.class === "sp-ai-write").map((deco) => state.doc.textBetween(deco.from, deco.to)),
    carets: found.filter((deco: any) => deco.type.toDOM).length,
  };
};

test("words the AI adds to a paragraph appear one by one, with its caret after each", () => {
  const state = remote(writing(), docOf(
    para("p1", [schema.text("Sleep loss slowed responses."), schema.text(" Under high load it doubled.", [ai()])]),
    para("p2", [schema.text("Load mattered.")]),
  ));
  expect(revealed(state)).toEqual({ words: [" Under", " high", " load", " it", " doubled."], carets: 5 });
});

test("text the AI did not write, or wrote as a suggestion, is not played", () => {
  const typed = remote(writing(), docOf(para("p1", [schema.text("Sleep loss slowed responses. Typed in another pane.")]), para("p2", [schema.text("Load mattered.")])));
  expect(revealed(typed).words).toEqual([]);
  const suggested = remote(writing(), docOf(
    para("p1", [schema.text("Sleep loss slowed responses."), schema.text(" A suggestion.", [ai(), schema.mark("insertion", { id: 1 })])]),
    para("p2", [schema.text("Load mattered.")]),
  ));
  expect(revealed(suggested).words).toEqual([]);
});

test("with the setting off nothing is played", () => {
  const state = remote(writing(false), docOf(para("p1", [schema.text("Sleep loss slowed responses."), schema.text(" More.", [ai()])]), para("p2", [schema.text("Load mattered.")])));
  expect(revealed(state).words).toEqual([]);
});

test("a paragraph stops playing when the author edits it, and keeps playing when they edit elsewhere", () => {
  let state = remote(writing(), docOf(
    para("p1", [schema.text("Sleep loss slowed responses."), schema.text(" Under high load.", [ai()])]),
    para("p2", [schema.text("Load mattered.")]),
  ));
  const p2End = state.doc.content.size - 3;
  const elsewhere = state.apply(state.tr.insertText("!", p2End));
  expect(revealed(elsewhere).words).toEqual([" Under", " high", " load."]);
  state = elsewhere.apply(elsewhere.tr.insertText("X", 3));
  expect(revealed(state).words).toEqual([]);
});

test("a new paragraph is played unless it was seen streaming into its placeholder", () => {
  const bun = new Awareness(new Y.Doc());
  const local = new Awareness(new Y.Doc());
  const stop = watchAIPresence(local, () => undefined);
  bun.setLocalState({ [AI_PRESENCE_FIELD]: { blockId: "p9", activity: "writing", draft: { blockId: "p9", text: "<think>x</think>Each person served" } } });
  applyAwarenessUpdate(local, encodeAwarenessUpdate(bun, [bun.clientID]), "test");
  expect(draftPreviews.get("p9")).toBe("Each person served");
  expect(wasStreamed("p9")).toBe(true);
  expect(wasStreamed("p8")).toBe(false);

  const state = writing();
  const withNew = (id: string) => remote(state, docOf(
    para("p1", [schema.text("Sleep loss slowed responses.")]),
    para(id, [schema.text("Each person served as their own control.", [ai()])]),
    para("p2", [schema.text("Load mattered.")]),
  ));
  expect(revealed(withNew("p9")).words).toEqual([]);
  expect(revealed(withNew("p8")).words).toEqual(["Each", " person", " served", " as", " their", " own", " control."]);

  bun.setLocalState(null);
  applyAwarenessUpdate(local, encodeAwarenessUpdate(bun, [bun.clientID]), "test");
  expect(draftPreviews.get("p9")).toBe("");
  stop();
});

test("pace: about typing speed, never longer than a moment per paragraph", () => {
  const short = pacePieces([{ from: 0, to: 6 }, { from: 6, to: 11 }]);
  expect(short.pieces[1].at).toBe(Math.round(6 * 1000 / 55));
  const long = pacePieces(Array.from({ length: 200 }, (_, index) => ({ from: index * 6, to: index * 6 + 6 })));
  expect(long.duration).toBeLessThanOrEqual(REVEAL_PARAGRAPH_MAX_MS);
  expect(long.pieces.at(-1)!.at).toBeLessThan(REVEAL_PARAGRAPH_MAX_MS);
  expect(long.pieces.at(-1)!.step).toBeGreaterThan(long.pieces[0].step);
});

test("a changed sentence reveals only its new words", () => {
  const before = schema.nodes.paragraph.create(null, [schema.text("The effect was large in every group.")]);
  const after = schema.nodes.paragraph.create(null, [
    schema.text("The effect was "), schema.text("moderate (d = 0.5)", [ai()]), schema.text(" in every group."),
  ]);
  expect(writtenPieces(before, after).map((piece) => after.textBetween(piece.from, piece.to))).toEqual(["moderate", " (d", " =", " 0.5)"]);
});

test("the AI's caret and what it is doing show at the start of its paragraph", () => {
  const awareness = new Awareness(new Y.Doc());
  let state = EditorState.create({ schema, doc: BASE(), plugins: [aiPresencePlugin({ awareness })] });
  state = state.apply(state.tr.setMeta(aiPresenceKey, { presence: { blockId: "p2", activity: "editing" } }));
  const [widget] = aiPresenceKey.getState(state)!.decorations.find() as any[];
  expect(state.doc.resolve(widget.from).parent.textContent).toBe("Load mattered.");
  expect(state.doc.resolve(widget.from).parentOffset).toBe(0);
  const element = widget.type.toDOM() as HTMLElement;
  expect(element.textContent).toBe("ScholarPen AI · 고치는 중…");
  // While a paragraph streams into its placeholder, the placeholder shows the caret instead.
  state = state.apply(state.tr.setMeta(aiPresenceKey, { presence: { blockId: "p2", activity: "writing", draft: { blockId: "p2", text: "x" } } }));
  expect(aiPresenceKey.getState(state)!.decorations.find()).toHaveLength(0);
  state = state.apply(state.tr.setMeta(aiPresenceKey, { presence: null }));
  expect(aiPresenceKey.getState(state)!.decorations.find()).toHaveLength(0);
});
