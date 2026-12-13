import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { AI_AUTHORED_MARK } from "../../shared/collab/ai-authorship";
import { AI_PLACEHOLDER_TYPE } from "../../shared/collab/ai-placeholder";
import { AI_PRESENCE_FIELD, type AIPresence } from "../../shared/collab/ai-presence";
import { SCHOLARPEN_AI } from "../../shared/collab/personas";
import { COLLAB_FRAGMENT } from "../../shared/collab/protocol";
import type { CollabPeer } from "./collab-peer";

/**
 * Browser-only design preview (`?demo`): plays the AI collaborator at work as
 * Bun would, through the document's Y.Doc and awareness, from the console:
 * `__scholarpenDemoAI.presence("editing")`, `.edit()`, `.draft()`, `.release()`.
 */

const SENTENCE = "Pooling them hides the load effect that the later sections measure directly.";
const DRAFT = "Working-memory load was manipulated within participants, so each person served as their own control. "
  + "This design removes stable individual differences from the comparison and leaves the load effect as the only systematic difference between conditions.";

export function startDemoAI(peer: CollabPeer) {
  const ai = new Awareness(new Y.Doc());
  const fragment = peer.ydoc.getXmlFragment(COLLAB_FRAGMENT);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const publish = (presence: AIPresence | null) => {
    ai.setLocalState(presence ? { user: { name: SCHOLARPEN_AI.name, color: SCHOLARPEN_AI.color }, [AI_PRESENCE_FIELD]: presence } : null);
    applyAwarenessUpdate(peer.awareness, encodeAwarenessUpdate(ai, [ai.clientID]), "demo-ai");
  };
  const group = () => fragment.toArray().find((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "blockGroup");
  /** The longest paragraph of the document, where the demo works. */
  const paragraph = () => {
    let best: { index: number; container: Y.XmlElement; text: Y.XmlText } | null = null;
    group()?.toArray().forEach((node, index) => {
      if (!(node instanceof Y.XmlElement)) return;
      const content = node.get(0);
      const text = content instanceof Y.XmlElement && content.nodeName === "paragraph" ? content.get(0) : null;
      if (text instanceof Y.XmlText && (!best || text.length > best.text.length)) best = { index, container: node, text };
    });
    return best as { index: number; container: Y.XmlElement; text: Y.XmlText } | null;
  };
  const wait = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => { timers.delete(timer); resolve(); }, ms);
    timers.add(timer);
  });

  const demo = {
    presence(activity = "editing") {
      const target = paragraph();
      if (target) publish({ blockId: String(target.container.getAttribute("id")), activity, draft: null });
    },
    release() { publish(null); },
    /** A direct AI edit: a sentence added at the end of the longest paragraph. */
    async edit() {
      const target = paragraph();
      if (!target) return;
      publish({ blockId: String(target.container.getAttribute("id")), activity: "editing", draft: null });
      await wait(1500);
      peer.ydoc.transact(() => target.text.insert(target.text.length, ` ${SENTENCE}`, { [AI_AUTHORED_MARK]: {} }), "demo-ai");
      publish(null);
    },
    /** A drafted paragraph: placeholder, the text streaming into it, then the paragraph in its place. */
    async draft() {
      const target = paragraph();
      const blocks = group();
      if (!target || !blocks) return;
      const id = crypto.randomUUID();
      peer.ydoc.transact(() => {
        const container = new Y.XmlElement("blockContainer");
        blocks.insert(target.index + 1, [container]);
        container.setAttribute("id", id);
        const placeholder = new Y.XmlElement(AI_PLACEHOLDER_TYPE);
        container.insert(0, [placeholder]);
        placeholder.setAttribute("intent", "Explain why load was manipulated within participants");
        placeholder.setAttribute("state", "writing");
        placeholder.setAttribute("draft", "demo");
      }, "demo-ai");
      publish({ blockId: id, activity: "writing", draft: null });
      await wait(900);
      const words = DRAFT.split(/(?<=\s)/);
      for (let count = 1; count <= words.length; count++) {
        publish({ blockId: id, activity: "writing", draft: { blockId: id, text: words.slice(0, count).join("") } });
        await wait(70);
      }
      peer.ydoc.transact(() => {
        const index = blocks.toArray().findIndex((node) => node instanceof Y.XmlElement && node.getAttribute("id") === id);
        if (index < 0) return;
        blocks.delete(index, 1);
        const container = new Y.XmlElement("blockContainer");
        blocks.insert(index, [container]);
        container.setAttribute("id", id);
        const paragraphNode = new Y.XmlElement("paragraph");
        container.insert(0, [paragraphNode]);
        const text = new Y.XmlText();
        paragraphNode.insert(0, [text]);
        text.insert(0, DRAFT, { [AI_AUTHORED_MARK]: {} });
      }, "demo-ai");
      publish(null);
    },
  };
  (window as { __scholarpenDemoAI?: typeof demo }).__scholarpenDemoAI = demo;
  return () => {
    for (const timer of timers) clearTimeout(timer);
    publish(null);
    ai.destroy();
    delete (window as { __scholarpenDemoAI?: typeof demo }).__scholarpenDemoAI;
  };
}
