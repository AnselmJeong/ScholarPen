import { afterAll, afterEach, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CitationCheckFinding, CitationCheckResult } from "@shared/citation-check";
import { installDom, isDisabled } from "../../test-support/dom";
const env = installDom();
const dom = env.dom;
const { CitationCheckResults } = await import("./CitationCheckResults");

let root: Root | undefined;
let container: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount()); root = undefined; container?.remove();
});
afterAll(() => {
  env.restore();
});

const base: CitationCheckFinding = {
  citekey: "tu2021", sentence: "Cathodal tDCS cures chronic pain.", coCited: [], title: "Manipulating placebo analgesia",
  authors: "Tu et al.", year: "2021", doi: "10.1073/pnas.2101273118", basis: "fulltext",
  pdfRelpath: "resources/articles/tu.pdf", verdict: "overclaim", issue: "population",
  reason: "The paper tested healthy volunteers.", quotes: [{ text: "boost placebo analgesia in healthy participants", page: 7 }],
  suggestion: "Cathodal tDCS boosted placebo analgesia in healthy volunteers.", retracted: false,
};
const result: CitationCheckResult = {
  version: 1, requestId: "req-1", selectedText: "…", notices: ["PDF 색인이 아직 진행 중입니다."], revision: "⟦SP:x:T0:OPEN⟧revised⟦SP:x:T0:CLOSE⟧",
  findings: [
    { ...base, citekey: "ok2020", verdict: "supported", issue: null, suggestion: null, reason: "Matches." },
    base,
    { ...base, citekey: "abs2019", basis: "abstract", pdfRelpath: null, verdict: "unsupported", issue: "off-topic", quotes: [], suggestion: "Cite another source." },
  ],
};

async function mount(onApply = mock((_id: string, _revision: string) => null as string | null), opened: unknown[] = []) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<CitationCheckResults result={result} onApplyRevision={onApply} onOpenProjectSource={reference => opened.push(reference)} />));
  return onApply;
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  expect(Boolean(found)).toBe(true);
  return found!;
}

test("lists problems first with their reason, source quote, basis and suggestion", async () => {
  await mount();
  const text = container.textContent ?? "";
  expect(text).toContain("문제 2 · 지지 1");
  expect(text.indexOf("[@tu2021]")).toBeLessThan(text.indexOf("[@ok2020]"));
  expect(text).toContain("과장");
  expect(text).toContain("대상·모델의 확대 적용");
  expect(text).toContain("오류로 본 이유The paper tested healthy volunteers.");
  expect(text).toContain("“boost placebo analgesia in healthy participants”");
  expect(text).toContain("개선안Cathodal tDCS boosted placebo analgesia in healthy volunteers.");
  expect(text).toContain("원문 PDF 확인");
  expect(text).toContain("초록에서 확인 안 됨");
  expect(text).toContain("초록만 확인 · 확실성 낮음");
  expect(text).toContain("개선 방법Cite another source.");
  expect(text).toContain("PDF 색인이 아직 진행 중입니다.");
});

test("stages the revision once and opens the PDF at a quoted page", async () => {
  const opened: unknown[] = [];
  const onApply = await mount(undefined, opened);
  await act(async () => button("개선안을 문서에 변경 추적으로 표시").click());
  expect(onApply).toHaveBeenCalledWith("req-1", result.revision!);
  expect(isDisabled(button("변경 추적으로 표시됨"))).toBe(true);
  await act(async () => button("p. 7").click());
  // The quoted passage is highlighted in the PDF.
  expect(opened).toEqual([{ relativePath: "resources/articles/tu.pdf", page: 7, highlights: ["boost placebo analgesia in healthy participants"] }]);
});

test("reports a failed revision without marking it applied", async () => {
  await mount(mock(() => "선택 영역이 변경되었습니다."));
  await act(async () => button("개선안을 문서에 변경 추적으로 표시").click());
  expect(container.querySelector("[role=alert]")?.textContent).toBe("선택 영역이 변경되었습니다.");
  expect(isDisabled(button("개선안을 문서에 변경 추적으로 표시"))).toBe(false);
});

test("shows each claim with its own verdict and evidence, and sets aside works with nothing to check", async () => {
  const claimed: CitationCheckResult = {
    ...result, version: 2,
    findings: [
      { ...base, coverage: "whole", quotes: [{ text: "Mice slept less.", page: 3, tag: "4.1" }], points: [
        { text: "Sleep loss impairs memory", checkable: true, attributed: true, verdict: "supported", evidence: [{ text: "Memory fell.", page: 3, tag: "4.2" }] },
        { text: "In patients", checkable: true, attributed: true, verdict: "overclaim", evidence: [{ text: "Mice slept less.", page: 3, tag: "4.1" }] },
        { text: "A landmark study", checkable: false, attributed: true },
      ] },
      { ...base, citekey: "review2018", verdict: "not-checkable", basis: "none", pdfRelpath: null, issue: null, suggestion: null, quotes: [], reason: "Nothing to check.",
        points: [{ text: "A long tradition", checkable: false, attributed: true }] },
    ],
  };
  const opened: unknown[] = [];
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<CitationCheckResults result={claimed} onOpenProjectSource={reference => opened.push(reference)} />));
  const text = container.textContent ?? "";
  expect(text).toContain("원문 PDF 전체");
  expect(text).toContain("확인 대상 아님 1");
  expect([...container.querySelectorAll("[data-claim-verdict]")].map(item => item.getAttribute("data-claim-verdict"))).toEqual(["supported", "overclaim", "skipped", "skipped"]);
  expect(text).toContain("원문으로 확인할 수 있는 내용이 아님");
  expect(text).toContain("[4.1]");
  await act(async () => button("In patients").click());
  expect(opened).toEqual([{ relativePath: "resources/articles/tu.pdf", page: 3, highlights: ["Mice slept less."] }]);
});
