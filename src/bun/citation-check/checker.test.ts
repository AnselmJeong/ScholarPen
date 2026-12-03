import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { Schema } from "prosemirror-model";
import { protectSelectionSlice, protectedRewritePreview, restoreProtectedSelection } from "../../shared/ai-text-protection";
import { extractCitationInstances } from "../../shared/citation-check";
import type { AgentStreamParams } from "../../shared/rpc-types";
import type { AgentCompletionRequest } from "../agent/providers";
import type { ExtractedPdf } from "../project-sources/pdf-extractor";
import { checkCitations, runCitationCheck, type CitationCheckDeps } from "./checker";
import { CitationSourceIndex } from "./source-index";

const projects: string[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const filler = (topic: string) => Array.from({ length: 30 }, (_, i) => `The ${topic} observation ${i} was recorded.`).join(" ");

const BIB = `
@article{tu2021manipulating,
  title = {Manipulating placebo analgesia and nocebo hyperalgesia by changing brain excitability},
  author = {Tu, Yiheng and Bi, Yanzhi and Zhang, Lin},
  year = {2021},
  doi = {10.1073/pnas.2101273118}
}
@article{cohen2020placebo,
  title = {Placebo response mitigation with a participant-focused psychoeducational procedure},
  author = {Cohen, Elan A.},
  year = {2020}
}
@article{other2019,
  title = {Sleep spindles in adolescents},
  author = {Other, A.},
  year = {2019},
  doi = {10.1000/other.2019}
}
@article{review2018,
  title = {A history of placebo research},
  author = {Review, B.},
  year = {2018}
}
`;

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    citation: { inline: true, group: "inline", atom: true, attrs: { citekey: { default: "" }, locator: { default: "" } } },
  },
});

function selection() {
  const cite = (citekey: string) => schema.nodes.citation.create({ citekey });
  const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, [
    schema.text("Cathodal tDCS cures chronic pain in all patients "), cite("tu2021manipulating"),
    schema.text(". Cathodal tDCS also boosts placebo analgesia "), cite("tu2021manipulating"),
    schema.text(". Psychoeducation reduced the placebo response "), cite("cohen2020placebo"),
    schema.text(". Sleep spindles grow during adolescence "), cite("other2019"),
    schema.text(". An uncatalogued claim "), cite("missing2000"),
    schema.text(". Placebo research has a long tradition "), cite("review2018"),
    schema.text("."),
  ])]);
  const slice = doc.slice(0, doc.content.size);
  const protection = protectSelectionSlice(slice, slice.content.textBetween(0, slice.content.size));
  return { protection, selectedText: protectedRewritePreview(protection.protectedText, protection) };
}

async function setup(pdfs: Record<string, string[]> = {
  "resources/articles/tu2021.pdf": [
    `Manipulating placebo analgesia and nocebo hyperalgesia by changing brain excitability. doi:10.1073/pnas.2101273118 Healthy volunteers received tDCS. ${filler("lead")}`,
    `Results from our task fMRI suggest that cathodal tDCS enhanced brain activations in the vmPFC to boost placebo analgesia in healthy participants. ${filler("results")}`,
  ],
  "resources/articles/2020 - Cohen - Placebo response mitigation with a participant-focused psychoeducational procedure.pdf": [
    `Header. ${filler("cohen lead")}`, `Brief psychoeducation lowered placebo response rates in the PCRS group. ${filler("cohen body")}`,
  ],
}) {
  const root = await mkdtemp(join(tmpdir(), "scholarpen-citation-check-"));
  projects.push(root);
  for (const [relpath, pages] of Object.entries(pdfs)) {
    await mkdir(join(root, relpath, ".."), { recursive: true });
    await writeFile(join(root, relpath), JSON.stringify(pages));
  }
  const index = new CitationSourceIndex(root, async (path): Promise<ExtractedPdf> => {
    const pages = JSON.parse(await Bun.file(path).text()) as string[];
    return { pageCount: pages.length, pages: pages.map((content, i) => ({ pageNumber: i + 1, content })) };
  });
  return { root, index };
}

/** The tag of the source sentence holding `phrase`, as the judge would read it. */
function tagOf(user: string, phrase: string): string {
  const line = user.split("\n").find(item => /^\[(?:\d+|A)\.\d+\] /.test(item) && item.toLowerCase().includes(phrase.toLowerCase()));
  if (!line) throw new Error(`No tagged sentence with "${phrase}"`);
  return line.slice(1, line.indexOf("]"));
}

const claimsFor: Record<string, Array<{ text: string; checkable: boolean; attributed: boolean }>> = {
  "Cathodal tDCS cures chronic pain in all patients": [
    { text: "Cathodal tDCS cures chronic pain", checkable: true, attributed: true },
    { text: "The effect holds in all patients", checkable: true, attributed: true },
  ],
  "Cathodal tDCS also boosts placebo analgesia": [{ text: "Cathodal tDCS boosts placebo analgesia", checkable: true, attributed: true }],
  "Psychoeducation reduced the placebo response": [{ text: "Psychoeducation reduced the placebo response", checkable: true, attributed: true }],
  "Sleep spindles grow during adolescence": [{ text: "Sleep spindles grow during adolescence", checkable: true, attributed: true }],
  "An uncatalogued claim": [{ text: "An uncatalogued claim", checkable: true, attributed: true }],
  // An evaluation of the field: nothing to confirm in the work itself.
  "Placebo research has a long tradition": [{ text: "Placebo research has a long tradition", checkable: false, attributed: true }],
};

function fakeModel(calls: AgentCompletionRequest[]) {
  return async (request: AgentCompletionRequest): Promise<string> => {
    calls.push(request);
    const system = request.messages[0].content as string;
    const user = request.messages[1].content as string;
    if (system.startsWith("You prepare the citations of a manuscript")) {
      const { items } = JSON.parse(user) as { items: Array<{ id: string; sentence: string }> };
      return JSON.stringify({
        items: Object.fromEntries(items.map(item => {
          const key = Object.keys(claimsFor).find(sentence => item.sentence.startsWith(sentence))!;
          return [item.id, { claims: claimsFor[key], queries: ["cathodal tDCS chronic pain patients", "tdcs cathodal boost enhance placebo analgesia pain psychoeducation"] }];
        })),
      });
    }
    if (system.startsWith("You check whether a cited source supports")) {
      if (user.includes("Manipulating placebo analgesia")) {
        const tag = tagOf(user, "boost placebo analgesia");
        return "```json\n" + JSON.stringify({ items: [
          { id: "1", claims: [{ n: 1, verdict: "overclaim", evidence: [tag] }, { n: 2, verdict: "overclaim", evidence: [`[${tag}]`] }],
            issue: "population", reason: "The paper boosted placebo analgesia in healthy volunteers; it did not treat chronic pain.",
            suggestion: "Cathodal tDCS boosted placebo analgesia in healthy volunteers.", searchAgain: null },
          { id: "2", claims: [{ n: 1, verdict: "supported", evidence: [tag] }], issue: null, reason: "Stated in the results.", suggestion: null, searchAgain: null },
        ] }) + "\n```";
      }
      if (user.includes("Placebo response mitigation")) {
        // A tag that names nothing in the source: the verdict must be withheld.
        return JSON.stringify({ items: [{ id: "1", claims: [{ n: 1, verdict: "supported", evidence: ["99.9"] }], issue: null, reason: "Supported.", suggestion: null, searchAgain: null }] });
      }
      expect(user).toContain("the paper's abstract (OpenAlex)");
      expect(user).toContain("[A.1] We measured sleep spindles");
      return JSON.stringify({ items: [{ id: "1", claims: [{ n: 1, verdict: "unsupported", evidence: [] }], issue: "off-topic",
        reason: "The abstract is about sleep in children.", suggestion: "Cite a source on adolescent sleep spindle growth.", searchAgain: null }] });
    }
    if (system.startsWith("You are an academic copy editor correcting cited claims")) {
      const segments = JSON.parse(user.match(/<editable_segments>\n([\s\S]*?)\n<\/editable_segments>/)![1]) as Array<{ id: string; text: string }>;
      return JSON.stringify({ edits: [{ id: segments[0].id, text: "Cathodal tDCS boosted placebo analgesia in healthy volunteers " }] });
    }
    throw new Error(`Unexpected prompt: ${system.slice(0, 60)}`);
  };
}

const kindOf = (call: AgentCompletionRequest) => {
  const system = call.messages[0].content as string;
  return system.startsWith("You prepare the citations") ? "claims" : system.startsWith("You check whether") ? "judge" : "other";
};

function deps(index: CitationSourceIndex, calls: AgentCompletionRequest[], looked: string[] = []): CitationCheckDeps {
  return {
    loadBibtex: async () => BIB,
    index: () => index,
    complete: fakeModel(calls),
    fetchAbstract: async entry => {
      looked.push(entry.citekey);
      return entry.citekey === "other2019"
        ? { abstract: "We measured sleep spindles in school-age children. Spindle density was stable.", title: "Sleep spindles", retracted: false }
        : { abstract: null, title: null, retracted: entry.citekey === "tu2021manipulating" };
    },
    scanWaitMs: 5_000,
  };
}

function params(root: string, selectedText: string, protection: ReturnType<typeof selection>["protection"]) {
  return {
    projectPath: root, provider: "ollama", model: "fixture", message: "", history: [], selectedSkillIds: [], selectedFilePaths: [], lang: "ko",
    analysisMode: "check-citations",
    citationCheckContext: { requestId: "req-1", selectedText, protection, beforeSelection: "", afterSelection: "" },
  } as AgentStreamParams;
}

test("judges each claim against the cited work's tagged text, one call per work, and builds a revision", async () => {
  const { root, index } = await setup();
  const { protection, selectedText } = selection();
  const calls: AgentCompletionRequest[] = [];
  const looked: string[] = [];
  const progress: string[] = [];

  const result = await checkCitations(params(root, selectedText, protection), line => progress.push(line), undefined, deps(index, calls, looked));
  expect(result.version).toBe(2);
  const [cures, boosts, cohen, other, missing, review] = result.findings;

  expect(cures).toMatchObject({
    citekey: "tu2021manipulating", basis: "fulltext", coverage: "whole", pdfRelpath: "resources/articles/tu2021.pdf",
    verdict: "overclaim", issue: "population", sentence: "Cathodal tDCS cures chronic pain in all patients.", retracted: true,
    rawSentence: "Cathodal tDCS cures chronic pain in all patients [@tu2021manipulating].",
    suggestion: "Cathodal tDCS boosted placebo analgesia in healthy volunteers.", authors: "Tu et al.", year: "2021",
  });
  // Evidence is the tagged sentence, copied by the app with its page.
  expect(cures.points).toEqual([
    { text: "Cathodal tDCS cures chronic pain", checkable: true, attributed: true, verdict: "overclaim",
      evidence: [{ text: expect.stringContaining("boost placebo analgesia in healthy participants"), page: 2, tag: expect.stringMatching(/^\d+\.\d+$/) }] },
    { text: "The effect holds in all patients", checkable: true, attributed: true, verdict: "overclaim", evidence: [expect.objectContaining({ page: 2 })] },
  ]);
  expect(cures.quotes).toHaveLength(1);
  expect(boosts).toMatchObject({ verdict: "supported", issue: null, suggestion: null });
  expect(cohen).toMatchObject({ basis: "fulltext", verdict: "unverifiable", quotes: [] });
  expect(cohen.reason).toContain("원문에서 확인하지 못해");
  expect(other).toMatchObject({ basis: "abstract", verdict: "unsupported", issue: "off-topic" });
  expect(missing).toMatchObject({ basis: "none", verdict: "unverifiable", reason: "references.bib에 인용 키 missing2000가 없습니다." });
  // Gating: a work cited only for an evaluation is neither looked up nor judged.
  expect(review).toMatchObject({ verdict: "not-checkable", basis: "none", points: [{ text: "Placebo research has a long tradition", checkable: false, attributed: true }] });
  expect(looked).not.toContain("review2018");

  // One claims call for all sentences; one judge call per work read (both Tu sentences together).
  expect(calls.filter(call => kindOf(call) === "claims")).toHaveLength(1);
  const judges = calls.filter(call => kindOf(call) === "judge");
  expect(judges).toHaveLength(3);
  const tuJudge = judges.find(call => (call.messages[1].content as string).includes("Manipulating"))!;
  const tuUser = tuJudge.messages[1].content as string;
  expect(tuUser).toContain('<item id="2"');
  expect(tuUser).toContain("[★]");
  expect(tuUser).toContain('note="identification only, never evidence"');
  expect(tuUser).toContain('kind="the whole paper, from its PDF"');
  expect(tuUser).not.toContain("Psychoeducation reduced");

  expect(result.revision).not.toBeNull();
  const revised = restoreProtectedSelection(schema, protection, result.revision!);
  expect(revised.content.textBetween(0, revised.content.size, "", node => `[@${node.attrs.citekey}]`)).toStartWith(
    "Cathodal tDCS boosted placebo analgesia in healthy volunteers [@tu2021manipulating]. Cathodal tDCS also boosts placebo analgesia [@tu2021manipulating].",
  );
  expect(progress.join("")).toContain("원문 PDF 2편 (전문 2편), 초록 1편, 자료 없음 1편");
  expect(progress.join("")).toContain("확인할 주장이 없는 문헌 1편은 읽지 않음");
});

test("reuses cached claims and judgments when nothing changed", async () => {
  const { root, index } = await setup();
  const { protection, selectedText } = selection();
  await checkCitations(params(root, selectedText, protection), () => undefined, undefined, deps(index, []));

  const calls: AgentCompletionRequest[] = [];
  const progress: string[] = [];
  const again = await checkCitations(params(root, selectedText, protection), line => progress.push(line), undefined, deps(index, calls));
  expect(calls.filter(call => kindOf(call) !== "other")).toHaveLength(0);
  expect(again.findings[0]).toMatchObject({ verdict: "overclaim", coverage: "whole" });
  // The withheld Cohen verdict was a model answer too, so it is reused; nothing failed.
  expect(progress.join("")).toContain("바뀌지 않은 인용 4건은 이전 판정을 다시 썼습니다.");
});

test("reads a long paper through retrieved passages and asks again about items a reply left out", async () => {
  const { root, index } = await setup();
  const calls: AgentCompletionRequest[] = [];
  const base = fakeModel([]);
  let judged = 0;
  const outcome = await runCitationCheck({
    projectPath: root,
    items: extractCitationInstances("Cathodal tDCS cures chronic pain in all patients [@tu2021manipulating]. Cathodal tDCS also boosts placebo analgesia [@tu2021manipulating].")
      .map(instance => ({ instance, blockId: "p1" })),
    model: { provider: "anthropic", model: "fixture" },
    onProgress: () => undefined,
  }, {
    ...deps(index, []),
    fullTextChars: 100,
    complete: async request => {
      calls.push(request);
      const reply = await base(request);
      if (kindOf(request) !== "judge") return reply;
      judged += 1;
      const data = JSON.parse(reply.replace(/^```json\n|\n```$/g, "")) as { items: Array<{ id: string }> };
      // The first reply forgets the second item; the retry asks about it alone.
      if (judged === 1) return JSON.stringify({ items: data.items.slice(0, 1) });
      return JSON.stringify({ items: [{ ...data.items[1], id: "1" }] });
    },
  });
  const judges = calls.filter(call => kindOf(call) === "judge");
  expect(judges).toHaveLength(2);
  expect(judges[0].messages[1].content).toContain("passages from the paper's PDF");
  expect(judges[1].messages[1].content).not.toContain('<item id="2"');
  expect(outcome.findings.map(finding => [finding.verdict, finding.coverage, finding.blockId])).toEqual([
    ["overclaim", "passages", "p1"], ["supported", "passages", "p1"],
  ]);
  expect(outcome.works).toEqual([expect.objectContaining({
    citekey: "tu2021manipulating", basis: "fulltext", coverage: "passages", lookedUp: true, pdfRelpath: "resources/articles/tu2021.pdf",
    pdfSignature: expect.stringContaining("resources/articles/tu2021.pdf:"),
  })]);
});

test("checks a sentence whole when its claims cannot be extracted", async () => {
  const { root, index } = await setup();
  const outcome = await runCitationCheck({
    projectPath: root,
    items: extractCitationInstances("Psychoeducation reduced the placebo response [@cohen2020placebo].").map(instance => ({ instance })),
    model: { provider: "ollama", model: "fixture" },
    onProgress: () => undefined,
  }, {
    ...deps(index, []),
    complete: async request => {
      if (kindOf(request) === "claims") return "not json";
      const user = request.messages[1].content as string;
      expect(user).toContain("1. Psychoeducation reduced the placebo response.");
      const tag = tagOf(user, "psychoeducation lowered placebo response");
      return JSON.stringify({ items: [{ id: "1", claims: [{ n: 1, verdict: "supported", evidence: [tag] }], issue: null, reason: "Stated.", suggestion: null, searchAgain: null }] });
    },
  });
  expect(outcome.findings[0]).toMatchObject({ verdict: "supported", points: [{ text: "Psychoeducation reduced the placebo response.", verdict: "supported" }] });
  expect(outcome.notices).toContain("인용 1건은 주장을 나누지 못해 문장 전체를 하나의 주장으로 확인했습니다.");
});
