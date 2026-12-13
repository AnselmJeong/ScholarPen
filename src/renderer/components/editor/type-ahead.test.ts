import { afterAll, describe, expect, mock, test } from "bun:test";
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
const { EditorState, TextSelection } = await import("prosemirror-state");
const { Slice } = await import("prosemirror-model");
const { getHeadlessEditor } = await import("../../collab/collab-peer");
const { acceptSuggestion, cursorContext, eligibility, typeAheadKey, typeAheadPlugin } = await import("./type-ahead");
const { AI_AUTHORED_MARK } = await import("../../../shared/collab/ai-authorship");
const { DEFAULT_TYPE_AHEAD } = await import("../../../shared/type-ahead");

const editor = getHeadlessEditor();
const schema = editor.pmSchema;
const plugin = typeAheadPlugin({
  config: () => ({ ...DEFAULT_TYPE_AHEAD, resolvedProvider: "ollama", resolvedModel: "m", autoAllowed: true }),
  target: () => ({ projectPath: "/p", filename: "a.scholarpen.json" }),
  zones: null,
  request: async (request) => ({ requestId: request.requestId, text: "" }),
  cancel: () => undefined,
});

type State = InstanceType<typeof EditorState>;

const block = (id: string, content: ReturnType<typeof schema.nodes.paragraph.create>) => schema.nodes.blockContainer.create({ id }, [content]);
const para = (id: string, text: string, marks: ReturnType<typeof schema.mark>[] = []) =>
  block(id, schema.nodes.paragraph.create(null, text ? [schema.text(text, marks)] : []));
const heading = (id: string, text: string, level = 2) => block(id, schema.nodes.heading.create({ level }, [schema.text(text)]));

function stateWith(blocks: ReturnType<typeof block>[], cursorAfter: string) {
  const doc = schema.nodes.doc.create(null, [schema.nodes.blockGroup.create(null, blocks)]);
  let pos = -1;
  doc.descendants((node, at) => {
    if (pos < 0 && node.isText && node.text!.includes(cursorAfter)) pos = at + node.text!.indexOf(cursorAfter) + cursorAfter.length;
    return pos < 0;
  });
  const state = EditorState.create({ schema, doc, plugins: [plugin] });
  return state.apply(state.tr.setSelection(TextSelection.create(doc, pos)));
}

const ghost = (state: State) => typeAheadKey.getState(state)?.ghost ?? null;
const show = (state: State, text: string) => state.apply(state.tr.setMeta(typeAheadKey, { type: "show", pos: state.selection.head, text }));
const type = (state: State, text: string) => state.apply(state.tr.insertText(text));
const plainText = (state: State) => state.doc.textBetween(0, state.doc.content.size, "\n");

const sample = () => stateWith([
  heading("h1", "Results"),
  para("p1", "Sleep loss slowed responses under high load."),
  para("p2", "We modelled reaction times"),
  para("p3", "Next paragraph."),
], "reaction times");

describe("suggestion state", () => {
  test("typing the suggestion's own letters walks through it; other typing drops it", () => {
    let state = show(sample(), " with mixed models.");
    state = type(state, " wi");
    expect(ghost(state)).toEqual({ pos: state.selection.head, text: "th mixed models." });
    state = type(state, "x");
    expect(ghost(state)).toBeNull();
  });

  test("moving the cursor drops it", () => {
    let state = show(sample(), " with mixed models.");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, state.selection.head - 3)));
    expect(ghost(state)).toBeNull();
  });

  test("another peer's edit elsewhere keeps it in place", () => {
    let state = show(sample(), " with mixed models.");
    const head = state.selection.head;
    const remote = state.tr.insertText("Overall, ", 3).setMeta("y-sync$", { isChangeOrigin: true });
    state = state.apply(remote);
    expect(ghost(state)).toEqual({ pos: head + "Overall, ".length, text: " with mixed models." });
  });

  test("y-prosemirror's whole-document replacement keeps it at the restored cursor, not the document start", () => {
    let state = show(sample(), " with mixed models.");
    const head = state.selection.head;
    const replaced = state.tr.replace(0, state.doc.content.size, new Slice(state.doc.content, 0, 0));
    replaced.setSelection(TextSelection.create(replaced.doc, head)).setMeta("y-sync$", { isChangeOrigin: true });
    state = state.apply(replaced);
    expect(ghost(state)).toEqual({ pos: head, text: " with mixed models." });

    // A remote edit to the text before the cursor drops it.
    const edited = state.tr.insertText("Then ", head - "We modelled reaction times".length).setMeta("y-sync$", { isChangeOrigin: true });
    expect(ghost(state.apply(edited))).toBeNull();
  });

  test("Tab inserts the whole suggestion as AI-written text and moves the cursor after it", () => {
    const state = show(sample(), " with mixed models.");
    const next = state.apply(acceptSuggestion(state)!);
    expect(plainText(next)).toContain("We modelled reaction times with mixed models.");
    expect(ghost(next)).toBeNull();
    expect(next.selection.head).toBe(state.selection.head + " with mixed models.".length);
    const marked: string[] = [];
    next.doc.descendants((node) => { if (node.isText && node.marks.some((mark) => mark.type.name === AI_AUTHORED_MARK)) marked.push(node.text!); return true; });
    expect(marked).toEqual([" with mixed models."]);
  });

  test("⌥→ takes one word and keeps the rest on offer", () => {
    const state = show(sample(), " with mixed models.");
    const next = state.apply(acceptSuggestion(state, true)!);
    expect(plainText(next)).toContain("reaction times with\n");
    expect(ghost(next)).toEqual({ pos: next.selection.head, text: " mixed models." });
  });
});

test("+++ asks for a suggestion and leaves no pluses, whether they arrive one by one or at once", () => {
  const handle = plugin.props.handleTextInput!;
  for (const [already, typed, left] of [["++", "+", ""], ["", " +++", " "], ["+", "++", ""]] as const) {
    let state = stateWith([para("p1", `We modelled reaction times${already}`)], `times${already}`);
    const view = { get state() { return state; }, dispatch: (tr: Parameters<State["apply"]>[0]) => { state = state.apply(tr); } };
    const head = state.selection.head;
    expect(handle.call(plugin, view as never, head, head, typed, () => state.tr)).toBe(true);
    expect(plainText(state)).toBe(`We modelled reaction times${left}`);
    expect(state.selection.head).toBe(head - already.length + left.length);
  }
  const state = stateWith([para("p1", "a + b")], "+ b");
  expect(plugin.props.handleTextInput!.call(plugin, { state } as never, state.selection.head, state.selection.head, "+", () => state.tr)).toBe(false);
});

describe("context", () => {
  test("text before and after the cursor, with headings and the section path", () => {
    const state = sample();
    expect(cursorContext(state.doc, state.selection.head)).toEqual({
      before: "## Results\n\nSleep loss slowed responses under high load.\n\nWe modelled reaction times",
      after: "\n\nNext paragraph.",
      section: ["Results"],
    });
  });

  test("the before and after texts keep the part nearest the cursor within their limits", () => {
    const state = sample();
    expect(cursorContext(state.doc, state.selection.head, { before: 20, after: 5 })).toMatchObject({
      before: "elled reaction times",
      after: "\n\nNex",
    });
  });
});

describe("eligibility", () => {
  test("automatic suggestions wait for the end of a paragraph the author is writing", () => {
    const state = sample();
    expect(eligibility(state, false, null)).toEqual({ pos: state.selection.head });
    const middle = stateWith([para("p1", "We modelled reaction times carefully")], "reaction");
    expect(eligibility(middle, false, null)).toEqual({ reason: null });
    expect(eligibility(middle, true, null)).toEqual({ pos: middle.selection.head });
    const slash = stateWith([para("p1", "Some text /mat")], "/mat");
    expect(eligibility(slash, false, null)).toEqual({ reason: null });
  });

  test("an Observe section and a paragraph with pending AI suggestions get none, and ⌘J says why", () => {
    const zones = new Y.Doc().getMap<{ trust: "observe" }>("zones");
    zones.set("h1", { trust: "observe" });
    expect(eligibility(sample(), true, zones as never)).toEqual({ reason: expect.stringContaining("Observe") });
    expect(eligibility(sample(), false, zones as never)).toEqual({ reason: null });

    const pending = stateWith([para("p1", "Text the AI suggested", [schema.marks.insertion.create({ id: 1 })])], "suggested");
    expect(eligibility(pending, true, null)).toEqual({ reason: expect.stringContaining("검토하지 않은") });
  });

  test("a selection is not a place to continue", () => {
    const state = sample();
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, state.selection.head - 5, state.selection.head)));
    expect(eligibility(selected, true, null)).toEqual({ reason: expect.stringContaining("선택") });
  });
});
