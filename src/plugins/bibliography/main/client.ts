import type { CitationMetadata } from "../../../shared/rpc-types";
import { isbn13To10, normalizeIsbn } from "../../../shared/isbn";

const ISBN_LOOKUP_TIMEOUT_MS = 20_000;
/** CrossRef types of a whole book; chapters carry the book's ISBN too. */
const CROSSREF_BOOK_TYPES = new Set(["book", "monograph", "edited-book", "reference-book"]);
const CJK_SCRIPT = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export interface SupportingCitation extends CitationMetadata {
  abstract?: string;
  sourceDatabase: "OpenAlex" | "Crossref";
}

const SEARCH_STOP_WORDS = new Set([
  "about", "after", "also", "among", "because", "before", "between", "could",
  "from", "have", "into", "more", "most", "other", "should", "than", "that",
  "their", "there", "these", "this", "those", "through", "using", "were",
  "when", "where", "which", "while", "with", "would",
]);

function normalizeDOI(value: string | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "");
}

function isDOI(value: string): boolean {
  return /^10\.\d{4,9}\/\S+$/i.test(value);
}

function cleanAbstract(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const text = value
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

export function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined,
): string | undefined {
  if (!invertedIndex) return undefined;
  const positionedWords: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const position of positions) positionedWords.push([position, word]);
  }
  if (positionedWords.length === 0) return undefined;
  positionedWords.sort((a, b) => a[0] - b[0]);
  return positionedWords.map(([, word]) => word).join(" ");
}

export function buildCitationSearchQueries(selectedText: string): string[] {
  const normalized = selectedText.replace(/\s+/g, " ").trim().slice(0, 900);
  if (!normalized) return [];

  const latinTerms = Array.from(
    new Set(
      (normalized.match(/\p{Script=Latin}[\p{Script=Latin}\p{N}-]{2,}/gu) ?? [])
        .filter((term) => !SEARCH_STOP_WORDS.has(term.toLowerCase()))
        .map((term) => term.trim()),
    ),
  ).slice(0, 24);
  const keywordQuery = latinTerms.join(" ").slice(0, 500);
  const letterCount = (normalized.match(/\p{L}/gu) ?? []).length;
  const latinLetterCount = (normalized.match(/\p{Script=Latin}/gu) ?? []).length;
  const hasNonLatinLetters = letterCount > latinLetterCount;
  const ordered = hasNonLatinLetters ? [keywordQuery, normalized] : [normalized, keywordQuery];
  return Array.from(new Set(ordered.filter((query) => query.length >= 3)));
}

class CitationClient {
  // CrossRef → DOI 해석
  async resolveDOI(doi: string): Promise<CitationMetadata> {
    const cleanDoi = doi.replace(/^https?:\/\/doi\.org\//i, "");
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(cleanDoi)}`, {
      headers: { "User-Agent": "ScholarPen/0.1.0 (mailto:scholarpen@example.com)" },
    });
    if (!res.ok) throw new Error(`CrossRef error: HTTP ${res.status} for DOI ${cleanDoi}`);

    const data = await res.json() as { message: CrossRefWork };
    const work = data.message;

    const authors = (work.author || []).map((a) => `${a.family || ""}${a.given ? `, ${a.given}` : ""}`);
    const year = work.published?.["date-parts"]?.[0]?.[0] ?? 0;
    const firstAuthor = work.author?.[0]?.family?.toLowerCase().replace(/\s+/g, "") ?? "unknown";
    const titleWord = (work.title?.[0] ?? "").split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
    const citekey = `${firstAuthor}${year}${titleWord}`;

    const bibtex = this.buildBibtex({
      citekey,
      doi: cleanDoi,
      title: work.title?.[0] ?? "",
      authors: work.author || [],
      year,
      journal: work["container-title"]?.[0],
      volume: work.volume,
      pages: work.page,
    });

    return { doi: cleanDoi, citekey, title: work.title?.[0] ?? "", authors, year, journal: work["container-title"]?.[0], volume: work.volume, pages: work.page, bibtex };
  }

  /**
   * Look a book up by ISBN-10 or ISBN-13: CrossRef first (scholarly books, and
   * it gives the book's DOI), then Open Library. Returns an `@book` entry with
   * the ISBN-13 in its `isbn` field.
   */
  async resolveISBN(isbn: string): Promise<CitationMetadata> {
    const isbn13 = normalizeIsbn(isbn);
    if (!isbn13) throw new Error(`"${isbn}" is not a valid ISBN-10 or ISBN-13.`);
    const [crossref, openLibrary] = await Promise.allSettled([
      this.crossrefBookByIsbn(isbn13),
      this.openLibraryBookByIsbn(isbn13),
    ]);
    const fromCrossref = crossref.status === "fulfilled" ? crossref.value : null;
    const fromOpenLibrary = openLibrary.status === "fulfilled" ? openLibrary.value : null;
    const book = chooseBookRecord(fromCrossref, fromOpenLibrary);
    if (book) return bookMetadata(book, isbn13);
    if (crossref.status === "rejected" && openLibrary.status === "rejected") {
      throw new Error(`Could not reach CrossRef or Open Library to look up ISBN ${isbn13}. Check the connection and try again.`);
    }
    throw new Error(`No book with ISBN ${isbn13} was found in CrossRef or Open Library.`);
  }

  private async crossrefBookByIsbn(isbn13: string): Promise<BookRecord | null> {
    // CrossRef stores ISBNs as deposited, so older books only match their ISBN-10.
    const isbn10 = isbn13To10(isbn13);
    const filters = [`isbn:${isbn13}`, ...(isbn10 ? [`isbn:${isbn10}`] : []), ...[...CROSSREF_BOOK_TYPES].map((type) => `type:${type}`)];
    const params = new URLSearchParams({ filter: filters.join(","), rows: "5" });
    const res = await fetch(`https://api.crossref.org/works?${params}`, {
      headers: { "User-Agent": "ScholarPen/0.1.0 (mailto:scholarpen@example.com)" },
      signal: AbortSignal.timeout(ISBN_LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`CrossRef error: HTTP ${res.status}`);
    const data = await res.json() as { message?: { items?: CrossRefWork[] } };
    for (const work of data.message?.items ?? []) {
      const book = bookFromCrossref(work, isbn13);
      if (book) return book;
    }
    return null;
  }

  private async openLibraryBookByIsbn(isbn13: string): Promise<BookRecord | null> {
    const isbn10 = isbn13To10(isbn13);
    const keys = [`ISBN:${isbn13}`, ...(isbn10 ? [`ISBN:${isbn10}`] : [])];
    const params = new URLSearchParams({ bibkeys: keys.join(","), format: "json", jscmd: "data" });
    const res = await fetch(`https://openlibrary.org/api/books?${params}`, {
      headers: { "User-Agent": "ScholarPen/0.1.0 (mailto:scholarpen@example.com)" },
      signal: AbortSignal.timeout(ISBN_LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Open Library error: HTTP ${res.status}`);
    const data = await res.json() as Record<string, OpenLibraryBook | undefined>;
    for (const key of keys) {
      const record = data[key];
      if (record) return bookFromOpenLibrary(record);
    }
    return null;
  }

  // OpenAlex → 학술 검색
  async searchOpenAlex(query: string, limit = 10, apiKey?: string): Promise<CitationMetadata[]> {
    const params = new URLSearchParams({ search: query, per_page: String(limit) });
    if (apiKey) params.set("api_key", apiKey);
    const res = await fetch(`https://api.openalex.org/works?${params}`, {
      headers: { "User-Agent": "ScholarPen/0.1.0" },
    });
    if (!res.ok) return [];

    const data = await res.json() as { results: OpenAlexWork[] };
    return data.results.map((work) => this.parseOpenAlexWork(work));
  }

  async findSupportingCitations(
    selectedText: string,
    limit = 8,
    openAlexApiKey?: string,
    signal?: AbortSignal,
  ): Promise<SupportingCitation[]> {
    const queries = buildCitationSearchQueries(selectedText);
    if (queries.length === 0) return [];

    const tasks = queries.flatMap((query) => [
      this.searchOpenAlexSupporting(query, limit, openAlexApiKey, signal),
      this.searchCrossrefSupporting(query, limit, signal),
    ]);
    const settled = await Promise.allSettled(tasks);
    const candidates = settled.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    const scores = new Map<string, number>();
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      const seen = new Set<string>();
      result.value.forEach((candidate, rank) => {
        const key = normalizeDOI(candidate.doi).toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        scores.set(key, (scores.get(key) ?? 0) + 1 / (60 + rank + 1));
      });
    }
    const byDOI = new Map<string, SupportingCitation>();

    for (const candidate of candidates) {
      const doi = normalizeDOI(candidate.doi);
      if (!isDOI(doi)) continue;
      const normalized = { ...candidate, doi };
      const key = doi.toLowerCase();
      const existing = byDOI.get(key);
      if (
        !existing ||
        (!existing.abstract && normalized.abstract) ||
        (normalized.abstract?.length ?? 0) > (existing.abstract?.length ?? 0)
      ) {
        byDOI.set(key, normalized);
      }
    }

    return Array.from(byDOI.values())
      .sort((a, b) => (scores.get(b.doi.toLowerCase()) ?? 0) - (scores.get(a.doi.toLowerCase()) ?? 0))
      .slice(0, Math.max(1, Math.min(20, limit)));
  }

  private async searchOpenAlexSupporting(
    query: string,
    limit: number,
    apiKey?: string,
    signal?: AbortSignal,
  ): Promise<SupportingCitation[]> {
    const params = new URLSearchParams({
      search: query,
      per_page: String(Math.max(1, Math.min(20, limit))),
    });
    if (apiKey?.trim()) params.set("api_key", apiKey.trim());
    const res = await fetch(`https://api.openalex.org/works?${params}`, {
      headers: { "User-Agent": "ScholarPen/1.0 (mailto:scholarpen@example.com)" },
      signal,
    });
    if (!res.ok) throw new Error(`OpenAlex error: HTTP ${res.status}`);

    const data = await res.json() as { results?: OpenAlexWork[] };
    return (data.results ?? [])
      .map((work) => {
        const metadata = this.parseOpenAlexWork(work);
        return {
          ...metadata,
          abstract: reconstructOpenAlexAbstract(work.abstract_inverted_index),
          sourceDatabase: "OpenAlex" as const,
        };
      })
      .filter((candidate) => isDOI(normalizeDOI(candidate.doi)));
  }

  private async searchCrossrefSupporting(
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SupportingCitation[]> {
    const params = new URLSearchParams({
      query,
      rows: String(Math.max(1, Math.min(20, limit))),
    });
    const res = await fetch(`https://api.crossref.org/works?${params}`, {
      headers: { "User-Agent": "ScholarPen/1.0 (mailto:scholarpen@example.com)" },
      signal,
    });
    if (!res.ok) throw new Error(`Crossref search error: HTTP ${res.status}`);

    const data = await res.json() as { message?: { items?: CrossRefWork[] } };
    return (data.message?.items ?? [])
      .map((work) => this.parseCrossrefWork(work))
      .filter((candidate): candidate is SupportingCitation => candidate !== null);
  }

  private parseCrossrefWork(work: CrossRefWork): SupportingCitation | null {
    const doi = normalizeDOI(work.DOI);
    if (!isDOI(doi)) return null;
    const authors = (work.author || []).map((a) => `${a.family || ""}${a.given ? `, ${a.given}` : ""}`);
    const year =
      work.published?.["date-parts"]?.[0]?.[0] ??
      work["published-print"]?.["date-parts"]?.[0]?.[0] ??
      work["published-online"]?.["date-parts"]?.[0]?.[0] ??
      0;
    const firstAuthor = work.author?.[0]?.family?.toLowerCase().replace(/\s+/g, "") ?? "unknown";
    const title = work.title?.[0] ?? "";
    const titleWord = title.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
    const citekey = `${firstAuthor}${year}${titleWord}`;
    return {
      doi,
      citekey,
      title,
      authors,
      year,
      journal: work["container-title"]?.[0],
      volume: work.volume,
      pages: work.page,
      bibtex: this.buildBibtex({
        citekey,
        doi,
        title,
        authors: work.author || [],
        year,
        journal: work["container-title"]?.[0],
        volume: work.volume,
        pages: work.page,
      }),
      abstract: cleanAbstract(work.abstract),
      sourceDatabase: "Crossref",
    };
  }

  private parseOpenAlexWork(work: OpenAlexWork): CitationMetadata {
    const authors = (work.authorships || []).map((a) => a.author?.display_name ?? "");
    const year = work.publication_year ?? 0;
    const doi = normalizeDOI(work.doi);
    const firstAuthor = authors[0]?.split(" ").at(-1)?.toLowerCase() ?? "unknown";
    const titleWord = (work.title ?? "").split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
    const citekey = `${firstAuthor}${year}${titleWord}`;

    return {
      doi,
      citekey,
      title: work.title ?? "",
      authors,
      year,
      journal: work.primary_location?.source?.display_name,
      bibtex: "",
    };
  }

  private buildBibtex(opts: {
    citekey: string;
    doi: string;
    title: string;
    authors: Array<{ family?: string; given?: string }>;
    year: number;
    journal?: string;
    volume?: string;
    pages?: string;
  }): string {
    const authorStr = opts.authors.map((a) => `${a.family ?? ""}, ${a.given ?? ""}`).join(" and ");
    const lines = [
      `@article{${opts.citekey},`,
      `  author = {${authorStr}},`,
      `  title = {${opts.title}},`,
      `  year = {${opts.year}},`,
    ];
    if (opts.journal) lines.push(`  journal = {${opts.journal}},`);
    if (opts.volume) lines.push(`  volume = {${opts.volume}},`);
    if (opts.pages) lines.push(`  pages = {${opts.pages}},`);
    if (opts.doi) lines.push(`  doi = {${opts.doi}},`);
    lines.push("}");
    return lines.join("\n");
  }
}

// ── Books by ISBN ───────────────────────────────────────────────────────────

/** A person in a book record: a parsed name, or a name kept whole (an organization, a CJK name). */
export type BookPerson = { family: string; given?: string } | { literal: string };

export interface BookRecord {
  title: string;
  authors: BookPerson[];
  editors: BookPerson[];
  year?: number;
  publisher?: string;
  address?: string;
  edition?: string;
  doi?: string;
  source: "Crossref" | "Open Library";
}

function plainText(value: string | undefined): string {
  return cleanAbstract(value) ?? "";
}

function crossrefPeople(people: CrossRefPerson[] | undefined): BookPerson[] {
  return (people ?? []).flatMap((person): BookPerson[] => {
    const family = plainText(person.family);
    if (family) return [{ family, given: plainText(person.given) || undefined }];
    const literal = plainText(person.name);
    return literal ? [{ literal }] : [];
  });
}

function crossrefYear(work: CrossRefWork): number | undefined {
  for (const date of [work.issued, work.published, work["published-print"], work["published-online"]]) {
    const year = date?.["date-parts"]?.[0]?.[0];
    if (typeof year === "number" && year > 0) return year;
  }
  return undefined;
}

/** A CrossRef work as a book when it is a whole book carrying the ISBN; null for chapters and other ISBNs. */
export function bookFromCrossref(work: CrossRefWork, isbn13: string): BookRecord | null {
  if (!CROSSREF_BOOK_TYPES.has(work.type ?? "")) return null;
  if (!(work.ISBN ?? []).some((value) => normalizeIsbn(value) === isbn13)) return null;
  const title = plainText(work.title?.[0]);
  if (!title) return null;
  const subtitle = plainText(work.subtitle?.[0]);
  const doi = normalizeDOI(work.DOI);
  return {
    title: subtitle && !title.toLowerCase().includes(subtitle.toLowerCase()) ? `${title}: ${subtitle}` : title,
    authors: crossrefPeople(work.author),
    editors: crossrefPeople(work.editor),
    year: crossrefYear(work),
    publisher: plainText(work.publisher) || undefined,
    address: plainText(work["publisher-location"]) || undefined,
    edition: plainText(work["edition-number"]) || undefined,
    doi: isDOI(doi) ? doi : undefined,
    source: "Crossref",
  };
}

/** "Thomas H. Cormen" → Cormen, Thomas H.; a name already written "Family, Given" or in a CJK script stays as written. */
function personFromName(name: string): BookPerson | null {
  const text = name.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const comma = text.indexOf(",");
  if (comma > 0) return { family: text.slice(0, comma).trim(), given: text.slice(comma + 1).trim() || undefined };
  if (CJK_SCRIPT.test(text) || !text.includes(" ")) return { family: text };
  const words = text.split(" ");
  return { family: words.at(-1)!, given: words.slice(0, -1).join(" ") };
}

export function bookFromOpenLibrary(record: OpenLibraryBook): BookRecord | null {
  const title = plainText(record.title);
  if (!title) return null;
  // Open Library romanizes many subtitles of Korean, Chinese and Japanese books;
  // a romanized subtitle after a title in its own script is noise.
  const subtitle = plainText(record.subtitle);
  const keepSubtitle = subtitle && !(CJK_SCRIPT.test(title) && !CJK_SCRIPT.test(subtitle));
  const year = Number(record.publish_date?.match(/\b(1[5-9]\d\d|20\d\d)\b/)?.[1]);
  return {
    title: keepSubtitle ? `${title}: ${subtitle}` : title,
    authors: (record.authors ?? []).flatMap((author) => {
      const person = personFromName(author.name ?? "");
      return person ? [person] : [];
    }),
    editors: [],
    year: year > 0 ? year : undefined,
    publisher: plainText(record.publishers?.[0]?.name) || undefined,
    address: plainText(record.publish_places?.[0]?.name) || undefined,
    source: "Open Library",
  };
}

/**
 * CrossRef's record wins when it names an author or editor; otherwise Open
 * Library's, keeping the DOI CrossRef found for the same ISBN.
 */
export function chooseBookRecord(crossref: BookRecord | null, openLibrary: BookRecord | null): BookRecord | null {
  if (crossref && (crossref.authors.length > 0 || crossref.editors.length > 0)) return crossref;
  if (openLibrary) return crossref?.doi ? { ...openLibrary, doi: crossref.doi } : openLibrary;
  return crossref;
}

function bibtexValue(value: string): string {
  return value.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

function bibtexPerson(person: BookPerson): string {
  if ("literal" in person) return CJK_SCRIPT.test(person.literal) ? bibtexValue(person.literal) : `{${bibtexValue(person.literal)}}`;
  return person.given ? `${bibtexValue(person.family)}, ${bibtexValue(person.given)}` : bibtexValue(person.family);
}

function displayPerson(person: BookPerson): string {
  if ("literal" in person) return person.literal;
  return person.given ? `${person.family}, ${person.given}` : person.family;
}

function citekeyName(person: BookPerson | undefined): string {
  if (!person) return "unknown";
  const name = "literal" in person ? person.literal.split(/\s+/)[0] : person.family;
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") || "unknown";
}

/** Citation metadata with an `@book` BibTeX entry for a book found by ISBN. */
export function bookMetadata(book: BookRecord, isbn13: string): CitationMetadata {
  const people = book.authors.length > 0 ? book.authors : book.editors;
  const titleWord = book.title.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
  const citekey = `${citekeyName(people[0])}${book.year ?? ""}${titleWord}`;
  const lines = [`@book{${citekey},`];
  if (book.authors.length > 0) lines.push(`  author = {${book.authors.map(bibtexPerson).join(" and ")}},`);
  if (book.editors.length > 0) lines.push(`  editor = {${book.editors.map(bibtexPerson).join(" and ")}},`);
  lines.push(`  title = {${bibtexValue(book.title)}},`);
  if (book.year) lines.push(`  year = {${book.year}},`);
  if (book.edition) lines.push(`  edition = {${bibtexValue(book.edition)}},`);
  if (book.publisher) lines.push(`  publisher = {${bibtexValue(book.publisher)}},`);
  if (book.address) lines.push(`  address = {${bibtexValue(book.address)}},`);
  lines.push(`  isbn = {${isbn13}},`);
  if (book.doi) lines.push(`  doi = {${book.doi}},`);
  lines.push("}");
  return {
    doi: book.doi ?? "",
    isbn: isbn13,
    citekey,
    title: book.title,
    authors: people.map(displayPerson),
    year: book.year ?? 0,
    bibtex: lines.join("\n"),
  };
}

interface OpenLibraryBook {
  title?: string;
  subtitle?: string;
  authors?: Array<{ name?: string }>;
  publishers?: Array<{ name?: string }>;
  publish_places?: Array<{ name?: string }>;
  publish_date?: string;
}

// CrossRef API types (minimal)
interface CrossRefPerson {
  family?: string;
  given?: string;
  name?: string;
}

interface CrossRefWork {
  type?: string;
  title?: string[];
  subtitle?: string[];
  author?: CrossRefPerson[];
  editor?: CrossRefPerson[];
  issued?: { "date-parts": number[][] };
  published?: { "date-parts": number[][] };
  "published-print"?: { "date-parts": number[][] };
  "published-online"?: { "date-parts": number[][] };
  "container-title"?: string[];
  volume?: string;
  page?: string;
  DOI?: string;
  ISBN?: string[];
  publisher?: string;
  "publisher-location"?: string;
  "edition-number"?: string;
  abstract?: string;
}

interface OpenAlexWork {
  title?: string;
  doi?: string;
  publication_year?: number;
  authorships?: Array<{ author?: { display_name?: string } }>;
  primary_location?: { source?: { display_name?: string } };
  abstract_inverted_index?: Record<string, number[]> | null;
}

export const citationClient = new CitationClient();
