import type { CitationCheckQuote } from "../../shared/citation-check";
import { splitSentences } from "./pdf-text";

/*
 * Source text with every sentence tagged, after the citation_checker skill
 * (Google, Apache-2.0): the judge names its evidence by tag and the app copies
 * the tagged text, so evidence cannot be invented or misquoted, and the exact
 * sentence can be shown in the PDF. Tags follow a passage's position in the
 * paper ("12.3": passage 12, sentence 3), so they are the same whether the
 * judge reads the whole paper or a few retrieved passages.
 */

/** One indexed passage of a PDF. */
export interface SourcePassage {
  /** Zero-based position of the passage in its PDF. */
  ordinal: number;
  page: number;
  content: string;
}

export interface TaggedSource {
  /** What the judge reads. */
  text: string;
  /** Each sentence tag ("12.3", "A.2") and passage tag ("12", "A") with the text it names. */
  tags: Map<string, { text: string; page: number | null }>;
}

const MAX_EVIDENCE_PER_CLAIM = 4;

/**
 * Tags passages sentence by sentence. Passages overlap by one sentence; when
 * the judge reads the whole paper that sentence is printed once, but its tag
 * in the later passage still resolves.
 */
export function tagPassages(passages: readonly SourcePassage[], options: { whole: boolean }): TaggedSource {
  const tags: TaggedSource["tags"] = new Map();
  const blocks: string[] = [];
  const ordered = [...passages].sort((a, b) => a.ordinal - b.ordinal);
  let previous: { ordinal: number; last: string } | null = null;
  for (const passage of ordered) {
    const n = passage.ordinal + 1;
    const sentences = splitSentences(passage.content.replace(/\s+/g, " ").trim());
    if (!sentences.length) continue;
    tags.set(String(n), { text: sentences.join(" "), page: passage.page });
    const lines: string[] = [];
    sentences.forEach((sentence, index) => {
      const tag = `${n}.${index + 1}`;
      tags.set(tag, { text: sentence, page: passage.page });
      const repeated = options.whole && index === 0 && previous?.ordinal === passage.ordinal - 1 && previous.last === sentence;
      if (!repeated) lines.push(`[${tag}] ${sentence}`);
    });
    previous = { ordinal: passage.ordinal, last: sentences.at(-1)! };
    if (lines.length) blocks.push(`<passage n="${n}" page="${passage.page}">\n${lines.join("\n")}\n</passage>`);
  }
  return { text: blocks.join("\n"), tags };
}

/** An OpenAlex abstract, tagged A.1, A.2, … */
export function tagAbstract(abstract: string): TaggedSource {
  const sentences = splitSentences(abstract.replace(/\s+/g, " ").trim());
  const tags: TaggedSource["tags"] = new Map([["A", { text: sentences.join(" "), page: null }]]);
  const lines = sentences.map((sentence, index) => {
    tags.set(`A.${index + 1}`, { text: sentence, page: null });
    return `[A.${index + 1}] ${sentence}`;
  });
  return { text: `<abstract>\n${lines.join("\n")}\n</abstract>`, tags };
}

/** "[12.3]", "P12.3", "12.3" and "a.2" all name a tag; anything else does not. */
export function normalizeTag(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim().replace(/^\[|\]$/g, "").replace(/^p(?=\d)/i, "").trim();
  const match = text.match(/^(\d+|a)(?:\.(\d+))?$/i);
  if (!match) return null;
  const head = match[1].toUpperCase();
  return match[2] ? `${head}.${Number(match[2])}` : head === "A" ? "A" : String(Number(head));
}

/** The tagged text the judge pointed to, in its order, without repeats or unknown tags. */
export function resolveEvidence(values: readonly unknown[], source: TaggedSource): CitationCheckQuote[] {
  const evidence: CitationCheckQuote[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const tag = normalizeTag(value);
    if (!tag || seen.has(tag)) continue;
    const found = source.tags.get(tag);
    if (!found) continue;
    seen.add(tag);
    evidence.push({ text: found.text, page: found.page, tag });
    if (evidence.length >= MAX_EVIDENCE_PER_CLAIM) break;
  }
  return evidence;
}

/** Characters of tagged text the whole paper takes, for the full-text budget. */
export function passagesLength(passages: readonly SourcePassage[]): number {
  return passages.reduce((sum, passage) => sum + passage.content.length + 12, 0);
}
