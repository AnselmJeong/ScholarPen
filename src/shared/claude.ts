export interface ClaudeStatus {
  state: "unavailable" | "signedOut" | "signingIn" | "connected" | "error";
  cliPath?: string;
  cliVersion?: string;
  email?: string;
  plan?: string;
  error?: string;
  quota?: { status: string; resetsAt?: number; utilization?: number; checkedAt: number };
}

// Official CLI aliases, not a claim that every account can access every model.
export const CLAUDE_MODELS = ["sonnet", "opus", "haiku"];
export const CLAUDE_LIMIT_ERROR = "Claude 구독 사용 한도에 도달했습니다. 한도가 초기화된 뒤 다시 시도해 주세요. 유료 API로 전환하지 않았습니다.";

/** "claude-opus-5-5" → "Opus 5.5"; an alias such as "opus" → "Opus". */
export function claudeModelLabel(model: string) {
  const match = model.match(/^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d+))?)?/i);
  if (!match) return model;
  const name = `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()}`;
  return match[2] ? `${name} ${match[2]}${match[3] ? `.${match[3]}` : ""}` : name;
}

const REFUSAL_CATEGORIES: Record<string, string> = {
  bio: "생물학 위험 내용으로 판단",
  cyber: "사이버보안 위험 내용으로 판단",
  reasoning_extraction: "모델 출력 복제 시도로 판단",
};

const REFUSAL_MARK = "의 안전장치가 이 요청을 막았습니다";

/**
 * The model's safeguards stopped the answer. Ordinary manuscripts (drug
 * mechanisms, for one) are sometimes flagged, and the same model refuses the
 * same request again, so the author is told to switch models, not to retry.
 */
export function claudeRefusalError(refusal: { model?: string; category?: string }) {
  const label = refusal.model ? claudeModelLabel(refusal.model) : "";
  const reason = refusal.category ? REFUSAL_CATEGORIES[refusal.category] ?? `분류: ${refusal.category}` : "";
  const remedy = /^opus/i.test(label)
    ? "Settings에서 모델을 Sonnet이나 다른 AI 제공자로 바꾼 뒤 다시 시도해 주세요."
    : "Settings에서 다른 모델이나 AI 제공자로 바꾼 뒤 다시 시도해 주세요.";
  return `Claude${label ? ` ${label}` : ""}${REFUSAL_MARK}${reason ? `(${reason})` : ""}. `
    + `정상적인 학술 원고도 이렇게 잘못 걸릴 때가 있으며, 같은 모델로 다시 시도해도 결과는 같습니다. ${remedy}`;
}

/** An error message from `claudeRefusalError`: retrying the same model will not help. */
export function isClaudeRefusal(message: string) {
  return message.includes(REFUSAL_MARK);
}
