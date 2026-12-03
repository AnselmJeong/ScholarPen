/** Persisted with the assistant message so results survive reopening a chat. */
export const CITATION_CHECK_MARKER = "[ScholarPen Citation Check v1]\n";
/** More citations than this in one selection are reported, not checked. */
export const MAX_CHECKED_CITATIONS = 12;

export type CitationCheckVerdict =
  | "supported" | "partial" | "overclaim" | "contradicted" | "unsupported" | "unverifiable"
  /** The sentence attributes nothing to the work that reading it could confirm (an evaluation, a pointer). */
  | "not-checkable";
/** Verdict on one claim a sentence attributes to a work. */
export type CitationPointVerdict = "supported" | "partial" | "overclaim" | "contradicted" | "unsupported" | "unverifiable";
export type CitationCheckIssue =
  | "overgeneralization" | "causal-language" | "population" | "certainty"
  | "secondary-source" | "wrong-detail" | "off-topic" | "other";
/** What the judgment rests on: passages of the original PDF, its OpenAlex abstract, or nothing. */
export type CitationSourceBasis = "fulltext" | "abstract" | "none";
/** For a PDF: whether the judge read the whole paper or passages retrieved for the claims. */
export type CitationSourceCoverage = "whole" | "passages";

export const CITATION_CHECK_VERDICTS: readonly CitationCheckVerdict[] =
  ["supported", "partial", "overclaim", "contradicted", "unsupported", "unverifiable", "not-checkable"];
export const CITATION_POINT_VERDICTS: readonly CitationPointVerdict[] =
  ["supported", "partial", "overclaim", "contradicted", "unsupported", "unverifiable"];
export const CITATION_CHECK_ISSUES: readonly CitationCheckIssue[] =
  ["overgeneralization", "causal-language", "population", "certainty", "secondary-source", "wrong-detail", "off-topic", "other"];

export interface CitationCheckQuote {
  text: string;
  /** PDF page of the quoted passage; null for an abstract. */
  page: number | null;
  /**
   * Position of the sentence in the source text the judge read ("12.3": passage
   * 12, sentence 3; "A.2": the abstract's second sentence). The judge names
   * evidence by tag and the app copies the text, so a quote cannot be invented.
   * Absent in results made before tags.
   */
  tag?: string;
}

/** One claim a citing sentence attributes to the cited work. */
export interface CitationClaimPoint {
  /** Standalone, with its qualifiers, in the language of the sentence. */
  text: string;
  /** Reading the cited work alone could confirm it (not an evaluation, not about other works). */
  checkable: boolean;
  /** The sentence clearly attributes it to this work, not possibly to another one. */
  attributed: boolean;
  /** Absent when the claim was not judged (not checkable or not clearly attributed). */
  verdict?: CitationPointVerdict;
  evidence?: CitationCheckQuote[];
}

export interface CitationCheckFinding {
  citekey: string;
  /** The manuscript sentence with its citation markers removed. */
  sentence: string;
  coCited: string[];
  title: string | null;
  authors: string | null;
  year: string | null;
  doi: string | null;
  basis: CitationSourceBasis;
  pdfRelpath: string | null;
  verdict: CitationCheckVerdict;
  issue: CitationCheckIssue | null;
  reason: string;
  quotes: CitationCheckQuote[];
  suggestion: string | null;
  retracted: boolean;
  /** The claims the sentence attributes to the work, each judged on its own. */
  points?: CitationClaimPoint[];
  coverage?: CitationSourceCoverage;
  /** Paragraph of the audited document that holds the sentence. */
  blockId?: string;
  /** The sentence as written, citations as [@key]: finds it again in the editor. */
  rawSentence?: string;
}

export interface CitationCheckResult {
  /** 2 adds claim points and sentence tags; version 1 results still render. */
  version: 1 | 2;
  requestId: string;
  selectedText: string;
  findings: CitationCheckFinding[];
  notices: string[];
  /** Protected rewrite applying the suggestions; staged as a tracked change on request. */
  revision: string | null;
}

export interface CitationInstance {
  citekey: string;
  /** Sentence without citation markers, for display. */
  sentence: string;
  /** The sentence as written, with its own citations as [@key]. */
  raw: string;
  /** Sentence for the judge: [★] marks this citation, [other citation] the rest. */
  markedSentence: string;
  /** The sentence before, to resolve references such as "this effect". */
  context: string;
  coCited: string[];
}

const GROUP = /\[@[^\]\n]+\](?:[ \t,;]*\[@[^\]\n]+\])*/g;
const KEY = /(?:^|[[;,\s])@([^\s;,\]]+)/g;
// Period-final abbreviations that do not end a sentence.
const ABBREVIATION = /(?:\bet al|\be\.g|\bi\.e|\bvs|\bcf|\bfig|\bfigs|\beq|\bno|\bvol|\bpp?|\bca|\bapprox|\bDr|\bProf|\bSt|\b[A-Z])\.$/i;

function citekeysOf(group: string): string[] {
  return [...group.matchAll(KEY)].map(match => match[1]).filter(Boolean);
}

/** Sentence-final positions (just past the terminator) in text whose citations are blanked out. */
function sentenceEnds(masked: string): number[] {
  const ends: number[] = [];
  for (const match of masked.matchAll(/[.!?。]["'”’)\]]*(?=\s|$)|\n+/g)) {
    const end = match.index! + match[0].length;
    if (match[0][0] === "." && ABBREVIATION.test(masked.slice(Math.max(0, match.index! - 8), match.index! + 1))) continue;
    ends.push(end);
  }
  if (!ends.length || ends.at(-1)! < masked.length) ends.push(masked.length);
  return ends;
}

function clean(text: string): string {
  return text.replace(GROUP, " ").replace(/\s+/g, " ").replace(/\s+([.,;:!?。])/g, "$1").trim();
}

/**
 * Pairs every citation in a passage (citations shown as `[@key]`, `[@a; @b]` or
 * adjacent groups) with the sentence it supports. A citation placed right after a
 * sentence's full stop belongs to that sentence, as authors often write
 * "… was observed. [@key] Next sentence".
 */
export function extractCitationInstances(text: string): CitationInstance[] {
  const groups = [...text.matchAll(GROUP)].map(match => ({
    start: match.index!, end: match.index! + match[0].length, keys: citekeysOf(match[0]),
  })).filter(group => group.keys.length);
  if (!groups.length) return [];
  let masked = text;
  for (const group of groups) masked = masked.slice(0, group.start) + " ".repeat(group.end - group.start) + masked.slice(group.end);
  const ends = sentenceEnds(masked);
  const spans = ends.map((end, index) => ({ from: index > 0 ? ends[index - 1] : 0, to: end }));
  const sentenceOf = (group: { start: number; end: number }) => {
    let index = ends.findIndex(end => end > group.start);
    if (index < 0) index = ends.length - 1;
    // Only whitespace between the last full stop and the citation: it closes that sentence.
    if (index > 0 && !masked.slice(spans[index].from, group.start).trim()) {
      index -= 1;
      while (index > 0 && !masked.slice(spans[index].from, spans[index].to).trim()) index -= 1;
    }
    return index;
  };
  const assigned = groups.map(group => ({ ...group, sentence: sentenceOf(group) }));
  const instances: CitationInstance[] = [];
  const seen = new Set<string>();
  for (const group of assigned) {
    const span = spans[group.sentence];
    // A citation after the full stop sits outside the sentence span; extend over it.
    const sameSentence = assigned.filter(other => other.sentence === group.sentence);
    const to = Math.max(span.to, ...sameSentence.map(other => other.end));
    const sentence = clean(text.slice(span.from, to));
    if (!sentence.replace(/[\p{P}\s]/gu, "")) continue;
    // The sentence as written starts after any citation that closes the sentence before it.
    const from = Math.max(span.from, ...assigned
      .filter(other => other.sentence < group.sentence && other.start >= span.from && other.end <= to)
      .map(other => other.end));
    const raw = text.slice(from, to).replace(/\s+/g, " ").trim();
    const previous = group.sentence > 0 ? clean(text.slice(spans[group.sentence - 1].from, spans[group.sentence - 1].to)) : "";
    for (const citekey of group.keys) {
      const identity = `${citekey}\u0000${sentence}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      let marked = "";
      let cursor = span.from;
      // The previous sentence's trailing citation can sit inside this span: drop it.
      for (const other of assigned.filter(item => item.start >= span.from && item.end <= to)) {
        marked += text.slice(cursor, other.start);
        const others = other.keys.filter(key => key !== citekey).length;
        if (other.sentence === group.sentence) {
          marked += other === group ? (others ? `[★ + ${others} other citation${others > 1 ? "s" : ""}]` : "[★]") : "[other citation]";
        }
        cursor = other.end;
      }
      marked += text.slice(cursor, to);
      instances.push({
        citekey,
        sentence,
        raw,
        markedSentence: marked.replace(/\s+/g, " ").trim(),
        context: previous,
        coCited: [...new Set(sameSentence.flatMap(other => other.keys))].filter(key => key !== citekey),
      });
    }
  }
  return instances;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function nullableString(value: unknown): boolean { return value === null || typeof value === "string"; }
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

export function serializeCitationCheckResult(result: CitationCheckResult): string {
  return `\n\n${CITATION_CHECK_MARKER}${JSON.stringify(result)}`;
}

function isQuote(value: unknown): boolean {
  return record(value) && typeof value.text === "string" && (value.page === null || typeof value.page === "number") &&
    (value.tag === undefined || typeof value.tag === "string");
}

function isPoint(value: unknown): boolean {
  return record(value) && typeof value.text === "string" && typeof value.checkable === "boolean" && typeof value.attributed === "boolean" &&
    (value.verdict === undefined || CITATION_POINT_VERDICTS.includes(value.verdict as CitationPointVerdict)) &&
    (value.evidence === undefined || (Array.isArray(value.evidence) && value.evidence.every(isQuote)));
}

/** A finding as saved in a chat message or an audit report. */
export function isCitationCheckFinding(item: unknown): item is CitationCheckFinding {
  return record(item) && typeof item.citekey === "string" && typeof item.sentence === "string" && strings(item.coCited) &&
    [item.title, item.authors, item.year, item.doi, item.pdfRelpath, item.suggestion].every(nullableString) &&
    ["fulltext", "abstract", "none"].includes(String(item.basis)) &&
    CITATION_CHECK_VERDICTS.includes(item.verdict as CitationCheckVerdict) &&
    (item.issue === null || CITATION_CHECK_ISSUES.includes(item.issue as CitationCheckIssue)) &&
    typeof item.reason === "string" && typeof item.retracted === "boolean" &&
    Array.isArray(item.quotes) && item.quotes.every(isQuote) &&
    (item.points === undefined || (Array.isArray(item.points) && item.points.every(isPoint))) &&
    (item.coverage === undefined || item.coverage === "whole" || item.coverage === "passages") &&
    (item.blockId === undefined || typeof item.blockId === "string") &&
    (item.rawSentence === undefined || typeof item.rawSentence === "string");
}

/** Validate saved text before rendering it as an interactive result. */
export function parseCitationCheckResult(text: string): CitationCheckResult | null {
  const index = text.indexOf(CITATION_CHECK_MARKER);
  if (index < 0) return null;
  try {
    const value: unknown = JSON.parse(text.slice(index + CITATION_CHECK_MARKER.length));
    if (!record(value) || (value.version !== 1 && value.version !== 2) || typeof value.requestId !== "string" || typeof value.selectedText !== "string" ||
      !strings(value.notices) || !Array.isArray(value.findings) || !nullableString(value.revision)) return null;
    if (!value.findings.every(isCitationCheckFinding)) return null;
    return value as unknown as CitationCheckResult; // The persisted shape was checked above.
  } catch { return null; }
}

export const VERDICT_LABELS: Record<CitationCheckVerdict, string> = {
  supported: "지지됨",
  partial: "부분 지지",
  overclaim: "과장",
  contradicted: "원문과 반대",
  unsupported: "원문에 근거 없음",
  unverifiable: "확인 불가",
  "not-checkable": "확인 대상 아님",
};

export const POINT_VERDICT_LABELS: Record<CitationPointVerdict, string> = {
  supported: "지지됨",
  partial: "일부만 지지",
  overclaim: "과장",
  contradicted: "원문과 반대",
  unsupported: "근거 없음",
  unverifiable: "확인 불가",
};

/** Identifies a finding across runs: the same work cited by the same sentence of the same paragraph. */
export function citationFindingKey(finding: Pick<CitationCheckFinding, "citekey" | "sentence" | "blockId">): string {
  return `${finding.citekey}\u0000${finding.blockId ?? ""}\u0000${finding.sentence}`;
}

/**
 * What the author saw when marking a finding as reviewed. A mark counts only
 * while the finding still has this fingerprint: a new verdict, a source now
 * read in full, or a changed claim asks for review again.
 */
export function citationFindingFingerprint(finding: Pick<CitationCheckFinding, "verdict" | "basis" | "points">): string {
  return JSON.stringify([finding.verdict, finding.basis, (finding.points ?? []).map(point => [point.text, point.verdict ?? null])]);
}

export const ISSUE_LABELS: Record<CitationCheckIssue, string> = {
  "overgeneralization": "과잉 일반화",
  "causal-language": "연관성을 인과로 서술",
  "population": "대상·모델의 확대 적용",
  "certainty": "확실성 과장",
  "secondary-source": "2차 인용·리뷰를 1차 근거처럼 인용",
  "wrong-detail": "세부 내용 불일치",
  "off-topic": "주제와 무관한 인용",
  "other": "기타",
};

/** Abstract-only absence is weaker evidence than absence from the paper's passages. */
export function verdictLabel(finding: Pick<CitationCheckFinding, "verdict" | "basis">): string {
  if (finding.verdict === "unsupported" && finding.basis === "abstract") return "초록에서 확인 안 됨";
  return VERDICT_LABELS[finding.verdict];
}

export function isCitationProblem(finding: Pick<CitationCheckFinding, "verdict">): boolean {
  return ["partial", "overclaim", "contradicted", "unsupported"].includes(finding.verdict);
}

export function citationCheckResultText(result: CitationCheckResult): string {
  return [
    "Check Citations", ...result.notices,
    ...result.findings.map(finding => [
      `[@${finding.citekey}] ${verdictLabel(finding)} · ${finding.basis === "fulltext" ? "원문 확인" : finding.basis === "abstract" ? "초록만 확인" : "원문 없음"}`,
      `문장: ${finding.sentence}`,
      finding.issue ? `유형: ${ISSUE_LABELS[finding.issue]}` : "",
      ...(finding.points ?? []).map(point => `주장: ${point.text} — ${point.verdict ? POINT_VERDICT_LABELS[point.verdict] : "확인 대상 아님"}`),
      finding.reason ? `이유: ${finding.reason}` : "",
      ...finding.quotes.map(quote => `원문${quote.page ? ` (p. ${quote.page})` : ""}: “${quote.text}”`),
      finding.suggestion ? `개선안: ${finding.suggestion}` : "",
    ].filter(Boolean).join("\n")),
  ].join("\n\n");
}
