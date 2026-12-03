import React, { useState } from "react";
import {
  isCitationProblem,
  type CitationCheckResult, type CitationCheckVerdict,
} from "@shared/citation-check";
import type { ProjectFileReference } from "@shared/project-file-reference";
import { cn } from "@/lib/utils";
import { Button } from "@astryxdesign/core/Button";
import { CitationFindingCard } from "./CitationFindingCard";

const ORDER: CitationCheckVerdict[] = ["contradicted", "overclaim", "partial", "unsupported", "unverifiable", "supported", "not-checkable"];

export function CitationCheckResults({ result, onOpenProjectSource, onApplyRevision }: {
  result: CitationCheckResult;
  onOpenProjectSource?: (reference: ProjectFileReference) => void;
  onApplyRevision?: (requestId: string, protectedRevision: string) => string | null;
}) {
  const [applyStatus, setApplyStatus] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const findings = [...result.findings].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
  const problems = findings.filter(isCitationProblem);
  const supported = findings.filter(finding => finding.verdict === "supported");
  const unverifiable = findings.filter(finding => finding.verdict === "unverifiable");
  const notCheckable = findings.filter(finding => finding.verdict === "not-checkable");
  const fulltext = result.findings.filter(finding => finding.basis === "fulltext").length;
  const abstract = result.findings.filter(finding => finding.basis === "abstract").length;
  const revision = result.revision;
  const apply = () => {
    if (!revision || !onApplyRevision) return;
    const error = onApplyRevision(result.requestId, revision);
    setApplyStatus(error
      ? { kind: "error", message: error }
      : { kind: "success", message: "개선안을 변경 추적으로 표시했습니다. 협업 편집의 Accept 또는 Reject로 결정해 주세요." });
  };
  return <div className="not-prose space-y-4 break-words" data-citation-check>
    <div>
      <h2 className="text-sm font-semibold">인용 확인</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        인용 {result.findings.length}건 · 문제 {problems.length} · 지지 {supported.length} · 확인 불가 {unverifiable.length}
        {notCheckable.length > 0 && <> · 확인 대상 아님 {notCheckable.length}</>}
        {" "}(원문 PDF {fulltext}, 초록만 {abstract}). 문장이 이 문헌에 귀속하는 주장을 하나씩 확인합니다. 원문 PDF를 본 판정이 초록만 본 판정보다 확실하고, 근거 문장은 원문에 그대로 있는 것만 표시합니다.
      </p>
    </div>
    {result.notices.length > 0 && <div role="status" className="space-y-1 rounded-md bg-muted p-2 text-xs text-muted-foreground">
      {result.notices.map((notice, index) => <p key={index}>{notice}</p>)}
    </div>}
    {revision && <div className="space-y-2 rounded-lg border border-primary/30 p-2">
      <p className="text-xs">개선안을 반영한 선택 영역 수정안이 준비되어 있습니다.</p>
      {onApplyRevision
        ? <Button size="sm" variant="primary" isDisabled={applyStatus?.kind === "success"} onClick={apply}
          label={applyStatus?.kind === "success" ? "변경 추적으로 표시됨" : "개선안을 문서에 변경 추적으로 표시"} />
        : <p className="text-xs text-muted-foreground">편집 세션이 끝나 문서에 적용할 수 없습니다. 개선안을 참고해 직접 고치거나 다시 확인해 주세요.</p>}
      {applyStatus && <p role={applyStatus.kind === "error" ? "alert" : "status"} className={cn("text-xs", applyStatus.kind === "error" ? "text-destructive" : "text-muted-foreground")}>{applyStatus.message}</p>}
    </div>}
    {problems.length > 0 && <section className="space-y-2" aria-label="문제가 있는 인용">
      <h3 className="text-sm font-semibold">확인이 필요한 인용 <span className="text-muted-foreground">{problems.length}건</span></h3>
      {problems.map((finding, index) => <CitationFindingCard key={`p${index}`} finding={finding} onOpenProjectSource={onOpenProjectSource} />)}
    </section>}
    {unverifiable.length > 0 && <section className="space-y-2" aria-label="확인하지 못한 인용">
      <h3 className="text-sm font-semibold">확인하지 못한 인용 <span className="text-muted-foreground">{unverifiable.length}건</span></h3>
      {unverifiable.map((finding, index) => <CitationFindingCard key={`u${index}`} finding={finding} onOpenProjectSource={onOpenProjectSource} />)}
    </section>}
    {supported.length > 0 && <details className="space-y-2" open={problems.length === 0}>
      <summary className="cursor-pointer text-sm font-semibold">지지되는 인용 <span className="text-muted-foreground">{supported.length}건</span></summary>
      <div className="mt-2 space-y-2">
        {supported.map((finding, index) => <CitationFindingCard key={`s${index}`} finding={finding} onOpenProjectSource={onOpenProjectSource} />)}
      </div>
    </details>}
    {notCheckable.length > 0 && <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-semibold">확인 대상이 아닌 인용 <span className="text-muted-foreground">{notCheckable.length}건</span></summary>
      <p className="mt-1 text-xs text-muted-foreground">문장이 이 문헌에 원문으로 확인할 수 있는 주장을 귀속하지 않아(평가나 다른 인용과 함께하는 일반 진술) 원문을 읽지 않았습니다.</p>
      <div className="mt-2 space-y-2">
        {notCheckable.map((finding, index) => <CitationFindingCard key={`n${index}`} finding={finding} onOpenProjectSource={onOpenProjectSource} />)}
      </div>
    </details>}
  </div>;
}
