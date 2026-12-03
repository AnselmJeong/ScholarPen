import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { findEvidenceRanges } from "./useEvidenceHighlight";

const dom = new Window();
const keys = ["window", "document", "Node", "NodeFilter", "HTMLElement"] as const;
const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? dom : Reflect.get(dom, key) });
afterAll(() => {
  for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key);
  dom.happyDOM.abort();
});

/** A PDF.js-like text layer: one span per line, hyphenated and with a ligature. */
function textLayer(lines: string[]) {
  const root = document.createElement("div");
  for (const line of lines) {
    const span = document.createElement("span");
    span.textContent = line;
    root.append(span);
  }
  document.body.append(root);
  return root as unknown as HTMLElement;
}

test("finds an evidence sentence across text-layer spans despite hyphenation, ligatures and spacing", () => {
  const root = textLayer(["Results from our task fMRI suggest that ca-", "thodal tDCS enhanced brain activations in the", "vmPFC to boost placebo analﬁgesia in healthy", "participants. Next sentence."]);
  const [range] = findEvidenceRanges(root, ["cathodal tDCS enhanced brain activations in the vmPFC to boost placebo analfigesia in healthy participants."]);
  expect(range).toBeDefined();
  expect(range.startContainer.textContent).toBe("Results from our task fMRI suggest that ca-");
  expect(range.startOffset).toBe("Results from our task fMRI suggest that ".length);
  expect(range.endContainer.textContent).toBe("participants. Next sentence.");
  expect(range.endOffset).toBe("participants".length);
});

test("places a long passage by its two ends when its middle differs, and skips what is not there", () => {
  const start = "Participants were 48 healthy students aged between nineteen and twenty six years";
  const end = "and none reported a history of sleep disorder or shift work in the past year";
  const root = textLayer([start, " (see Table 2 for details) ", end]);
  const ranges = findEvidenceRanges(root, [`${start} ${end}`, "A sentence that the page does not contain at all.", "short"]);
  expect(ranges).toHaveLength(1);
  expect(ranges[0].startContainer.textContent).toBe(start);
  expect(ranges[0].endContainer.textContent).toBe(end);
});
