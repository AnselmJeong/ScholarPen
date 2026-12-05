import { describe, expect, test } from "bun:test";
import { MAX_SUGGESTED_WORKS, SUGGESTED_WORKS_PROTOCOL, extractSuggestedWorks, hideSuggestedWorks } from "./suggested-works";

const answer = [
  "Berman 등(2000)과 Zarate 등(2006)을 인용하면 됩니다.",
  "<suggested_works>",
  JSON.stringify([
    { title: "Antidepressant effects of ketamine in depressed patients", authors: ["Berman, Robert M."], year: 2000, doi: "https://doi.org/10.1016/S0006-3223(99)00230-9" },
    { title: "A randomized trial of an N-methyl-D-aspartate antagonist in treatment-resistant major depression", authors: "Zarate, Carlos A.", year: "2006", doi: "not a doi" },
    { title: "  antidepressant effects of KETAMINE in depressed patients " },
    { authors: ["No title"] },
  ]),
  "</suggested_works>",
].join("\n");

describe("suggested works", () => {
  test("the protocol asks for every new work and forbids remembered DOIs", () => {
    expect(SUGGESTED_WORKS_PROTOCOL).toContain("<suggested_works>");
    expect(SUGGESTED_WORKS_PROTOCOL).toContain("never write one from memory");
  });

  test("reads each listed work once, keeping only well-formed DOIs", () => {
    expect(extractSuggestedWorks(answer)).toEqual([
      { title: "Antidepressant effects of ketamine in depressed patients", authors: ["Berman, Robert M."], year: 2000, doi: "10.1016/S0006-3223(99)00230-9" },
      { title: "A randomized trial of an N-methyl-D-aspartate antagonist in treatment-resistant major depression", authors: ["Zarate, Carlos A."], year: 2006 },
    ]);
  });

  test("reads a list in a code fence and an unclosed list, and caps the number of works", () => {
    const many = Array.from({ length: MAX_SUGGESTED_WORKS + 5 }, (_, i) => ({ title: `Work number ${i}` }));
    expect(extractSuggestedWorks(`x <suggested_works>\n\`\`\`json\n${JSON.stringify(many)}\n\`\`\``)).toHaveLength(MAX_SUGGESTED_WORKS);
    expect(extractSuggestedWorks("no list here")).toEqual([]);
    expect(extractSuggestedWorks("<suggested_works>not json</suggested_works>")).toEqual([]);
  });

  test("the chat never shows the list, nor a list or tag still being written", () => {
    expect(hideSuggestedWorks(answer, false)).toBe("Berman 등(2000)과 Zarate 등(2006)을 인용하면 됩니다.");
    expect(hideSuggestedWorks(`${answer}\n\n### 제시한 문헌의 DOI\n1. …`, false)).toBe("Berman 등(2000)과 Zarate 등(2006)을 인용하면 됩니다.\n\n\n### 제시한 문헌의 DOI\n1. …");
    expect(hideSuggestedWorks("답입니다.\n<suggested_works>\n[{\"title\":\"A")).toBe("답입니다.");
    expect(hideSuggestedWorks("답입니다.\n<sugges")).toBe("답입니다.");
    expect(hideSuggestedWorks("a < b")).toBe("a < b");
    expect(hideSuggestedWorks("plain answer")).toBe("plain answer");
  });
});
