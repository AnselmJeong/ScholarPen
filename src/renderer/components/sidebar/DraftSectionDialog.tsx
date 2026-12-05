import React, { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { PenLine } from "lucide-react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Token } from "@astryxdesign/core/Token";
import { AppDialog } from "@/components/ui/app-dialog";
import { cn } from "@/lib/utils";
import { findFileMentionAt, insertFileMentionAt, parseFileMentions, removeFileMention } from "@shared/file-mentions";
import type { AgentMentionableFile } from "@shared/rpc-types";

const MAX_LISTED_FILES = 50;

/** Project files whose path or name holds the query, names starting with it first. */
export function matchingFiles(files: AgentMentionableFile[], query: string) {
  const search = query.toLowerCase();
  return files
    .filter((file) => file.displayPath.toLowerCase().includes(search) || file.name.toLowerCase().includes(search))
    .sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(search);
      const bStarts = b.name.toLowerCase().startsWith(search);
      if (aStarts !== bStarts) return aStarts ? -1 : 1;
      return a.displayPath.localeCompare(b.displayPath);
    })
    .slice(0, MAX_LISTED_FILES);
}

/**
 * Where the author tells the AI what a section should say before it drafts
 * it: a roomy instructions box in which @ picks project files (other
 * manuscripts, notes, .qmd chapters) that the AI reads as sources. The
 * instructions stay with the section as its brief.
 */
export function DraftSectionDialog({
  isOpen,
  onOpenChange,
  sectionTitle,
  notesCount,
  initialBrief,
  listFiles,
  onSave,
  onDraft,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  sectionTitle: string;
  /** Blocks under the heading, which the AI reads as the author's notes. */
  notesCount: number;
  initialBrief: string;
  listFiles: () => Promise<AgentMentionableFile[]>;
  /** Keeps the instructions with the section. */
  onSave: (brief: string) => void;
  /** Starts drafting; rejects with the reason it could not start (e.g. a file it cannot read). */
  onDraft: (brief: string) => Promise<void>;
}) {
  const [brief, setBrief] = useState(initialBrief);
  const [caret, setCaret] = useState(initialBrief.length);
  const [files, setFiles] = useState<AgentMentionableFile[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  /** Where the @ query starts that Escape closed, so the list stays shut for it. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const opening = useRef({ initialBrief, listFiles });
  opening.current = { initialBrief, listFiles };

  // Astryx keeps a closed dialog mounted: start from the saved brief every time it opens,
  // and only then (saving the brief changes `initialBrief` while the dialog is open).
  useEffect(() => {
    if (!isOpen) return;
    const { initialBrief: saved, listFiles: list } = opening.current;
    setBrief(saved);
    setCaret(saved.length);
    setDismissed(null);
    setError(null);
    setBusy(false);
    let current = true;
    list()
      .then((entries) => { if (current) { setFiles(entries); setFilesError(null); } })
      .catch((reason) => { if (current) setFilesError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [isOpen]);

  const mention = findFileMentionAt(brief, caret);
  const options = mention && mention.start !== dismissed ? matchingFiles(files, mention.query) : [];
  useEffect(() => { setActive(0); }, [mention?.start, mention?.query]);

  const sources = useMemo(() => {
    const paths = [...new Set(parseFileMentions(brief).filter((item) => item.syntax === "bracketed").map((item) => item.value))];
    return paths.map((path) => ({ path, name: files.find((file) => file.displayPath === path)?.name ?? path.split("/").filter(Boolean).pop() ?? path }));
  }, [brief, files]);

  const syncCaret = () => { if (field.current) setCaret(field.current.selectionStart ?? brief.length); };

  const choose = (file: AgentMentionableFile) => {
    const next = insertFileMentionAt(brief, caret, file.displayPath);
    setBrief(next.value);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const draft = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onSave(brief);
    try {
      await onDraft(brief);
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Let Korean and Japanese input finish composing before Enter means anything.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      void draft();
      return;
    }
    if (!options.length || !mention) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => event.key === "ArrowDown" ? Math.min(index + 1, options.length - 1) : Math.max(index - 1, 0));
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      choose(options[Math.min(active, options.length - 1)]);
    } else if (event.key === "Escape") {
      // Close the file list, not the dialog.
      event.preventDefault();
      event.stopPropagation();
      setDismissed(mention.start);
    }
  };

  return (
    <AppDialog
      isOpen={isOpen}
      onOpenChange={(open) => { if (!busy) onOpenChange(open); }}
      title={`Draft “${sectionTitle}”`}
      subtitle="ScholarPen AI plans the section's paragraphs, then writes them one by one after what is already under the heading. AI edits in this section apply directly; one undo takes the whole draft back."
      width={680}
      purpose={busy ? "required" : "form"}
      footerStart={<HStack gap={1} vAlign="center"><Kbd keys="mod+enter" /><Text type="supporting">to draft</Text></HStack>}
      footer={<>
        <Button label="Cancel" variant="secondary" isDisabled={busy} onClick={() => onOpenChange(false)} />
        <Button label="Save instructions" variant="secondary" isDisabled={busy} onClick={() => { onSave(brief); onOpenChange(false); }} />
        <Button label="Draft" variant="primary" isLoading={busy} icon={<PenLine className="h-3.5 w-3.5" aria-hidden />} onClick={() => void draft()} />
      </>}
    >
      <div onKeyDownCapture={onKeyDown} onKeyUp={syncCaret} onMouseUp={syncCaret}>
        <TextArea
          ref={field}
          label="What should this section say?"
          description="Describe the argument, the points to cover and their order. Type @ to add a project file as a source."
          value={brief}
          rows={12}
          hasAutoFocus
          isDisabled={busy}
          placeholder="e.g. Explain why ketamine moved attention from delayed to rapid antidepressant effects, and how ketamine and the classic psychedelics differ. Use @[resources/06-2 Disruption.qmd]."
          onChange={(value, event) => {
            setBrief(value);
            setCaret(event.target.selectionStart ?? value.length);
            setDismissed(null);
          }}
        />
      </div>
      {options.length > 0 && (
        <div role="listbox" aria-label="Project files"
          className="max-h-56 overflow-y-auto rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-sm">
          {options.map((file, index) => (
            <button key={file.path} type="button" role="option" aria-selected={index === active}
              onMouseDown={(event) => { event.preventDefault(); choose(file); }}
              className={cn(
                "mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent",
                index === active && "bg-accent",
              )}>
              <span className="shrink-0 font-mono-ui text-xs text-muted-foreground">@</span>
              <span className="truncate text-xs text-foreground">{file.name}</span>
              <span className="truncate text-[11px] text-muted-foreground">{file.displayPath}</span>
            </button>
          ))}
        </div>
      )}
      <HStack gap={1} vAlign="center" wrap="wrap">
        <Text type="supporting">Sources:</Text>
        {sources.length === 0
          ? <Text type="supporting">none yet. Type @ in the box to add one.</Text>
          : sources.map((source) => (
            <Token key={source.path} size="sm" label={`@${source.name}`}
              onRemove={busy ? undefined : () => setBrief((value) => removeFileMention(value, source.path))} />
          ))}
      </HStack>
      <Text type="supporting">
        {notesCount > 0
          ? `The AI also reads the ${notesCount} ${notesCount === 1 ? "block" : "blocks"} under this heading as your notes, and the rest of the manuscript for context.`
          : "There is nothing under this heading yet: the AI writes from these instructions, the sources and the rest of the manuscript."}
      </Text>
      {filesError && <Banner status="warning" title={`Project files could not be listed: ${filesError}`} />}
      {error && <Banner status="error" title={error} />}
    </AppDialog>
  );
}
