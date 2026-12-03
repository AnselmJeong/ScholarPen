import React from "react";
import {
  ISSUE_LABELS, POINT_VERDICT_LABELS, isCitationProblem, verdictLabel,
  type CitationCheckFinding, type CitationCheckQuote, type CitationClaimPoint, type CitationPointVerdict,
  type CitationSourceBasis, type CitationSourceCoverage,
} from "@shared/citation-check";
import type { ProjectFileReference } from "@shared/project-file-reference";
import { cn } from "@/lib/utils";
import { Badge } from "@astryxdesign/core/Badge";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Link } from "@astryxdesign/core/Link";

type Tone = "success" | "neutral" | "warning" | "error";

export function verdictTone(finding: Pick<CitationCheckFinding, "verdict" | "basis">): Tone {
  if (finding.verdict === "supported") return "success";
  if (finding.verdict === "unverifiable" || finding.verdict === "not-checkable") return "neutral";
  if (finding.verdict === "unsupported" && finding.basis === "abstract") return "warning";
  return "error";
}

function pointTone(verdict: CitationPointVerdict, basis: CitationSourceBasis): Tone {
  return verdictTone({ verdict, basis });
}

export function BasisBadge({ basis, coverage }: { basis: CitationSourceBasis; coverage?: CitationSourceCoverage }) {
  if (basis === "fulltext") {
    const [label, title] = coverage === "whole"
      ? ["원문 PDF 전체", "resources/의 원문 PDF 전체를 읽고 판단했습니다."]
      : coverage === "passages"
        ? ["원문 PDF 일부", "원문 PDF가 길어 주장과 관련된 단락을 찾아 판단했습니다."]
        : ["원문 PDF 확인", "resources/의 원문 PDF에서 관련 단락을 찾아 판단했습니다."];
    return <span title={title}><Badge variant="info" label={label} /></span>;
  }
  if (basis === "abstract") {
    return <span title="원문 PDF가 없어 OpenAlex 초록만으로 판단했습니다. 본문에만 있는 내용은 확인하지 못합니다."><Badge variant="warning" label="초록만 확인 · 확실성 낮음" /></span>;
  }
  return <Badge label="원문·초록 없음" />;
}

/** Why a claim was not judged. */
function skippedReason(point: CitationClaimPoint): string {
  if (!point.checkable) return "원문으로 확인할 수 있는 내용이 아님 (평가·일반 진술)";
  return "이 문헌의 내용인지 분명하지 않음";
}

export interface CitationFindingCardProps {
  finding: CitationCheckFinding;
  /** Opens the cited PDF, at a page and with passages highlighted. */
  onOpenProjectSource?: (reference: ProjectFileReference) => void;
  /** Shows the sentence in the manuscript. */
  onLocate?: (finding: CitationCheckFinding) => void;
  reviewed?: boolean;
  onReviewedChange?: (reviewed: boolean) => void;
  /** Leave out the cited work's line (a list already grouped by work). */
  hideWork?: boolean;
}

/**
 * One checked citation: the claims the sentence attributes to the work, each
 * with its verdict and the source sentences it rests on. Clicking a claim shows
 * the sentence in the manuscript and its evidence highlighted in the PDF.
 */
export function CitationFindingCard({ finding, onOpenProjectSource, onLocate, reviewed, onReviewedChange, hideWork }: CitationFindingCardProps) {
  const problem = isCitationProblem(finding);
  const canOpen = Boolean(finding.pdfRelpath && onOpenProjectSource);
  const openPdf = (quotes: readonly CitationCheckQuote[]) => {
    if (!finding.pdfRelpath || !onOpenProjectSource) return;
    const page = quotes.find(quote => quote.page !== null)?.page ?? undefined;
    const highlights = quotes.filter(quote => quote.page === (page ?? null)).map(quote => quote.text);
    onOpenProjectSource({ relativePath: finding.pdfRelpath, page, ...(highlights.length ? { highlights } : {}) });
  };
  const showPoint = (point: CitationClaimPoint) => {
    onLocate?.(finding);
    if (point.evidence?.length) openPdf(point.evidence);
  };
  const points = finding.points ?? [];
  return <article className={cn("space-y-2 rounded-lg border bg-background p-3", problem && !reviewed ? "border-destructive/40" : "border-border", reviewed && "opacity-75")}
    data-citation-finding={finding.citekey}>
    <div className="flex flex-wrap items-center gap-1">
      <span className="font-mono-ui text-xs text-foreground">[@{finding.citekey}]</span>
      <Badge variant={verdictTone(finding)} label={verdictLabel(finding)} />
      {finding.verdict !== "not-checkable" && <BasisBadge basis={finding.basis} coverage={finding.coverage} />}
      {finding.issue && <Badge label={ISSUE_LABELS[finding.issue]} />}
      {finding.retracted && <Badge variant="error" label="철회된 논문" />}
    </div>
    {!hideWork && (finding.title || finding.authors) && <p className="text-xs text-muted-foreground">
      {finding.authors ?? "저자 미상"} ({finding.year ?? "n.d."}). {finding.title}
      {canOpen && <>{" · "}<Link onClick={() => openPdf(finding.quotes)}>PDF 열기</Link></>}
    </p>}
    <div className="space-y-0.5">
      <p className="text-[11px] font-medium text-muted-foreground">문장</p>
      <p className="text-xs leading-relaxed">
        {finding.sentence}
        {onLocate && <>{" "}<Link onClick={() => onLocate(finding)}>원고에서 보기</Link></>}
      </p>
      {finding.coCited.length > 0 && <p className="text-[11px] text-muted-foreground">함께 인용: {finding.coCited.map(key => `@${key}`).join(", ")}</p>}
    </div>
    {points.length > 0 && <div className="space-y-1">
      <p className="text-[11px] font-medium text-muted-foreground">이 문헌에 귀속된 주장</p>
      <ol className="space-y-1.5">
        {points.map((point, index) => <li key={index} className="space-y-1 rounded-md border border-border/70 p-2" data-claim-verdict={point.verdict ?? "skipped"}>
          <div className="flex items-start gap-1.5">
            <span className="mt-px font-mono-ui text-[11px] text-muted-foreground">{index + 1}.</span>
            {(onLocate || (canOpen && point.evidence?.length))
              ? <button type="button" onClick={() => showPoint(point)} className="min-w-0 flex-1 text-left text-xs leading-relaxed hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                title="원고의 문장과 원문 근거를 함께 봅니다">{point.text}</button>
              : <span className="min-w-0 flex-1 text-xs leading-relaxed">{point.text}</span>}
            {point.verdict
              ? <Badge variant={pointTone(point.verdict, finding.basis)} label={POINT_VERDICT_LABELS[point.verdict]} />
              : <span title={skippedReason(point)}><Badge label="확인 안 함" /></span>}
          </div>
          {!point.verdict && <p className="pl-4 text-[11px] text-muted-foreground">{skippedReason(point)}</p>}
          {(point.evidence ?? []).map((quote, quoteIndex) => <Evidence key={quoteIndex} quote={quote} onOpen={canOpen ? () => openPdf([quote]) : undefined} />)}
        </li>)}
      </ol>
    </div>}
    {finding.reason && <div className="space-y-0.5">
      <p className="text-[11px] font-medium text-muted-foreground">{problem ? "오류로 본 이유" : "판단"}</p>
      <p className="text-xs leading-relaxed">{finding.reason}</p>
    </div>}
    {points.length === 0 && finding.quotes.length > 0 && <div className="space-y-1">
      <p className="text-[11px] font-medium text-muted-foreground">원문 근거 (원문에서 확인된 문장)</p>
      {finding.quotes.map((quote, index) => <Evidence key={index} quote={quote} onOpen={canOpen ? () => openPdf([quote]) : undefined} />)}
    </div>}
    {finding.suggestion && <div className="space-y-0.5 rounded-md bg-muted/60 p-2">
      <p className="text-[11px] font-medium text-muted-foreground">{finding.verdict === "unsupported" ? "개선 방법" : "개선안"}</p>
      <p className="text-xs leading-relaxed">{finding.suggestion}</p>
    </div>}
    {onReviewedChange && <CheckboxInput size="sm" label="검토함" value={Boolean(reviewed)} onChange={onReviewedChange}
      description={reviewed ? undefined : "다음 점검에서 판정이 바뀌면 다시 검토할 항목으로 돌아옵니다."} />}
  </article>;
}

function Evidence({ quote, onOpen }: { quote: CitationCheckQuote; onOpen?: () => void }) {
  return <blockquote className="ml-4 border-l-2 border-primary/30 pl-2 text-xs leading-relaxed whitespace-pre-wrap">
    “{quote.text}”
    {quote.tag && <span className="font-mono-ui text-[10px] text-muted-foreground"> [{quote.tag}]</span>}
    {quote.page !== null && onOpen
      ? <> <Link onClick={onOpen}>p. {quote.page}</Link></>
      : quote.page !== null ? <span className="text-[11px] text-muted-foreground"> p. {quote.page}</span> : <span className="text-[11px] text-muted-foreground"> (초록)</span>}
  </blockquote>;
}
