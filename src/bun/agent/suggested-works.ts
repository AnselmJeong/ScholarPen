import type { CitationMetadata } from "../../shared/rpc-types";
import { normalizeDoi, parseBibtexEntries } from "../../shared/bibtex-utils";
import { extractSuggestedWorks, type SuggestedWork } from "../../shared/suggested-works";
import { lookUpWork, type DraftLibrary } from "../collab/agent/draft-citations";

/** A suggested work after the lookup: found with its DOI, or not, and whether the library already has it. */
export interface CheckedWork {
  work: SuggestedWork;
  found?: CitationMetadata;
  doi?: string;
  /** The DOI the AI gave, when it belongs to another work. */
  mismatch?: { doi: string; title: string };
  /** Citekey of the references.bib entry with this DOI. */
  libraryKey?: string;
  /** The lookup itself failed (network, time limit), so nothing is known. */
  unchecked?: boolean;
}

type WorkSource = Pick<DraftLibrary, "resolveDOI" | "searchTitle">;

/** How long one answer's works may be looked up before the rest are reported unchecked. */
const LOOKUP_BUDGET_MS = 45_000;
const PARALLEL_LOOKUPS = 3;

/** Stops waiting when the signal fires, even for a lookup that ignores it. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function libraryDois(bibtex: string | null | undefined) {
  const keys = new Map<string, string>();
  if (!bibtex) return keys;
  for (const entry of parseBibtexEntries(bibtex).entries) {
    const doi = normalizeDoi(entry.fields.doi).toLowerCase();
    if (doi && !keys.has(doi)) keys.set(doi, entry.citekey);
  }
  return keys;
}

/** Looks every work up (a few at a time, within a time budget); the author's cancel still stops it. */
export async function checkSuggestedWorks(
  works: SuggestedWork[],
  source: WorkSource,
  signal: AbortSignal,
  bibtex?: string | null,
  budgetMs = LOOKUP_BUDGET_MS,
): Promise<CheckedWork[]> {
  const library = libraryDois(bibtex);
  const budget = AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]);
  const results: CheckedWork[] = new Array(works.length);
  let next = 0;
  const worker = async () => {
    while (next < works.length) {
      const index = next++;
      const work = works[index];
      try {
        const found = await untilAborted(lookUpWork(work, source, budget), budget);
        const doi = found.metadata ? found.doi : undefined;
        const libraryKey = doi ? library.get(normalizeDoi(doi).toLowerCase()) : undefined;
        results[index] = {
          work,
          ...(found.metadata ? { found: found.metadata, doi } : {}),
          ...(found.mismatch ? { mismatch: found.mismatch } : {}),
          ...(libraryKey ? { libraryKey } : {}),
        };
      } catch (error) {
        signal.throwIfAborted();
        results[index] = { work, unchecked: true };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_LOOKUPS, works.length) }, worker));
  return results;
}

function escapeMarkdown(text: string) {
  return text.replace(/[\\`*_~[\]$<>|#]/g, "\\$&");
}

function authorList(authors: string[], lang: "ko" | "en") {
  const names = authors.map(name => name.trim()).filter(Boolean);
  if (!names.length) return "";
  const shown = names.slice(0, 3).join("; ");
  return names.length > 3 ? `${shown} ${lang === "ko" ? "외" : "et al."}` : shown;
}

function describeFound(found: CitationMetadata, doi: string, lang: "ko" | "en") {
  const who = authorList(found.authors, lang);
  const parts = [
    `${who ? `${escapeMarkdown(who)} ` : ""}${found.year ? `(${found.year}). ` : ""}${escapeMarkdown(found.title)}.`,
    found.journal ? ` *${escapeMarkdown(found.journal)}*.` : "",
    ` DOI: [${escapeMarkdown(doi)}](<https://doi.org/${doi}>)`,
  ];
  return parts.join("");
}

function describeClaimed(work: SuggestedWork, lang: "ko" | "en") {
  const who = authorList(work.authors ?? [], lang);
  return `${who ? `${escapeMarkdown(who)} ` : ""}${work.year ? `(${work.year}). ` : ""}${escapeMarkdown(work.title)}.`;
}

/** The list shown under the answer: every suggested work with its verified DOI, or why it has none. */
export function formatCheckedWorks(checked: CheckedWork[], lang: "ko" | "en"): string {
  if (!checked.length) return "";
  const ko = lang === "ko";
  const lines = [ko ? "### 제시한 문헌의 DOI" : "### DOIs of the suggested works",
    ko ? "*CrossRef와 OpenAlex에서 확인했습니다.*" : "*Checked with CrossRef and OpenAlex.*", ""];
  checked.forEach((item, index) => {
    const number = `${index + 1}.`;
    if (item.found && item.doi) {
      lines.push(`${number} ${describeFound(item.found, item.doi, lang)}`);
      if (item.libraryKey) lines.push(`   - ${ko ? "references.bib에 이미 있습니다" : "Already in references.bib"}: \`@${item.libraryKey}\``);
    } else {
      const why = item.unchecked
        ? ko ? "조회하지 못해 DOI를 확인하지 못했습니다." : "Could not be looked up, so no DOI was verified."
        : ko ? "일치하는 문헌을 찾지 못해 DOI를 붙이지 못했습니다. 실제로 있는 문헌인지 확인해 주세요." : "No matching work was found, so it has no verified DOI. Check that it exists.";
      lines.push(`${number} ${describeClaimed(item.work, lang)} — ${why}`);
    }
    if (item.mismatch) {
      lines.push(ko
        ? `   - 답변에 적힌 DOI ${escapeMarkdown(item.mismatch.doi)}는 다른 문헌(“${escapeMarkdown(item.mismatch.title)}”)의 것입니다.`
        : `   - The DOI given in the answer, ${escapeMarkdown(item.mismatch.doi)}, belongs to another work (“${escapeMarkdown(item.mismatch.title)}”).`);
    }
  });
  return lines.join("\n");
}

/**
 * What follows a finished chat answer: a closing tag when the model left its
 * list open (the chat would otherwise hide everything after it), then the
 * checked list. Empty when the answer suggested no work.
 */
export async function suggestedWorksAppendix(
  answer: string,
  options: { lang: "ko" | "en"; source: WorkSource; signal: AbortSignal; bibtex?: () => Promise<string | null>; budgetMs?: number },
): Promise<string> {
  const open = answer.lastIndexOf("<suggested_works>");
  const close = open >= 0 && !answer.includes("</suggested_works>", open) ? "</suggested_works>" : "";
  const works = extractSuggestedWorks(answer);
  if (!works.length) return close;
  const bibtex = await options.bibtex?.().catch(() => null);
  const checked = await checkSuggestedWorks(works, options.source, options.signal, bibtex, options.budgetMs);
  return `${close}\n\n${formatCheckedWorks(checked, options.lang)}\n`;
}
