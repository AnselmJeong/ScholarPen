import { expect, test } from "bun:test";
import type { CitationMetadata } from "../../../shared/rpc-types";
import { parseBibtexEntries } from "../../../shared/bibtex-utils";
import { DraftCitations, splitCitedWorks, type DraftLibrary } from "./draft-citations";

const LIBRARY = `@article{Berman2000,
  title = {Antidepressant effects of ketamine in depressed patients},
  author = {Berman, Robert M.},
  year = {2000},
  doi = {10.1016/S0006-3223(99)00230-9}
}`;

const DUMAN: CitationMetadata = {
  doi: "10.1001/archpsyc.1997.01830190015002",
  citekey: "duman1997a",
  title: "A Molecular and Cellular Theory of Depression",
  authors: ["Duman, Ronald S.", "Heninger, George R.", "Nestler, Eric J."],
  year: 1997,
  journal: "Archives of General Psychiatry",
  bibtex: `@article{duman1997a,
  title = {A Molecular and Cellular Theory of Depression},
  author = {Duman, Ronald S. and Heninger, George R. and Nestler, Eric J.},
  year = {1997},
  doi = {10.1001/archpsyc.1997.01830190015002}
}`,
};

const OTHER_BIB = `@article{SCHILDKRAUT1965,
  title = {The catecholamine hypothesis of affective disorders: a review of supporting evidence},
  author = {Schildkraut, Joseph J.},
  year = {1965},
  journal = {American Journal of Psychiatry}
}`;

function fakeLibrary(options: {
  works?: Record<string, CitationMetadata>;
  search?: Record<string, CitationMetadata[]>;
  others?: Array<{ path: string; bibtex: string }>;
  /** Changes references.bib behind the draft's back before the first save. */
  changeBeforeSave?: string;
} = {}) {
  let bibtex = LIBRARY;
  const calls = { resolveDOI: [] as string[], search: [] as string[], saves: 0 };
  let changed = false;
  const library: DraftLibrary = {
    load: async () => bibtex,
    save: async (next, expected) => {
      if (options.changeBeforeSave && !changed) { changed = true; bibtex = `${bibtex}\n\n${options.changeBeforeSave}`; }
      if (expected !== bibtex) throw new Error("references.bib changed outside ScholarPen. Reload it before applying this operation.");
      bibtex = next;
      calls.saves++;
    },
    resolveDOI: async (doi) => {
      calls.resolveDOI.push(doi);
      const work = options.works?.[doi];
      if (!work) throw new Error(`CrossRef error: HTTP 404 for DOI ${doi}`);
      return work;
    },
    searchTitle: async (title) => { calls.search.push(title); return options.search?.[title] ?? []; },
    otherBibliographies: async () => options.others ?? [],
  };
  return { library, calls, bibtex: () => bibtex };
}

const citations = (library: DraftLibrary, authorKeys: string[] = []) =>
  new DraftCitations(library, LIBRARY, new Set(authorKeys), new AbortController().signal, () => {});

test("the works an answer lists after its prose are read and never left in the prose", () => {
  const { prose, works } = splitCitedWorks(
    'BDNF rose [@duman1999].\n\n<cited_works>[{"key":"@duman1999","title":"A molecular and cellular theory of depression",' +
    '"authors":["Duman, Ronald S."],"year":"1997","doi":"not a doi"}]</cited_works>');
  expect(prose.trim()).toBe("BDNF rose [@duman1999].");
  expect(works).toEqual([{ key: "duman1999", title: "A molecular and cellular theory of depression", authors: ["Duman, Ronald S."], year: 1997 }]);
  expect(splitCitedWorks("Text.\n<cited_works>[{\"key\":\"a\"").prose.trim()).toBe("Text.");
});

test("a work cited by title is found, added to references.bib and cited under its new key", async () => {
  const fake = fakeLibrary({ works: { [DUMAN.doi]: DUMAN }, search: { "A molecular and cellular theory of depression": [{ ...DUMAN, authors: ["Ronald S. Duman"], bibtex: "" }] } });
  const draft = citations(fake.library);
  const text = await draft.settle("BDNF rose [@duman1999; @berman2000, p. 3].", [
    { key: "duman1999", title: "A molecular and cellular theory of depression", authors: ["Duman, Ronald S."], year: 1997 },
  ]);
  expect(text).toBe("BDNF rose [@duman1997a; @Berman2000, p. 3].");
  expect(parseBibtexEntries(fake.bibtex()).entries.map((entry) => entry.citekey)).toEqual(["Berman2000", "duman1997a"]);
  expect(draft.added).toEqual([{ citekey: "duman1997a", title: DUMAN.title, doi: DUMAN.doi, from: "OpenAlex" }]);
  expect(draft.citekeys.has("duman1997a")).toBe(true);
  // The same key later in the draft is not looked up again.
  expect(await draft.settle("Again [@duman1999].", [])).toBe("Again [@duman1997a].");
  expect(fake.calls.search).toHaveLength(1);
});

test("a key from another bibliography in the project is copied with its own key", async () => {
  const fake = fakeLibrary({ others: [{ path: "resources/book/references.bib", bibtex: OTHER_BIB }] });
  const draft = citations(fake.library);
  expect(await draft.settle("The amine hypothesis [@SCHILDKRAUT1965].", [])).toBe("The amine hypothesis [@SCHILDKRAUT1965].");
  expect(fake.bibtex()).toContain("@article{SCHILDKRAUT1965,");
  expect(draft.added).toEqual([{ citekey: "SCHILDKRAUT1965", title: "The catecholamine hypothesis of affective disorders: a review of supporting evidence", from: "resources/book/references.bib" }]);
  expect(fake.calls.resolveDOI).toEqual([]);
});

test("a work that cannot be verified keeps what the AI said about it for the [TODO]", async () => {
  const wrong: CitationMetadata = { ...DUMAN, doi: "10.1000/other", title: "Hippocampal volume in old age", bibtex: "" };
  const fake = fakeLibrary({ works: { "10.1000/other": wrong } });
  const draft = citations(fake.library, ["kim2021"]);
  const text = await draft.settle("Text [@hjorth2000; @mystery; @kim2021].", [
    { key: "hjorth2000", doi: "10.1000/other", title: "Serotonin rises at once", authors: ["Hjorth, S.", "Bengtsson, H. J."], year: 2000 },
  ]);
  expect(text).toBe("Text [@hjorth2000; @mystery; @kim2021].");
  expect(draft.unresolved.get("hjorth2000")).toBe(
    "Hjorth et al. (2000), “Serotonin rises at once”; the DOI the AI gave (10.1000/other) belongs to “Hippocampal volume in old age”");
  expect(draft.unresolved.get("mystery")).toBe("the AI gave no details of this work");
  expect(draft.unresolved.has("kim2021")).toBe(false);
  expect(fake.calls.saves).toBe(0);
});

test("references.bib changed during the draft is read again before the work is added", async () => {
  const fake = fakeLibrary({ works: { [DUMAN.doi]: DUMAN }, changeBeforeSave: "@book{lee2020, title = {Mood}, author = {Lee, A.}, year = {2020}}" });
  const draft = citations(fake.library);
  expect(await draft.settle("[@duman1999]", [{ key: "duman1999", doi: DUMAN.doi, title: DUMAN.title }])).toBe("[@duman1997a]");
  expect(parseBibtexEntries(fake.bibtex()).entries.map((entry) => entry.citekey)).toEqual(["Berman2000", "lee2020", "duman1997a"]);
});
