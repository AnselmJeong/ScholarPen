import { expect, test } from "bun:test";
import { AI_PRESENCE_FIELD, aiActivityLabel, previewProse, readAIPresence } from "./ai-presence";

test("the AI's presence is read from another client's awareness state", () => {
  const states = new Map<number, unknown>([
    [1, { user: { name: "Me" }, cursor: {} }],
    [2, { user: { name: "ScholarPen AI" }, [AI_PRESENCE_FIELD]: { blockId: "p1", activity: "editing" } }],
  ]);
  expect(readAIPresence(states, 1)).toEqual({ blockId: "p1", activity: "editing" });
  expect(readAIPresence(states, 2)).toBeNull();
  expect(readAIPresence(new Map([[3, null]]))).toBeNull();
});

test("activities read as short Korean labels", () => {
  expect(aiActivityLabel("reading")).toBe("읽는 중…");
  expect(aiActivityLabel("editing")).toBe("고치는 중…");
  expect(aiActivityLabel("reviewing")).toBe("검토 중…");
  expect(aiActivityLabel("reviewing 3 paragraphs")).toBe("3개 단락 검토 중…");
  expect(aiActivityLabel("drafting")).toBe("초안 쓰는 중…");
  expect(aiActivityLabel("writing")).toBe("쓰는 중…");
  expect(aiActivityLabel("something new")).toBe("작업 중…");
});

test("a streaming answer shows only its prose", () => {
  expect(previewProse("<think>plan it</think>Forty adults took part")).toBe("Forty adults took part");
  expect(previewProse("<think>still thinking")).toBe("");
  expect(previewProse("Forty adults took part.\n<cited_works>[{\"key\":")).toBe("Forty adults took part. ");
  expect(previewProse("Forty adults took part.<cit")).toBe("Forty adults took part.");
  expect(previewProse("Paragraph 2: Forty adults")).toBe("Forty adults");
  expect(previewProse("**단락 1:** 마흔 명이")).toBe("마흔 명이");
  expect(previewProse("{\"paragraphs\": [")).toBe("");
  expect(previewProse("```json\n{")).toBe("");
  expect(previewProse("  Forty\n\nadults")).toBe("Forty adults");
});
