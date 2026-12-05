import { relative, sep } from "path";
import type { CitationMetadata, FileNode } from "../../../shared/rpc-types";
import { buildBibtexEntryInsertionPlan, normalizeDoi, parseBibtexEntries, type BibtexEntry } from "../../../shared/bibtex-utils";
import { findCitations, rewriteCitations } from "./citation-edits";

/**
 * Citations in drafted prose. The drafting AI cites works by key; a key that
 * is not in references.bib is looked up (another bibliography in the
 * project, else the DOI or title the AI gave, checked with CrossRef and
 * OpenAlex) and the work is added to references.bib before the paragraph that
 * cites it is written. What cannot be verified stays a [TODO] that says what
 * the AI cited, so the author can look it up.
 */

/** A work as an AI described it; a DOI it gives is checked, never trusted. */
export interface WorkDetails {
  key?: string;
  doi?: string;
  title?: string;
  authors?: string[];
  year?: number;
}

/** A work the AI cited, as it described it after the prose. */
export interface CitedWork extends WorkDetails {
  key: string;
}

/** Everything drafting reads or writes about the project's bibliography. */
export interface DraftLibrary {
  /** references.bib, or null when it cannot be read (citations then go unchecked). */
  load(): Promise<string | null>;
  /** Writes references.bib (with a backup); refuses when it is no longer `expected` or cannot be extended. */
  save(bibtex: string, expected: string): Promise<void>;
  /** CrossRef metadata with a generated BibTeX entry. */
  resolveDOI(doi: string, signal: AbortSignal): Promise<CitationMetadata>;
  /** Works whose title matches (OpenAlex), for a work cited without a usable DOI. */
  searchTitle(title: string, signal: AbortSignal): Promise<CitationMetadata[]>;
  /** The project's other BibTeX files, such as a book's bibliography beside the chapters a draft reads. */
  otherBibliographies(): Promise<Array<{ path: string; bibtex: string }>>;
}

/** What the drafting prompts ask for after the prose. */
export const CITED_WORKS_PROTOCOL =
  "After the prose, list every work you cited that is not in library, once each, as JSON inside <cited_works></cited_works>: " +
  '[{"key":"the key you cited","doi":"10.…","title":"the exact title","authors":["Family, Given"],"year":1999}]. ' +
  "The title, authors and year matter most: ScholarPen looks each work up in CrossRef and OpenAlex itself, finds its DOI and adds it to references.bib. " +
  "So give a DOI only when it appears in the sources you were given, and leave it out otherwise; never write one from memory. " +
  "Write <cited_works>[]</cited_works> when library holds every work you cited.";

const BLOCK = /<cited_works>([\s\S]*?)(?:<\/cited_works>|$)/gi;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseWorks(body: string): CitedWork[] {
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(body.slice(start, end + 1)); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item): CitedWork[] => {
    if (!record(item) || typeof item.key !== "string" || !item.key.replace(/^@/, "").trim()) return [];
    const authors = Array.isArray(item.authors) ? item.authors.filter((name): name is string => typeof name === "string" && !!name.trim())
      : typeof item.authors === "string" && item.authors.trim() ? [item.authors] : [];
    const year = typeof item.year === "number" ? item.year : typeof item.year === "string" && /^\d{4}$/.test(item.year.trim()) ? Number(item.year) : undefined;
    const doi = typeof item.doi === "string" ? normalizeDoi(item.doi) : "";
    return [{
      key: item.key.replace(/^@/, "").trim(),
      ...(/^10\.\d{4,9}\//.test(doi) ? { doi } : {}),
      ...(typeof item.title === "string" && item.title.trim() ? { title: item.title.replace(/\s+/g, " ").trim() } : {}),
      ...(authors.length ? { authors } : {}),
      ...(year ? { year } : {}),
    }];
  });
}

/** The prose of an answer and the works it listed after it; the list never reaches the document. */
export function splitCitedWorks(output: string): { prose: string; works: CitedWork[] } {
  const works: CitedWork[] = [];
  const prose = output.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").replace(BLOCK, (_match, body: string) => {
    works.push(...parseWorks(body));
    return "\n\n";
  });
  return { prose, works };
}

function titleWords(title: string) {
  return new Set(title.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/** Whether two titles name the same work (a DOI the model remembered must belong to the work it named). */
export function sameTitle(claimed: string, actual: string) {
  const a = titleWords(claimed), b = titleWords(actual);
  const shared = [...a].filter(word => b.has(word)).length;
  return shared >= Math.min(2, a.size, b.size) && shared >= 0.7 * Math.min(a.size, b.size) && shared > 0;
}

const letters = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^\p{L}]/gu, "");
/** "Duman, Ronald S." or "Ronald S. Duman" → "duman". */
const family = (name: string) => letters(name.includes(",") ? name.split(",")[0] : name.trim().split(/\s+/).pop() ?? "");

/** Whether a found work is the one the AI described. */
function sameWork(work: WorkDetails, found: CitationMetadata) {
  if (work.title ? !sameTitle(work.title, found.title) : !work.year) return false;
  if (work.year && found.year && Math.abs(work.year - found.year) > 1) return false;
  const named = family(work.authors?.[0] ?? "");
  const first = letters(found.authors[0] ?? "");
  if (named && first && !first.includes(named)) return false;
  // Without a title, the key's name part must be the first author's: "duman1999" → Duman.
  if (!work.title) {
    const keyName = letters((work.key ?? "").replace(/\d.*$/, ""));
    return !!keyName && !!first && first.includes(keyName);
  }
  return true;
}

/** "Duman et al. (1999), “A molecular and cellular theory of depression”" from what the AI gave. */
function describe(work: WorkDetails) {
  const authors = work.authors ?? [];
  const who = authors.length ? `${authors[0].includes(",") ? authors[0].split(",")[0].trim() : authors[0].trim().split(/\s+/).pop()}${authors.length > 1 ? " et al." : ""}` : "";
  return [who && work.year ? `${who} (${work.year})` : who || (work.year ? String(work.year) : ""), work.title ? `“${work.title}”` : ""]
    .filter(Boolean).join(", ");
}

type Found = { raw: string; title: string; doi?: string; from: string } | { note: string };

/** A work found with a DOI, or why none was; `problem` also tells when the DOI the AI gave was someone else's. */
export type WorkLookup = (
  | { metadata: CitationMetadata; doi: string; from: string }
  | { metadata?: undefined }
) & {
  problem?: string;
  /** The DOI the AI gave, when CrossRef says it is another work (titled `title`). */
  mismatch?: { doi: string; title: string };
};

/**
 * The work the AI described, with a DOI: the DOI it gave when CrossRef says
 * that DOI is this work, else the OpenAlex hit for its title that matches its
 * title, first author and year.
 */
export async function lookUpWork(
  work: WorkDetails,
  source: Pick<DraftLibrary, "resolveDOI" | "searchTitle">,
  signal: AbortSignal,
  progress: (detail: string) => void = () => {},
): Promise<WorkLookup> {
  let problem: string | undefined;
  let mismatch: WorkLookup["mismatch"];
  if (work.doi) {
    progress(`Checking doi:${work.doi} with CrossRef`);
    try {
      const found = await source.resolveDOI(work.doi, signal);
      if (sameWork(work, found)) return { metadata: found, doi: found.doi || work.doi, from: `doi:${work.doi}` };
      problem = `the DOI the AI gave (${work.doi}) belongs to “${found.title}”`;
      mismatch = { doi: work.doi, title: found.title };
    } catch (error) {
      signal.throwIfAborted();
      problem = `doi:${work.doi} could not be checked (${error instanceof Error ? error.message : String(error)})`;
    }
  }
  if (work.title) {
    progress(`Looking up “${work.title.length > 60 ? `${work.title.slice(0, 57)}…` : work.title}”`);
    try {
      const hit = (await source.searchTitle(work.title, signal)).find(item => normalizeDoi(item.doi) && sameWork(work, item));
      if (hit) {
        const found = await source.resolveDOI(normalizeDoi(hit.doi), signal);
        if (sameWork(work, found)) return { metadata: found, doi: found.doi || normalizeDoi(hit.doi), from: "OpenAlex", ...(problem ? { problem } : {}), ...(mismatch ? { mismatch } : {}) };
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return { ...(problem ? { problem } : {}), ...(mismatch ? { mismatch } : {}) };
}

/** A work added to references.bib for a draft. */
export interface AddedWork { citekey: string; title: string; doi?: string; from: string }

/**
 * Settles the citations of a draft paragraph by paragraph. Keys already in
 * references.bib (any letter case) and keys the author wrote in the notes
 * stand; every other key is resolved once per draft.
 */
export class DraftCitations {
  readonly added: AddedWork[] = [];
  /** Keys that could not be added, with what the AI said about each. */
  readonly unresolved = new Map<string, string>();
  private library: Map<string, string>;
  private decided = new Map<string, string>();
  private others: Promise<Map<string, { entry: BibtexEntry; path: string }>> | null = null;

  constructor(
    private readonly source: DraftLibrary,
    bibtex: string,
    private readonly authorKeys: ReadonlySet<string>,
    private readonly signal: AbortSignal,
    private readonly progress: (detail: string) => void,
  ) {
    this.library = libraryKeys(bibtex);
  }

  /** Keys a drafted paragraph may cite as citation nodes. */
  get citekeys(): ReadonlySet<string> {
    return new Set([...this.library.values(), ...this.authorKeys]);
  }

  /** The paragraph with every cited key mapped to references.bib, adding what can be verified first. */
  async settle(text: string, works: CitedWork[]): Promise<string> {
    const keys = [...new Set(findCitations(text).flatMap(span => span.items.map(item => item.key)))];
    const pending: Array<{ key: string; raw: string; title: string; doi?: string; from: string }> = [];
    for (const key of keys) {
      const lower = key.toLowerCase();
      if (this.library.has(lower) || this.authorKeys.has(key) || this.decided.has(lower) || this.unresolved.has(key)) continue;
      const found = await this.find(key, works.find(work => work.key.toLowerCase() === lower));
      if ("note" in found) this.unresolved.set(key, found.note);
      else pending.push({ key, ...found });
    }
    if (pending.length) await this.commit(pending);
    return rewriteCitations(text, key => this.decided.get(key.toLowerCase()) ?? this.library.get(key.toLowerCase()) ?? key);
  }

  private otherEntries() {
    this.others ??= this.source.otherBibliographies().then((files) => {
      const entries = new Map<string, { entry: BibtexEntry; path: string }>();
      for (const file of files) {
        for (const entry of parseBibtexEntries(file.bibtex).entries) {
          if (!entries.has(entry.citekey.toLowerCase())) entries.set(entry.citekey.toLowerCase(), { entry, path: file.path });
        }
      }
      return entries;
    }).catch(() => new Map());
    return this.others;
  }

  private async find(key: string, work: CitedWork | undefined): Promise<Found> {
    const other = (await this.otherEntries()).get(key.toLowerCase());
    if (other) {
      const doi = normalizeDoi(other.entry.fields.doi);
      return { raw: other.entry.raw, title: (other.entry.fields.title ?? key).replace(/[{}]/g, ""), ...(doi ? { doi } : {}), from: other.path };
    }
    if (!work) return { note: "the AI gave no details of this work" };
    const found = await lookUpWork(work, this.source, this.signal, this.progress);
    if (found.metadata) return { raw: found.metadata.bibtex, title: found.metadata.title, doi: found.doi, from: found.from };
    return { note: [describe(work), found.problem || "no matching work with a DOI was found"].filter(Boolean).join("; ") };
  }

  /** Adds the found works to references.bib (reading it again once if it changed meanwhile). */
  private async commit(pending: Array<{ key: string; raw: string; title: string; doi?: string; from: string }>) {
    const failed = (item: (typeof pending)[number], why: string) =>
      this.unresolved.set(item.key, `“${item.title}”${item.doi ? `, doi:${item.doi}` : ""}; ${why}`);
    for (let attempt = 0; ; attempt++) {
      const current = await this.source.load().catch(() => null);
      if (current === null) {
        for (const item of pending) failed(item, "references.bib could not be read");
        return;
      }
      let next = current;
      const placed: Array<{ item: (typeof pending)[number]; citekey: string; changed: boolean }> = [];
      for (const item of pending) {
        try {
          const plan = buildBibtexEntryInsertionPlan(next, item.raw);
          next = plan.bibtex;
          placed.push({ item, citekey: plan.citekey, changed: plan.changed });
        } catch (error) {
          failed(item, error instanceof Error ? error.message : String(error));
        }
      }
      try {
        if (next !== current) {
          this.progress(`Adding ${placed.filter(entry => entry.changed).length} works to references.bib`);
          await this.source.save(next, current);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt === 0 && /changed/i.test(message)) continue;
        for (const { item } of placed) failed(item, `not added to references.bib (${message})`);
        return;
      }
      this.library = libraryKeys(next);
      for (const { item, citekey, changed } of placed) {
        this.decided.set(item.key.toLowerCase(), citekey);
        if (changed && !this.added.some(entry => entry.citekey === citekey)) {
          this.added.push({ citekey, title: item.title, ...(item.doi ? { doi: item.doi } : {}), from: item.from });
        }
      }
      return;
    }
  }
}

function libraryKeys(bibtex: string) {
  return new Map(parseBibtexEntries(bibtex).entries.map(entry => [entry.citekey.toLowerCase(), entry.citekey]));
}

const MAX_OTHER_BIBLIOGRAPHIES = 20;
const MAX_BIBLIOGRAPHY_BYTES = 5 * 1024 * 1024;

function flatten(nodes: FileNode[]): FileNode[] {
  return nodes.flatMap(node => node.isDirectory ? flatten(node.children ?? []) : [node]);
}

/** The project's references.bib, CrossRef and OpenAlex, and the other .bib files under the project. */
export async function projectDraftLibrary(projectPath: string): Promise<DraftLibrary> {
  const [{ fileSystem }, { citationClient }, { extensionEnabled }] = await Promise.all([
    import("../../fs/manager"), import("../../../plugins/bibliography/main/client"), import("../../extensions/runtime"),
  ]);
  const abortable = <T>(promise: Promise<T>, signal: AbortSignal) => new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason ?? new Error("Cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  // With Bibliography off references.bib is read-only, so nothing can be added to it.
  const extendable = () => extensionEnabled("scholarpen.bibliography");
  return {
    load: () => fileSystem.loadBibtex(projectPath),
    async save(bibtex, expected) {
      if (!extendable()) throw new Error("the Bibliography plugin is off");
      await fileSystem.saveBibliographyMaintenance(projectPath, bibtex, "ai-draft-citations", expected);
    },
    resolveDOI: (doi, signal) => extendable() ? abortable(citationClient.resolveDOI(doi), signal)
      : Promise.reject(new Error("the Bibliography plugin is off")),
    async searchTitle(title, signal) {
      const settings = await fileSystem.getSettings();
      return abortable(citationClient.searchOpenAlex(title, 5, settings.openAlexApiKey || undefined), signal);
    },
    async otherBibliographies() {
      const files = flatten(await fileSystem.listProjectFiles(projectPath, 0, Number.POSITIVE_INFINITY))
        .filter(file => /\.bib$/i.test(file.name) && (file.size ?? 0) <= MAX_BIBLIOGRAPHY_BYTES)
        .map(file => ({ file, path: relative(projectPath, file.path).split(sep).join("/") }))
        .filter(({ path }) => path !== "exports/references.bib")
        .sort((a, b) => a.path.localeCompare(b.path))
        .slice(0, MAX_OTHER_BIBLIOGRAPHIES);
      const read: Array<{ path: string; bibtex: string }> = [];
      for (const { file, path } of files) {
        try { read.push({ path, bibtex: await fileSystem.readTextFile(file.path) }); } catch { /* unreadable: skipped */ }
      }
      return read;
    },
  };
}
