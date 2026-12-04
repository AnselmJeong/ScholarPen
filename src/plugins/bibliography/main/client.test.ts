import { afterEach, describe, expect, test } from "bun:test";
import {
  buildCitationSearchQueries,
  citationClient,
  reconstructOpenAlexAbstract,
} from "./client";
import { parseBibtexEntries } from "../../../shared/bibtex-utils";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

/** Answer CrossRef and Open Library from fixtures, recording the URLs asked for. */
function stubBookSources(sources: { crossref?: unknown[] | Error; openLibrary?: Record<string, unknown> | Error }): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    const answer = url.startsWith("https://api.crossref.org/")
      ? sources.crossref instanceof Error ? sources.crossref : { message: { items: sources.crossref ?? [] } }
      : sources.openLibrary ?? {};
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return urls;
}

describe("book lookup by ISBN", () => {
  test("prefers CrossRef's whole-book record, with its DOI, over chapters and Open Library", async () => {
    const urls = stubBookSources({
      crossref: [
        { type: "book-chapter", title: ["Sorting"], ISBN: ["9780262033848"], author: [{ family: "Doe", given: "J." }] },
        {
          type: "edited-book",
          DOI: "10.7551/mitpress/1234.001.0001",
          title: ["Handbook of <i>Things</i>"],
          subtitle: ["A Survey"],
          ISBN: ["0262033844"],
          editor: [{ family: "Smith", given: "Ann" }],
          publisher: "The MIT Press",
          "publisher-location": "Cambridge, MA",
          "edition-number": "2",
          issued: { "date-parts": [[2010, 5]] },
        },
      ],
      openLibrary: { "ISBN:9780262033848": { title: "Something else", authors: [{ name: "Other Person" }] } },
    });

    const meta = await citationClient.resolveISBN("0-262-03384-4");

    const crossrefUrl = decodeURIComponent(urls.find((url) => url.includes("crossref"))!);
    expect(crossrefUrl).toContain("isbn:9780262033848,isbn:0262033844,type:book");
    expect(meta.isbn).toBe("9780262033848");
    expect(meta.doi).toBe("10.7551/mitpress/1234.001.0001");
    expect(meta.citekey).toBe("smith2010handbook");
    const entry = parseBibtexEntries(meta.bibtex).entries[0];
    expect(entry.entryType.toLowerCase()).toBe("book");
    expect(entry.fields).toMatchObject({
      editor: "Smith, Ann",
      title: "Handbook of Things: A Survey",
      year: "2010",
      edition: "2",
      publisher: "The MIT Press",
      address: "Cambridge, MA",
      isbn: "9780262033848",
      doi: "10.7551/mitpress/1234.001.0001",
    });
    expect(entry.fields.author).toBeUndefined();
  });

  test("falls back to Open Library and writes its names family-first", async () => {
    stubBookSources({
      crossref: [],
      openLibrary: {
        "ISBN:9780262033848": {
          title: "Introduction to Algorithms",
          authors: [{ name: "Thomas H. Cormen" }, { name: "Leiserson, Charles E." }],
          publishers: [{ name: "The MIT Press" }],
          publish_places: [{ name: "Cambridge, MA, USA" }],
          publish_date: "July 31, 2009",
        },
      },
    });

    const meta = await citationClient.resolveISBN("9780262033848");

    expect(meta.doi).toBe("");
    expect(meta.citekey).toBe("cormen2009introduction");
    expect(meta.authors).toEqual(["Cormen, Thomas H.", "Leiserson, Charles E."]);
    expect(parseBibtexEntries(meta.bibtex).entries[0].fields).toMatchObject({
      author: "Cormen, Thomas H. and Leiserson, Charles E.",
      title: "Introduction to Algorithms",
      year: "2009",
      publisher: "The MIT Press",
      address: "Cambridge, MA, USA",
      isbn: "9780262033848",
    });
  });

  test("keeps a Korean name whole and drops a romanized subtitle", async () => {
    stubBookSources({
      crossref: [],
      openLibrary: {
        "ISBN:9788936433598": {
          title: "채식주의자",
          subtitle: "Han Kang yŏnjak sosŏl.",
          authors: [{ name: "한강" }],
          publish_date: "2007",
        },
      },
    });

    const meta = await citationClient.resolveISBN("978-89-364-3359-8");

    const fields = parseBibtexEntries(meta.bibtex).entries[0].fields;
    expect(fields.title).toBe("채식주의자");
    expect(fields.author).toBe("한강");
    expect(meta.citekey).toBe("한강2007");
  });

  test("says whether the book was not found or the sources could not be reached", async () => {
    stubBookSources({ crossref: [], openLibrary: {} });
    await expect(citationClient.resolveISBN("9780262033848")).rejects.toThrow("No book with ISBN 9780262033848");

    stubBookSources({ crossref: new Error("offline"), openLibrary: new Error("offline") });
    await expect(citationClient.resolveISBN("9780262033848")).rejects.toThrow("Could not reach CrossRef or Open Library");
  });

  test("refuses an invalid ISBN without asking any source", async () => {
    const urls = stubBookSources({});
    await expect(citationClient.resolveISBN("9780262033847")).rejects.toThrow("not a valid ISBN");
    expect(urls).toEqual([]);
  });
});

describe("citation candidate utilities", () => {
  test("reconstructs an OpenAlex inverted abstract in reading order", () => {
    expect(reconstructOpenAlexAbstract({
      evidence: [2],
      Direct: [0],
      supporting: [1],
    })).toBe("Direct supporting evidence");
  });

  test("prioritizes Latin scholarly terms for a Korean passage", () => {
    const queries = buildCitationSearchQueries(
      "ASD 아동은 Ebbinghaus 착각과 Müller-Lyer 착각에서 contextual integration 차이를 보인다.",
    );

    expect(queries[0]).toContain("ASD");
    expect(queries[0]).toContain("Ebbinghaus");
    expect(queries[0]).toContain("Müller-Lyer");
    expect(queries[1]).toContain("아동");
  });

  test("keeps the full passage first for an English claim", () => {
    const passage = "Children with autism may be less susceptible to the Ebbinghaus illusion.";
    expect(buildCitationSearchQueries(passage)[0]).toBe(passage);
  });
});
