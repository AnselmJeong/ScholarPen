import * as Y from "yjs";
import { BUN_PEER_ID, COLLAB_FRAGMENT } from "../../../shared/collab/protocol";
import { SCHOLARPEN_AI } from "../../../shared/collab/personas";
import { AI_PRESENCE_FIELD, type AIDraftPreview, type AIPresence } from "../../../shared/collab/ai-presence";
import type { CollabSession } from "../registry";
import { yBlockIdOf } from "./doc-model";

/** Blocks a person touched within this window are left alone by the AI. */
export const RECENT_EDIT_MS = 8_000;
/** How often a streaming draft reaches the editors. */
export const PREVIEW_MS = 100;


/** Adding or resolving a comment re-marks text; that is not someone writing there. */
function isCommentMarkOnly(event: Y.YEvent<any>) {
  if (!(event instanceof Y.YTextEvent)) return false;
  return event.delta.every((op) =>
    op.retain !== undefined && !!op.attributes &&
    Object.keys(op.attributes).every((key) => /^comment(--|$)/.test(key)));
}

/**
 * Tracks where people are working in one shared document (cursor block and
 * recently edited blocks) and publishes the AI's own claim, and the paragraph
 * it is drafting, on its awareness state (`shared/collab/ai-presence.ts`).
 */
export class PresenceTracker {
  private readonly touched = new Map<string, number>();
  private readonly observer: (events: Array<Y.YEvent<any>>, transaction: Y.Transaction) => void;

  constructor(private readonly session: CollabSession, private readonly now: () => number = Date.now) {
    this.observer = (events, transaction) => {
      const origin = transaction.origin;
      // Only editor peers count as people; Bun-originated changes are the AI's.
      if (typeof origin !== "string" || origin === BUN_PEER_ID || !session.peers.has(origin)) return;
      const at = this.now();
      for (const event of events) {
        if (isCommentMarkOnly(event)) continue;
        const id = yBlockIdOf(event.target);
        if (id) this.touched.set(id, at);
      }
    };
    session.ydoc.getXmlFragment(COLLAB_FRAGMENT).observeDeep(this.observer);
  }

  destroy() {
    this.session.ydoc.getXmlFragment(COLLAB_FRAGMENT).unobserveDeep(this.observer);
    this.release();
  }

  /** Block ids that hold a person's cursor. */
  cursorBlocks() {
    const ids = new Set<string>();
    for (const [clientId, state] of this.session.awareness.getStates()) {
      if (clientId === this.session.ydoc.clientID) continue;
      const cursor = (state as { cursor?: { anchor?: unknown; head?: unknown } }).cursor;
      for (const position of [cursor?.anchor, cursor?.head]) {
        if (!position) continue;
        try {
          const absolute = Y.createAbsolutePositionFromRelativePosition(
            Y.createRelativePositionFromJSON(position),
            this.session.ydoc,
          );
          const id = absolute ? yBlockIdOf(absolute.type) : null;
          if (id) ids.add(id);
        } catch {
          // A cursor in deleted content resolves to nothing.
        }
      }
    }
    return ids;
  }

  /** True while a person is in or has just edited the block. */
  isBusy(blockId: string) {
    const touchedAt = this.touched.get(blockId);
    if (touchedAt !== undefined && this.now() - touchedAt < RECENT_EDIT_MS) return true;
    return this.cursorBlocks().has(blockId);
  }

  lastTouched(blockId: string) {
    return this.touched.get(blockId) ?? 0;
  }

  /**
   * Shows where the AI works and what it is doing there ("reading", "editing", …).
   * Editors draw it as the AI's caret at the start of the block; it is not a
   * collaboration cursor, whose label BlockNote would never update.
   */
  claim(blockId: string, label = "editing") {
    this.stopPreviewTimer();
    this.pendingDraft = null;
    this.publish({ blockId, activity: label, draft: null });
  }

  /**
   * The paragraph the AI is drafting into a placeholder, as written so far;
   * sent at most every `PREVIEW_MS`, and only while the AI holds a claim.
   */
  preview(blockId: string, text: string) {
    if (!this.state) return;
    this.pendingDraft = { blockId, text };
    if (this.previewTimer) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      if (this.state && this.pendingDraft) this.publish({ ...this.state, draft: this.pendingDraft });
    }, PREVIEW_MS);
  }

  /** The drafted paragraph has reached the document (or was dropped): no more preview. */
  endPreview() {
    this.stopPreviewTimer();
    this.pendingDraft = null;
    if (this.state?.draft) this.publish({ ...this.state, draft: null });
  }

  release() {
    this.stopPreviewTimer();
    this.pendingDraft = null;
    this.state = null;
    if (this.session.awareness.getLocalState() !== null) this.session.awareness.setLocalState(null);
  }

  private state: AIPresence | null = null;
  private pendingDraft: AIDraftPreview | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;

  private publish(state: AIPresence) {
    this.state = state;
    this.session.awareness.setLocalState({
      user: { name: SCHOLARPEN_AI.name, color: SCHOLARPEN_AI.color },
      [AI_PRESENCE_FIELD]: state,
    });
  }

  private stopPreviewTimer() {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = null;
  }
}
