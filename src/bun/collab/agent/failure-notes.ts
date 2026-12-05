import { isClaudeRefusal } from "../../../shared/claude";
import { isAIUser } from "../../../shared/collab/personas";
import type { ThreadSnapshot } from "../../../shared/collab/threads";

type Lang = "ko" | "en";

/**
 * Korean when the author wrote in Korean or the error is Korean (the app's own
 * provider errors are), so a reply never wraps a Korean reason in English.
 */
function replyLanguage(thread: ThreadSnapshot, error = ""): Lang {
  const authorText = thread.comments.filter(comment => !comment.deleted && !isAIUser(comment.userId)).map(comment => comment.text).join("\n");
  return /[가-힣]/.test(authorText) || /[가-힣]/.test(error) ? "ko" : "en";
}

function sentence(text: string) {
  const trimmed = text.trim();
  return /[.!?。]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * What a thread says when its AI task stops. A safeguard refusal already tells
 * the author to switch models, so it is not followed by "ask AI to retry",
 * which would only be refused again.
 */
export function failureNotes(thread: ThreadSnapshot, options: { error: string; aborted: boolean; coordinated: boolean }) {
  const { error, aborted, coordinated } = options;
  const lang = replyLanguage(thread, aborted ? "" : error);
  const retry = aborted || !isClaudeRefusal(error);
  if (lang === "ko") {
    const kept = coordinated ? "이번 요청으로 바뀐 원고 내용은 없습니다." : "앞서 제안된 수정은 그대로 검토할 수 있습니다.";
    return {
      statusNote: aborted ? "취소됨" : `실패: ${error}`,
      reply: [aborted ? "작업이 취소되었습니다." : `작업이 중단되었습니다: ${sentence(error)}`, kept, retry ? "준비되면 AI에게 다시 요청해 주세요." : ""]
        .filter(Boolean).join(" "),
    };
  }
  const kept = coordinated ? "No manuscript edits were applied by this coordinated request." : "Any earlier suggestions remain available for review.";
  return {
    statusNote: aborted ? "Cancelled" : `Failed: ${error}`,
    reply: [aborted ? "The task was cancelled." : `The task stopped: ${sentence(error)}`, kept, retry ? "Ask AI to retry when ready." : ""]
      .filter(Boolean).join(" "),
  };
}

/** What a thread says when the app restarted while its AI task was running. */
export function interruptedNotes(thread: ThreadSnapshot) {
  return replyLanguage(thread) === "ko"
    ? { statusNote: "중단됨. 준비되면 AI에게 다시 요청해 주세요.", reply: "이전 AI 작업이 중단되었습니다. 앞서 제안된 수정은 그대로 검토할 수 있습니다. 준비되면 AI에게 다시 요청해 주세요." }
    : { statusNote: "Interrupted. Ask AI to retry when ready.", reply: "The previous AI task was interrupted. Any existing suggestions remain available for review. Ask AI to retry when ready." };
}
