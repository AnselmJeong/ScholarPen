import type { Awareness } from "y-protocols/awareness";
import { previewProse, readAIPresence, type AIPresence } from "../../shared/collab/ai-presence";

/**
 * The AI's presence as editors read it from a document's awareness: the
 * paragraph it is drafting, shown in its placeholder as the model writes it
 * (`draftPreviews`), and which paragraphs were streamed that way, so their
 * arrival in the document is not played a second time (`wasStreamed`).
 */

/** How long a streamed paragraph is remembered; it lands seconds after its stream ends. */
const STREAMED_MS = 60_000;

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const streamed = new Map<string, number>();

function notify() {
  for (const listener of listeners) listener();
}

function setDraft(blockId: string, text: string | null) {
  if ((drafts.get(blockId) ?? null) === text) return;
  if (text === null) drafts.delete(blockId);
  else drafts.set(blockId, text);
  notify();
}

/** The text drafted so far into a placeholder block, for `useSyncExternalStore`. */
export const draftPreviews = {
  get: (blockId: string) => drafts.get(blockId) ?? "",
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

/** True when a block's paragraph was written into its placeholder in view of the author. */
export function wasStreamed(blockId: string, now = Date.now()) {
  const at = streamed.get(blockId);
  return at !== undefined && now - at < STREAMED_MS;
}

/**
 * Follows the AI's presence on one document's awareness: the draft preview
 * goes to `draftPreviews`, and `onPresence` hears where the AI is and what it
 * is doing whenever that changes. Returns a function that stops following.
 */
export function watchAIPresence(awareness: Awareness, onPresence: (presence: AIPresence | null) => void) {
  let lastKey: string | null = null;
  let draftBlock: string | null = null;
  const read = () => {
    const presence = readAIPresence(awareness.getStates(), awareness.clientID);
    const key = presence ? `${presence.blockId}\u0000${presence.activity}` : "";
    if (key !== lastKey) {
      lastKey = key;
      onPresence(presence);
    }
    const draft = presence?.draft ?? null;
    if (draftBlock && draftBlock !== draft?.blockId) setDraft(draftBlock, null);
    draftBlock = draft?.blockId ?? null;
    if (draft) {
      const text = previewProse(draft.text);
      if (text) streamed.set(draft.blockId, Date.now());
      setDraft(draft.blockId, text);
    }
  };
  read();
  awareness.on("change", read);
  return () => {
    awareness.off("change", read);
    if (draftBlock) setDraft(draftBlock, null);
  };
}
