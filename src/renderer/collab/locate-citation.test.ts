import { expect, test } from "bun:test";
import { Schema } from "prosemirror-model";
import { citationSentenceRange } from "./locate-citation";

// The shape of BlockNote's document: blockContainer (id) > paragraph > inline content.
const schema = new Schema({
  nodes: {
    doc: { content: "blockContainer+" },
    blockContainer: { content: "paragraph", attrs: { id: { default: "" } } },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    citation: { inline: true, group: "inline", atom: true, attrs: { citekey: { default: "" }, locator: { default: "" } } },
    inlineMath: { inline: true, group: "inline", atom: true, attrs: { formula: { default: "" } } },
  },
});

const block = (id: string, ...content: Array<string | ReturnType<typeof schema.node>>) => schema.node("blockContainer", { id }, [
  schema.node("paragraph", null, content.map(item => typeof item === "string" ? schema.text(item) : item)),
]);
const cite = (citekey: string, locator = "") => schema.node("citation", { citekey, locator });

const doc = schema.node("doc", null, [
  block("p1", "Intro. Sleep loss impairs memory ", cite("smith2021", "p. 4"), ". It also slows reaction time ", cite("lee2019"), "."),
  block("p2", "Memory   fell by ", schema.node("inlineMath", { formula: "20\\%" }), " in mice ", cite("park2020"), "."),
]);

const textAt = (range: { from: number; to: number } | null) => range ? doc.textBetween(range.from, range.to, "", node => node.type.name === "citation" ? `[@${node.attrs.citekey}]` : "$…$") : null;

test("finds the sentence as the audit read it, citations and math included", () => {
  expect(textAt(citationSentenceRange(doc, { blockId: "p1", citekey: "smith2021", rawSentence: "Sleep loss impairs memory [@smith2021, p. 4]." })))
    .toBe("Sleep loss impairs memory [@smith2021].");
  expect(textAt(citationSentenceRange(doc, { blockId: "p2", citekey: "park2020", rawSentence: "Memory fell by $20\\%$ in mice [@park2020]." })))
    .toBe("Memory   fell by $…$ in mice [@park2020].");
  // Without a paragraph id the whole document is searched.
  expect(textAt(citationSentenceRange(doc, { citekey: "lee2019", rawSentence: "It also slows reaction time [@lee2019]." })))
    .toBe("It also slows reaction time [@lee2019].");
});

test("falls back to the citation, then to the paragraph, and gives up when the paragraph is gone", () => {
  expect(textAt(citationSentenceRange(doc, { blockId: "p1", citekey: "lee2019", rawSentence: "A sentence the author rewrote [@lee2019]." }))).toBe("[@lee2019]");
  expect(textAt(citationSentenceRange(doc, { blockId: "p2", citekey: "gone2000", rawSentence: "Removed [@gone2000]." })))
    .toBe("Memory   fell by $…$ in mice [@park2020].");
  expect(citationSentenceRange(doc, { blockId: "p9", citekey: "smith2021", rawSentence: "Sleep loss impairs memory [@smith2021, p. 4]." })).toBeNull();
  expect(citationSentenceRange(doc, { citekey: "smith2021", rawSentence: "Not in the document [@smith2021]." })).toBeNull();
});
