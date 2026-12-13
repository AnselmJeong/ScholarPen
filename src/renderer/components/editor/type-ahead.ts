import { createExtension, type ExtensionOptions } from "@blocknote/core";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import type * as Y from "yjs";
import { AI_AUTHORED_META, aiAuthoredMark } from "../../../shared/collab/ai-authorship";
import { zoneOf, type Zone } from "../../../shared/collab/zones";
import { nextWord, type ResolvedTypeAhead, type TypeAheadRequest, type TypeAheadResult } from "../../../shared/type-ahead";

/**
 * Type-ahead in the editor: after the author pauses at the end of a paragraph
 * (or presses ⌘J, or types `+++`), the AI's next words appear in grey after
 * the cursor. Tab accepts them, ⌥→ accepts one word, typing the same letters
 * walks through them, anything else drops them. The grey text is a widget
 * decoration: it never enters the Y.Doc, the snapshot or an export. Accepted
 * words carry the `aiAuthored` mark like any other AI-written text.
 */

export interface TypeAheadState {
  /** Suggested words, shown after `pos`. */
  ghost: { pos: number; text: string } | null;
  /** A ⌘J / `+++` request is running for this position. */
  loading: number | null;
  /** Why a ⌘J / `+++` request brought nothing, shown briefly at `pos`. */
  notice: { pos: number; text: string } | null;
  /** Counts the author's own edits, so the view knows when to wait for a pause. */
  edits: number;
}

export type TypeAheadMeta =
  | { type: "show"; pos: number; text: string }
  | { type: "loading"; pos: number }
  | { type: "notice"; pos: number; text: string }
  | { type: "clear" };

export const typeAheadKey = new PluginKey<TypeAheadState>("scholarpen-type-ahead");

const INITIAL: TypeAheadState = { ghost: null, loading: null, notice: null, edits: 0 };
const SUGGESTION_MARKS = new Set(["insertion", "deletion", "modification", "pendingNode"]);
/** Blocks whose text the author writes as prose. */
const PROSE_BLOCKS = new Set(["paragraph", "bulletListItem", "numberedListItem", "checkListItem", "quote", "abstract"]);
const NOTICE_MS = 4_000;

const isRemote = (tr: Transaction) => !!(tr.getMeta("y-sync$") as { isChangeOrigin?: boolean } | undefined)?.isChangeOrigin;

/** True when the transaction only adds or removes marks (e.g. the authorship plugin after typing). */
function marksOnly(tr: Transaction) {
  return tr.steps.every((step) => {
    const type = (step.toJSON() as { stepType?: string }).stepType;
    return type === "addMark" || type === "removeMark";
  });
}

/** The text a transaction typed at `pos`, when typing there is all it did. */
function typedAt(tr: Transaction, pos: number): string | null {
  if (tr.steps.length !== 1) return null;
  const step = tr.steps[0] as unknown as { from?: number; to?: number; slice?: { openStart: number; openEnd: number; content: PMNode["content"] } };
  if ((step as unknown as { toJSON(): { stepType?: string } }).toJSON().stepType !== "replace") return null;
  if (step.from !== pos || step.to !== pos || !step.slice || step.slice.openStart || step.slice.openEnd) return null;
  let text = "";
  let plain = true;
  step.slice.content.forEach((node) => { if (node.isText) text += node.text; else plain = false; });
  return plain && text ? text : null;
}

/** The text of a position's textblock up to it; null outside a textblock. */
function textBefore(doc: PMNode, pos: number) {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  return $pos.parent.isTextblock ? $pos.parent.textBetween(0, $pos.parentOffset, undefined, "￼") : null;
}

/**
 * Where a cursor-anchored position is after another peer's edit or an appended transaction, or null when
 * the text before it changed. y-prosemirror replaces the whole document for every remote change, so the
 * step map alone would send it to the start of the document; the cursor y-prosemirror restored is tried next.
 */
function follow(tr: Transaction, pos: number) {
  const before = textBefore(tr.before, pos);
  if (before === null) return null;
  const mapped = tr.mapping.mapResult(pos, -1);
  if (!mapped.deleted && textBefore(tr.doc, mapped.pos) === before) return mapped.pos;
  const { selection } = tr;
  return selection.empty && textBefore(tr.doc, selection.head) === before ? selection.head : null;
}

export function applyTypeAhead(tr: Transaction, previous: TypeAheadState): TypeAheadState {
  let { ghost, loading, notice, edits } = previous;
  if (tr.docChanged) {
    // Other peers' edits, and marks appended after a keystroke, move the suggestion without dropping it.
    const passive = isRemote(tr) || !!tr.getMeta("appendedTransaction") || marksOnly(tr);
    if (!passive) edits++;
    if (ghost) {
      if (passive) {
        const pos = follow(tr, ghost.pos);
        ghost = pos === null ? null : { ...ghost, pos };
      } else {
        const typed = typedAt(tr, ghost.pos);
        ghost = typed && typed.length < ghost.text.length && ghost.text.startsWith(typed)
          ? { pos: ghost.pos + typed.length, text: ghost.text.slice(typed.length) }
          : null;
      }
    }
    if (loading !== null) loading = passive ? follow(tr, loading) : null;
    if (notice) {
      const pos = passive ? follow(tr, notice.pos) : null;
      notice = pos === null ? null : { ...notice, pos };
    }
  }
  const meta = tr.getMeta(typeAheadKey) as TypeAheadMeta | undefined;
  if (meta) {
    switch (meta.type) {
      case "show": return { ghost: { pos: meta.pos, text: meta.text }, loading: null, notice: null, edits };
      case "loading": return { ghost: null, loading: meta.pos, notice: null, edits };
      case "notice": return { ghost: null, loading: null, notice: { pos: meta.pos, text: meta.text }, edits };
      case "clear": return { ghost: null, loading: null, notice: null, edits };
    }
  }
  if (tr.selectionSet && !tr.docChanged) {
    const { selection } = tr;
    const at = (pos: number) => selection.empty && selection.head === pos;
    if (ghost && !at(ghost.pos)) ghost = null;
    if (loading !== null && !at(loading)) loading = null;
    notice = null;
  }
  return ghost === previous.ghost && loading === previous.loading && notice === previous.notice && edits === previous.edits
    ? previous
    : { ghost, loading, notice, edits };
}

/** Inserts the suggestion (or its first word) at the cursor as AI-written text. */
export function acceptSuggestion(state: EditorState, wordOnly = false): Transaction | null {
  const ghost = typeAheadKey.getState(state)?.ghost;
  if (!ghost) return null;
  const text = wordOnly ? nextWord(ghost.text) : ghost.text;
  const end = ghost.pos + text.length;
  const tr = state.tr.insertText(text, ghost.pos);
  const mark = aiAuthoredMark(state.schema);
  if (mark) tr.addMark(ghost.pos, end, mark);
  tr.setSelection(TextSelection.create(tr.doc, end));
  const rest = ghost.text.slice(text.length);
  tr.setMeta(typeAheadKey, rest ? { type: "show", pos: end, text: rest } satisfies TypeAheadMeta : { type: "clear" } satisfies TypeAheadMeta);
  tr.setMeta(AI_AUTHORED_META, true);
  return tr.scrollIntoView();
}

// ── Context ───────────────────────────────────────────────────────

/** Readable inline text of a textblock between two offsets; pending suggested insertions are left out. */
function inlineText(block: PMNode, from = 0, to = block.content.size) {
  let text = "";
  block.forEach((child, offset) => {
    const start = offset;
    const end = offset + child.nodeSize;
    if (end <= from || start >= to) return;
    if (child.marks.some((mark) => mark.type.name === "insertion")) return;
    if (child.isText) {
      text += child.text!.slice(Math.max(0, from - start), Math.min(child.nodeSize, to - start));
      return;
    }
    const attrs = child.attrs as Record<string, unknown>;
    switch (child.type.name) {
      case "citation": text += `[@${attrs.citekey ?? ""}${attrs.locator ? `, ${attrs.locator}` : ""}]`; break;
      case "inlineMath": text += `$${attrs.formula ?? ""}$`; break;
      case "crossReference": text += `@${attrs.label ?? ""}`; break;
      case "footnote": break;
      case "hardBreak": text += " "; break;
      default: text += child.textContent;
    }
  });
  return text;
}

export interface CursorContext { before: string; after: string; section: string[] }

/** The document's text before and after `pos` (headings as `#`, blocks apart by blank lines) and the headings above it. */
export function cursorContext(doc: PMNode, pos: number, limits = { before: 4_000, after: 800 }): CursorContext {
  const before: string[] = [];
  const after: string[] = [];
  let afterLength = 0;
  const headings: Array<{ level: number; text: string }> = [];
  doc.descendants((node, nodePos) => {
    if (!node.isTextblock) return afterLength < limits.after;
    const start = nodePos + 1;
    const end = start + node.content.size;
    const heading = node.type.name === "heading";
    const level = Number((node.attrs as { level?: number }).level) || 1;
    const prefix = heading ? `${"#".repeat(level)} ` : "";
    if (end < pos) {
      const text = inlineText(node);
      if (text.trim()) before.push(prefix + text);
      if (heading && text.trim()) {
        while (headings.length && headings.at(-1)!.level >= level) headings.pop();
        headings.push({ level, text: text.trim() });
      }
    } else if (start > pos) {
      const text = inlineText(node);
      if (text.trim()) { after.push(prefix + text); afterLength += text.length; }
    } else {
      before.push(prefix + inlineText(node, 0, pos - start));
      const rest = inlineText(node, pos - start);
      after.push(rest);
      afterLength += rest.length;
    }
    return false;
  });
  let tail = "";
  for (let i = before.length - 1; i >= 0 && tail.length < limits.before; i--) tail = i === before.length - 1 ? before[i] : `${before[i]}\n\n${tail}`;
  const head = after.join("\n\n");
  return {
    before: tail.length > limits.before ? tail.slice(-limits.before) : tail,
    after: head.slice(0, limits.after),
    section: headings.map((heading) => heading.text),
  };
}

function hasSuggestions(block: PMNode) {
  let found = false;
  block.descendants((node) => {
    if (!found && node.marks.some((mark) => SUGGESTION_MARKS.has(mark.type.name))) found = true;
    return !found;
  });
  return found;
}

/** The work zone of the section the position sits in (heading-delimited, top-level blocks). */
function sectionTrust(doc: PMNode, pos: number, zones: Y.Map<Zone> | null) {
  if (!zones) return "auto";
  const $pos = doc.resolve(pos);
  const group = doc.firstChild;
  if (!group || $pos.depth < 2) return "auto";
  const index = $pos.index(1);
  let headingId: string | null = null;
  for (let i = 0; i <= index && i < group.childCount; i++) {
    const block = group.child(i);
    if (block.firstChild?.type.name === "heading") headingId = String(block.attrs.id ?? "") || null;
  }
  return zoneOf(zones, headingId).trust;
}

export type Eligibility = { pos: number } | { reason: string | null };

/** Whether a suggestion may be asked for at the cursor, and why not (for ⌘J). */
export function eligibility(state: EditorState, manual: boolean, zones: Y.Map<Zone> | null): Eligibility {
  const { selection } = state;
  const refuse = (reason: string) => ({ reason: manual ? reason : null });
  if (!selection.empty) return refuse("선택을 풀고 이어 쓸 곳에 커서를 둔 뒤 ⌘J를 누르세요.");
  const $head = selection.$head;
  const block = $head.parent;
  if (!block.isTextblock || block.type.spec.code) return refuse("이 블록에서는 이어 쓰기를 제안하지 않습니다.");
  if (!PROSE_BLOCKS.has(block.type.name) && !(manual && block.type.name === "heading")) return refuse("이 블록에서는 이어 쓰기를 제안하지 않습니다.");
  const typed = block.textBetween(0, $head.parentOffset, undefined, "￼");
  if (!manual) {
    if (block.textBetween($head.parentOffset, block.content.size, undefined, "￼").trim()) return { reason: null };
    if (!typed.trim()) return { reason: null };
    const token = typed.split(/\s/).at(-1) ?? "";
    // A slash menu, a citation or mention being typed, or a `+++` in progress.
    if (/^(?:\/|@|\[@)/.test(token) || /\+$/.test(typed)) return { reason: null };
  }
  if (hasSuggestions(block)) return refuse("검토하지 않은 AI 수정이 있는 문단에서는 제안하지 않습니다.");
  if (sectionTrust(state.doc, selection.head, zones) === "observe") return refuse("이 섹션은 Observe로 설정되어 있어 AI가 글을 쓰지 않습니다.");
  return { pos: selection.head };
}

// ── Widgets ──────────────────────────────────────────────────────

function widget(className: string, text: string, hint?: string) {
  return () => {
    const span = document.createElement("span");
    span.className = className;
    span.setAttribute("contenteditable", "false");
    span.textContent = text;
    if (hint) {
      const key = document.createElement("kbd");
      key.className = "sp-type-ahead-key";
      key.textContent = hint;
      span.appendChild(key);
    }
    return span;
  };
}

function decorations(state: EditorState) {
  const current = typeAheadKey.getState(state);
  if (!current) return null;
  if (current.ghost) {
    return DecorationSet.create(state.doc, [Decoration.widget(current.ghost.pos, widget("sp-type-ahead", current.ghost.text, "Tab"), {
      side: 1, key: `type-ahead:${current.ghost.text}`, ignoreSelection: true,
    })]);
  }
  if (current.loading !== null) {
    return DecorationSet.create(state.doc, [Decoration.widget(current.loading, widget("sp-type-ahead-loading", "…"), {
      side: 1, key: "type-ahead-loading", ignoreSelection: true,
    })]);
  }
  if (current.notice) {
    return DecorationSet.create(state.doc, [Decoration.widget(current.notice.pos, widget("sp-type-ahead-notice", current.notice.text), {
      side: 1, key: `type-ahead-notice:${current.notice.text}`, ignoreSelection: true,
    })]);
  }
  return null;
}

// ── Plugin ───────────────────────────────────────────────────────

export interface TypeAheadOptions {
  config(): ResolvedTypeAhead;
  /** The open document, for project context. */
  target(): { projectPath: string | null; filename: string | null };
  /** Work zones of the document (Observe sections get no suggestions). */
  zones: Y.Map<Zone> | null;
  request(request: TypeAheadRequest): Promise<TypeAheadResult>;
  cancel(requestId: string): unknown;
}

/** Something of type-ahead is on screen (grey text, the waiting dots or a notice). */
const showing = (state: TypeAheadState | undefined) => !!state && (!!state.ghost || state.loading !== null || !!state.notice);

const isManualShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === "j" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

export function typeAheadPlugin(options: TypeAheadOptions) {
  let requestManual: ((view: EditorView) => void) | null = null;
  let stopRequests: (() => void) | null = null;
  const clear = (view: EditorView) => view.dispatch(view.state.tr.setMeta(typeAheadKey, { type: "clear" } satisfies TypeAheadMeta));

  return new Plugin<TypeAheadState>({
    key: typeAheadKey,
    state: {
      init: () => INITIAL,
      apply: (tr, previous) => applyTypeAhead(tr, previous),
    },
    props: {
      decorations,
      handleKeyDown(view, event) {
        if (view.composing || event.isComposing) return false;
        const current = typeAheadKey.getState(view.state);
        if (current?.ghost) {
          const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
          if (event.key === "Tab" && plain) {
            const tr = acceptSuggestion(view.state);
            if (tr) view.dispatch(tr);
            return true;
          }
          if (event.key === "ArrowRight" && (event.altKey || event.metaKey) && !event.shiftKey && !event.ctrlKey) {
            const tr = acceptSuggestion(view.state, true);
            if (tr) view.dispatch(tr);
            return true;
          }
        }
        if (event.key === "Escape" && showing(current)) {
          stopRequests?.();
          clear(view);
          return true;
        }
        if (isManualShortcut(event) && options.config().enabled) {
          requestManual?.(view);
          return true;
        }
        return false;
      },
      handleTextInput(view, from, to, text) {
        // `+++` asks for a suggestion, like ⌘J; the pluses are not kept (typed one by one or arriving at once).
        if (from !== to || !text.endsWith("+") || !options.config().enabled) return false;
        const $from = view.state.doc.resolve(from);
        const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 2), $from.parentOffset, undefined, "￼");
        if (!(before + text).endsWith("+++")) return false;
        const fromText = Math.min(3, text.length);
        const fromBefore = 3 - fromText;
        const tr = view.state.tr.delete(from - fromBefore, from);
        const kept = text.slice(0, text.length - fromText);
        if (kept) tr.insertText(kept, from - fromBefore);
        view.dispatch(tr);
        requestManual?.(view);
        return true;
      },
      handleDOMEvents: {
        compositionstart(view) {
          // Korean input composes in place: the grey text goes before the first syllable does.
          if (showing(typeAheadKey.getState(view.state))) { stopRequests?.(); clear(view); }
          return false;
        },
        blur(view) {
          const current = typeAheadKey.getState(view.state);
          stopRequests?.();
          if (current && (current.ghost || current.loading !== null)) clear(view);
          return false;
        },
      },
    },
    view(view) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let noticeTimer: ReturnType<typeof setTimeout> | null = null;
      let pending: { id: string; manual: boolean } | null = null;
      let lastEdits = typeAheadKey.getState(view.state)?.edits ?? 0;

      const stop = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (pending) { void options.cancel(pending.id); pending = null; }
      };
      stopRequests = stop;

      const run = async (manual: boolean) => {
        if (view.isDestroyed || !view.editable || view.composing) return;
        if (!manual && !view.hasFocus()) return;
        const state = view.state;
        const allowed = eligibility(state, manual, options.zones);
        if (!("pos" in allowed)) {
          if (manual && allowed.reason) view.dispatch(state.tr.setMeta(typeAheadKey, { type: "notice", pos: state.selection.head, text: allowed.reason } satisfies TypeAheadMeta));
          return;
        }
        const context = cursorContext(state.doc, allowed.pos);
        if (!manual && context.before.replace(/\s+/g, "").length < 20) return;
        stop();
        const id = crypto.randomUUID();
        pending = { id, manual };
        if (manual) view.dispatch(state.tr.setMeta(typeAheadKey, { type: "loading", pos: allowed.pos } satisfies TypeAheadMeta));
        let result: TypeAheadResult;
        try {
          result = await options.request({ requestId: id, ...options.target(), ...context, manual });
        } catch (error) {
          result = { requestId: id, text: "", notice: `제안을 만들지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
        }
        if (view.isDestroyed || pending?.id !== id) return;
        pending = null;
        const now = view.state;
        // Show it only where it was asked for: same text around an unmoved cursor.
        const here = now.selection.empty ? cursorContext(now.doc, now.selection.head) : null;
        if (!here || here.before !== context.before || here.after !== context.after) {
          if (typeAheadKey.getState(now)?.loading != null) clear(view);
          return;
        }
        const pos = now.selection.head;
        if (result.text) {
          view.dispatch(now.tr.setMeta(typeAheadKey, { type: "show", pos, text: result.text } satisfies TypeAheadMeta));
        } else if (manual) {
          view.dispatch(now.tr.setMeta(typeAheadKey, { type: "notice", pos, text: result.notice ?? "이어 쓸 말을 찾지 못했습니다." } satisfies TypeAheadMeta));
          if (noticeTimer) clearTimeout(noticeTimer);
          noticeTimer = setTimeout(() => {
            if (!view.isDestroyed && typeAheadKey.getState(view.state)?.notice) clear(view);
          }, NOTICE_MS);
        }
      };
      requestManual = (target) => { if (target === view) void run(true); };

      return {
        update(view, previous) {
          const current = typeAheadKey.getState(view.state);
          if (!current) return;
          if (current.edits !== lastEdits) {
            lastEdits = current.edits;
            stop();
            const config = options.config();
            // A suggestion the author is typing through needs no new request.
            if (!current.ghost && config.enabled && config.trigger === "auto" && config.autoAllowed) {
              timer = setTimeout(() => { timer = null; void run(false); }, config.delayMs);
            }
          } else if (!view.state.selection.eq(previous.selection)) {
            // The cursor moved away: an answer for the old spot would land nowhere.
            stop();
          }
        },
        destroy() {
          stop();
          if (noticeTimer) clearTimeout(noticeTimer);
          requestManual = null;
          stopRequests = null;
        },
      };
    },
  });
}

/** BlockNote extension; runs before the default keymap so Tab accepts a suggestion instead of nesting the block. */
export const TypeAheadExtension = createExtension(({ options }: ExtensionOptions<TypeAheadOptions>) => ({
  key: "typeAhead",
  runsBefore: ["default"],
  prosemirrorPlugins: [typeAheadPlugin(options)],
} as const));
