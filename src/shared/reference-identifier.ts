import { normalizeDoi } from "./bibtex-utils";
import { looksLikeIsbn, normalizeIsbn, stripIsbnPrefix } from "./isbn";

export type ReferenceIdentifier =
  | { kind: "doi"; value: string }
  /** `value` is the ISBN-13, also when an ISBN-10 was typed. */
  | { kind: "isbn"; value: string }
  | { kind: "invalid"; message: string };

/** Decide whether what the author typed to add a reference is a DOI or an ISBN-10/ISBN-13. */
export function parseReferenceIdentifier(input: string): ReferenceIdentifier {
  const trimmed = input.trim();
  if (!trimmed) return { kind: "invalid", message: "Enter a DOI or an ISBN." };
  if (/^10\.\d{4,9}\/\S+$/i.test(normalizeDoi(trimmed))) return { kind: "doi", value: trimmed };
  if (looksLikeIsbn(trimmed)) {
    const isbn = normalizeIsbn(trimmed);
    return isbn
      ? { kind: "isbn", value: isbn }
      : { kind: "invalid", message: "This ISBN's check digit does not match. Check the number and try again." };
  }
  if (/^[\dX\s-]*\d[\dX\s-]*$/i.test(stripIsbnPrefix(trimmed))) {
    return { kind: "invalid", message: "An ISBN has 10 or 13 digits (an ISBN-10 may end in X)." };
  }
  return { kind: "invalid", message: "Enter a DOI (10.xxxx/…) or an ISBN-10/ISBN-13." };
}
