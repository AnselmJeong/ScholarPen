import React, { useCallback, useEffect, useState } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { PenLine, Shield } from "lucide-react";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { rpc } from "../../rpc";
import { PanelNote, PanelSection } from "./panel-kit";
import { DraftSectionDialog } from "./DraftSectionDialog";
import { getEditorCollab } from "../../collab/editor-collab";
import { ZONE_LABEL, ZONES_MAP, setZone, zoneOf, type Zone, type ZoneTrust } from "../../../shared/collab/zones";
import type { AgentMentionableFile } from "../../../shared/rpc-types";

interface HeadingItem {
  id: string;
  title: string;
  level: number;
}

function useHeadings(editor: BlockNoteEditor<any, any, any>) {
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  useEffect(() => {
    const refresh = () => setHeadings(editor.document
      .filter((block: any) => block.type === "heading")
      .map((block: any) => ({
        id: block.id,
        title: (block.content ?? []).map((part: any) => part.text ?? "").join("").trim() || "Untitled section",
        level: block.props?.level ?? 1,
      })));
    refresh();
    return editor.onChange(refresh);
  }, [editor]);
  return headings;
}

function useZones(editor: BlockNoteEditor<any, any, any>) {
  const collab = getEditorCollab(editor);
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!collab) return;
    const map = collab.ydoc.getMap<Zone>(ZONES_MAP);
    const refresh = () => setVersion((value) => value + 1);
    map.observe(refresh);
    return () => map.unobserve(refresh);
  }, [collab]);
  return collab ? collab.ydoc.getMap<Zone>(ZONES_MAP) : null;
}

/** Blocks under a heading that hold something, which the AI reads as the author's notes. */
function notesUnder(editor: BlockNoteEditor<any, any, any>, headingId: string) {
  const blocks = editor.document as any[];
  const start = blocks.findIndex((block) => block.id === headingId);
  if (start < 0) return 0;
  let count = 0;
  for (let index = start + 1; index < blocks.length && blocks[index].type !== "heading"; index++) {
    const block = blocks[index];
    const empty = block.type === "paragraph" && (!Array.isArray(block.content) || block.content.length === 0) && !block.children?.length;
    if (!empty) count++;
  }
  return count;
}

/**
 * Per-section agreements with the AI: observe only, suggest edits, or let it
 * draft and edit directly (e.g. "the AI drafts Methods from my notes; I write
 * the Introduction"). A section the AI drafts is drafted from the dialog,
 * where the author writes the instructions and picks source files with @.
 */
export function ZonesSection({ editor, projectPath }: { editor: BlockNoteEditor<any, any, any>; projectPath?: string }) {
  const collab = getEditorCollab(editor);
  const headings = useHeadings(editor);
  const zones = useZones(editor);
  const [drafting, setDrafting] = useState<string | null>(null);
  const listFiles = useCallback(
    () => projectPath ? rpc.listAgentMentionableFiles(projectPath) : Promise.resolve([] as AgentMentionableFile[]),
    [projectPath],
  );
  if (!collab || !zones || headings.length === 0) return null;
  const configured = headings.filter((heading) => zoneOf(zones, heading.id).trust !== "auto").length;

  const update = (id: string, patch: Partial<Zone>) => {
    collab.ydoc.transact(() => setZone(zones, id, { ...zoneOf(zones, id), ...patch }));
  };
  // The zone (trust and brief) reaches Bun before the request that reads it.
  const draft = (id: string, brief: string) => collab.afterPushes(() => rpc.collabDraftSection(collab.docKey, id, brief));
  const scrollTo = (id: string) => {
    editor.setTextCursorPosition(id, "end");
    editor.focus();
  };
  const target = drafting ? headings.find((heading) => heading.id === drafting) : undefined;

  const trustOptions = (["auto", "observe", "suggest", "edit"] as ZoneTrust[]).map((trust) => ({ value: trust, label: ZONE_LABEL[trust] }));
  return (
    <PanelSection title="Work zones" icon={Shield}
      summary={configured > 0 ? `${configured} of ${headings.length} sections set` : "AI may suggest anywhere"}>
      {headings.map((heading) => {
        const zone = zoneOf(zones, heading.id);
        const brief = zone.brief?.trim() ?? "";
        return (
          <div key={heading.id} className="space-y-1" style={{ paddingLeft: `${(heading.level - 1) * 10}px` }}>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => scrollTo(heading.id)}
                className="min-w-0 flex-1 truncate text-left text-xs text-foreground hover:underline">
                {heading.title}
              </button>
              <div className="w-36 shrink-0">
                <Selector label={`AI trust for ${heading.title}`} isLabelHidden size="sm" value={zone.trust} options={trustOptions}
                  onChange={(value) => { if (value) update(heading.id, { trust: value as ZoneTrust }); }} />
              </div>
            </div>
            {zone.trust === "edit" && (
              <div className="flex items-start gap-1">
                <button type="button" aria-label={`Instructions for ${heading.title}`} onClick={() => setDrafting(heading.id)}
                  className="line-clamp-2 min-w-0 flex-1 whitespace-pre-line rounded-md border border-dashed border-border px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-accent">
                  {brief || "Add instructions and sources for the AI…"}
                </button>
                <Button label="Draft…" size="sm" variant="secondary" tooltip="Write instructions, add sources with @, and draft this section"
                  icon={<PenLine className="h-3 w-3" aria-hidden />} onClick={() => setDrafting(heading.id)} />
              </div>
            )}
          </div>
        );
      })}
      <PanelNote>
        Observe: comments only. Suggest: every edit is a tracked suggestion. AI drafts: edits apply directly and the AI can draft the section from your instructions, notes and sources. Auto: typo fixes apply, other edits are suggested.
      </PanelNote>
      <DraftSectionDialog
        isOpen={!!target}
        onOpenChange={(open) => { if (!open) setDrafting(null); }}
        sectionTitle={target?.title ?? ""}
        notesCount={target ? notesUnder(editor, target.id) : 0}
        initialBrief={target ? zoneOf(zones, target.id).brief ?? "" : ""}
        listFiles={listFiles}
        onSave={(text) => { if (target) update(target.id, { brief: text.trim() || undefined }); }}
        onDraft={(text) => target ? draft(target.id, text) : Promise.resolve()}
      />
    </PanelSection>
  );
}
