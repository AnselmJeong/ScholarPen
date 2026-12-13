/**
 * What ScholarPen AI is doing in a document, as Bun publishes it on its
 * awareness state (never in the Y.Doc): the block it works on and what it is
 * doing there, and while it drafts a paragraph, the text written so far.
 * Editors draw the AI's caret from it (`components/editor/ai-presence.ts`)
 * and stream the draft into its placeholder (`blocks/ai-placeholder-block.tsx`).
 */
export const AI_PRESENCE_FIELD = "scholarpenAI";

export interface AIDraftPreview {
  /** The placeholder block being written. */
  blockId: string;
  /** The paragraph so far, as the model writes it (raw; see `previewProse`). */
  text: string;
}

export interface AIPresence {
  /** The block the AI is working on; its caret sits at the start of that block's text. */
  blockId: string;
  /** "reading", "editing", "drafting", "reviewing" or "reviewing N paragraphs". */
  activity: string;
  draft?: AIDraftPreview | null;
}

/** The AI's presence among awareness states, skipping the reader's own client. */
export function readAIPresence(states: Map<number, unknown>, ownClientId?: number): AIPresence | null {
  for (const [clientId, state] of states) {
    if (clientId === ownClientId) continue;
    const presence = (state as Record<string, unknown> | null)?.[AI_PRESENCE_FIELD] as AIPresence | undefined;
    if (presence && typeof presence.blockId === "string") return presence;
  }
  return null;
}

/** The label beside the AI's caret. */
export function aiActivityLabel(activity: string) {
  const reviewing = /^reviewing(?:\s+(\d+)\s+paragraphs?)?$/i.exec(activity.trim());
  if (reviewing) return reviewing[1] ? `${reviewing[1]}개 단락 검토 중…` : "검토 중…";
  switch (activity.trim()) {
    case "reading": return "읽는 중…";
    case "editing": return "고치는 중…";
    case "drafting": return "초안 쓰는 중…";
    case "writing": return "쓰는 중…";
    default: return "작업 중…";
  }
}

const LABEL = /^\s*(?:\*\*)?(?:paragraph|para\.?|단락|문단)\s*\d*\s*[:：.–-]\s*(?:\*\*)?\s*/i;

/**
 * The part of a streaming draft answer worth showing: no reasoning, no works
 * list after the prose (`<cited_works>`), no JSON or code, no "Paragraph 2:"
 * label. What reaches the document is still cleaned by Bun's `draftProse`.
 */
export function previewProse(raw: string) {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const thinking = text.search(/<think>/i);
  if (thinking >= 0) text = text.slice(0, thinking);
  const works = text.search(/<cited_works/i);
  if (works >= 0) text = text.slice(0, works);
  // A tag still arriving ("<cit") is not prose.
  text = text.replace(/<\/?[a-z_]*$/i, "");
  if (/^\s*(?:```|\{|\[\s*\{)/.test(text)) return "";
  text = text.replace(/^#+\s.*$/gm, "").replace(LABEL, "");
  return text.replace(/\s+/g, " ").trimStart();
}
