import { inlineText, shortParagraphIds } from "./manuscript-text";

/**
 * Paragraph ids in Assistant answers. The Assistant sees each paragraph after
 * an id like `[¶3f2a9c1e]` so it can target edits; it is told never to write
 * one in prose, but a model that does anyway must not leave the author
 * reading codes. The chat turns each leaked id into a link labelled with the
 * paragraph's opening words that jumps to it.
 */

/** A leaked id: `¶3f2a9c1e`, `[¶3f2a9c1e]`, with Markdown escapes or backticks around it. */
const LEAKED_ID = /`?\\?\[?¶\s?([A-Za-z0-9]{8,40})\\?\]?`?/g;

/** href of a paragraph link in rendered answers. */
export const PARAGRAPH_LINK_PREFIX = "scholarpen-paragraph:";

/** A paragraph an id names, as the chat labels it. */
export interface ParagraphReference {
  blockId: string;
  text: string;
  isHeading: boolean;
  /** The heading of the section it is in, if any. */
  section?: string;
}

/** A paragraph in an open document that an Assistant answer points to. */
export type ParagraphTarget = ParagraphReference & { path: string };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Every paragraph and heading of a document by the ids the Assistant may write (short and full). */
export function paragraphReferences(blocks: unknown): Map<string, ParagraphReference> {
  const short = shortParagraphIds(blocks);
  const references = new Map<string, ParagraphReference>();
  let section: string | undefined;
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const block of list) {
      if (!record(block) || typeof block.id !== "string") continue;
      if (Array.isArray(block.content)) {
        const text = inlineText(block.content).replace(/\s+/g, " ").trim();
        const isHeading = block.type === "heading";
        if (text) {
          const reference = { blockId: block.id, text, isHeading, ...(section && !isHeading ? { section } : {}) };
          const tag = short.get(block.id);
          if (tag) references.set(tag, reference);
          references.set(block.id.replace(/[^A-Za-z0-9]/g, ""), reference);
        }
        if (isHeading && text) section = text;
      }
      walk(block.children);
    }
  };
  walk(blocks);
  return references;
}

/** Opening words of a paragraph (or a whole short heading) in quotes. */
export function paragraphReferenceLabel(reference: ParagraphReference): string {
  const limit = reference.isHeading ? 48 : 28;
  if (reference.text.length <= limit) return `“${reference.text}”`;
  const cut = reference.text.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `“${(space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…”`;
}

/** Hover text: section and the paragraph's start. */
export function paragraphReferenceTitle(reference: ParagraphReference): string {
  const start = reference.text.length > 160 ? `${reference.text.slice(0, 159)}…` : reference.text;
  return reference.section ? `${reference.section} — ${start}` : start;
}

/** Answer Markdown with every leaked id as a paragraph link; fenced code stays as written. */
export function linkParagraphReferences(markdown: string): string {
  if (!markdown.includes("¶")) return markdown;
  return markdown.split(/(```[\s\S]*?(?:```|$))/).map((part, index) => index % 2
    ? part
    : part.replace(LEAKED_ID, (_whole, id: string) => `[¶${id}](${PARAGRAPH_LINK_PREFIX}${id})`)).join("");
}

/** Plain text for copying: each leaked id as its paragraph's label, or a neutral word when it is unknown. */
export function plainParagraphReferences(text: string, resolve: (id: string) => ParagraphReference | null, lang: "ko" | "en" = "ko"): string {
  if (!text.includes("¶")) return text;
  return text.replace(LEAKED_ID, (_whole, id: string) => {
    const reference = resolve(id);
    return reference ? paragraphReferenceLabel(reference) : lang === "ko" ? "해당 단락" : "that paragraph";
  });
}
