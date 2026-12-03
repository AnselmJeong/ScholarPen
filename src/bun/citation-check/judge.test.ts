import { expect, test } from "bun:test";
import { isJudgedPoint, parseClaims } from "./claims";
import { aggregateVerdict, parseJudgeReply, resolveItem } from "./judge";
import { normalizeTag, resolveEvidence, tagAbstract, tagPassages } from "./tagged-source";

test("tags every sentence by passage position and prints an overlapping sentence once in a whole paper", () => {
  const passages = [
    { ordinal: 0, page: 1, content: "Title of the work. Placebo analgesia was measured." },
    // Chunks carry the previous chunk's last sentence.
    { ordinal: 1, page: 1, content: "Placebo analgesia was measured. It increased by 20%." },
    { ordinal: 4, page: 3, content: "Patients were not studied." },
  ];
  const whole = tagPassages(passages, { whole: true });
  expect(whole.text).toBe([
    '<passage n="1" page="1">', "[1.1] Title of the work.", "[1.2] Placebo analgesia was measured.", "</passage>",
    '<passage n="2" page="1">', "[2.2] It increased by 20%.", "</passage>",
    '<passage n="5" page="3">', "[5.1] Patients were not studied.", "</passage>",
  ].join("\n"));
  // The repeated sentence's own tag still names it.
  expect(whole.tags.get("2.1")).toEqual({ text: "Placebo analgesia was measured.", page: 1 });
  expect(whole.tags.get("2")).toEqual({ text: "Placebo analgesia was measured. It increased by 20%.", page: 1 });
  expect(tagPassages(passages, { whole: false }).text).toContain("[2.1] Placebo analgesia was measured.");

  const abstract = tagAbstract("We tested 40 adults. Pain fell.");
  expect(abstract.text).toBe("<abstract>\n[A.1] We tested 40 adults.\n[A.2] Pain fell.\n</abstract>");
  expect(abstract.tags.get("A.2")).toEqual({ text: "Pain fell.", page: null });
});

test("reads tags the way models write them and drops tags that name nothing", () => {
  expect(["[12.3]", "P12.3", " 12.03 ", "a.2", "A", 7, "[p4]"].map(normalizeTag)).toEqual(["12.3", "12.3", "12.3", "A.2", "A", "7", "4"]);
  expect(["12.3.1", "page 4", "", null, {}].map(normalizeTag)).toEqual([null, null, null, null, null]);
  const source = tagPassages([{ ordinal: 0, page: 2, content: "One. Two. Three. Four. Five." }], { whole: true });
  expect(resolveEvidence(["1.2", "[1.2]", "9.9", "1.1", "1.3", "1.4", "1.5"], source)).toEqual([
    { text: "Two.", page: 2, tag: "1.2" }, { text: "One.", page: 2, tag: "1.1" },
    { text: "Three.", page: 2, tag: "1.3" }, { text: "Four.", page: 2, tag: "1.4" },
  ]);
});

test("parses claims as an id map or a list, keeping claims whose flags are missing", () => {
  const byMap = parseClaims('<think>…</think>```json\n{"items":{"3":{"claims":[{"text":"X causes Y","checkable":true,"attributed":false},{"text":"Seminal","checkable":false}, "Bare claim", {"text":" "}],"queries":["x y","x, y"]}}}\n```');
  expect(byMap.get("3")).toEqual({
    points: [
      { text: "X causes Y", checkable: true, attributed: false },
      { text: "Seminal", checkable: false, attributed: true },
      { text: "Bare claim", checkable: true, attributed: true },
    ],
    queries: ["x y", "x, y"],
  });
  expect(byMap.get("3")!.points.map(isJudgedPoint)).toEqual([false, false, true]);
  const byList = parseClaims('{"items":[{"id":1,"claims":[],"queries":[]},{"claims":[{"text":"no id"}]}]}');
  expect([...byList.entries()]).toEqual([["1", { points: [], queries: [] }]]);
  expect(() => parseClaims("no json here")).toThrow();
});

test("a citation is as good as its weakest judged claim", () => {
  expect(aggregateVerdict([])).toBe("unverifiable");
  expect(aggregateVerdict(["supported", "supported"])).toBe("supported");
  expect(aggregateVerdict(["supported", "contradicted", "overclaim"])).toBe("contradicted");
  expect(aggregateVerdict(["supported", "overclaim"])).toBe("overclaim");
  expect(aggregateVerdict(["supported", "unsupported"])).toBe("partial");
  expect(aggregateVerdict(["supported", "partial"])).toBe("partial");
  expect(aggregateVerdict(["unsupported", "unsupported"])).toBe("unsupported");
  expect(aggregateVerdict(["unsupported", "unverifiable"])).toBe("unsupported");
  expect(aggregateVerdict(["unverifiable", "unverifiable"])).toBe("unverifiable");
  // A withheld claim does not turn a supported one into a problem.
  expect(aggregateVerdict(["supported", "unverifiable"])).toBe("unverifiable");
});

test("ignores replies it cannot trust and resolves claims in their own order", () => {
  const replies = parseJudgeReply(JSON.stringify({ items: [
    { id: "1", claims: [{ n: 1, verdict: "Supported", evidence: ["1.1"] }, { n: 2, verdict: "maybe", evidence: [] }, { n: 2, verdict: "overclaim", evidence: ["1.2"] }], issue: "nonsense", reason: " r ", suggestion: "", searchAgain: "more" },
    { id: "2", claims: [] }, { id: "2", claims: [] },
    { claims: [] }, "garbage",
  ] }));
  expect([...replies.keys()]).toEqual(["1"]);
  expect(replies.get("1")).toMatchObject({ issue: null, reason: "r", suggestion: null, searchAgain: "more" });
  expect([...replies.get("1")!.claims.entries()]).toEqual([[1, { verdict: "supported", evidence: ["1.1"] }], [2, { verdict: "overclaim", evidence: ["1.2"] }]]);
  expect(() => parseJudgeReply('{"verdict":"supported"}')).toThrow();

  const source = tagPassages([{ ordinal: 0, page: 5, content: "Mice slept less. Memory fell in mice." }], { whole: true });
  const points = [
    { text: "Sleep loss impairs memory", checkable: true, attributed: true },
    { text: "A landmark study", checkable: false, attributed: true },
    { text: "In humans", checkable: true, attributed: true },
  ];
  const item = resolveItem(points, {
    claims: new Map([[1, { verdict: "supported" as const, evidence: ["1.2"] }], [2, { verdict: "overclaim" as const, evidence: ["1.1", "1.2"] }]]),
    issue: "population", reason: "Mice, not humans.", suggestion: "Sleep loss impaired memory in mice.", searchAgain: null,
  }, source);
  expect(item.points).toEqual([
    { ...points[0], verdict: "supported", evidence: [{ text: "Memory fell in mice.", page: 5, tag: "1.2" }] },
    points[1],
    { ...points[2], verdict: "overclaim", evidence: [{ text: "Mice slept less.", page: 5, tag: "1.1" }, { text: "Memory fell in mice.", page: 5, tag: "1.2" }] },
  ]);
  expect(item).toMatchObject({ verdict: "overclaim", issue: "population", suggestion: "Sleep loss impaired memory in mice." });
  expect(item.quotes.map(quote => quote.tag)).toEqual(["1.2", "1.1"]);

  // Evidence that names nothing in the source withholds the verdict.
  const withheld = resolveItem([points[0]], {
    claims: new Map([[1, { verdict: "contradicted" as const, evidence: ["9.1"] }]]), issue: "wrong-detail", reason: "Opposite.", suggestion: "x", searchAgain: null,
  }, source);
  expect(withheld).toMatchObject({ verdict: "unverifiable", issue: null, suggestion: null, quotes: [] });
  expect(withheld.reason).toBe("AI가 판단 근거로 든 문장을 원문에서 확인하지 못해 판정을 보류했습니다. (AI 판단: Opposite.)");
});
