import { describe, expect, test } from "bun:test";
import type { CitationMetadata } from "../../shared/rpc-types";
import { SUGGESTED_WORKS_PROTOCOL, hideSuggestedWorks } from "../../shared/suggested-works";
import { normalizeSettings } from "../fs/manager";
import { buildAgentMessages } from "./context-builder";
import { checkSuggestedWorks, formatCheckedWorks, suggestedWorksAppendix } from "./suggested-works";

const berman: CitationMetadata = {
  doi: "10.1016/S0006-3223(99)00230-9", citekey: "berman2000antidepressant",
  title: "Antidepressant effects of ketamine in depressed patients", authors: ["Berman, Robert M.", "Cappiello, Angela", "Anand, Amit", "Oren, Dan A."],
  year: 2000, journal: "Biological Psychiatry", bibtex: "@article{berman2000antidepressant}",
};
const zarate: CitationMetadata = {
  doi: "10.1001/archpsyc.63.8.856", citekey: "zarate2006randomized",
  title: "A randomized trial of an N-methyl-D-aspartate antagonist in treatment-resistant major depression", authors: ["Zarate, Carlos A."],
  year: 2006, journal: "Archives of General Psychiatry", bibtex: "@article{zarate2006randomized}",
};
const unrelated: CitationMetadata = { ...zarate, doi: "10.1000/other", title: "Hippocampal neurogenesis in adult mice", authors: ["Someone, Else"], year: 2003 };

/** CrossRef by DOI and OpenAlex by title, from fixed records. */
function source(options: { failTitle?: boolean } = {}) {
  const byDoi = new Map([berman, zarate, unrelated].map(work => [work.doi.toLowerCase(), work]));
  return {
    resolveDOI: async (doi: string) => {
      const found = byDoi.get(doi.toLowerCase());
      if (!found) throw new Error("not found");
      return found;
    },
    searchTitle: async (title: string) => {
      if (options.failTitle) throw new Error("offline");
      return [berman, zarate].filter(work => work.title.toLowerCase() === title.toLowerCase());
    },
  };
}

const signal = new AbortController().signal;
const never = { resolveDOI: () => new Promise<CitationMetadata>(() => {}), searchTitle: () => new Promise<CitationMetadata[]>(() => {}) };

describe("checking suggested works", () => {
  test("a correct DOI is kept, a wrong one is reported and the work found by its title, an unknown work says so", async () => {
    const checked = await checkSuggestedWorks([
      { title: berman.title, authors: ["Berman, R. M."], year: 2000, doi: berman.doi },
      { title: zarate.title, authors: ["Zarate, Carlos"], year: 2006, doi: unrelated.doi },
      { title: "A paper that does not exist", year: 2011 },
    ], source(), signal, "@article{berman2000, title={Antidepressant effects}, doi={10.1016/s0006-3223(99)00230-9}}");
    expect(checked[0]).toMatchObject({ doi: berman.doi, libraryKey: "berman2000" });
    expect(checked[1]).toMatchObject({ doi: zarate.doi, mismatch: { doi: unrelated.doi, title: unrelated.title } });
    expect(checked[1].libraryKey).toBeUndefined();
    expect(checked[2].found).toBeUndefined();
    expect(checked[2].unchecked).toBeUndefined();
  });

  test("the list gives every found work a doi.org link and says what is wrong with the rest", async () => {
    const checked = await checkSuggestedWorks([
      { title: berman.title, authors: ["Berman, R. M."], year: 2000 },
      { title: zarate.title, year: 2006, doi: unrelated.doi },
      { title: "A paper that does not exist", authors: ["Kim, Min"], year: 2011 },
    ], source(), signal);
    const list = formatCheckedWorks(checked, "ko");
    expect(list).toContain("### 제시한 문헌의 DOI");
    expect(list).toContain("Berman, Robert M.; Cappiello, Angela; Anand, Amit 외 (2000). Antidepressant effects of ketamine in depressed patients. *Biological Psychiatry*. DOI: [10.1016/S0006-3223(99)00230-9](<https://doi.org/10.1016/S0006-3223(99)00230-9>)");
    expect(list).toContain("DOI: [10.1001/archpsyc.63.8.856](<https://doi.org/10.1001/archpsyc.63.8.856>)");
    expect(list).toContain("답변에 적힌 DOI 10.1000/other는 다른 문헌(“Hippocampal neurogenesis in adult mice”)의 것입니다.");
    expect(list).toContain("3. Kim, Min (2011). A paper that does not exist. — 일치하는 문헌을 찾지 못해 DOI를 붙이지 못했습니다.");
    expect(formatCheckedWorks(checked, "en")).toContain("belongs to another work");
  });

  test("lookups that run out of time leave the work unchecked, not invented", async () => {
    const [timedOut] = await checkSuggestedWorks([{ title: berman.title, doi: berman.doi }], never, signal, null, 30);
    expect(timedOut).toEqual({ work: { title: berman.title, doi: berman.doi }, unchecked: true });
    const [offline] = await checkSuggestedWorks([{ title: zarate.title }], source({ failTitle: true }), signal);
    expect(offline.found).toBeUndefined();
  });

  test("the author's cancel stops the lookups", async () => {
    const controller = new AbortController();
    const run = checkSuggestedWorks([{ title: berman.title, doi: berman.doi }], never, controller.signal);
    controller.abort();
    await expect(run).rejects.toThrow();
  });

  test("the appendix closes a list the model left open, so the chat still shows what follows", async () => {
    const answer = `답입니다.\n<suggested_works>[{"title":"${berman.title}","year":2000}]`;
    const appendix = await suggestedWorksAppendix(answer, { lang: "ko", source: source(), signal });
    expect(appendix.startsWith("</suggested_works>")).toBeTrue();
    expect(hideSuggestedWorks(answer + appendix, false)).toContain("### 제시한 문헌의 DOI");
    expect(await suggestedWorksAppendix("답입니다.", { lang: "ko", source: source(), signal })).toBe("");
  });
});

describe("the Assistant prompt", () => {
  test("general chat asks for the works it suggests to be listed", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("Unexpected network request"); }) as unknown as typeof fetch;
    try {
      const result = await buildAgentMessages({
        message: "Berman 2000을 인용해줘", projectPath: null, history: [], provider: "ollama", model: "qwen3.5:397b",
        selectedSkillIds: [], selectedFilePaths: [], lang: "ko",
      }, normalizeSettings({ webSearchEnabled: false }));
      expect(result.messages[0].content).toContain(SUGGESTED_WORKS_PROTOCOL);
    } finally {
      globalThis.fetch = original;
    }
  });
});
