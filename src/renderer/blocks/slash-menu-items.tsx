import { extensionEnabled } from "../extensions/state";
import React from "react";
import { insertOrUpdateBlockForSlashMenu, BlockNoteEditor } from "@blocknote/core";
import { DefaultReactSuggestionItem } from "@blocknote/react";
import { getAIDictionary } from "@blocknote/xl-ai";
import { MessageSquarePlus, Sparkles } from "lucide-react";
import type { ScholarEditor } from "./schema";

// ── Scholar custom slash-menu items ────────────────────────────────────────

export function getScholarSlashMenuItems(
  editor: ScholarEditor,
  onOpenCitationLookup: () => void,
  onAddComment: () => void,
  onHumanize: () => void,
  onRemoveWatermark: () => void,
  onAIScore?: () => void,
): DefaultReactSuggestionItem[] {
  // Ordered by how often each is used.
  return [
    // Insert DOI or ISBN — opens a dialog that resolves either and inserts an inline citation
    {
      title: "Insert DOI or ISBN",
      aliases: ["doi", "isbn", "book", "cite", "citation", "reference", "bib", "bibliography"],
      group: "Scholar",
      icon: <span className="text-xs font-mono font-bold leading-none">DOI</span>,
      subtext: "Resolve a DOI or a book's ISBN and insert as inline citation",
      onItemClick: onOpenCitationLookup,
    },
    // Math equation block
    {
      title: "Math Equation",
      aliases: ["math", "latex", "equation", "formula"],
      group: "Scholar",
      icon: <span className="text-base font-serif">∑</span>,
      subtext: "Insert a KaTeX equation block",
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "math" }),
    },
    {
      title: "Explain Equation",
      aliases: ["explain", "note", "callout", "alert", "읽는 법", "수식", "설명"],
      group: "Scholar",
      icon: <span className="text-base">ⓘ</span>,
      subtext: "수식 읽는 법 · 설명 박스",
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "note" }),
    },
    // A comment without a selection: a request about the whole manuscript
    {
      title: "Add Comment",
      aliases: ["comment", "memo", "코멘트", "댓글", "메모"],
      group: "Scholar",
      icon: <MessageSquarePlus size={18} />,
      subtext: "Ask ScholarPen AI to change the whole manuscript",
      onItemClick: onAddComment,
    },
    // Humanize the manuscript with the rulebook for its dominant language
    {
      title: "Humanize",
      aliases: ["humanize", "im-not-ai", "윤문", "어투", "자연스럽게", "ai티"],
      group: "Scholar",
      icon: <Sparkles size={18} />,
      subtext: "현재 문서 전체 · 언어 자동 감지 · 한국어 / 영어 문체 다듬기",
      onItemClick: onHumanize,
    },
    {
      title: "Remove watermark",
      aliases: ["remove-watermark", "watermark", "워터마크", "숨은문자"],
      group: "Scholar",
      icon: <Sparkles size={18} />,
      subtext: "현재 문서 전체 · 숨은 유니코드·특수 공백 정리 · Undo 가능",
      onItemClick: onRemoveWatermark,
    },
    ...(onAIScore ? [{
      title: "AI writing score",
      aliases: ["ai-score", "detect-ai", "AI검사", "AI확률", "작성가능성"],
      group: "Scholar",
      icon: <span className="text-xs font-mono">AI?</span>,
      subtext: "DetectorScope · 이전 결과를 지우고 현재 본문 분석",
      onItemClick: onAIScore,
    }] : []),
    // Figure block
    {
      title: "Figure",
      aliases: ["figure", "image", "img", "picture"],
      group: "Scholar",
      icon: <span className="text-base">🖼</span>,
      subtext: "Insert an image with caption",
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "figure" }),
    },
    // Abstract block
    {
      title: "Abstract",
      aliases: ["abstract", "summary"],
      group: "Scholar",
      icon: <span className="text-base">📝</span>,
      subtext: "Insert structured abstract section",
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "abstract" }),
    },
  ].filter(item => {
    const owner = item.title === "Insert DOI or ISBN" ? "scholarpen.bibliography"
      : item.title === "AI writing score" ? "scholarpen.ai-writing-score"
      : item.title === "Humanize" || item.title === "Remove watermark" ? "scholarpen.text-cleanup" : null;
    return !owner || extensionEnabled(owner);
  });
}

// ── Custom heading items H1–H5 ─────────────────────────────────────────────

export function getCustomHeadingSlashMenuItems(
  editor: ScholarEditor
): DefaultReactSuggestionItem[] {
  return ([1, 2, 3, 4, 5] as const).map((level) => {
    return {
      title: `Heading ${level}`,
      aliases: [`h${level}`, `heading${level}`],
      group: "Headings",
      icon: <span className="text-sm font-bold leading-none">H{level}</span>,
      subtext: `Heading level ${level}`,
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, {
          type: "heading",
          props: { level },
        }),
    };
  });
}

// ── Keys to exclude from the default slash menu ────────────────────────────
// We remove: all default heading variants (replaced by custom H1–H5 above),
// toggle headings, video, audio, file, and emoji.
const EXCLUDED_KEYS = new Set([
  "heading",
  "heading_2",
  "heading_3",
  "heading_4",
  "heading_5",
  "heading_6",
  "toggle_heading",
  "toggle_heading_2",
  "toggle_heading_3",
  "video",
  "audio",
  "file",
  "emoji",
]);

export function filterDefaultSlashMenuItems(
  items: DefaultReactSuggestionItem[]
): DefaultReactSuggestionItem[] {
  return items.filter(
    (item) => !EXCLUDED_KEYS.has((item as any).key ?? "")
  );
}

/**
 * Custom AI slash menu items that uses string key lookup instead of factory lookup.
 * This works around a BlockNote issue where editor.getExtension(AIExtension) fails
 * when the extension is instantiated with options.
 */
export function getAISlashMenuItemsFixed(
  editor: BlockNoteEditor<any, any, any>
): DefaultReactSuggestionItem[] {
  // Use string key lookup instead of factory function lookup
  const ai = editor.getExtension("ai") as { openAIMenuAtBlock?: (blockId: string) => void } | undefined;
  if (!ai) {
    console.log("[getAISlashMenuItemsFixed] AI extension not found by key 'ai'");
    return [];
  }
  const openAIMenuAtBlock = ai.openAIMenuAtBlock;
  if (!openAIMenuAtBlock) {
    console.log("[getAISlashMenuItemsFixed] AI extension cannot open menu by block");
    return [];
  }
  console.log("[getAISlashMenuItemsFixed] AI extension found, creating slash menu item");

  const items = [
    {
      key: "ai",
      onItemClick: () => {
        const cursor = editor.getTextCursorPosition();
        if (
          cursor.block.content &&
          Array.isArray(cursor.block.content) &&
          cursor.block.content.length === 0 &&
          cursor.prevBlock
        ) {
          openAIMenuAtBlock(cursor.prevBlock.id);
        } else {
          openAIMenuAtBlock(cursor.block.id);
        }
      },
      ...getAIDictionary(editor).slash_menu.ai,
      icon: <Sparkles size={18} />,
    },
  ];

  return items;
}
