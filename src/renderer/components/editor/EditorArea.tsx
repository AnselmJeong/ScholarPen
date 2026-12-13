import { punctuationSnapshot } from "../../extensions/writing-preferences";
import { useExtensionEnabled, useExtensions } from "../../extensions/state";
import type { DocumentFindRequest } from "../../utils/editor-text-find";
import { NoteToolbarButton } from "../../blocks/note-toolbar-button";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  buildDoiResolverUrl,
  buildDoiCitationInsertionPlan,
  buildIsbnCitationInsertionPlan,
  normalizeDoi,
  parseBibtexCitekeys,
  parseBibtexEntries,
} from "../../../shared/bibtex-utils";
import { useIsDark } from "../../main";
import {
  useCreateBlockNote,
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  FormattingToolbar,
  FormattingToolbarController,
  BasicTextStyleButton,
  TextAlignButton,
  ColorStyleButton,
  NestBlockButton,
  UnnestBlockButton,
  CreateLinkButton,
  AddCommentButton,
} from "@blocknote/react";
import { CommentsExtension } from "@blocknote/core/comments";
import { withCollaboration } from "@blocknote/core/yjs";
import { SuggestionMarksExtension } from "../../blocks/suggestion-marks";
import { resolveCollabUsers, LOCAL_COLOR } from "../../collab/users";
import { requestAIScoreManuscript, requestHumanizeManuscript, requestRemoveWatermarkManuscript, ScholarFloatingComposerController, startCommentAtCursor } from "../../collab/comment-composer";
import { CommentFileMentionsProvider } from "../../collab/comment-file-mentions";
import { AIToolbarButton, AIMenuController } from "@blocknote/xl-ai";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import { MessageSquare, Sparkles } from "lucide-react";
import { rpc } from "../../rpc";
import type { OllamaStatus, ProjectInfo } from "../../../shared/rpc-types";
import { FigureDocumentContext } from "../../blocks/figure-image";
import { scholarSchema } from "../../blocks/schema";
import {
  getScholarSlashMenuItems,
  getCustomHeadingSlashMenuItems,
  filterDefaultSlashMenuItems,
  getAISlashMenuItemsFixed,
} from "../../blocks/slash-menu-items";
import type { BlockNoteEditor } from "@blocknote/core";
import { AIExtension } from "@blocknote/xl-ai"; // Used for type reference in extensions array
import { en } from "@blocknote/core/locales";
import { en as aiEn } from "@blocknote/xl-ai/locales";
import "@blocknote/xl-ai/style.css";
import { createOllamaTransport, createNoOpTransport } from "../../ai/ollama-transport";
import { AIInlineEditPanel, type SelectionSnapshot } from "./AIInlineEditPanel";
import {
  buildInlineEditDocumentContext,
  protectSelectionSlice,
} from "./ai-inline-edit-protection";
import { AISelectionTargetExtension, applyAISelection, suggestAISelection, trackAISelection, releaseAISelection } from "./ai-selection-target";
import { CitationLookupDialog, type CitationLookup } from "./CitationLookupDialog";
import { bibtexIsbns } from "../../../shared/isbn";
import { FindReplacePanel } from "./FindReplacePanel";
import { setCitationHoverMetadata, type CitationHoverMetadata } from "../../blocks/citation-inline";
import type { DeepenAnalysisRequest } from "../../ai/deepen-analysis";
import { createDeepenAnalysisRequest } from "../../ai/deepen-analysis";
import type { FindCitationRequest } from "../../ai/find-citation";
import { createFindCitationRequest } from "../../ai/find-citation";
import type { CitationCheckRequest } from "../../ai/check-citations";
import { createCitationCheckRequest } from "../../ai/check-citations";
import { referenceSuggestions } from "../../blocks/reference-suggestions";
import { mergeProjectReferences, type ReferenceDocument } from "../../../shared/project-references";
import { QuartoPropertiesDialog } from "../../../plugins/quarto/ui/QuartoPropertiesDialog";
import { EditorSideMenu } from "./EditorSideMenu";
import { EditorOutline } from "./EditorOutline";
import { useOutlineVisibility } from "./outline-visibility";
import { useAuthorshipVisibility } from "./authorship-visibility";
import { SCHOLARPEN_AI } from "../../../shared/collab/personas";
import { AIAuthorshipExtension } from "../../collab/ai-authorship";
import { QuartoBlockControls } from "../../../plugins/quarto/ui/QuartoBlockControls";
import { openCollabPeer, normalizeDocumentContent, type CollabPeer } from "../../collab/collab-peer";
import { reconcileBlocks } from "../../collab/reconcile";
import { setEditorCollab } from "../../collab/editor-collab";
import { acceptedDocument } from "../../collab/suggestions";
import { observeAuthorStyle } from "../../extensions/author-style";
import { AIEditHighlightExtension, AIZoneBadgeExtension, AI_EDITS_MAP } from "../../collab/ai-edit-highlight";
import { createReviewStore, SuggestionReviewExtension } from "../../collab/suggestion-review";
import { SuggestionReviewBar } from "./SuggestionReviewBar";
import { ReviewMargin, type MarginPresentation } from "./ReviewMargin";
import { isBrowserDemo, placeDemoProposal } from "../../collab/demo-proposals";
import { ZONES_MAP } from "../../../shared/collab/zones";
import { TypeAheadExtension } from "./type-ahead";
import { aiWritingMotion, typeAheadConfig } from "../../ai/type-ahead-config";
import { AIPresenceExtension, AIWritingExtension } from "./ai-writing";
import { startDemoAI } from "../../collab/demo-ai";
import { COLLAB_FRAGMENT } from "../../../shared/collab/protocol";
import { authorshipBlindSlice } from "../../../shared/collab/ai-authorship";

type SaveStatus = "saved" | "saving" | "unsaved";

// Extract @type{citekey, ...} keys from a BibTeX string
function parseCitekeys(bibtex: string): string[] {
  return parseBibtexCitekeys(bibtex);
}

function cleanBibtexText(value: string | undefined): string {
  return (value ?? "")
    .replace(/[{}]/g, "")
    .replace(/\\[a-zA-Z]+\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function firstAuthorName(authorField: string | undefined): string {
  const first = cleanBibtexText(authorField).split(/\s+and\s+/i)[0] ?? "";
  if (first.includes(",")) return first.split(",")[0].trim();
  const parts = first.split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : first;
}

function buildCitationHoverMetadata(bibtex: string): Map<string, CitationHoverMetadata> {
  const metadata = new Map<string, CitationHoverMetadata>();
  for (const entry of parseBibtexEntries(bibtex).entries) {
    const firstAuthor = firstAuthorName(entry.fields.author);
    const year = cleanBibtexText(entry.fields.year);
    const title = cleanBibtexText(entry.fields.title);
    const doiUrl = buildDoiResolverUrl(entry.fields.doi);
    if (firstAuthor || year || title || doiUrl) {
      metadata.set(entry.citekey, {
        firstAuthor: firstAuthor || entry.citekey,
        year: year || "n.d.",
        title: title || "Untitled",
        doiUrl,
      });
    }
  }
  return metadata;
}

interface EditorAreaProps {
  outlineId: string;
  project: ProjectInfo | null;
  documentFilename: string | null;
  ollamaStatus: OllamaStatus;
  initialScrollTop?: number;
  onEditorReady: (editor: BlockNoteEditor<any, any, any> | null) => void;
  onScrollPositionChange?: (scrollTop: number) => void;
  onSaveStatusChange: (status: SaveStatus) => void;
  onDeepenAnalysis: (
    request: DeepenAnalysisRequest,
    applyRevision: (protectedRevision: string | null) => string | null,
  ) => void;
  onFindCitation: (request: FindCitationRequest) => void;
  onCheckCitations: (
    request: CitationCheckRequest,
    applyRevision: (protectedRevision: string | null) => string | null,
  ) => void;
  onReviewChanges: () => void;
  getOpenDocumentSnapshots?: () => Map<string, unknown[]>;
  saveAllOpenDocuments?: () => Promise<void>;
  navigationRequest?: DocumentFindRequest;
  onNavigateToDocument: (request: DocumentFindRequest) => void;
  reloadTrigger?: number;
  bibReloadTrigger?: number;
}

const LOCAL_USER = { name: "You", color: LOCAL_COLOR };

/**
 * Opens this tab's peer of the shared Y.Doc, then mounts the editor on it.
 * A new peer (and editor) is created whenever the tab shows another document.
 */
export function EditorArea(props: EditorAreaProps) {
  const { project, documentFilename } = props;
  const filename = documentFilename || "manuscript.scholarpen.json";
  const [peer, setPeer] = useState<CollabPeer | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    let opened: CollabPeer | null = null;
    setPeer(null);
    setOpenError(null);
    openCollabPeer(project.path, filename)
      .then((next) => {
        if (cancelled) next.destroy();
        else { opened = next; setPeer(next); }
      })
      .catch((error) => {
        console.error("[collab] could not open document", error);
        if (!cancelled) setOpenError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
      // Let the editor view unbind from the Y.Doc before the peer is destroyed.
      const peerToClose = opened;
      setTimeout(() => peerToClose?.destroy(), 0);
    };
  }, [project?.path, filename]);

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center" style={{ background: "hsl(var(--background))" }}>
        <div className="text-center" style={{ color: "var(--scholar-muted)" }}>
          <p className="text-lg mb-2" style={{ fontFamily: "Newsreader, Georgia, serif" }}>No project open</p>
          <p className="text-sm">Create or open a project from the sidebar</p>
        </div>
      </div>
    );
  }
  if (!peer) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm" style={{ background: "hsl(var(--background))", color: "var(--scholar-muted)" }}>
        {openError ? `Could not open this document: ${openError}` : "Opening document…"}
      </div>
    );
  }
  return <CollabEditorArea key={peer.peerId} {...props} project={project} peer={peer} />;
}

function CollabEditorArea({
  peer,
  outlineId,
  project,
  documentFilename,
  ollamaStatus,
  initialScrollTop = 0,
  onEditorReady,
  onScrollPositionChange,
  onSaveStatusChange,
  onDeepenAnalysis,
  onFindCitation,
  onCheckCitations,
  onReviewChanges,
  getOpenDocumentSnapshots,
  saveAllOpenDocuments,
  navigationRequest,
  onNavigateToDocument,
  reloadTrigger,
  bibReloadTrigger,
}: EditorAreaProps & { project: ProjectInfo; peer: CollabPeer }) {
  const isDark = useIsDark();
  const outlineVisible = useOutlineVisibility();
  const authorshipVisible = useAuthorshipVisibility();
  // Shared by the suggestion-review plugin and the review bar.
  const [reviewStore] = useState(createReviewStore);
  const reviewMode = useSyncExternalStore(reviewStore.subscribe, () => reviewStore.mode);
  // Type-ahead asks Bun for context of this document; read at request time, the editor is not rebuilt for it.
  const typeAheadTarget = useRef({ projectPath: project.path, filename: documentFilename || "manuscript.scholarpen.json" });
  typeAheadTarget.current = { projectPath: project.path, filename: documentFilename || "manuscript.scholarpen.json" };
  // BlockNote 0.57 binds the editor to Yjs through withCollaboration (an editor option no longer does).
  const editor = useCreateBlockNote(withCollaboration({
    schema: scholarSchema,
    collaboration: {
      fragment: peer.ydoc.getXmlFragment(COLLAB_FRAGMENT),
      user: LOCAL_USER,
      provider: { awareness: peer.awareness },
      showCursorLabels: "always",
    },
    dictionary: {
      ...en,
      ai: aiEn,
    },
    extensions: [
      SuggestionMarksExtension(),
      CommentsExtension({ threadStore: peer.threadStore, resolveUsers: resolveCollabUsers }),
      AIEditHighlightExtension({ edits: peer.ydoc.getMap(AI_EDITS_MAP) }),
      AIZoneBadgeExtension({ zones: peer.ydoc.getMap(ZONES_MAP) }),
      SuggestionReviewExtension({ store: reviewStore }),
      AISelectionTargetExtension(),
      AIAuthorshipExtension(),
      // The AI collaborator's caret, and its words appearing as it writes them.
      AIPresenceExtension({ awareness: peer.awareness }),
      AIWritingExtension({ enabled: aiWritingMotion }),
      TypeAheadExtension({
        config: typeAheadConfig,
        target: () => typeAheadTarget.current,
        zones: peer.ydoc.getMap(ZONES_MAP),
        request: (request) => rpc.typeAheadSuggest(request),
        cancel: (requestId) => rpc.typeAheadCancel(requestId).catch(() => undefined),
      }),
      AIExtension({
        // BlockNote's own AI writes under the same name and colour as the AI collaborator.
        agentCursor: { name: SCHOLARPEN_AI.name, color: SCHOLARPEN_AI.color },
        transport: ollamaStatus.connected
          ? createOllamaTransport(ollamaStatus.activeModel ?? ollamaStatus.models[0] ?? "qwen3.5:397b", project?.path)
          : createNoOpTransport(),
      }),
    ],
  }));
  const deletingRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveStatusRef = useRef<SaveStatus>("saved");
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const dirtyRevisionRef = useRef(0);
  const savedRevisionRef = useRef(0);
  const inFlightSaveCountRef = useRef(0);
  const loadRequestSeqRef = useRef(0);
  const suppressSaveUntilRef = useRef(0);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [aiEditSnapshot, setAiEditSnapshot] = useState<SelectionSnapshot | null>(null);
  const [citekeys, setCitekeys] = useState<string[]>([]);
  const citekeysRef = useRef<string[]>([]);
  const [doiDialogOpen, setDoiDialogOpen] = useState(false);
  const [doiLoading, setDoiLoading] = useState(false);
  const [doiError, setDoiError] = useState<string | null>(null);
  const [documentReady, setDocumentReady] = useState(false);
  const authorStyleEnabled = useExtensionEnabled("scholarpen.author-style");
  const quartoEnabled = useExtensionEnabled("scholarpen.quarto");
  // Slash items owned by plugins must follow Settings toggles while this editor stays mounted.
  const extensionStates = useExtensions();
  const [propertiesBlockId, setPropertiesBlockId] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findShowReplace, setFindShowReplace] = useState(false);
  const [findScope, setFindScope] = useState<"document" | "project">("document");
  useEffect(() => {
    if (!navigationRequest || !documentReady) return;
    setFindScope(navigationRequest.scope);
    setFindOpen(true);
  }, [navigationRequest, documentReady]);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const reviewCanvasRef = useRef<HTMLDivElement>(null);
  const [marginVisible, setMarginVisible] = useState(true);
  const [marginPresentation, setMarginPresentation] = useState<MarginPresentation>({ count: 0, wide: false });
  const marginLayout = marginVisible && marginPresentation.count > 0
    ? marginPresentation.wide ? "wide" : "compact" : "none";
  const hasRestoredScrollRef = useRef(false);
  const initialScrollTopRef = useRef(initialScrollTop);
  const onSaveStatusChangeRef = useRef(onSaveStatusChange);

  useEffect(() => {
    initialScrollTopRef.current = initialScrollTop;
  }, [initialScrollTop]);


  useEffect(() => {
    onSaveStatusChangeRef.current = onSaveStatusChange;
  }, [onSaveStatusChange]);

  const restoreScrollPosition = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || hasRestoredScrollRef.current) return;
    hasRestoredScrollRef.current = true;
    const top = Math.max(0, initialScrollTopRef.current);
    requestAnimationFrame(() => {
      container.scrollTop = top;
      requestAnimationFrame(() => {
        container.scrollTop = top;
      });
    });
  }, []);

  const readSettledDocumentSnapshot = useCallback(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    // Pending AI suggestions are not part of the saved manuscript until accepted.
    return JSON.parse(JSON.stringify(acceptedDocument(editor)));
  }, [editor]);

  const applyBibtexState = useCallback((bibtex: string) => {
    setCitekeys(parseCitekeys(bibtex));
    setCitationHoverMetadata(buildCitationHoverMetadata(bibtex));
  }, []);

  useEffect(() => {
    setEditorCollab(editor, peer);
    return () => setEditorCollab(editor, null);
  }, [editor, peer]);

  // Notify parent when editor mounts/unmounts.
  useEffect(() => {
    if (!documentReady || !peer) return;
    if (!authorStyleEnabled) return;
    return observeAuthorStyle(editor, peer, project.path, documentFilename || "manuscript.scholarpen.json");
  }, [editor, peer, documentReady, authorStyleEnabled, project.path, documentFilename]);

  useEffect(() => {
    if (!documentReady) return;
    onEditorReady(editor);
    return () => onEditorReady(null);
  }, [editor, documentReady]);

  // Review & Revision proposals staged for this document appear once it has loaded.
  useEffect(() => {
    if (!documentReady) return;
    if (isBrowserDemo()) { placeDemoProposal(editor, peer.ydoc); return startDemoAI(peer); }
    rpc.reviewPlaceProposals(project.path, documentFilename || "manuscript.scholarpen.json")
      .catch((error) => console.error("[review] Could not show revision proposals", error));
  }, [documentReady, project.path, documentFilename, editor, peer]);

  // Hot-swap the AIExtension transport whenever Ollama status changes.
  useEffect(() => {
    const aiExt = editor.getExtension("ai") as any;
    if (!aiExt?.options?.setState) return;

    const transport = ollamaStatus.connected
      ? createOllamaTransport(ollamaStatus.activeModel ?? ollamaStatus.models[0] ?? "qwen3.5:397b", project?.path)
      : createNoOpTransport();

    aiExt.options.setState((prev: Record<string, unknown>) => ({
      ...prev,
      transport,
    }));

    const menuState = aiExt.store?.state?.aiMenuState;
    if (menuState === "closed" || menuState == null) {
      aiExt.closeAIMenu?.();
    }
  }, [editor, ollamaStatus.connected, ollamaStatus.activeModel, project?.path]);

  // Load citekeys from references.bib when project changes
  useEffect(() => {
    if (!project) {
      setCitekeys([]);
      setCitationHoverMetadata(new Map());
      return;
    }
    rpc.readBibliography(project.path)
      .then((bibtex) => applyBibtexState(bibtex ?? ""))
      .catch(() => {
        setCitekeys([]);
        setCitationHoverMetadata(new Map());
      });
  }, [project?.path, bibReloadTrigger, applyBibtexState]);

  useEffect(() => {
    citekeysRef.current = citekeys;
  }, [citekeys]);

  const getReferenceItems = useCallback(async (query: string) => {
    if (!project) return referenceSuggestions(editor, citekeysRef.current, query);
    const loadSeq = loadRequestSeqRef.current;
    let saved: ReferenceDocument[] = [];
    let failed = false;
    try { saved = await rpc.listProjectReferences(project.path); }
    catch (error) { console.error("Project references could not be loaded", error); failed = true; }
    // Do not populate a newly switched document with an older project's results.
    if (loadSeq !== loadRequestSeqRef.current) return [];
    const references = mergeProjectReferences(saved, project.path,
      getOpenDocumentSnapshots?.() ?? new Map(),
      documentFilename || "manuscript.scholarpen.json", editor.document);
    if (failed) references.errors.push("Project index unavailable; close and reopen @ to retry");
    return referenceSuggestions(editor, citekeysRef.current, query, references);
  }, [editor, project?.path, documentFilename, getOpenDocumentSnapshots]);

  const updateSaveStatus = useCallback((status: SaveStatus) => {
    if (saveStatusRef.current === status) return;
    saveStatusRef.current = status;
    setSaveStatus(status);
    onSaveStatusChangeRef.current(status);
  }, []);

  const finishDocumentLoad = useCallback((loadSeq: number) => {
    restoreScrollPosition();
    // Scroll restoration uses two frames; navigation must run afterwards.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (loadSeq === loadRequestSeqRef.current) setDocumentReady(true);
    }));
  }, [editor, restoreScrollPosition]);

  // The editor mounts on the shared Y.Doc. The JSON file is only consulted when
  // Bun reports that it changed outside the editor.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (mountedRef.current) return;
    mountedRef.current = true;
    const loadSeq = ++loadRequestSeqRef.current;
    if (peer.bootstrap !== "reconcile") {
      updateSaveStatus("saved");
      if (peer.snapshotStale) {
        // The AI changed this document while it was closed; refresh the JSON snapshot.
        dirtyRevisionRef.current += 1;
        void enqueueSave(documentFilename || "manuscript.scholarpen.json", readSettledDocumentSnapshot, dirtyRevisionRef.current);
      }
      finishDocumentLoad(loadSeq);
      return;
    }
    const filename = documentFilename || "manuscript.scholarpen.json";
    rpc.loadDocument(project.path, filename)
      .then((content) => {
        if (loadSeq !== loadRequestSeqRef.current) return;
        reconcileBlocks(editor, normalizeDocumentContent(content) as any);
        // Record the reconciled snapshot so Bun stops flagging the file as external.
        dirtyRevisionRef.current += 1;
        void enqueueSave(filename, readSettledDocumentSnapshot, dirtyRevisionRef.current);
      })
      .catch(console.error)
      .finally(() => finishDocumentLoad(loadSeq));
  }, [peer, project.path, documentFilename, editor, finishDocumentLoad, updateSaveStatus]);

  // External rewrites of the JSON (project find & replace) arrive as reload triggers.
  const initialReloadTriggerRef = useRef(reloadTrigger);
  useEffect(() => {
    if (reloadTrigger === initialReloadTriggerRef.current) return;
    initialReloadTriggerRef.current = reloadTrigger;
    // Unsaved editor or AI changes are newer than the file on disk.
    if (saveStatusRef.current !== "saved" || saveTimerRef.current) return;
    const filename = documentFilename || "manuscript.scholarpen.json";
    rpc.loadDocument(project.path, filename)
      .then((content) => {
        if (saveStatusRef.current !== "saved" || saveTimerRef.current) return;
        reconcileBlocks(editor, normalizeDocumentContent(content) as any);
      })
      .catch(console.error);
  }, [reloadTrigger, project.path, documentFilename, editor]);

  useEffect(() => {
    restoreScrollPosition();
  }, [restoreScrollPosition]);

  const enqueueSave = useCallback((filename: string, getContent: () => Promise<unknown>, revision: number) => {
    if (!project) return Promise.resolve();
    inFlightSaveCountRef.current += 1;
    updateSaveStatus("saving");

    const run = saveChainRef.current
      .catch(() => undefined)
      .then(() => {
        if (deletingRef.current || revision < dirtyRevisionRef.current) {
          return "skipped-stale" as const;
        }
        return getContent()
          .then((content) => {
            if (deletingRef.current || revision < dirtyRevisionRef.current) {
              return "skipped-stale" as const;
            }
            return rpc.saveDocument(project.path, filename, content, true).then(() => "saved" as const);
          });
      })
      .then(() => {
        if (revision <= dirtyRevisionRef.current) {
          savedRevisionRef.current = Math.max(savedRevisionRef.current, revision);
        }
        if (
          dirtyRevisionRef.current === savedRevisionRef.current &&
          saveTimerRef.current === null &&
          inFlightSaveCountRef.current === 0
        ) {
          updateSaveStatus("saved");
        } else if (saveTimerRef.current === null && inFlightSaveCountRef.current === 0) {
          updateSaveStatus("unsaved");
        }
      })
      .catch((err) => {
        console.error("Save failed:", err);
        updateSaveStatus("unsaved");
      })
      .finally(() => {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
        if (
          dirtyRevisionRef.current === savedRevisionRef.current &&
          saveTimerRef.current === null &&
          inFlightSaveCountRef.current === 0
        ) {
          updateSaveStatus("saved");
        } else if (saveTimerRef.current === null && inFlightSaveCountRef.current === 0) {
          updateSaveStatus("unsaved");
        }
      });

    saveChainRef.current = run;
    return run;
  }, [project, updateSaveStatus]);

  // Immediate save (for Cmd+S / menu action)
  const saveNow = useCallback(() => {
    if (!project || deletingRef.current) return Promise.resolve();
    if (saveStatusRef.current === "saved" && !saveTimerRef.current) return Promise.resolve();
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const filename = documentFilename || "manuscript.scholarpen.json";
    return enqueueSave(filename, readSettledDocumentSnapshot, dirtyRevisionRef.current);
  }, [project, documentFilename, enqueueSave, readSettledDocumentSnapshot]);

  useEffect(() => {
    (editor as any).__scholarpenPrepareDelete = async () => {
      deletingRef.current = true;
      const wasEditable = editor.isEditable;
      editor.isEditable = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      await saveChainRef.current;
      return () => {
        deletingRef.current = false;
        editor.isEditable = wasEditable;
        updateSaveStatus("unsaved");
        void saveNow();
      };
    };
    return () => { delete (editor as any).__scholarpenPrepareDelete; };
  }, [editor, saveNow, updateSaveStatus]);

  // Expose saveNow for external callers (e.g., menu actions)
  useEffect(() => {
    (editor as any).__scholarpenSaveNow = saveNow;
  }, [editor, saveNow]);

  useEffect(() => {
    (editor as any).__scholarpenOpenProjectFindReplace = () => {
      setFindScope("project");
      setFindShowReplace(true);
      setFindOpen(true);
    };
    return () => {
      delete (editor as any).__scholarpenOpenProjectFindReplace;
    };
  }, [editor]);

  // ── DOI / ISBN resolution & insertion ────────────────────────────────────
  const handleCitationLookup = useCallback(async (lookup: CitationLookup) => {
    if (!project) return;
    setDoiLoading(true);
    setDoiError(null);
    try {
      const isIsbn = lookup.kind === "isbn";
      const meta = isIsbn ? await rpc.resolveISBN(lookup.value) : await rpc.resolveDOI(lookup.value);

      // Always read fresh from disk to avoid stale-state race conditions.
      // An entry with the same DOI (or ISBN) wins over a citekey match.
      const existing = await rpc.loadBibtex(project.path);
      const normalizedDOI = normalizeDoi(meta.doi);
      const plan = isIsbn
        ? buildIsbnCitationInsertionPlan(existing ?? "", meta.bibtex, lookup.value)
        : buildDoiCitationInsertionPlan(existing ?? "", meta.bibtex, normalizedDOI);
      const effectiveCitekey = plan.citekey;

      if (plan.changed) {
        await rpc.saveBibtex(project.path, plan.bibtex);
        const saved = await rpc.loadBibtex(project.path);
        const savedEntry = parseBibtexEntries(saved ?? "").entries.find(
          (entry) => entry.citekey === effectiveCitekey,
        );
        const verified = savedEntry && (isIsbn
          ? bibtexIsbns(savedEntry.fields.isbn).includes(lookup.value)
          : normalizeDoi(savedEntry.fields.doi) === normalizedDOI);
        if (!verified) {
          throw new Error(`Could not verify ${isIsbn ? "ISBN" : "DOI"} for '${effectiveCitekey}' in references.bib after saving.`);
        }
        applyBibtexState(saved ?? "");
      }

      // Close dialog first, then restore editor focus before inserting
      setDoiDialogOpen(false);
      requestAnimationFrame(() => {
        editor.focus();
        editor.insertInlineContent([
          { type: "citation", props: { citekey: effectiveCitekey, locator: "" } },
        ]);
      });
    } catch (err) {
      setDoiError(
        err instanceof Error ? err.message : "Failed to resolve the DOI or ISBN. Check the value and try again."
      );
    } finally {
      setDoiLoading(false);
    }
  }, [applyBibtexState, editor, project]);

  // ── AI inline edit (selection-scoped) ────────────────────────────────────
  // Called from the custom AI Edit button in the FormattingToolbar.
  // We snapshot the ProseMirror positions + viewport coords BEFORE the button
  // click might shift focus away from the editor.
  const handleAIEditActivate = useCallback(() => {
    const view = (editor as any).prosemirrorView;
    if (!view) return;
    const { from, to } = view.state.selection;
    const selectedText = editor.getSelectedText();
    if (!selectedText.trim()) return;
    // Authorship marks never split the text the model rewrites.
    const protection = protectSelectionSlice(authorshipBlindSlice(view.state.doc.slice(from, to)), selectedText);
    protection.punctuation = punctuationSnapshot();
    const documentContext = buildInlineEditDocumentContext(view.state.doc, from, to);
    trackAISelection(view, from, to, protection);

    // Get screen coordinates of the selection start
    const coords = view.coordsAtPos(from);
    const coordsEnd = view.coordsAtPos(to);
    setAiEditSnapshot({
      from,
      to,
      selectedText,
      protection,
      documentContext,
      top: coords.top,
      bottom: coordsEnd.bottom,
      left: coords.left,
    });
  }, [editor]);

  // Called when the user clicks Accept in the AI panel. Rebuild the saved
  // ProseMirror Slice so its marks, citations, math, footnotes, and block
  // structure remain byte-for-byte structural equivalents; only text changes.
  const handleAIEditAccept = useCallback(
    (snapshot: SelectionSnapshot, newText: string) => {
      const error = applyAISelection(editor.prosemirrorView, snapshot.protection, newText);
      if (!error) setAiEditSnapshot(null);
      return error;
    },
    [editor]
  );

  const handleAIEditSuggest = useCallback(
    (snapshot: SelectionSnapshot, newText: string, label: string) => {
      const error = suggestAISelection(editor, snapshot.protection, newText, label);
      if (!error) {
        setAiEditSnapshot(null);
        onReviewChanges();
      }
      return error;
    },
    [editor, onReviewChanges]
  );

  const handleChange = useCallback(() => {
    if (deletingRef.current) return;
    if (Date.now() < suppressSaveUntilRef.current) return;
    if (!project) return;
    dirtyRevisionRef.current += 1;
    updateSaveStatus("unsaved");
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const filename = documentFilename || "manuscript.scholarpen.json";
      saveTimerRef.current = null;
      enqueueSave(filename, readSettledDocumentSnapshot, dirtyRevisionRef.current);
    }, 2 * 1000); // 2 seconds
  }, [project, documentFilename, updateSaveStatus, enqueueSave, readSettledDocumentSnapshot]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

    };
  }, []);

  // Flush any pending save immediately when the window loses focus.
  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current && project) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        const filename = documentFilename || "manuscript.scholarpen.json";
        enqueueSave(filename, readSettledDocumentSnapshot, dirtyRevisionRef.current);
      }
    };
    const handler = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", handler);
    return () => document.removeEventListener("visibilitychange", handler);
  }, [project, documentFilename, enqueueSave, readSettledDocumentSnapshot]);

  useEffect(() => {
    return () => {
      const top = scrollContainerRef.current?.scrollTop;
      if (top !== undefined) onScrollPositionChange?.(top);
    };
  }, [onScrollPositionChange]);

  // Build slash menu items once; only rebuild when editor, AI, or plugin states change.
  // Kept out of getItems to avoid reconstructing all block-type arrays on every keystroke.
  const slashMenuItems = useMemo(() => {
    const scholar = getScholarSlashMenuItems(
      editor as Parameters<typeof getScholarSlashMenuItems>[0],
      () => setDoiDialogOpen(true),
      () => startCommentAtCursor(editor),
      () => { requestHumanizeManuscript(editor); onReviewChanges(); },
      () => { requestRemoveWatermarkManuscript(editor); onReviewChanges(); },
      () => { requestAIScoreManuscript(editor); onReviewChanges(); },
    );
    const headings = getCustomHeadingSlashMenuItems(
      editor as Parameters<typeof getCustomHeadingSlashMenuItems>[0]
    );
    const defaults = filterDefaultSlashMenuItems(getDefaultReactSlashMenuItems(editor));
    const aiItems = ollamaStatus.connected ? getAISlashMenuItemsFixed(editor) : [];
    return [...scholar, ...headings, ...defaults, ...aiItems];
  }, [editor, ollamaStatus.connected, onReviewChanges, extensionStates]);

  return (
    <FigureDocumentContext.Provider value={{ projectPath: project.path,
      documentPath: `${project.path}/documents/${documentFilename || "manuscript.scholarpen.json"}` }}>
    <div
      className="scholar-editor-pane flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden relative" style={{ background: "hsl(var(--background))" }}
      onKeyDown={(e) => {
        if (e.metaKey && !e.shiftKey && !e.altKey && e.key === "f") {
          e.preventDefault();
          setFindScope("document");
          setFindOpen(true);
          setFindShowReplace(false);
        } else if (e.metaKey && !e.shiftKey && !e.altKey && e.key === "h") {
          e.preventDefault();
          setFindScope("document");
          setFindOpen(true);
          setFindShowReplace(true);
        } else if (e.metaKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === "h") {
          e.preventDefault();
          setFindScope("project");
          setFindOpen(true);
          setFindShowReplace(true);
        }
      }}
    >
      {/* Breadcrumb */}
      <div className="editor-breadcrumb px-10 py-3 flex items-center gap-1.5 text-xs" style={{ color: "var(--scholar-muted)", background: "hsl(var(--background))" }}>
        <span className="font-medium" style={{ color: "var(--scholar-text)" }}>{project.name}</span>
        {documentFilename && (
          <>
            <span style={{ color: "var(--scholar-muted)" }}>/</span>
            <span className="min-w-0 truncate">{documentFilename.replace(".scholarpen.json", "")}</span>
          </>
        )}
        {marginPresentation.count > 0 && <button type="button" className="sp-margin-toggle"
          aria-pressed={marginVisible} onClick={() => setMarginVisible(value => !value)}
          title={marginVisible ? "Hide margin comments and edits" : "Show margin comments and edits"}>
          <MessageSquare size={13} /> Notes & edits <span>{marginPresentation.count}</span>
        </button>}
      </div>
      {quartoEnabled && propertiesBlockId && editor.getBlock(propertiesBlockId) && <QuartoPropertiesDialog key={`${project.path}/${documentFilename}/${propertiesBlockId}`}
        editor={editor} blockId={propertiesBlockId} onClose={() => setPropertiesBlockId(null)} />}
      <div className="scholar-editor-body">
      <div
        ref={scrollContainerRef}
        data-review-mode={reviewMode}
        data-margin-layout={marginLayout}
        className="scholar-editor-scroll flex-1 min-w-0 min-h-0 overflow-y-auto"
        style={{ background: "hsl(var(--background))", paddingLeft: "2.5rem", paddingRight: "2.5rem", paddingTop: "1.5rem", paddingBottom: "4rem" }}
        onScroll={(event) => onScrollPositionChange?.(event.currentTarget.scrollTop)}
      >
        {/* max-width 800px for optimal reading line length per DESIGN.md */}
        <div ref={reviewCanvasRef} className={`sp-review-canvas${authorshipVisible ? " sp-show-ai-authorship" : ""}`} data-margin-layout={marginLayout}>
          <QuartoBlockControls editor={editor} enabled={documentReady && quartoEnabled} onOpen={setPropertiesBlockId}>
          <BlockNoteView
            editor={editor}
            onChange={handleChange}
            theme={isDark ? "dark" : "light"}
            slashMenu={false}
            formattingToolbar={false}
            sideMenu={false}
            comments={false}
          >
            <EditorSideMenu onOpenProperties={setPropertiesBlockId} />
            <CommentFileMentionsProvider key={project.path} projectPath={project.path}>
              <ScholarFloatingComposerController />
              {documentReady && <ReviewMargin editor={editor} peer={peer} store={reviewStore}
                canvasRef={reviewCanvasRef} scrollRef={scrollContainerRef} visible={marginVisible}
                onPresentationChange={setMarginPresentation} />}
            </CommentFileMentionsProvider>
            <AIMenuController />
            <SuggestionMenuController
              triggerCharacter="$"
              getItems={async () => [
                {
                  title: "Inline Equation",
                  subtext: "Insert inline LaTeX equation",
                  onItemClick: () =>
                    editor.insertInlineContent([
                      { type: "inlineMath", props: { formula: "" } },
                    ]),
                },
              ]}
            />
            {/* @ → document cross-references and bibliography citations */}
            <SuggestionMenuController
              triggerCharacter="@"
              getItems={getReferenceItems}
            />
            {/* / → main slash menu: Scholar → Headings → other defaults → AI */}
            <SuggestionMenuController
              triggerCharacter="/"
              getItems={async (query) => {
                if (!query) return slashMenuItems;
                return slashMenuItems.filter(
                  (item) =>
                    item.title.toLowerCase().includes(query.toLowerCase()) ||
                    (item.aliases ?? []).some((a) =>
                      a.toLowerCase().includes(query.toLowerCase())
                    )
                );
              }}
            />
            <FormattingToolbarController
              formattingToolbar={() => (
                <FormattingToolbar>
                  {/* Block-level AI (xl-ai) */}
                  {ollamaStatus.connected && <AIToolbarButton key="aiToolbarButton" />}

                  {/* Selection-scoped AI edit button */}
                  {ollamaStatus.connected && (
                    <button
                      key="aiInlineEditButton"
                      onMouseDown={(e) => {
                        // Prevent the editor from losing its selection
                        e.preventDefault();
                        handleAIEditActivate();
                      }}
                      title="Edit selection with AI"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 8px",
                        fontSize: 12,
                        fontWeight: 500,
                        borderRadius: 6,
                        border: "1px solid hsl(var(--border))",
                        background: "hsl(var(--background))",
                        color: "hsl(var(--primary))",
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <Sparkles style={{ width: 12, height: 12 }} />
                      Edit
                    </button>
                  )}

                  <AddCommentButton key="addCommentButton" />
                  <NoteToolbarButton editor={editor} key="noteToolbarButton" />
                  <BasicTextStyleButton basicTextStyle="bold" key="boldStyleButton" />
                  <BasicTextStyleButton basicTextStyle="italic" key="italicStyleButton" />
                  <BasicTextStyleButton basicTextStyle="underline" key="underlineStyleButton" />
                  <BasicTextStyleButton basicTextStyle="strike" key="strikeStyleButton" />
                  <BasicTextStyleButton basicTextStyle="code" key="codeStyleButton" />
                  <TextAlignButton textAlignment="left" key="textAlignLeftButton" />
                  <TextAlignButton textAlignment="center" key="textAlignCenterButton" />
                  <TextAlignButton textAlignment="right" key="textAlignRightButton" />
                  <ColorStyleButton key="colorStyleButton" />
                  <NestBlockButton key="nestBlockButton" />
                  <UnnestBlockButton key="unnestBlockButton" />
                  <CreateLinkButton key="createLinkButton" />
                </FormattingToolbar>
              )}
            />
          </BlockNoteView>
          </QuartoBlockControls>
        </div>
      </div>

      <EditorOutline key={`${project.path}/${documentFilename}`} id={outlineId} editor={editor}
        scrollContainerRef={scrollContainerRef} ready={documentReady} visible={outlineVisible} />
      </div>

      {/* Pending AI changes: summary, step through, keep or revert */}
      {documentReady && <SuggestionReviewBar editor={editor} store={reviewStore} scrollContainer={scrollContainerRef.current}
        showPopover={marginLayout !== "wide"} />}

      {/* Find / Replace panel — absolutely positioned in top-right of editor */}
      <FindReplacePanel
        editor={editor}
        isOpen={findOpen}
        onClose={() => setFindOpen(false)}
        showReplaceInitially={findShowReplace}
        initialScope={findScope}
        scrollContainerRef={scrollContainerRef}
        projectPath={project.path}
        documentFilename={documentFilename || "manuscript.scholarpen.json"}
        getOpenDocumentSnapshots={getOpenDocumentSnapshots}
        saveAllOpenDocuments={saveAllOpenDocuments}
        navigationRequest={navigationRequest}
        onNavigateToDocument={onNavigateToDocument}
        documentReady={documentReady}
      />

      {/* DOI / ISBN citation dialog */}
      <CitationLookupDialog
        isOpen={doiDialogOpen}
        isLoading={doiLoading}
        error={doiError}
        onClose={() => { setDoiDialogOpen(false); setDoiError(null); }}
        onSubmit={handleCitationLookup}
      />

      {/* AI inline edit panel — rendered via portal, independent of toolbar lifecycle */}
      {aiEditSnapshot && (
        <AIInlineEditPanel
          snapshot={aiEditSnapshot}
          projectPath={project?.path}
          model={ollamaStatus.activeModel ?? ollamaStatus.models[0] ?? "qwen3.5:397b"}
          onAccept={handleAIEditAccept}
          onSuggest={handleAIEditSuggest}
          onValidate={(snapshot) => {
            onDeepenAnalysis(
              createDeepenAnalysisRequest(
                snapshot.selectedText,
                snapshot.documentContext,
                snapshot.protection,
                "validate",
              ),
              (protectedRevision) => {
                const error = protectedRevision === null ? null : handleAIEditAccept(snapshot, protectedRevision);
                releaseAISelection(editor.prosemirrorView, snapshot.protection);
                return error;
              },
            );
            setAiEditSnapshot(null);
          }}
          onDeepen={(snapshot) => {
            onDeepenAnalysis(
              createDeepenAnalysisRequest(
                snapshot.selectedText,
                snapshot.documentContext,
                snapshot.protection,
              ),
              (protectedRevision) => {
                const error = protectedRevision === null ? null : handleAIEditSuggest(snapshot, protectedRevision, "Deepen");
                releaseAISelection(editor.prosemirrorView, snapshot.protection);
                return error;
              },
            );
            setAiEditSnapshot(null);
          }}
          onFindCitation={(snapshot) => {
            releaseAISelection(editor.prosemirrorView, snapshot.protection);
            onFindCitation(createFindCitationRequest(snapshot.selectedText, snapshot.documentContext));
            setAiEditSnapshot(null);
          }}
          onCheckCitations={(snapshot) => {
            // Keep the selection tracked: the check may end with a revision to stage.
            onCheckCitations(
              createCitationCheckRequest(snapshot.protection, snapshot.documentContext),
              (protectedRevision) => {
                if (protectedRevision === null) {
                  releaseAISelection(editor.prosemirrorView, snapshot.protection);
                  return null;
                }
                // On failure the target stays tracked, so the author can retry after deciding pending changes.
                const error = suggestAISelection(editor, snapshot.protection, protectedRevision, "Citation check");
                if (!error) onReviewChanges();
                return error;
              },
            );
            setAiEditSnapshot(null);
          }}
          onClose={() => {
            releaseAISelection(editor.prosemirrorView, aiEditSnapshot.protection);
            setAiEditSnapshot(null);
          }}
        />
      )}
    </div>
    </FigureDocumentContext.Provider>
  );
}
