import type { BlockNoteEditor } from "@blocknote/core";

const STYLE_ID = "sp-paragraph-flash";
const FLASH_MS = 1900;
let clearTimer: number | undefined;

/**
 * Scrolls a paragraph into view and tints it briefly, without moving the
 * selection (typing must never overwrite it). The tint is a style rule, not a
 * class on ProseMirror's DOM, which ProseMirror would redraw.
 */
export function flashParagraph(editor: BlockNoteEditor<any, any, any>, blockId: string): boolean {
  const root = editor.domElement;
  if (!root) return false;
  const selector = `.bn-block-outer[data-id="${CSS.escape(blockId)}"]`;
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) return false;
  element.scrollIntoView({ block: "center", behavior: "smooth" });
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  // Clearing the rule first restarts the animation when the same paragraph is clicked again.
  style.textContent = "";
  void element.offsetWidth;
  style.textContent = `${selector} > .bn-block { animation: sp-paragraph-flash ${FLASH_MS}ms ease-out; }`;
  window.clearTimeout(clearTimer);
  clearTimer = window.setTimeout(() => { if (style) style.textContent = ""; }, FLASH_MS + 100);
  return true;
}

/** Retries for a few frames while a tab that was just shown mounts its editor. */
export function flashParagraphWhenShown(getEditor: () => BlockNoteEditor<any, any, any> | null | undefined, blockId: string, frames = 20) {
  const attempt = (left: number) => {
    const editor = getEditor();
    if (editor && flashParagraph(editor, blockId)) return;
    if (left > 0) requestAnimationFrame(() => attempt(left - 1));
  };
  requestAnimationFrame(() => attempt(frames));
}
