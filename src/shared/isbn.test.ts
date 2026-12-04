import { describe, expect, test } from "bun:test";
import { bibtexIsbns, isbn13To10, normalizeIsbn } from "./isbn";
import { parseReferenceIdentifier } from "./reference-identifier";

describe("ISBN normalization", () => {
  test("turns an ISBN-10 into its ISBN-13", () => {
    expect(normalizeIsbn("0262033844")).toBe("9780262033848");
    expect(normalizeIsbn("0-8044-2957-x")).toBe("9780804429573");
  });

  test("accepts hyphens, spaces and an ISBN prefix", () => {
    expect(normalizeIsbn("978-0-262-03384-8")).toBe("9780262033848");
    expect(normalizeIsbn("ISBN-13: 978 0 262 03384 8")).toBe("9780262033848");
    expect(normalizeIsbn("isbn 0-262-03384-4")).toBe("9780262033848");
    expect(normalizeIsbn("urn:isbn:9788936433598")).toBe("9788936433598");
  });

  test("accepts a 979 ISBN-13, which has no ISBN-10", () => {
    expect(normalizeIsbn("979-11-6040-111-0")).toBe("9791160401110");
    expect(isbn13To10("9791160401110")).toBeNull();
  });

  test("rejects a wrong check digit, length or prefix", () => {
    expect(normalizeIsbn("9780262033847")).toBeNull();
    expect(normalizeIsbn("0262033845")).toBeNull();
    expect(normalizeIsbn("026203384")).toBeNull();
    expect(normalizeIsbn("1234567890128")).toBeNull();
  });

  test("gives the ISBN-10 of a 978 ISBN-13", () => {
    expect(isbn13To10("978-0-8044-2957-3")).toBe("080442957X");
  });

  test("reads every ISBN of a BibTeX isbn field as ISBN-13", () => {
    expect(bibtexIsbns("978-0-262-03384-8 (hardcover), 0-8044-2957-X; not-an-isbn")).toEqual([
      "9780262033848",
      "9780804429573",
    ]);
    expect(bibtexIsbns("0262033844 9780262033848")).toEqual(["9780262033848"]);
    expect(bibtexIsbns(undefined)).toEqual([]);
  });
});

describe("DOI or ISBN input", () => {
  test("recognizes a DOI, with or without its resolver URL", () => {
    expect(parseReferenceIdentifier(" 10.1038/nrn2787 ")).toEqual({ kind: "doi", value: "10.1038/nrn2787" });
    expect(parseReferenceIdentifier("https://doi.org/10.1038/nrn2787")).toEqual({
      kind: "doi",
      value: "https://doi.org/10.1038/nrn2787",
    });
  });

  test("recognizes an ISBN-10 or ISBN-13 and reports it as ISBN-13", () => {
    expect(parseReferenceIdentifier("0-262-03384-4")).toEqual({ kind: "isbn", value: "9780262033848" });
    expect(parseReferenceIdentifier("ISBN 978-89-364-3359-8")).toEqual({ kind: "isbn", value: "9788936433598" });
  });

  test("explains what is wrong with an input that is neither", () => {
    expect(parseReferenceIdentifier("978-0-262-03384-7")).toMatchObject({ kind: "invalid", message: expect.stringContaining("check digit") });
    expect(parseReferenceIdentifier("978-0-262")).toMatchObject({ kind: "invalid", message: expect.stringContaining("10 or 13 digits") });
    expect(parseReferenceIdentifier("free energy principle")).toMatchObject({ kind: "invalid", message: expect.stringContaining("DOI") });
    expect(parseReferenceIdentifier("   ").kind).toBe("invalid");
  });
});
