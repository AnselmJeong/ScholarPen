import { describe, expect, test } from "bun:test";
import { claudeRefusalError, isClaudeRefusal } from "../../../shared/claude";
import { SCHOLARPEN_AI } from "../../../shared/collab/personas";
import type { ThreadSnapshot } from "../../../shared/collab/threads";
import { failureNotes, interruptedNotes } from "./failure-notes";

function thread(...authorTexts: string[]): ThreadSnapshot {
  return {
    id: "t1", createdAt: 0, updatedAt: 0, resolved: false, meta: {},
    comments: [
      ...authorTexts.map((text, index) => ({ id: `c${index}`, userId: "me", createdAt: index, text, deleted: false })),
      { id: "ai", userId: SCHOLARPEN_AI.userId, createdAt: 9, text: "Working on it.", deleted: false },
    ],
  };
}

const refusal = claudeRefusalError({ model: "claude-opus-5-5", category: "bio" });

describe("failure notes in a comment thread", () => {
  test("a refusal is reported in one language and never asks to retry the same model", () => {
    const notes = failureNotes(thread("Berman 2000, Zarate 2006 의 DOI를 알려줘"), { error: refusal, aborted: false, coordinated: false });
    expect(notes.reply).toBe(`작업이 중단되었습니다: ${refusal} 앞서 제안된 수정은 그대로 검토할 수 있습니다.`);
    expect(notes.reply).not.toMatch(/retry|stopped|다시 요청해/);
    expect(notes.statusNote).toBe(`실패: ${refusal}`);
    // A Korean reason in an English thread is not wrapped in English.
    expect(failureNotes(thread("@AI add the citations"), { error: refusal, aborted: false, coordinated: true }).reply)
      .toBe(`작업이 중단되었습니다: ${refusal} 이번 요청으로 바뀐 원고 내용은 없습니다.`);
  });

  test("other failures and cancels still invite a retry, in the author's language", () => {
    expect(failureNotes(thread("이 단락을 다듬어줘"), { error: "fetch failed", aborted: false, coordinated: false }).reply)
      .toBe("작업이 중단되었습니다: fetch failed. 앞서 제안된 수정은 그대로 검토할 수 있습니다. 준비되면 AI에게 다시 요청해 주세요.");
    expect(failureNotes(thread("이 단락을 다듬어줘"), { error: refusal, aborted: true, coordinated: false }))
      .toEqual({ statusNote: "취소됨", reply: "작업이 취소되었습니다. 앞서 제안된 수정은 그대로 검토할 수 있습니다. 준비되면 AI에게 다시 요청해 주세요." });
    expect(failureNotes(thread("@AI improve this"), { error: "Provider disconnected", aborted: false, coordinated: true }))
      .toEqual({
        statusNote: "Failed: Provider disconnected",
        reply: "The task stopped: Provider disconnected. No manuscript edits were applied by this coordinated request. Ask AI to retry when ready.",
      });
    expect(failureNotes(thread("@AI improve this"), { error: "", aborted: true, coordinated: false }).statusNote).toBe("Cancelled");
  });

  test("a task interrupted by a restart is handed back in the author's language", () => {
    expect(interruptedNotes(thread("결론을 줄여줘")).reply).toBe("이전 AI 작업이 중단되었습니다. 앞서 제안된 수정은 그대로 검토할 수 있습니다. 준비되면 AI에게 다시 요청해 주세요.");
    expect(interruptedNotes(thread("/humanize")).statusNote).toBe("Interrupted. Ask AI to retry when ready.");
  });

  test("the refusal message is recognised and no longer mentions the paid API", () => {
    expect(isClaudeRefusal(refusal)).toBeTrue();
    expect(isClaudeRefusal("Claude 요청이 실패했습니다.")).toBeFalse();
    expect(refusal).not.toContain("유료 API");
  });
});
