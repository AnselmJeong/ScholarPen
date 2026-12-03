import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CitationCheckFinding } from "@shared/citation-check";
import type { CitationAuditView } from "@shared/citation-audit";
import { installDom, isDisabled } from "../../test-support/dom";
const env = installDom();
mock.module("electrobun/view", () => ({ Electroview: class { static defineRPC(options: unknown) { return options; } } }));
const { rpc } = await import("../../rpc");
const { citationFindingFingerprint, citationFindingKey } = await import("@shared/citation-check");
const { CitationAuditPanel } = await import("./CitationAuditPanel");

const viewRpc = spyOn(rpc, "citationAuditView");
const runRpc = spyOn(rpc, "citationAuditRun");
const markRpc = spyOn(rpc, "citationAuditMarkReviewed");
const spies = [viewRpc, runRpc, markRpc];
let root: Root | undefined;
let container: HTMLDivElement;
/**
 * Lets SegmentedControl motions end before a control unmounts: Astryx cancels a running one on detach, and
 * happy-dom then rejects its `finished` promise, which Astryx leaves unhandled.
 */
async function settleMotion() {
  await act(async () => {
    for (const element of container?.querySelectorAll("*") ?? []) for (const animation of element.getAnimations()) animation.finish();
  });
}
afterEach(async () => {
  await settleMotion();
  await act(async () => root?.unmount()); root = undefined; container?.remove();
  spies.forEach(spy => spy.mockReset());
});
afterAll(() => {
  spies.forEach(spy => spy.mockRestore());
  env.restore();
});

const base: CitationCheckFinding = {
  citekey: "smith2021", sentence: "Sleep loss impairs memory in all adults.", coCited: [], title: "Sleep and memory", authors: "Smith", year: "2021", doi: null,
  basis: "fulltext", coverage: "whole", pdfRelpath: "resources/smith.pdf", verdict: "overclaim", issue: "population", reason: "Students only.",
  quotes: [{ text: "Participants were students.", page: 2, tag: "3.1" }], suggestion: "Sleep loss impairs memory in students.", retracted: false,
  blockId: "p1", rawSentence: "Sleep loss impairs memory in all adults [@smith2021].",
  points: [{ text: "The effect holds in all adults", checkable: true, attributed: true, verdict: "overclaim", evidence: [{ text: "Participants were students.", page: 2, tag: "3.1" }] }],
};
const supported: CitationCheckFinding = { ...base, citekey: "lee2019", verdict: "supported", issue: null, suggestion: null, basis: "abstract", coverage: undefined, pdfRelpath: null,
  sentence: "Load matters.", rawSentence: "Load matters [@lee2019].", points: [{ text: "Load matters", checkable: true, attributed: true, verdict: "supported", evidence: [] }] };

function view(reviewed: Record<string, string> = {}): CitationAuditView {
  return {
    job: { state: "done" },
    report: {
      version: 1, document: "paper.scholarpen.json", createdAt: 1, updatedAt: 2, notices: [], reviewed,
      findings: [base, supported],
      works: [
        { citekey: "smith2021", inBibliography: true, title: "Sleep and memory", authors: "Smith", year: "2021", doi: null, basis: "fulltext", coverage: "whole", pdfRelpath: "resources/smith.pdf", retracted: false, lookedUp: true },
        { citekey: "lee2019", inBibliography: true, title: "Load", authors: "Lee", year: "2019", doi: null, basis: "abstract", pdfRelpath: null, retracted: false, lookedUp: true },
        { citekey: "park2020", inBibliography: true, title: "Review", authors: "Park", year: "2020", doi: null, basis: "none", pdfRelpath: null, retracted: false, lookedUp: false },
      ],
    },
  };
}

const button = (label: string) => [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label)!;

async function mount(opened: unknown[] = []) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<CitationAuditPanel projectPath="/p" document="paper.scholarpen.json" editor={null} onOpenProjectSource={reference => opened.push(reference)} />));
}

test("offers a first audit when the document has none", async () => {
  viewRpc.mockResolvedValue({ report: null, job: { state: "idle" } });
  runRpc.mockResolvedValue({ report: null, job: { state: "running", detail: "주장 나누는 중…" } });
  await mount();
  expect(container.textContent).toContain("원고의 모든 인용을 원문과 대조합니다");
  await act(async () => button("인용 점검").click());
  expect(runRpc).toHaveBeenCalledWith("/p", "paper.scholarpen.json", undefined);
  expect(container.textContent).toContain("주장 나누는 중…");
});

test("lists problems to review by claim, marks one reviewed and opens its evidence in the PDF", async () => {
  viewRpc.mockResolvedValue(view());
  markRpc.mockResolvedValue(view({ [citationFindingKey(base)]: citationFindingFingerprint(base) }));
  const opened: unknown[] = [];
  await mount(opened);
  expect(container.textContent).toContain("인용 2건 · 문제 1 · 지지 1");
  expect([...container.querySelectorAll("[data-citation-finding]")].map(item => item.getAttribute("data-citation-finding"))).toEqual(["smith2021"]);

  await act(async () => button("The effect holds in all adults").click());
  expect(opened).toEqual([{ relativePath: "resources/smith.pdf", page: 2, highlights: ["Participants were students."] }]);
  // No editor is open, so the sentence cannot be shown; the panel says so.
  expect(container.textContent).toContain("원고에서 이 문장을 찾지 못했습니다");

  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => checkbox.click());
  expect(markRpc).toHaveBeenCalledWith("/p", "paper.scholarpen.json", citationFindingKey(base), citationFindingFingerprint(base));
  expect(container.querySelectorAll("[data-citation-finding]")).toHaveLength(0);
  expect(container.textContent).toContain("검토할 문제가 없습니다.");
  expect(container.textContent).toContain("문제 1 (검토함 1)");
});

test("lists cited works with what was read, and re-checks one work on request", async () => {
  viewRpc.mockResolvedValue(view());
  runRpc.mockResolvedValue({ ...view(), job: { state: "running" } });
  await mount();
  await settleMotion();
  await act(async () => button("문헌 3").click());
  const text = container.textContent ?? "";
  expect(text).toContain("@smith2021");
  expect(text).toContain("@park2020인용 0 · 읽지 않음");
  await act(async () => container.querySelector<HTMLButtonElement>('section[aria-label="문헌 lee2019"] button')!.click());
  expect(container.textContent).toContain("resources/에 이 논문의 PDF를 넣으면");
  await act(async () => button("이 문헌만 다시 확인").click());
  expect(runRpc).toHaveBeenCalledWith("/p", "paper.scholarpen.json", ["lee2019"]);
  expect(isDisabled(container.querySelector('button[aria-label="다시 점검"]'))).toBe(true);
});
