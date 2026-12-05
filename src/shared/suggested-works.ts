/**
 * Literature the Assistant suggests in chat. The model names each work it
 * recommends and lists them after its answer; ScholarPen looks every one up
 * (CrossRef, OpenAlex) and shows it under the answer with a verified DOI, so a
 * DOI the model remembered wrongly never reaches the author unchecked.
 */

/** A work as the model described it. */
export interface SuggestedWork {
  title: string;
  authors?: string[];
  year?: number;
  doi?: string;
}

/** Most works one answer is checked for. */
export const MAX_SUGGESTED_WORKS = 12;

export const SUGGESTED_WORKS_PROTOCOL = [
  "Literature you suggest:",
  "- Whenever your reply names or recommends a scholarly work that the manuscript does not already cite as [@key] (a paper, book, chapter or review the author could read or cite), write it in the prose with its authors, year and title.",
  "- At the very end of the reply, list every such work once as JSON inside <suggested_works></suggested_works>: "
    + '[{"title":"the exact title","authors":["Family, Given"],"year":2006,"doi":"10.…"}]. '
    + "ScholarPen looks each work up in CrossRef and OpenAlex and shows it under your reply with its verified DOI, so the author always gets the DOI.",
  "- Give a doi (in the prose or the list) only when it appears in the sources you were given; never write one from memory, because a remembered DOI is often wrong. The title, authors and year matter most.",
  "- Leave the list out when you name no new work. Works the manuscript already cites as [@key] do not belong in it.",
].join("\n");

const OPEN_TAG = "<suggested_works>";
const BLOCK = /<suggested_works>([\s\S]*?)(?:<\/suggested_works>|$)/gi;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function bareDoi(value: string) {
  return value.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "").trim();
}

function parseWorks(body: string): SuggestedWork[] {
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(body.slice(start, end + 1)); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item): SuggestedWork[] => {
    if (!record(item) || typeof item.title !== "string" || !item.title.trim()) return [];
    const authors = Array.isArray(item.authors)
      ? item.authors.filter((name): name is string => typeof name === "string" && !!name.trim())
      : typeof item.authors === "string" && item.authors.trim() ? [item.authors] : [];
    const year = typeof item.year === "number" ? item.year
      : typeof item.year === "string" && /^\d{4}$/.test(item.year.trim()) ? Number(item.year) : undefined;
    const doi = typeof item.doi === "string" ? bareDoi(item.doi) : "";
    return [{
      title: item.title.replace(/\s+/g, " ").trim(),
      ...(authors.length ? { authors } : {}),
      ...(year ? { year } : {}),
      ...(/^10\.\d{4,9}\//.test(doi) ? { doi } : {}),
    }];
  });
}

/** The works an answer listed, once each (by title), at most MAX_SUGGESTED_WORKS. */
export function extractSuggestedWorks(answer: string): SuggestedWork[] {
  const works: SuggestedWork[] = [];
  const seen = new Set<string>();
  for (const match of answer.matchAll(BLOCK)) {
    for (const work of parseWorks(match[1])) {
      const key = work.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      if (seen.has(key)) continue;
      seen.add(key);
      works.push(work);
    }
  }
  return works.slice(0, MAX_SUGGESTED_WORKS);
}

/**
 * The answer as the chat shows it: the list is for ScholarPen, not the reader.
 * While streaming, a list still being written (or its opening tag) is hidden too.
 */
export function hideSuggestedWorks(text: string, streaming = true): string {
  let shown = text.replace(BLOCK, "");
  if (streaming) {
    const tail = shown.lastIndexOf("<");
    if (tail >= 0 && tail > shown.length - OPEN_TAG.length && OPEN_TAG.startsWith(shown.slice(tail).toLowerCase())) shown = shown.slice(0, tail);
  }
  return shown === text ? text : shown.replace(/\s+$/, "");
}
