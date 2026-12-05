import { describe, expect, test } from "bun:test";
import { manuscriptText } from "./manuscript-text";
import {
  PARAGRAPH_LINK_PREFIX,
  linkParagraphReferences,
  paragraphReferenceLabel,
  paragraphReferenceTitle,
  paragraphReferences,
  plainParagraphReferences,
} from "./paragraph-references";

const blocks = [
  { id: "e3aaa108-0000-4000-8000-000000000001", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "3.3 Ketamine and the time scale", styles: {} }], children: [] },
  { id: "a6890715-0000-4000-8000-000000000002", type: "paragraph", content: [
    { type: "text", text: "Santarelli et al. showed that hippocampal neurogenesis is required ", styles: {} },
    { type: "citation", props: { citekey: "santarelli2003", locator: "" } },
    { type: "text", text: " for the behavioural effects of antidepressants.", styles: {} },
  ], children: [
    { id: "533e6a77-0000-4000-8000-000000000003", type: "bulletListItem", content: [{ type: "text", text: "Isolation", styles: {} }], children: [] },
  ] },
  { id: "deadbeef-0000-4000-8000-000000000004", type: "paragraph", content: [], children: [] },
];

describe("paragraph references", () => {
  const references = paragraphReferences(blocks);

  test("every id the Assistant saw names its paragraph, with the section it is in", () => {
    const ids = [...manuscriptText(blocks, { paragraphIds: true }).matchAll(/\[¶([A-Za-z0-9]+)\]/g)].map(match => match[1]);
    expect(ids).toEqual(["e3aaa108", "a6890715", "533e6a77"]);
    for (const id of ids) expect(references.get(id)).toBeDefined();
    expect(references.get("a6890715")).toMatchObject({ blockId: "a6890715-0000-4000-8000-000000000002", isHeading: false, section: "3.3 Ketamine and the time scale" });
    expect(references.get("e3aaa108")).toMatchObject({ isHeading: true });
    expect(references.get("e3aaa108")?.section).toBeUndefined();
    expect(references.get("e3aaa108000040008000000000000001")?.blockId).toBe("e3aaa108-0000-4000-8000-000000000001");
    expect(references.get("deadbeef")).toBeUndefined();
  });

  test("labels quote the opening words, and the hover text names the section", () => {
    const paragraph = references.get("a6890715")!;
    expect(paragraphReferenceLabel(paragraph)).toBe("“Santarelli et al. showed…”");
    expect(paragraphReferenceLabel(references.get("e3aaa108")!)).toBe("“3.3 Ketamine and the time scale”");
    expect(paragraphReferenceLabel(references.get("533e6a77")!)).toBe("“Isolation”");
    expect(paragraphReferenceTitle(paragraph)).toStartWith("3.3 Ketamine and the time scale — Santarelli et al. showed");
    expect(paragraphReferenceTitle(paragraph)).toContain("[@santarelli2003]");
  });

  test("leaked ids in any written form become links; Korean particles and code stay as they are", () => {
    const link = (id: string) => `[¶${id}](${PARAGRAPH_LINK_PREFIX}${id})`;
    expect(linkParagraphReferences("¶e3aaa108이 결과로 닫히고, [¶a6890715]가 제기하고, `¶533e6a77`은 제시한다."))
      .toBe(`${link("e3aaa108")}이 결과로 닫히고, ${link("a6890715")}가 제기하고, ${link("533e6a77")}은 제시한다.`);
    expect(linkParagraphReferences("~~\\[¶a6890715\\] old~~")).toBe(`~~${link("a6890715")} old~~`);
    expect(linkParagraphReferences("```\n[¶a6890715] kept\n```\n¶a6890715")).toBe(`\`\`\`\n[¶a6890715] kept\n\`\`\`\n${link("a6890715")}`);
    expect(linkParagraphReferences("¶ 3 is a section sign, ¶12 too")).toBe("¶ 3 is a section sign, ¶12 too");
    expect(linkParagraphReferences("no ids")).toBe("no ids");
  });

  test("copied text reads the labels, or a neutral word for an id no open document has", () => {
    const resolve = (id: string) => references.get(id) ?? null;
    expect(plainParagraphReferences("¶a6890715 뒤에 (a)를 놓으면 [¶ffffffff]와 이어집니다.", resolve))
      .toBe("“Santarelli et al. showed…” 뒤에 (a)를 놓으면 해당 단락와 이어집니다.");
    expect(plainParagraphReferences("See ¶ffffffff.", resolve, "en")).toBe("See that paragraph.");
  });
});
