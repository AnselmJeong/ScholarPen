import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { citationFindingFingerprint, citationFindingKey } from "../../shared/citation-check";
import { isFindingReviewed, type CitationAuditView } from "../../shared/citation-audit";
import type { AgentCompletionRequest } from "../agent/providers";
import type { ExtractedPdf } from "../project-sources/pdf-extractor";
import { CitationAudits, auditDocumentName, documentCitationItems, mergeAuditReport } from "./audit";
import type { CitationCheckDeps } from "./checker";
import { CitationSourceIndex } from "./source-index";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

const filler = (topic: string) => Array.from({ length: 12 }, (_, i) => `The ${topic} observation ${i} was recorded.`).join(" ");

const BIB = `
@article{tu2021manipulating,
  title = {Manipulating placebo analgesia and nocebo hyperalgesia by changing brain excitability},
  author = {Tu, Yiheng},
  year = {2021},
  doi = {10.1073/pnas.2101273118}
}
@article{cohen2020placebo,
  title = {Placebo response mitigation with a participant-focused psychoeducational procedure},
  author = {Cohen, Elan A.},
  year = {2020}
}
`;

const paragraph = (id: string, text: string, citekey: string) => ({
  id, type: "paragraph", props: {},
  content: [{ type: "text", text, styles: {} }, { type: "citation", props: { citekey, locator: "" } }, { type: "text", text: ".", styles: {} }],
  children: [],
});

/** Answers every claim "supported", citing the first tagged sentence of the source it was given. */
async function model(request: AgentCompletionRequest): Promise<string> {
  const system = request.messages[0].content as string;
  const user = request.messages[1].content as string;
  if (system.startsWith("You prepare the citations")) {
    const { items } = JSON.parse(user) as { items: Array<{ id: string; sentence: string }> };
    return JSON.stringify({ items: Object.fromEntries(items.map(item => [item.id, {
      claims: [{ text: item.sentence.replace(/\s*\[★\]/, ""), checkable: true, attributed: true }], queries: ["placebo psychoeducation analgesia"],
    }])) });
  }
  const tag = user.match(/^\[((?:\d+|A)\.\d+)\]/m)![1];
  const ids = [...user.matchAll(/<item id="(\d+)"/g)].map(match => match[1]);
  return JSON.stringify({ items: ids.map(id => ({ id, claims: [{ n: 1, verdict: "supported", evidence: [tag] }], issue: null, reason: "Stated.", suggestion: null, searchAgain: null })) });
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "scholarpen-citation-audit-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "documents", "part"), { recursive: true });
  await writeFile(join(root, "documents", "part", "paper.scholarpen.json"), JSON.stringify([
    paragraph("p1", "Cathodal tDCS boosts placebo analgesia ", "tu2021manipulating"),
    paragraph("p2", "Psychoeducation reduced the placebo response ", "cohen2020placebo"),
  ]));
  const writePdf = async (relpath: string, pages: string[]) => {
    await mkdir(join(root, relpath, ".."), { recursive: true });
    await writeFile(join(root, relpath), JSON.stringify(pages));
  };
  await writePdf("resources/tu2021.pdf", [
    `Manipulating placebo analgesia and nocebo hyperalgesia by changing brain excitability. doi:10.1073/pnas.2101273118 ${filler("lead")}`,
    `Cathodal tDCS boosted placebo analgesia in healthy participants. ${filler("results")}`,
  ]);
  const index = new CitationSourceIndex(root, async (path): Promise<ExtractedPdf> => {
    const pages = JSON.parse(await Bun.file(path).text()) as string[];
    return { pageCount: pages.length, pages: pages.map((content, i) => ({ pageNumber: i + 1, content })) };
  });
  const deps: CitationCheckDeps = {
    loadBibtex: async () => BIB,
    index: () => index,
    complete: model,
    fetchAbstract: async entry => entry.citekey === "cohen2020placebo"
      ? { abstract: "Psychoeducation lowered placebo response rates.", title: null, retracted: false }
      : { abstract: null, title: null, retracted: false },
    scanWaitMs: 5_000,
  };
  const audits = new CitationAudits({
    checker: async () => ({ deps, model: { provider: "anthropic", model: "fixture" } }),
    resolveProject: async path => path,
  });
  cleanup.push(() => audits.dispose());
  return { root, audits, index, writePdf };
}

async function settled(load: () => Promise<CitationAuditView>, until: (view: CitationAuditView) => boolean = () => true): Promise<CitationAuditView> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const view = await load();
    if (view.job.state !== "running" && until(view)) return view;
    await Bun.sleep(20);
  }
  throw new Error("The audit did not finish.");
}

test("audits every citation of a document, keeps reviewed marks by fingerprint, and re-checks a work whose PDF is added", async () => {
  const { root, audits, index, writePdf } = await setup();
  const document = "part/paper.scholarpen.json";
  expect((await audits.view(root, document)).report).toBeNull();

  await audits.run(root, document);
  const first = await settled(() => audits.view(root, document), view => Boolean(view.report));
  const [tu, cohen] = first.report!.findings;
  expect(tu).toMatchObject({ citekey: "tu2021manipulating", blockId: "p1", basis: "fulltext", coverage: "whole", verdict: "supported",
    rawSentence: "Cathodal tDCS boosts placebo analgesia [@tu2021manipulating]." });
  expect(cohen).toMatchObject({ citekey: "cohen2020placebo", blockId: "p2", basis: "abstract", verdict: "supported" });
  expect(first.report!.works.map(work => [work.citekey, work.basis, work.lookedUp])).toEqual([
    ["tu2021manipulating", "fulltext", true], ["cohen2020placebo", "abstract", true],
  ]);
  const saved = JSON.parse(await readFile(join(root, ".scholarpen", "citation-audit", `${encodeURIComponent(document)}.json`), "utf8"));
  expect(saved.findings).toHaveLength(2);

  const marked = await audits.markReviewed(root, document, citationFindingKey(cohen), citationFindingFingerprint(cohen));
  expect(isFindingReviewed(marked.report!, cohen)).toBe(true);

  // Cohen's PDF arrives: once indexed, only Cohen's citations are checked again, now from the PDF.
  await writePdf("resources/2020 - Cohen - Placebo response mitigation with a participant-focused psychoeducational procedure.pdf", [
    `Header. ${filler("cohen lead")}`, `Brief psychoeducation lowered placebo response rates in the PCRS group. ${filler("cohen body")}`,
  ]);
  await index.scan();
  const rechecked = await settled(() => audits.view(root, document), view => view.report?.recheck?.reason === "pdf-added");
  const report = rechecked.report!;
  expect(report.recheck).toMatchObject({ citekeys: ["cohen2020placebo"], reason: "pdf-added" });
  expect(report.findings.map(finding => [finding.citekey, finding.basis])).toEqual([
    ["tu2021manipulating", "fulltext"], ["cohen2020placebo", "fulltext"],
  ]);
  expect(report.works.find(work => work.citekey === "cohen2020placebo")).toMatchObject({ basis: "fulltext", pdfSignature: expect.any(String) });
  // The finding changed (read from the PDF now), so its mark no longer counts.
  expect(isFindingReviewed(report, report.findings[1])).toBe(false);
  expect(report.reviewed[citationFindingKey(cohen)]).toBe(citationFindingFingerprint(cohen));
});

test("refuses document paths outside documents/ and reads citations with their paragraphs", () => {
  expect(auditDocumentName("\\part\\a.scholarpen.json")).toBe("part/a.scholarpen.json");
  for (const bad of ["../x.scholarpen.json", "a/./b.scholarpen.json", "notes.md", "a//b.scholarpen.json"]) {
    expect(() => auditDocumentName(bad)).toThrow();
  }
  const items = documentCitationItems("a.scholarpen.json", [
    { id: "h", type: "heading", content: [{ type: "text", text: "Intro" }], children: [] },
    { id: "p", type: "paragraph", content: [
      { type: "text", text: "One claim " }, { type: "citation", props: { citekey: "a2020", locator: "p. 3" } },
      { type: "text", text: ". Another claim " }, { type: "citation", props: { citekey: "b2021" } }, { type: "text", text: "." },
    ], children: [{ id: "q", type: "paragraph", content: [{ type: "text", text: "Nested " }, { type: "citation", props: { citekey: "c2022" } }], children: [] }] },
  ]);
  expect(items.map(item => [item.blockId, item.instance.citekey, item.instance.raw])).toEqual([
    ["p", "a2020", "One claim [@a2020, p. 3]."],
    ["p", "b2021", "Another claim [@b2021]."],
    ["q", "c2022", "Nested [@c2022]"],
  ]);
});

test("a re-check replaces only its works' findings and keeps document order", () => {
  const finding = (citekey: string, sentence: string, verdict: "supported" | "overclaim") => ({
    citekey, sentence, coCited: [], title: null, authors: null, year: null, doi: null, basis: "abstract" as const, pdfRelpath: null,
    verdict, issue: null, reason: "", quotes: [], suggestion: null, retracted: false, blockId: "p",
  });
  const items = documentCitationItems("a.scholarpen.json", [{ id: "p", type: "paragraph", content: [
    { type: "text", text: "A " }, { type: "citation", props: { citekey: "a" } }, { type: "text", text: ". B " },
    { type: "citation", props: { citekey: "b" } }, { type: "text", text: "." },
  ], children: [] }]);
  const work = (citekey: string, basis: "abstract" | "fulltext") => ({ citekey, inBibliography: true, title: null, authors: null, year: null, doi: null, basis, pdfRelpath: null, retracted: false, lookedUp: true });
  const previous = {
    version: 1 as const, document: "a.scholarpen.json", createdAt: 1, updatedAt: 1, notices: ["old"],
    findings: [finding("a", "A.", "supported"), finding("b", "B.", "supported")],
    works: [work("a", "abstract"), work("b", "abstract")],
    reviewed: { kept: "x" },
  };
  const merged = mergeAuditReport(previous, { findings: [finding("a", "A.", "overclaim")], works: [work("a", "fulltext")], notices: [] },
    { document: "a.scholarpen.json", now: 5, items, citekeys: ["a"], reason: "manual" });
  expect(merged.findings.map(item => [item.citekey, item.verdict])).toEqual([["a", "overclaim"], ["b", "supported"]]);
  expect(merged.works.map(item => [item.citekey, item.basis])).toEqual([["a", "fulltext"], ["b", "abstract"]]);
  expect(merged).toMatchObject({ createdAt: 1, updatedAt: 5, reviewed: { kept: "x" }, recheck: { citekeys: ["a"], at: 5, reason: "manual" } });

  // A full run drops marks of findings that no longer exist.
  const full = mergeAuditReport({ ...previous, reviewed: { [citationFindingKey(previous.findings[1])]: "f", gone: "g" } },
    { findings: previous.findings, works: previous.works, notices: [] }, { document: "a.scholarpen.json", now: 9, items, citekeys: null, reason: "manual" });
  expect(Object.keys(full.reviewed)).toEqual([citationFindingKey(previous.findings[1])]);
  expect(full.recheck).toBeUndefined();
});
