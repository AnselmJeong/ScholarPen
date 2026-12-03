import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BookCheck, RefreshCw } from "lucide-react";
import type { BlockNoteEditor } from "@blocknote/core";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import {
  citationFindingFingerprint, citationFindingKey, isCitationProblem,
  type CitationCheckFinding,
} from "@shared/citation-check";
import { isFindingReviewed, type CitationAuditView, type CitedWork } from "@shared/citation-audit";
import type { ProjectFileReference } from "@shared/project-file-reference";
import { rpc } from "../../rpc";
import { revealCitationSentence } from "../../collab/locate-citation";
import { CitationFindingCard, BasisBadge } from "./CitationFindingCard";
import { PanelActions, PanelEmpty, PanelError, PanelHeader, PanelNote, PanelSection } from "./panel-kit";

const POLL_MS = 2_000;
// While a report is shown, look now and then for PDFs added since: Bun re-checks those works.
const IDLE_POLL_MS = 15_000;

type View = "claims" | "works";
type Filter = "todo" | "problems" | "all";

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function time(at: number) {
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The Citations tab: a whole-document audit of the open manuscript's citations, by claim or by cited work. */
export function CitationAuditPanel({ projectPath, document, editor, onOpenProjectSource }: {
  projectPath?: string;
  /** The open manuscript, relative to `documents/`. */
  document: string | null;
  editor: BlockNoteEditor<any, any, any> | null;
  onOpenProjectSource?: (reference: ProjectFileReference) => void;
}) {
  if (!projectPath) return <PanelEmpty>프로젝트를 열면 인용을 점검할 수 있습니다.</PanelEmpty>;
  if (!document) return <PanelEmpty>원고 문서를 열면 그 문서의 인용을 점검합니다.</PanelEmpty>;
  return <AuditView key={`${projectPath}\u0000${document}`} projectPath={projectPath} document={document} editor={editor} onOpenProjectSource={onOpenProjectSource} />;
}

function AuditView({ projectPath, document, editor, onOpenProjectSource }: {
  projectPath: string;
  document: string;
  editor: BlockNoteEditor<any, any, any> | null;
  onOpenProjectSource?: (reference: ProjectFileReference) => void;
}) {
  const [view, setView] = useState<CitationAuditView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<View>("claims");
  const [filter, setFilter] = useState<Filter>("todo");
  const refresh = useCallback(() => rpc.citationAuditView(projectPath, document)
    .then(next => { setView(next); setError(null); })
    .catch(reason => setError(errorText(reason))), [projectPath, document]);
  useEffect(() => { void refresh(); }, [refresh]);
  const running = view?.job.state === "running";
  useEffect(() => {
    if (!view || (!running && !view.report)) return;
    const timer = setTimeout(() => void refresh(), running ? POLL_MS : IDLE_POLL_MS);
    return () => clearTimeout(timer);
  }, [view, running, refresh]);

  const run = (citekeys?: string[]) => {
    setError(null);
    setNotice(null);
    rpc.citationAuditRun(projectPath, document, citekeys).then(setView).catch(reason => setError(errorText(reason)));
  };
  const report = view?.report ?? null;
  const reviewed = useCallback((finding: CitationCheckFinding) => Boolean(report && isFindingReviewed(report, finding)), [report]);
  const markReviewed = (finding: CitationCheckFinding, checked: boolean) => {
    rpc.citationAuditMarkReviewed(projectPath, document, citationFindingKey(finding), checked ? citationFindingFingerprint(finding) : null)
      .then(setView).catch(reason => setError(errorText(reason)));
  };
  const locate = (finding: CitationCheckFinding) => {
    if (!editor || !revealCitationSentence(editor, finding)) {
      setNotice("원고에서 이 문장을 찾지 못했습니다. 문장이 바뀌었다면 다시 점검해 주세요.");
    } else setNotice(null);
  };

  const findings = report?.findings ?? [];
  const problems = findings.filter(isCitationProblem);
  const open = problems.filter(finding => !reviewed(finding));
  const shown = filter === "todo" ? open : filter === "problems" ? problems : findings;
  const count = (verdict: CitationCheckFinding["verdict"]) => findings.filter(finding => finding.verdict === verdict).length;
  const card = (finding: CitationCheckFinding, index: number, hideWork = false) => <CitationFindingCard key={`${citationFindingKey(finding)}\u0000${index}`}
    finding={finding} hideWork={hideWork} onOpenProjectSource={onOpenProjectSource} onLocate={locate}
    reviewed={reviewed(finding)} onReviewedChange={isCitationProblem(finding) ? checked => markReviewed(finding, checked) : undefined} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader icon={BookCheck} title="Citations" meta={document.replace(/\.scholarpen\.json$/, "")}
        actions={<Button size="sm" variant="secondary" icon={<RefreshCw className="h-3 w-3" aria-hidden />}
          label={report ? "다시 점검" : "인용 점검"} isLoading={running} isDisabled={running} onClick={() => run()} />}>
        {report && <SegmentedControl label="보기" size="sm" layout="fill" value={mode} onChange={value => setMode(value as View)}>
          <SegmentedControlItem value="claims" label={`주장 ${findings.length}`} />
          <SegmentedControlItem value="works" label={`문헌 ${report.works.length}`} />
        </SegmentedControl>}
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-2 border-b border-sidebar-border px-3 py-2">
          {running && <PanelNote role="status" className="text-primary">{view?.job.detail ?? "인용을 점검하는 중…"}</PanelNote>}
          {view?.job.state === "failed" && <PanelError>{view.job.error}</PanelError>}
          {error && <PanelError>{error}</PanelError>}
          {notice && <PanelNote role="status">{notice}</PanelNote>}
          {!report && !running && <PanelNote>
            원고의 모든 인용을 원문과 대조합니다. 문장마다 이 문헌에 귀속된 주장을 나누고, 원문으로 확인할 수 있는 주장이 있는 문헌만
            resources/의 PDF(없으면 OpenAlex 초록)에서 근거 문장을 찾아 판정합니다. 바뀌지 않은 인용은 이전 판정을 다시 씁니다.
          </PanelNote>}
          {report && <Text type="supporting" display="block">
            인용 {findings.length}건 · 문제 {problems.length}{problems.length > open.length ? ` (검토함 ${problems.length - open.length})` : ""} · 지지 {count("supported")}
            {" "}· 확인 불가 {count("unverifiable")} · 확인 대상 아님 {count("not-checkable")} · {time(report.updatedAt)}
          </Text>}
          {report?.recheck && <PanelNote role="status">
            {report.recheck.reason === "pdf-added" ? "PDF가 추가되어 " : ""}
            {report.recheck.citekeys.map(key => `@${key}`).join(", ")}의 인용만 다시 확인했습니다 ({time(report.recheck.at)}).
          </PanelNote>}
          {report?.notices.map((item, index) => <PanelNote key={index}>{item}</PanelNote>)}
        </div>
        {report && mode === "claims" && <ClaimsList findings={shown} filter={filter} onFilter={setFilter} counts={{ todo: open.length, problems: problems.length, all: findings.length }} card={card} />}
        {report && mode === "works" && report.works.map(work => <WorkSection key={work.citekey} work={work}
          findings={findings.filter(finding => finding.citekey === work.citekey)} running={running}
          onRecheck={() => run([work.citekey])} card={card} />)}
      </div>
    </div>
  );
}

function ClaimsList({ findings, filter, onFilter, counts, card }: {
  findings: CitationCheckFinding[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
  counts: Record<Filter, number>;
  card: (finding: CitationCheckFinding, index: number) => React.ReactNode;
}) {
  return (
    <section aria-label="주장별 점검 결과" className="space-y-2 px-3 py-2">
      <SegmentedControl label="표시할 인용" size="sm" layout="fill" value={filter} onChange={value => onFilter(value as Filter)}>
        <SegmentedControlItem value="todo" label={`검토할 문제 ${counts.todo}`} />
        <SegmentedControlItem value="problems" label={`문제 ${counts.problems}`} />
        <SegmentedControlItem value="all" label={`전체 ${counts.all}`} />
      </SegmentedControl>
      {findings.length
        ? findings.map((finding, index) => card(finding, index))
        : <PanelNote>{filter === "todo" ? "검토할 문제가 없습니다." : "표시할 인용이 없습니다."}</PanelNote>}
    </section>
  );
}

function workSummary(work: CitedWork, findings: CitationCheckFinding[]) {
  const problems = findings.filter(isCitationProblem).length;
  const parts = [`인용 ${findings.length}`];
  if (problems) parts.push(`문제 ${problems}`);
  if (!work.inBibliography) parts.push("references.bib에 없음");
  else if (!work.lookedUp) parts.push("읽지 않음");
  return parts.join(" · ");
}

function WorkSection({ work, findings, running, onRecheck, card }: {
  work: CitedWork;
  findings: CitationCheckFinding[];
  running: boolean;
  onRecheck: () => void;
  card: (finding: CitationCheckFinding, index: number, hideWork?: boolean) => React.ReactNode;
}) {
  const problems = findings.filter(isCitationProblem).length;
  const ordered = useMemo(() => [...findings].sort((a, b) => Number(isCitationProblem(b)) - Number(isCitationProblem(a))), [findings]);
  return (
    <PanelSection title={`@${work.citekey}`} label={`문헌 ${work.citekey}`} summary={workSummary(work, findings)}
      actions={problems ? <Badge variant="error" label={`문제 ${problems}`} /> : undefined}>
      <div className="space-y-1" data-cited-work={work.citekey}>
        {(work.title || work.authors) && <Text type="supporting" display="block">
          {work.authors ?? "저자 미상"} ({work.year ?? "n.d."}). {work.title}{work.doi ? ` doi:${work.doi}` : ""}
        </Text>}
        <PanelActions>
          {work.lookedUp && <BasisBadge basis={work.basis} coverage={work.coverage} />}
          {work.retracted && <Badge variant="error" label="철회된 논문" />}
          {work.pdfRelpath && <Text type="supporting">{work.pdfRelpath}</Text>}
        </PanelActions>
        {work.note && <PanelNote>{work.note}</PanelNote>}
        {!work.lookedUp && work.inBibliography && <PanelNote>원문으로 확인할 수 있는 주장이 이 문헌에 귀속되지 않아 원문을 읽지 않았습니다.</PanelNote>}
        {work.lookedUp && work.inBibliography && work.basis !== "fulltext" && <PanelNote>
          resources/에 이 논문의 PDF를 넣으면 색인된 뒤 이 문헌의 인용만 자동으로 다시 확인합니다.
        </PanelNote>}
        {work.lookedUp && <PanelActions>
          <Button size="sm" variant="ghost" label="이 문헌만 다시 확인" isDisabled={running} onClick={onRecheck} />
        </PanelActions>}
      </div>
      {ordered.map((finding, index) => card(finding, index, true))}
    </PanelSection>
  );
}
