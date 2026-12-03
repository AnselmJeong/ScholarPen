import type { Node as PMNode } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import type { BlockNoteEditor } from "@blocknote/core";
import type { CitationCheckFinding } from "@shared/citation-check";

/*
 * Finds a checked citation's sentence in the editor. The audit read the saved
 * document as text with inline nodes written as `shared/manuscript-text.ts`
 * writes them (`[@key]`, `@fig-x`, `$x$`, `[^1]`); the same rendering of the
 * live paragraph maps the sentence back to editor positions.
 */

type Editor = BlockNoteEditor<any, any, any>;
type Range = { from: number; to: number };

/** How an inline atom reads in manuscript text, or null for other nodes. */
export function atomText(node: PMNode): string | null {
  const attrs = node.attrs as Record<string, unknown>;
  switch (node.type.name) {
    case "citation": return `[@${attrs.citekey ?? ""}${attrs.locator ? `, ${attrs.locator}` : ""}]`;
    case "crossReference": return `@${attrs.label ?? ""}`;
    case "inlineMath": return `$${attrs.formula ?? ""}$`;
    case "footnote": return `[^${attrs.index ?? ""}]`;
    default: return null;
  }
}

/** Where `text` (whitespace runs read as one space) is in a block's content, which starts at document position `offset`. */
export function locateRenderedText(content: PMNode, offset: number, text: string): Range | null {
  const wanted = text.replace(/\s+/g, " ").trim();
  if (!wanted) return null;
  let rendered = "";
  const starts: number[] = [];
  const ends: number[] = [];
  const push = (piece: string, start: (index: number) => number, end: (index: number) => number) => {
    for (let index = 0; index < piece.length; index++) {
      const char = /\s/.test(piece[index]) ? " " : piece[index];
      if (char === " " && (!rendered || rendered.endsWith(" "))) continue;
      rendered += char;
      starts.push(start(index));
      ends.push(end(index));
    }
  };
  content.descendants((child, pos) => {
    const at = offset + pos;
    if (child.isText) {
      push(child.text ?? "", index => at + index, index => at + index + 1);
      return false;
    }
    const atom = atomText(child);
    if (atom !== null) {
      push(atom, () => at, () => at + child.nodeSize);
      return false;
    }
    return true;
  });
  const index = rendered.indexOf(wanted);
  return index < 0 ? null : { from: starts[index], to: ends[index + wanted.length - 1] };
}

/** The citation atom for `citekey` in a block, for when the sentence itself has changed. */
function citationAtom(content: PMNode, offset: number, citekey: string): Range | null {
  let found: Range | null = null;
  content.descendants((child, pos) => {
    if (found) return false;
    if (child.type.name === "citation" && child.attrs.citekey === citekey) {
      found = { from: offset + pos, to: offset + pos + child.nodeSize };
      return false;
    }
    return true;
  });
  return found;
}

/** Where the finding's sentence is: the sentence, else its citation, else its paragraph; null when the paragraph is gone. */
export function citationSentenceRange(doc: PMNode, finding: Pick<CitationCheckFinding, "blockId" | "rawSentence" | "citekey">): Range | null {
  let range: Range | null = null;
  let block: Range | null = null;
  doc.descendants((node, pos) => {
    if (range) return false;
    if (node.type.name !== "blockContainer") return true;
    if (finding.blockId && node.attrs.id !== finding.blockId) return true;
    const content = node.firstChild;
    if (!content) return !finding.blockId;
    const offset = pos + 2;
    range = (finding.rawSentence ? locateRenderedText(content, offset, finding.rawSentence) : null) ??
      (finding.blockId ? citationAtom(content, offset, finding.citekey) : null);
    if (finding.blockId) {
      block ??= { from: offset, to: offset + content.nodeSize - 2 };
      return false;
    }
    // Without a paragraph id keep looking through the document.
    return true;
  });
  // Assigned inside the callback, which control-flow narrowing does not see.
  return (range as Range | null) ?? (block as Range | null);
}

/** Selects the finding's sentence and scrolls it into view; false when it is not in the document. */
export function revealCitationSentence(editor: Editor, finding: Pick<CitationCheckFinding, "blockId" | "rawSentence" | "citekey">): boolean {
  const view = editor.prosemirrorView;
  if (!view || view.isDestroyed) return false;
  const target = citationSentenceRange(view.state.doc, finding);
  if (!target) return false;
  try {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target.from, Math.max(target.from, target.to))).scrollIntoView());
    view.focus();
    const { node } = view.domAtPos(target.from);
    (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center", behavior: "smooth" });
  } catch { return false; }
  return true;
}
