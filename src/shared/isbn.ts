/**
 * ISBN handling for references entered by ISBN-10 or ISBN-13. Every ISBN is
 * compared as its 13-digit form, so an ISBN-10 and the ISBN-13 of the same
 * book are the same identifier.
 */

const ISBN_PREFIX = /^(?:urn:isbn:|isbn(?:-?1[03])?\s*:?)\s*/i;

function isbn10CheckDigit(first9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(first9[i]) * (10 - i);
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? "X" : String(check);
}

function isbn13CheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/** Drop an `ISBN` / `ISBN-13:` / `urn:isbn:` prefix. */
export function stripIsbnPrefix(value: string): string {
  return value.trim().replace(ISBN_PREFIX, "");
}

/** Strip the prefix, spaces and hyphens. */
function compactIsbn(value: string): string {
  return stripIsbnPrefix(value).replace(/[\s\-‐‑–]/g, "").toUpperCase();
}

/** True when the value has the shape of an ISBN (10 or 13 digits, an ISBN-10 may end in X); the check digit is not checked. */
export function looksLikeIsbn(value: string): boolean {
  return /^(?:\d{9}[\dX]|\d{13})$/.test(compactIsbn(value));
}

/**
 * The 13-digit ISBN for an ISBN-10 or ISBN-13 (with or without hyphens or an
 * `ISBN` prefix), or null when it is not a valid ISBN (wrong length, prefix or check digit).
 */
export function normalizeIsbn(value: string | undefined): string | null {
  const compact = compactIsbn(value ?? "");
  if (/^\d{9}[\dX]$/.test(compact)) {
    if (isbn10CheckDigit(compact.slice(0, 9)) !== compact[9]) return null;
    const first12 = `978${compact.slice(0, 9)}`;
    return first12 + isbn13CheckDigit(first12);
  }
  if (/^97[89]\d{10}$/.test(compact)) {
    return isbn13CheckDigit(compact.slice(0, 12)) === compact[12] ? compact : null;
  }
  return null;
}

/** The ISBN-10 of a 978 ISBN-13 (979 ISBNs have none). */
export function isbn13To10(isbn13: string): string | null {
  const normalized = normalizeIsbn(isbn13);
  if (!normalized?.startsWith("978")) return null;
  const first9 = normalized.slice(3, 12);
  return first9 + isbn10CheckDigit(first9);
}

/** Every valid ISBN in a BibTeX `isbn` field (which may list several), as ISBN-13. */
export function bibtexIsbns(field: string | undefined): string[] {
  if (!field) return [];
  const found = new Set<string>();
  for (const part of field.replace(/\([^)]*\)/g, " ").split(/[\s,;/]+/)) {
    const isbn = normalizeIsbn(part);
    if (isbn) found.add(isbn);
  }
  return [...found];
}
