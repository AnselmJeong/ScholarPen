import { createExtension, type ExtensionOptions } from "@blocknote/core";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import type { Awareness } from "y-protocols/awareness";
import { AI_AUTHORED_MARK } from "../../../shared/collab/ai-authorship";
import { aiActivityLabel, type AIPresence } from "../../../shared/collab/ai-presence";
import { SCHOLARPEN_AI } from "../../../shared/collab/personas";
import { diffHunks } from "../../../shared/collab/text-diff";
import { wasStreamed, watchAIPresence } from "../../collab/ai-presence";

/**
 * How the AI collaborator looks while it works, like a person editing beside
 * the author: its caret and name at the paragraph it is reading or editing
 * (`AIPresenceExtension`), and the words it writes appearing one after
 * another with that caret walking along (`AIWritingExtension`). Both are
 * decorations only; nothing here reaches the document.
 */

/** Typing pace of the reveal, and the longest a paragraph takes. */
export const REVEAL_CHARS_PER_SECOND = 55;
export const REVEAL_PARAGRAPH_MAX_MS = 1_500;
/** Paragraphs that land together are revealed in turn, but none waits longer than this. */
const REVEAL_QUEUE_MAX_MS = 4_000;
/** The caret rests at the last word before it goes. */
const LINGER_MS = 600;
/** The document arrives from the Y.Doc right after mounting; that is not the AI writing. */
const SETTLE_MS = 2_000;
const SUGGESTION_MARKS = new Set(["insertion", "deletion", "modification"]);

/** y-prosemirror marks transactions that come from the shared Y.Doc (the Bun AI peer or another pane). */
function isRemote(tr: Transaction) {
  return !!(tr.getMeta("y-sync$") as { isChangeOrigin?: boolean } | undefined)?.isChangeOrigin;
}

function reducedMotion() {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

interface Textblock { pos: number; node: PMNode }

/** Every block's text content node by block id, with its document position. */
export function textblocks(doc: PMNode) {
  const blocks = new Map<string, Textblock>();
  doc.descendants((node, pos) => {
    if (node.type.name === "blockContainer") {
      const content = node.firstChild;
      if (content?.isTextblock && typeof node.attrs.id === "string") blocks.set(node.attrs.id, { pos: pos + 1, node: content });
      return true;
    }
    return node.type.name === "blockGroup";
  });
  return blocks;
}

/** A textblock's text, an inline atom (citation, equation) read as one character. */
function plainText(node: PMNode) {
  let text = "";
  node.forEach((child) => { text += child.isText ? child.text ?? "" : "￼"; });
  return text;
}

/** A word to reveal: offsets in its textblock's content, when it appears and how long the caret stays after it. */
export interface RevealPiece { from: number; to: number; at: number; step: number }

/**
 * The words of `node` the AI has just written: text it wrote (`aiAuthored`,
 * never a suggestion, whose arrival plays on its own) where the text differs
 * from `previous` (all of it for a new block). Offsets are in the textblock's content.
 */
export function writtenPieces(previous: PMNode | null, node: PMNode) {
  const ranges: Array<{ from: number; to: number }> = [];
  if (previous) {
    let delta = 0;
    for (const hunk of diffHunks(plainText(previous), plainText(node))) {
      if (hunk.insert) ranges.push({ from: hunk.from + delta, to: hunk.from + delta + hunk.insert.length });
      delta += hunk.insert.length - (hunk.to - hunk.from);
    }
  } else {
    ranges.push({ from: 0, to: node.content.size });
  }
  const pieces: Array<{ from: number; to: number }> = [];
  let words = 0;
  for (const range of ranges) {
    node.forEach((child, offset) => {
      const start = Math.max(range.from, offset);
      const end = Math.min(range.to, offset + child.nodeSize);
      if (start >= end) return;
      if (child.marks.some((mark) => SUGGESTION_MARKS.has(mark.type.name))) return;
      if (!child.isText) {
        if (pieces.length) pieces.push({ from: start, to: end }); // an atom among the AI's words
        return;
      }
      if (!child.marks.some((mark) => mark.type.name === AI_AUTHORED_MARK)) return;
      const text = (child.text ?? "").slice(start - offset, end - offset);
      const pattern = /\s*\S+|\s+/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text))) {
        pieces.push({ from: start + match.index, to: start + match.index + match[0].length });
        if (/\S/.test(match[0])) words++;
      }
    });
  }
  return words ? pieces : [];
}

/** Paces the pieces: about `REVEAL_CHARS_PER_SECOND`, never longer than `REVEAL_PARAGRAPH_MAX_MS`. */
export function pacePieces(pieces: Array<{ from: number; to: number }>) {
  const chars = pieces.reduce((count, piece) => count + piece.to - piece.from, 0);
  const perChar = Math.min(1000 / REVEAL_CHARS_PER_SECOND, chars ? REVEAL_PARAGRAPH_MAX_MS / chars : 0);
  let written = 0;
  const paced: RevealPiece[] = pieces.map((piece) => {
    const at = Math.round(written * perChar);
    written += piece.to - piece.from;
    return { ...piece, at, step: 0 };
  });
  paced.forEach((piece, index) => {
    piece.step = index + 1 < paced.length ? Math.max(16, paced[index + 1].at - piece.at) : LINGER_MS;
  });
  return { pieces: paced, duration: Math.round(written * perChar) };
}

interface Reveal {
  id: number;
  blockId: string;
  /** The textblock as revealed; when the author changes it, the reveal stops. */
  node: PMNode;
  pieces: RevealPiece[];
  /** `Date.now()` when its first word appears, and when its caret goes. */
  start: number;
  end: number;
}

interface WritingState { reveals: Reveal[]; decorations: DecorationSet; queueEnd: number }

export const aiWritingKey = new PluginKey<WritingState>("scholarpen-ai-writing");

function caretWidget(reveal: Reveal, piece: RevealPiece) {
  return () => {
    // Timed when drawn: a caret drawn again later starts where its word's time is.
    const delay = piece.at - (Date.now() - reveal.start);
    const caret = document.createElement("span");
    caret.className = "sp-ai-caret sp-ai-caret-walk";
    caret.setAttribute("aria-hidden", "true");
    caret.style.setProperty("--sp-delay", `${delay}ms`);
    caret.style.setProperty("--sp-step", `${piece.step}ms`);
    const flag = document.createElement("span");
    flag.className = "sp-ai-flag";
    flag.textContent = SCHOLARPEN_AI.name;
    caret.append(flag);
    return caret;
  };
}

function buildDecorations(doc: PMNode, reveals: Reveal[], blocks = textblocks(doc)) {
  const decorations: Decoration[] = [];
  const now = Date.now();
  for (const reveal of reveals) {
    const block = blocks.get(reveal.blockId);
    if (!block) continue;
    const base = block.pos + 1;
    const elapsed = now - reveal.start;
    reveal.pieces.forEach((piece, index) => {
      decorations.push(Decoration.inline(base + piece.from, base + piece.to,
        { class: "sp-ai-write", style: `animation-delay:${piece.at - elapsed}ms` }));
      decorations.push(Decoration.widget(base + piece.to, caretWidget(reveal, piece),
        { side: 1, marks: [], ignoreSelection: true, key: `sp-ai-caret-${reveal.id}-${index}` }));
    });
  }
  return DecorationSet.create(doc, decorations);
}

export interface AIWritingOptions {
  /** Settings → AI → "show the AI writing"; read at each change. */
  enabled: () => boolean;
  /** How long after mounting arriving text is the document loading, not the AI writing. */
  settleMs?: number;
}

/**
 * Plays the words the AI writes into the document (direct edits, drafted
 * paragraphs) one after another with its caret, at about typing pace. A
 * paragraph that was already shown streaming into its placeholder is not
 * played again, and a paragraph stops playing as soon as the author edits it.
 */
export function aiWritingPlugin(options: AIWritingOptions) {
  const settleMs = options.settleMs ?? SETTLE_MS;
  let quietUntil = Date.now() + settleMs;
  let nextId = 0;
  return new Plugin<WritingState>({
    key: aiWritingKey,
    state: {
      init: (_, state) => ({ reveals: [], decorations: DecorationSet.create(state.doc, []), queueEnd: 0 }),
      apply: (tr, previous, oldState, newState) => {
        const now = Date.now();
        const pruning = tr.getMeta(aiWritingKey) === "prune";
        if (!tr.docChanged && !pruning) return previous;
        let reveals = previous.reveals.filter((reveal) => reveal.end > now);
        let { queueEnd } = previous;
        if (!tr.docChanged) {
          return reveals.length === previous.reveals.length ? previous
            : { reveals, queueEnd, decorations: buildDecorations(newState.doc, reveals) };
        }
        if (!isRemote(tr)) {
          if (!previous.reveals.length) return previous;
          // The author edits: a paragraph they touch stops playing and shows as it is.
          const blocks = textblocks(newState.doc);
          const kept = reveals.filter((reveal) => blocks.get(reveal.blockId)?.node.eq(reveal.node));
          if (kept.length === previous.reveals.length) {
            return { reveals: kept, queueEnd, decorations: previous.decorations.map(tr.mapping, tr.doc) };
          }
          return { reveals: kept, queueEnd, decorations: buildDecorations(newState.doc, kept, blocks) };
        }
        const playing = now >= quietUntil && options.enabled() && !reducedMotion();
        if (!playing && !previous.reveals.length) return previous;
        // A remote change replaces the whole document; blocks are found again by id.
        const before = textblocks(oldState.doc);
        const blocks = textblocks(newState.doc);
        reveals = reveals.filter((reveal) => blocks.get(reveal.blockId)?.node.eq(reveal.node));
        if (playing) {
          for (const [blockId, block] of blocks) {
            const old = before.get(blockId);
            if (old?.node.eq(block.node)) continue;
            if (!old && wasStreamed(blockId)) continue; // already seen arriving in its placeholder
            const found = writtenPieces(old?.node ?? null, block.node);
            if (!found.length) continue;
            const { pieces, duration } = pacePieces(found);
            const start = Math.min(Math.max(now, queueEnd), now + REVEAL_QUEUE_MAX_MS);
            queueEnd = start + duration + 120;
            reveals = reveals.filter((reveal) => reveal.blockId !== blockId);
            reveals.push({ id: nextId++, blockId, node: block.node, pieces, start, end: start + duration + LINGER_MS });
          }
        }
        if (!reveals.length && !previous.reveals.length) return previous;
        return { reveals, queueEnd, decorations: buildDecorations(newState.doc, reveals, blocks) };
      },
    },
    props: {
      decorations: (state) => aiWritingKey.getState(state)?.decorations,
    },
    view: (view: EditorView) => {
      quietUntil = Date.now() + settleMs;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let due = 0;
      const schedule = () => {
        const reveals = aiWritingKey.getState(view.state)?.reveals ?? [];
        if (!reveals.length) {
          if (timer) clearTimeout(timer);
          timer = null;
          return;
        }
        const next = Math.min(...reveals.map((reveal) => reveal.end));
        if (timer && due === next) return;
        if (timer) clearTimeout(timer);
        due = next;
        timer = setTimeout(() => {
          timer = null;
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(aiWritingKey, "prune").setMeta("addToHistory", false));
        }, Math.max(0, next - Date.now()) + 20);
      };
      return {
        update: schedule,
        destroy: () => { if (timer) clearTimeout(timer); },
      };
    },
  });
}

export const AIWritingExtension = createExtension(({ options }: ExtensionOptions<AIWritingOptions>) => ({
  key: "aiWriting",
  prosemirrorPlugins: [aiWritingPlugin(options)],
}));

interface PresenceState { presence: AIPresence | null; decorations: DecorationSet }

export const aiPresenceKey = new PluginKey<PresenceState>("scholarpen-ai-presence");

function presenceDecorations(doc: PMNode, presence: AIPresence | null) {
  // While a paragraph streams into its placeholder, the placeholder draws the caret.
  if (!presence || presence.draft) return DecorationSet.empty;
  const block = textblocks(doc).get(presence.blockId);
  if (!block) return DecorationSet.empty;
  const label = aiActivityLabel(presence.activity);
  return DecorationSet.create(doc, [Decoration.widget(block.pos + 1, () => {
    const caret = document.createElement("span");
    caret.className = "sp-ai-caret sp-ai-caret-presence";
    caret.setAttribute("role", "status");
    caret.setAttribute("aria-label", `${SCHOLARPEN_AI.name} ${label}`);
    const flag = document.createElement("span");
    flag.className = "sp-ai-flag";
    flag.textContent = `${SCHOLARPEN_AI.name} · ${label}`;
    caret.append(flag);
    return caret;
  }, { side: -1, marks: [], ignoreSelection: true, key: `sp-ai-presence-${presence.blockId}-${presence.activity}` })]);
}

/**
 * Shows where the AI is working and what it is doing there ("읽는 중…",
 * "고치는 중…"): its own caret and name at the start of that paragraph, read
 * from the AI's awareness state (`shared/collab/ai-presence.ts`), and feeds
 * the drafting preview to the placeholder block.
 */
export function aiPresencePlugin(options: { awareness: Awareness }) {
  return new Plugin<PresenceState>({
  key: aiPresenceKey,
  state: {
    init: () => ({ presence: null, decorations: DecorationSet.empty }),
    apply: (tr, previous, _old, newState) => {
      const meta = tr.getMeta(aiPresenceKey) as { presence: AIPresence | null } | undefined;
      if (meta) return { presence: meta.presence, decorations: presenceDecorations(newState.doc, meta.presence) };
      if (!tr.docChanged || !previous.presence) return previous;
      // A remote change replaces the whole document: find the paragraph again; a local one maps.
      const remote = isRemote(tr);
      return {
        presence: previous.presence,
        decorations: remote ? presenceDecorations(newState.doc, previous.presence) : previous.decorations.map(tr.mapping, tr.doc),
      };
    },
  },
  props: {
    decorations: (state) => aiPresenceKey.getState(state)?.decorations,
  },
  view: (view: EditorView) => {
    let latest: AIPresence | null = null;
    let queued = false;
    const stop = watchAIPresence(options.awareness, (presence) => {
      latest = presence;
      if (queued) return;
      queued = true;
      // Never from inside the view's construction or another dispatch.
      queueMicrotask(() => {
        queued = false;
        if (view.isDestroyed || aiPresenceKey.getState(view.state)?.presence === latest) return;
        view.dispatch(view.state.tr.setMeta(aiPresenceKey, { presence: latest }).setMeta("addToHistory", false));
      });
    });
    return { destroy: stop };
  },
  });
}

export const AIPresenceExtension = createExtension(({ options }: ExtensionOptions<{ awareness: Awareness }>) => ({
  key: "aiPresence",
  prosemirrorPlugins: [aiPresencePlugin(options)],
}));
