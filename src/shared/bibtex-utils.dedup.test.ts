import { describe, expect, test } from "bun:test";
import {
  buildBibtexDeduplicationPlan,
  buildDoiCitationInsertionPlan,
  buildIsbnCitationInsertionPlan,
  collectDocumentCitationKeys,
  findDuplicateBibtexGroups,
  parseBibtexEntries,
  removeUnusedBibtexEntries,
  remapDocumentCitationKeys,
} from "./bibtex-utils";

const fristonDuplicates = `@article{friston2010freeenergy,
  author = {Karl Friston},
  title = {The free-energy principle: a unified brain theory?},
  year = {2010},
  doi = {10.1038/nrn2787}
}

@article{friston2010the,
  author = {Friston, Karl},
  title = {The free-energy principle: a unified brain theory?},
  year = {2010}
}`;

describe("bibliography identity deduplication", () => {
  test("groups the same paper even when its citekeys differ", () => {
    const entries = parseBibtexEntries(fristonDuplicates).entries;

    const groups = findDuplicateBibtexGroups(entries);

    expect(groups).toHaveLength(1);
    expect(groups[0].map((entry) => entry.citekey)).toEqual([
      "friston2010freeenergy",
      "friston2010the",
    ]);
  });

  test("keeps the first entry and produces a citekey migration", () => {
    const plan = buildBibtexDeduplicationPlan(fristonDuplicates);

    expect(plan.removedEntries).toBe(1);
    expect(plan.citekeyRemap).toEqual({
      friston2010the: "friston2010freeenergy",
    });
    expect(plan.bibtex).toContain("@article{friston2010freeenergy");
    expect(plan.bibtex).not.toContain("@article{friston2010the");
  });

  test("collapses overlapping citekey and identity matches into one group", () => {
    const source = `@article{keep, author={A}, title={First}, year={2020}}

@article{keep, author={B}, title={Second}, year={2021}}

@article{drop, author={B}, title={Second}, year={2021}}`;
    const groups = findDuplicateBibtexGroups(parseBibtexEntries(source).entries);

    expect(groups).toHaveLength(1);
    expect(groups[0].map((entry) => entry.citekey)).toEqual(["keep", "keep", "drop"]);
  });
});

describe("document citation remapping", () => {
  test("updates structured citation keys while preserving prose and locators", () => {
    const document = [{
      type: "paragraph",
      content: [
        { type: "text", text: "The prose mentions friston2010the literally." },
        {
          type: "citation",
          props: { citekey: "friston2010the", locator: "p. 7" },
        },
      ],
    }];

    const result = remapDocumentCitationKeys(document, {
      friston2010the: "friston2010freeenergy",
    });

    expect(result.replacementCount).toBe(1);
    expect(result.content).toEqual([{
      type: "paragraph",
      content: [
        { type: "text", text: "The prose mentions friston2010the literally." },
        {
          type: "citation",
          props: { citekey: "friston2010freeenergy", locator: "p. 7" },
        },
      ],
    }]);
  });
});

describe("DOI citation insertion", () => {
  const resolved = `@article{friston2010freeenergy,
  author = {Friston, Karl},
  title = {The free-energy principle: a unified brain theory?},
  year = {2010},
  doi = {10.1038/nrn2787}
}`;

  test("requires the resolved BibTeX entry to retain the requested DOI", () => {
    expect(() => buildDoiCitationInsertionPlan(
      "",
      resolved.replace("  doi = {10.1038/nrn2787}\n", ""),
      "10.1038/nrn2787",
    )).toThrow("does not contain the requested DOI");
  });

  test("repairs a matching citekey entry that previously lost its DOI", () => {
    const existing = resolved.replace(",\n  doi = {10.1038/nrn2787}", "");

    const plan = buildDoiCitationInsertionPlan(existing, resolved, "10.1038/nrn2787");

    expect(plan.citekey).toBe("friston2010freeenergy");
    expect(parseBibtexEntries(plan.bibtex).entries).toHaveLength(1);
    expect(parseBibtexEntries(plan.bibtex).entries[0].fields.doi).toBe("10.1038/nrn2787");
  });

  test("uses a new citekey instead of citing an unrelated collision", () => {
    const existing = `@article{friston2010freeenergy,
  author = {Someone, Else},
  title = {A different paper},
  year = {2010}
}`;

    const plan = buildDoiCitationInsertionPlan(existing, resolved, "10.1038/nrn2787");

    expect(plan.citekey).toBe("friston2010freeenergya");
    expect(parseBibtexEntries(plan.bibtex).entries).toHaveLength(2);
  });

  test("reuses the citekey already associated with the DOI", () => {
    const existing = resolved.replace("friston2010freeenergy", "canonicalKey");
    const plan = buildDoiCitationInsertionPlan(existing, resolved, "https://doi.org/10.1038/nrn2787");

    expect(plan).toEqual({ bibtex: existing, citekey: "canonicalKey", changed: false });
  });
});

describe("ISBN citation insertion", () => {
  const book = `@book{cormen2009introduction,
  author = {Cormen, Thomas H. and Leiserson, Charles E.},
  title = {Introduction to Algorithms},
  year = {2009},
  publisher = {The MIT Press},
  isbn = {9780262033848},
}`;

  test("appends a new book", () => {
    const plan = buildIsbnCitationInsertionPlan("", book, "9780262033848");

    expect(plan.citekey).toBe("cormen2009introduction");
    expect(plan.changed).toBe(true);
    expect(parseBibtexEntries(plan.bibtex).entries[0].fields.isbn).toBe("9780262033848");
  });

  test("cites the book already listed under its ISBN-10", () => {
    const existing = book
      .replace("cormen2009introduction", "clrs")
      .replace("isbn = {9780262033848}", "isbn = {0-262-03384-4}");

    const plan = buildIsbnCitationInsertionPlan(existing, book, "0262033844");

    expect(plan).toEqual({ bibtex: existing, citekey: "clrs", changed: false });
  });

  test("never cites a chapter that carries the book's ISBN", () => {
    const chapter = `@incollection{smith2009chapter,
  author = {Smith, Jane},
  title = {A Chapter},
  booktitle = {Introduction to Algorithms},
  year = {2009},
  isbn = {9780262033848},
}`;

    const plan = buildIsbnCitationInsertionPlan(chapter, book, "9780262033848");

    expect(plan.citekey).toBe("cormen2009introduction");
    expect(parseBibtexEntries(plan.bibtex).entries).toHaveLength(2);
  });

  test("adds the ISBN to the same book entered without one, whatever its citekey", () => {
    const existing = `@book{clrs,
  author = {Thomas H. Cormen},
  title = {Introduction to Algorithms},
  year = {2009},
}`;

    const plan = buildIsbnCitationInsertionPlan(existing, book, "9780262033848");

    expect(plan.citekey).toBe("clrs");
    expect(plan.changed).toBe(true);
    const entries = parseBibtexEntries(plan.bibtex).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].fields.isbn).toBe("9780262033848");
  });

  test("cites the entry with the book's DOI", () => {
    const withDoi = book.replace("  isbn = {9780262033848},", "  isbn = {9780262033848},\n  doi = {10.5555/1614191}");
    const existing = `@book{clrs,
  author = {Cormen, T.},
  title = {CLRS},
  year = {2009},
  doi = {10.5555/1614191}
}`;

    const plan = buildIsbnCitationInsertionPlan(existing, withDoi, "9780262033848");

    expect(plan.citekey).toBe("clrs");
    expect(parseBibtexEntries(plan.bibtex).entries[0].fields.isbn).toBe("9780262033848");
  });

  test("uses a new citekey instead of citing an unrelated collision", () => {
    const existing = `@article{cormen2009introduction,
  author = {Someone, Else},
  title = {A different paper},
  year = {2009}
}`;

    const plan = buildIsbnCitationInsertionPlan(existing, book, "9780262033848");

    expect(plan.citekey).toBe("cormen2009introductiona");
    expect(parseBibtexEntries(plan.bibtex).entries).toHaveLength(2);
  });

  test("requires the resolved entry to carry the requested ISBN", () => {
    expect(() => buildIsbnCitationInsertionPlan("", book, "9780804429573")).toThrow("does not contain the requested ISBN");
  });
});

describe("unused bibliography cleanup", () => {
  test("collects structured citations and removes only unused entries", () => {
    const document = [{
      type: "paragraph",
      content: [
        { type: "citation", props: { citekey: "KeepMe", locator: "p. 3" } },
        { type: "text", text: "dropMe appears only as prose" },
      ],
    }];
    const bibtex = `@article{keepme, title={Keep}, year={2020}}

@article{dropMe, title={Drop}, year={2021}}`;

    const keys = collectDocumentCitationKeys(document);
    const cleanup = removeUnusedBibtexEntries(bibtex, keys);

    expect(cleanup.removedEntries.map((entry) => entry.citekey)).toEqual(["dropMe"]);
    expect(cleanup.bibtex).toContain("@article{keepme");
    expect(cleanup.bibtex).not.toContain("@article{dropMe");
  });
});
