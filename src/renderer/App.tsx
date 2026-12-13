import { ExtensionSlot, ExtensionWorkspaceProvider } from "./extensions/slots";
import { RevisionResponseEditor } from "./components/review/RevisionResponseEditor";
import { ResponseDrafts } from "./components/review/response-drafts";
import { OriginalManuscriptPane } from "./components/review/OriginalManuscriptPane";
import { RevisionContextPanel, useRevisionContext } from "./components/review/RevisionContextPanel";
import { ReviewWorkspace } from "./components/review/ReviewWorkspace";
import { requestProposalFocus } from "./collab/proposal-focus";
import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { PanelRightClose, PanelRightOpen, PenLine, Settings } from "lucide-react";
import { ToolbarButton } from "./components/ui/toolbar-button";
import { Button } from "@astryxdesign/core/Button";
import { LeftSidebar } from "./components/sidebar/LeftSidebar";
import { EditorPaneGroup, type EditorPaneGroupHandle } from "./components/editor/EditorPaneGroup";
import { StatusBar } from "./components/editor/StatusBar";
import { ExportDialog, type ExportProgress } from "./components/editor/ExportDialog";
import { documentRelativeFilename, editingProject } from "./utils/document-tree";
import { AboutDialog } from "./components/AboutDialog";
import { SettingsPage } from "./components/settings/SettingsPage";
import { rpc, onMenuAction, onImportMarkdown, onProjectUpdated } from "./rpc";
import {
  blocksToScholarMarkdown,
  documentTitleFromFilename,
  type ExportFormat,
} from "./blocks/markdown-serializer";
import { markdownToScholarBlocks } from "./blocks/markdown-parser";
import { scholarSchema } from "./blocks/schema";
import { collectDocumentNodes } from "./utils/document-tree";
import type {
  AppSettings,
  FileNode,
  OllamaStatus,
  ProjectInfo,
} from "../shared/rpc-types";
import { DEFAULT_OLLAMA_BASE_URL } from "../shared/ollama-connection";
import { BlockNoteEditor } from "@blocknote/core";
import type { DeepenAnalysisRequest } from "./ai/deepen-analysis";
import type { FindCitationRequest } from "./ai/find-citation";
import type { CitationCheckRequest } from "./ai/check-citations";
import { useAIResponsePreferences } from "./hooks/useAIResponsePreferences";
import { normalizeProjectRelativePath, type ProjectFileReference } from "../shared/project-file-reference";
import packageJson from "../../package.json";
import { ActivityPanel, ActivityPanelHeader, type RightPanelTab } from "./components/sidebar/ActivityPanel";
import { HistoryPanel } from "./components/sidebar/HistoryPanel";
import { getEditorCollab } from "./collab/editor-collab";
import { waitForDocumentEditor, type AssistantEditDispatch } from "./ai/document-edit-request";
import type { AssistantEditRequest } from "@shared/agent-document-edit";
import { ProjectPanel } from "./components/sidebar/ProjectPanel";
import { CitationAuditPanel } from "./components/sidebar/CitationAuditPanel";
import { setTypeAheadSettings } from "./ai/type-ahead-config";

type AppView = "editor" | "settings";
type SaveStatus = "saved" | "saving" | "unsaved";
const AISidebar = lazy(() => import("./components/sidebar/AISidebar").then((m) => ({ default: m.AISidebar })));

export function App() {
  const { preferences: aiResponsePreferences, setSearchEnabled, setThinkingLevel } = useAIResponsePreferences();
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>({
    connected: false,
    models: [],
    activeModel: null,
  });
  const [projects, setProjects]                       = useState<ProjectInfo[]>([]);
  const [activeProject, setActiveProject]             = useState<ProjectInfo | null>(null);
  const [fileTree, setFileTree]                       = useState<FileNode[]>([]);
  const [activeFile, setActiveFile]                   = useState<FileNode | null>(null);
  const activeEditingProject = useMemo(() => editingProject(activeProject, activeFile?.path), [activeProject, activeFile?.path]);
  const [activeDocumentFilename, setActiveDocumentFilename] = useState<string | null>(null);
  const [currentView, setCurrentView]                 = useState<AppView>("editor");
  const [aiSidebarOpen, setAiSidebarOpen]             = useState(false);
  const [rightPanelTab, setRightPanelTab]             = useState<RightPanelTab>("activity");
  const isRevisionDocument = activeFile?.kind === "document" && activeEditingProject?.path !== activeProject?.path;
  const revisionFilename = isRevisionDocument && activeEditingProject && activeFile ? documentRelativeFilename(activeEditingProject.path, activeFile.path) : undefined;
  const [revisionView, setRevisionView] = useState<"manuscript" | "response">("manuscript");
  const responseDrafts = useMemo(() => new ResponseDrafts(request => rpc.reviewSaveRevisionResponse(request)), []);
  useSyncExternalStore(responseDrafts.subscribe, responseDrafts.snapshot);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (responseDrafts.hasPending()) { void responseDrafts.flushAll(); event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); void responseDrafts.flushAll(); };
  }, [responseDrafts]);
  const saveReviewResponses = useCallback(async () => { if (activeProject) await responseDrafts.prepareReview(activeProject.path); }, [activeProject?.path, responseDrafts]);
  const revisionContext = useRevisionContext(isRevisionDocument ? activeEditingProject?.path : undefined, revisionFilename);
  useEffect(() => {
    if (isRevisionDocument) { setRightPanelTab("revision"); setAiSidebarOpen(true); setLeftSidebarOpen(false); }
    else setRightPanelTab(tab => tab === "revision" ? "activity" : tab);
  }, [activeFile?.path, activeProject?.path, isRevisionDocument]);
  const [activeEditor, setActiveEditor]               = useState<BlockNoteEditor<any, any, any> | null>(null);

  const [leftSidebarOpen, setLeftSidebarOpen]         = useState(true);
  const [pendingDeepenRequest, setPendingDeepenRequest] = useState<DeepenAnalysisRequest | null>(null);
  const [pendingFindCitationRequest, setPendingFindCitationRequest] = useState<FindCitationRequest | null>(null);
  const [pendingCitationCheckRequest, setPendingCitationCheckRequest] = useState<CitationCheckRequest | null>(null);
  const [saveStatus, setSaveStatus]                   = useState<SaveStatus>("saved");
  const [exportDialogOpen, setExportDialogOpen]       = useState(false);
  const [exportTargets, setExportTargets]             = useState<FileNode[]>([]);
  const [aiSidebarWidth, setAiSidebarWidth]           = useState(576);
  const [revisionSidebarWidth, setRevisionSidebarWidth] = useState(320);
  const [leftSidebarWidth, setLeftSidebarWidth]       = useState(280);
  const [editorReloadTrigger, setEditorReloadTrigger] = useState(0);
  const [bibReloadTrigger, setBibReloadTrigger]       = useState(0);
  const [reviewWorkspaceOpen, setReviewWorkspaceOpen] = useState(false);
  const [aboutDialogOpen, setAboutDialogOpen] = useState(false);
  const [appSettings, setAppSettings] = useState<Pick<AppSettings, "sidebarAgentProvider" | "sidebarAgentModel" | "ollamaBaseUrl" | "webSearchEnabled">>({
    sidebarAgentProvider: "ollama",
    sidebarAgentModel: "qwen3.5:397b",
    ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
    webSearchEnabled: true,
  });

  const editorRef      = useRef<BlockNoteEditor<any, any, any> | null>(null);
  const exportEditorRef = useRef<BlockNoteEditor<any, any, any> | null>(null);
  const editorGroupRef = useRef<EditorPaneGroupHandle | null>(null);
  const pendingProjectFindReplaceRef = useRef(false);
  const deepenRevisionAppliersRef = useRef(
    new Map<string, (protectedRevision: string | null) => string | null>(),
  );
  // Citation check revisions are staged only when the author asks, so appliers stay until used.
  const citationCheckAppliersRef = useRef(
    new Map<string, (protectedRevision: string | null) => string | null>(),
  );
  const handleDeepenResult = useCallback(
    (requestId: string, protectedRevision: string | null) => {
      const applyRevision = deepenRevisionAppliersRef.current.get(requestId);
      deepenRevisionAppliersRef.current.delete(requestId);
      if (!protectedRevision) return applyRevision?.(null) ?? null;
      if (!applyRevision) {
        return "원래 편집 세션을 찾을 수 없어 문서를 변경하지 않았습니다.";
      }
      return applyRevision(protectedRevision);
    },
    [],
  );

  const handleApplyCitationRevision = useCallback(
    (requestId: string, protectedRevision: string) => {
      const applyRevision = citationCheckAppliersRef.current.get(requestId);
      if (!applyRevision) return "원래 편집 세션을 찾을 수 없어 문서를 변경하지 않았습니다. 해당 부분을 다시 선택해 확인해 주세요.";
      const error = applyRevision(protectedRevision);
      if (!error) citationCheckAppliersRef.current.delete(requestId);
      return error;
    },
    [],
  );

  // Resize refs — Left sidebar
  const isResizingLeftRef    = useRef(false);
  const resizeLeftStartRef   = useRef({ x: 0, width: 0 });
  // Resize refs — AI sidebar
  const isResizingAIRef    = useRef(false);
  const resizeAIStartRef   = useRef({ x: 0, width: 0 });

  // Poll Ollama status every 10s
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const status = await rpc.getOllamaStatus();
        if (!cancelled) setOllamaStatus(status);
      } catch {
        if (!cancelled) setOllamaStatus({ connected: false, models: [], activeModel: null });
      }
    };
    check();
    const id = setInterval(check, 10_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  useEffect(() => {
    if (
      appSettings.sidebarAgentProvider === "ollama" &&
      ollamaStatus.activeModel &&
      !ollamaStatus.models.includes(appSettings.sidebarAgentModel)
    ) {
      setAppSettings((current) => ({
        ...current,
        sidebarAgentModel: ollamaStatus.activeModel!,
      }));
    }
  }, [
    appSettings.sidebarAgentProvider,
    appSettings.sidebarAgentModel,
    ollamaStatus.activeModel,
    ollamaStatus.models,
  ]);

  const refreshProjects = useCallback(() => {
    rpc.listProjects().then(setProjects).catch(console.error);
  }, []);

  useEffect(() => { refreshProjects(); }, []);

  // Settings and the review workspace cover the editor, which stays mounted. Editor UI
  // portaled to <body> (comment threads, change popovers, the inline AI panel) would
  // float over them, so it hides while they are open (global.css, .sp-editor-portal).
  const editorCovered = currentView === "settings" || (reviewWorkspaceOpen && Boolean(activeProject));
  useEffect(() => {
    document.body.toggleAttribute("data-editor-covered", editorCovered);
    return () => document.body.removeAttribute("data-editor-covered");
  }, [editorCovered]);

  // Load AI backend setting once on mount
  useEffect(() => {
    rpc.getSettings()
      .then((s) => { setTypeAheadSettings(s); return s; })
      .then((s) => setAppSettings({
        sidebarAgentProvider: s.sidebarAgentProvider ?? "ollama",
        sidebarAgentModel: s.sidebarAgentModel ?? s.ollamaDefaultModel ?? "qwen3.5:397b",
        ollamaBaseUrl: s.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL,
        webSearchEnabled: s.webSearchEnabled,
      }))
      .catch(console.error);
  }, []);

  const refreshFileTree = useCallback(async () => {
    if (!activeProject) return;
    try {
      setFileTree(await rpc.listProjectFiles(activeProject.path));
    } catch {
      setFileTree([]);
    }
  }, [activeProject]);

  // The project whose tabs are open, read by callbacks that outlive a render.
  const activeProjectRef = useRef<ProjectInfo | null>(null);
  useEffect(() => { activeProjectRef.current = activeProject; }, [activeProject]);

  /** Saves and closes every tab under a path (a file, a folder or a project) and returns the files that were open. */
  const closeFilesUnder = useCallback(async (path: string, save: boolean) => {
    const group = editorGroupRef.current;
    if (!group) return [];
    await group.releaseFiles(path, { save });
    return group.closeFilesUnder(path);
  }, []);

  /**
   * Leaves the open project: its documents are saved and closed, and nothing
   * reads it until another project opens. Returns the files that were open.
   */
  const leaveProject = useCallback(async (project: ProjectInfo) => {
    const open = await closeFilesUnder(project.path, true);
    setReviewWorkspaceOpen(false);
    setActiveProject(null);
    activeProjectRef.current = null;
    setActiveFile(null);
    setActiveDocumentFilename(null);
    setFileTree([]);
    setExportTargets([]);
    setExportDialogOpen(false);
    return open;
  }, [closeFilesUnder]);

  /** Opens a project, with the given files in tabs, else its first document. */
  const handleProjectChange = useCallback(async (selected: ProjectInfo, reopen: FileNode[] = []) => {
    // Bun opens the project too: its file watcher, memory sync and source indexes follow the open project.
    const project = await rpc.openProjectByPath(selected.path);
    const previous = activeProjectRef.current;
    // Tabs belong to the project they were opened in.
    if (previous && previous.path !== project.path) await closeFilesUnder(previous.path, true);
    setActiveProject(project);
    activeProjectRef.current = project;
    setActiveFile(null);
    setActiveDocumentFilename(null);
    setExportTargets([]);
    setExportDialogOpen(false);
    try {
      const tree = await rpc.listProjectFiles(project.path);
      setFileTree(tree);
      const docsDir = tree.find(n => n.name === "documents" && n.isDirectory);
      const first = docsDir?.children?.find(c => c.kind === "document" && !c.isDirectory);
      const files = reopen.length ? reopen : first ? [first] : [];
      files.forEach(file => editorGroupRef.current?.openFile(file));
      if (files.length) setCurrentView("editor");
    } catch {
      setFileTree([]);
    }
  }, [closeFilesUnder]);

  const handleCreateProject = useCallback(async (name: string) => {
    const project = await rpc.createProject(name);
    setProjects(prev => [project, ...prev]);
    await handleProjectChange(project);
  }, [handleProjectChange]);

  /** Renames a project folder. The open project is left first and opened again under its new name. */
  const handleRenameProject = useCallback(async (project: ProjectInfo, newName: string) => {
    const wasOpen = activeProjectRef.current?.path === project.path;
    const open = wasOpen ? await leaveProject(project) : [];
    try {
      const renamed = await rpc.renameProject(project.path, newName);
      if (wasOpen) {
        // The tabs that were open come back under the project's new folder.
        await handleProjectChange(renamed, open.map(file => ({ ...file, path: renamed.path + file.path.slice(project.path.length) })));
      }
      return renamed;
    } catch (error) {
      if (wasOpen) await handleProjectChange(project, open).catch(console.error);
      throw error;
    } finally {
      refreshProjects();
    }
  }, [handleProjectChange, leaveProject, refreshProjects]);

  /** Moves a project folder to the Trash. The open project is left first; no project is open afterwards. */
  const handleTrashProject = useCallback(async (project: ProjectInfo) => {
    const wasOpen = activeProjectRef.current?.path === project.path;
    const open = wasOpen ? await leaveProject(project) : [];
    try {
      await rpc.trashProject(project.path);
    } catch (error) {
      if (wasOpen) await handleProjectChange(project, open).catch(console.error);
      throw error;
    } finally {
      refreshProjects();
    }
  }, [handleProjectChange, leaveProject, refreshProjects]);

  const handleFileSelect = useCallback((file: FileNode) => {
    if (file.isDirectory) return;
    setReviewWorkspaceOpen(false);
    editorGroupRef.current?.openFile(file);
    setCurrentView("editor");
  }, []);

  const handleOpenProjectSource = useCallback((reference: ProjectFileReference) => {
    if (!activeEditingProject) return;
    const relativePath = normalizeProjectRelativePath(reference.relativePath);
    if (!relativePath) return;
    const name = relativePath.split("/").at(-1) ?? relativePath;
    const extension = name.split(".").at(-1)?.toLowerCase();
    // Citation evidence opens beside the manuscript, so the sentence and its source are seen together.
    const open = reference.highlights?.length && extension === "pdf"
      ? (file: FileNode) => { setReviewWorkspaceOpen(false); editorGroupRef.current?.openFileBeside(file); setCurrentView("editor"); }
      : handleFileSelect;
    open({
      name,
      path: `${activeEditingProject.path.replace(/\/$/, "")}/${relativePath}`,
      kind: extension === "pdf" ? "pdf" : extension === "md" ? "note" : "unknown",
      isDirectory: false,
      lastModified: Date.now(),
      initialPage: reference.page,
      ...(reference.highlights?.length ? { highlights: reference.highlights } : {}),
    });
  }, [activeEditingProject, handleFileSelect, refreshFileTree]);

  const handleEditorReady = useCallback((editor: BlockNoteEditor<any, any, any> | null) => {
    editorRef.current = editor;
    setActiveEditor(editor);
    if (editor && pendingProjectFindReplaceRef.current) {
      pendingProjectFindReplaceRef.current = false;
      requestAnimationFrame(() => {
        (editor as any).__scholarpenOpenProjectFindReplace?.();
      });
    }
  }, []);

  const handleOpenProjectFindReplace = useCallback(() => {
    if (editorGroupRef.current?.openProjectFindReplace()) return;
    const target = activeFile?.kind === "document"
      ? activeFile
      : collectDocumentNodes(fileTree)[0];
    if (!target) return;
    pendingProjectFindReplaceRef.current = true;
    editorGroupRef.current?.openFile(target);
    setCurrentView("editor");
  }, [activeFile, fileTree]);

  /**
   * Applies an edit the Assistant wrote to a manuscript, through ScholarPen
   * AI's edit path in Bun; the document is opened first when it is not.
   */
  const handleAssistantDocumentEdit = useCallback(async (path: string, edit: Omit<AssistantEditRequest, "docKey">): Promise<AssistantEditDispatch> => {
    const find = () => editorGroupRef.current?.getDocumentEditor(path) ?? null;
    if (!find()) {
      const target = collectDocumentNodes(fileTree).find((node) => node.path === path);
      if (!target) return { ok: false, reason: "not-found" };
      handleFileSelect(target);
    }
    const editor = await waitForDocumentEditor(find);
    const collab = editor ? getEditorCollab(editor) : null;
    if (!collab) return { ok: false, reason: "not-ready" };
    try {
      return { ok: true, result: await rpc.assistantEditDocument({ ...edit, docKey: collab.docKey }), ydoc: collab.ydoc };
    } catch (error) {
      return { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) };
    }
  }, [fileTree, handleFileSelect]);

  // ── Menu actions ──────────────────────────────────────────────────────────

  useEffect(() => {
    const unsub = onMenuAction((action) => {
      switch (action) {
        case "aboutScholarPen":
          setAboutDialogOpen(true);
          break;
        case "newDocument":
          if (activeProject) {
            const ts = new Date().toISOString().slice(0, 10);
            rpc.createDocument(activeProject.path, `Untitled-${ts}.scholarpen.json`)
              .then(async (created) => {
                setActiveDocumentFilename(created);
                setActiveFile(null);
                setCurrentView("editor");
              })
              .catch(console.error);
          }
          break;
        case "save": {
          void responseDrafts.flushAll();
          editorGroupRef.current?.saveActiveEditor();
          // Saving also ends the current history checkpoint, so it is there to come back to.
          const collab = editorRef.current ? getEditorCollab(editorRef.current) : null;
          if (collab) void collab.afterPushes(() => rpc.collabHistoryCheckpoint(collab.docKey)).catch(() => undefined);
          break;
        }
        case "exportMarkdown":
          if (activeFile?.kind === "document") {
            setExportTargets([activeFile]);
            setExportDialogOpen(true);
          }
          break;
        case "importMarkdown":
          handleImportMarkdown();
          break;
        case "findReplaceDocuments":
          handleOpenProjectFindReplace();
          break;
      }
    });
    return unsub;
  }, [activeProject, activeDocumentFilename, activeFile, handleOpenProjectFindReplace]);

  useEffect(() => {
    const unsub = onImportMarkdown(async (content, suggestedFilename) => {
      if (!activeProject) return;
      try {
        const blocks = await markdownToScholarBlocks(content);
        const safe = suggestedFilename.endsWith(".scholarpen.json")
          ? suggestedFilename
          : suggestedFilename.replace(/\.md$|\.qmd$|\.txt$/, "") + ".scholarpen.json";
        const created = await rpc.createDocument(activeProject.path, safe, blocks);
        await refreshFileTree();
        setActiveDocumentFilename(created);
        setActiveFile(null);
        setCurrentView("editor");
      } catch (err) {
        console.error("Import failed:", err);
      }
    });
    return unsub;
  }, [activeProject, refreshFileTree]);

  const handleImportMarkdown = useCallback(async () => {
    if (!activeProject) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.qmd,.txt,.markdown";
    input.multiple = true;
    input.onchange = async (e) => {
      const files = Array.from((e.target as HTMLInputElement).files ?? []);
      const failures: string[] = [];
      let lastCreated: string | undefined;
      for (const file of files) {
        try {
          const blocks = await markdownToScholarBlocks(await file.text());
          const suggestedFilename = file.name.replace(/\.[^.]+$/, "") + ".scholarpen.json";
          lastCreated = await rpc.createDocument(activeProject.path, suggestedFilename, blocks);
        } catch (error) {
          failures.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      await refreshFileTree();
      if (lastCreated) handleFileSelect({ name: lastCreated, path: `${activeProject.path}/documents/${lastCreated}`,
        kind: "document", isDirectory: false, lastModified: Date.now() });
      if (failures.length) window.alert(`Imported ${files.length - failures.length}/${files.length} files.\n${failures.join("\n")}`);
    };
    input.click();
  }, [activeProject, refreshFileTree, handleFileSelect]);

  const openExportDialog = useCallback((documents: FileNode[]) => {
    if (documents.length === 0) return;
    setExportTargets(documents);
    setExportDialogOpen(true);
  }, []);

  const handleExport = useCallback(async (format: ExportFormat, onProgress: (progress: ExportProgress) => void) => {
    if (!activeProject || exportTargets.length === 0) return;

    const serializerEditor = exportEditorRef.current ??= BlockNoteEditor.create({ schema: scholarSchema });
    const ext = format === "qmd" ? ".qmd" : ".md";

    for (const [index, target] of exportTargets.entries()) {
      const targetProject = editingProject(activeProject, target.path)!;
      const filename = documentRelativeFilename(targetProject.path, target.path);
      const progress = { current: index + 1, total: exportTargets.length, filename };
      onProgress({ ...progress, stage: "reading" });
      const openSnapshot = editorGroupRef.current?.getDocumentSnapshot(target.path);
      const blocks = openSnapshot ?? await rpc.loadDocument(targetProject.path, filename);
      if (!Array.isArray(blocks)) {
        throw new Error(`Document "${target.name}" does not contain a valid block array.`);
      }
      const docName = target.name.replace(/\.scholarpen\.json$/, "");
      const title = documentTitleFromFilename(target.name);
      onProgress({ ...progress, stage: "converting" });
      const markdown = await blocksToScholarMarkdown(
        serializerEditor,
        blocks as any,
        format,
        title,
        { filename: docName + ext },
      );
      onProgress({ ...progress, stage: "saving" });
      await rpc.exportFile(targetProject.path, docName + ext, markdown);
    }

    // Every file is already saved. A slow cloud directory listing must not hold the dialog open.
    void refreshFileTree();
  }, [activeProject, exportTargets, refreshFileTree]);

  const handleImportFromFile = useCallback(async (filePath: string, openDocument = true) => {
    if (!activeProject) throw new Error("Open a project first.");
    const content = await rpc.readTextFile(filePath);
    const blocks = await markdownToScholarBlocks(content);
    const baseName = filePath.replace(/.*\//, "").replace(/\.[^.]+$/, "");
    const created = await rpc.createDocument(activeProject.path, `${baseName}.scholarpen.json`, blocks);
    if (openDocument) {
      await refreshFileTree();
      handleFileSelect({ name: created, path: `${activeProject.path}/documents/${created}`,
        kind: "document", isDirectory: false, lastModified: Date.now() });
    }
  }, [activeProject, refreshFileTree, handleFileSelect]);

  /** Renames a file or folder. Its open tabs close first (their documents must be closed to move) and reopen under the new name. */
  const handleRenameFile = useCallback(async (node: FileNode, newName: string) => {
    const open = await closeFilesUnder(node.path, true);
    let newPath: string;
    try {
      newPath = await rpc.renameFile(node.path, newName);
    } catch (error) {
      open.forEach(file => editorGroupRef.current?.openFile(file));
      throw error;
    }
    for (const file of open) {
      const path = newPath + file.path.slice(node.path.length);
      editorGroupRef.current?.openFile({ ...file, path, name: path.slice(path.lastIndexOf("/") + 1) });
    }
    return newPath;
  }, [closeFilesUnder]);

  const handleDeleteFile = useCallback(async (filePath: string) => {
    const open = await closeFilesUnder(filePath, false);
    try {
      await rpc.deleteFile(filePath);
    } catch (error) {
      open.forEach(file => editorGroupRef.current?.openFile(file));
      throw error;
    }
  }, [closeFilesUnder]);

  useEffect(() => {
    return onProjectUpdated((updatedPath, filePath) => {
      if (!activeProject || updatedPath !== activeProject.path) return;
      refreshFileTree();
      if (filePath?.endsWith("/references.bib")) {
        setBibReloadTrigger(n => n + 1);
      } else if (!filePath || filePath.endsWith(`/${activeDocumentFilename ?? ""}`)) {
        setEditorReloadTrigger(n => n + 1);
      }
    });
  }, [activeProject, activeDocumentFilename, refreshFileTree]);

  // ── Left sidebar resize ────────────────────────────────────────────────────

  const handleLeftResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingLeftRef.current = true;
    resizeLeftStartRef.current = { x: e.clientX, width: leftSidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!isResizingLeftRef.current) return;
      const delta = ev.clientX - resizeLeftStartRef.current.x;
      setLeftSidebarWidth(Math.max(200, Math.min(480, resizeLeftStartRef.current.width + delta)));
    };
    const onUp = () => {
      isResizingLeftRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [leftSidebarWidth]);

  // ── AI sidebar resize ─────────────────────────────────────────────────────

  const handleAIResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingAIRef.current = true;
    resizeAIStartRef.current = { x: e.clientX, width: rightPanelTab === "revision" ? revisionSidebarWidth : aiSidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!isResizingAIRef.current) return;
      const delta = resizeAIStartRef.current.x - ev.clientX;
      const updateWidth = rightPanelTab === "revision" ? setRevisionSidebarWidth : setAiSidebarWidth;
      updateWidth(Math.max(220, Math.min(640, resizeAIStartRef.current.width + delta)));
    };
    const onUp = () => {
      isResizingAIRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [aiSidebarWidth, revisionSidebarWidth, rightPanelTab]);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <ExtensionWorkspaceProvider value={{ project: activeProject, editingProject: activeEditingProject, activeFile, files: fileTree, editor: activeEditor,
      selectFile: handleFileSelect, setFiles: setFileTree, refreshFiles: refreshFileTree, reloadBibliography: () => setBibReloadTrigger(value => value + 1) }}>
    <div className="flex flex-col h-screen overflow-hidden bg-background">
      {/* Top Bar */}
      <header className="workbench-titlebar flex items-center justify-between pl-3 pr-2 h-10 flex-shrink-0 border-b border-sidebar-border bg-sidebar">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md flex-shrink-0 bg-primary text-primary-foreground">
            <PenLine className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </div>
          <span className="text-[13px] font-semibold tracking-tight text-foreground">ScholarPen</span>
          {activeProject && (
            <span className="workbench-path flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true">/</span>
              <span className="truncate text-foreground/80">{activeProject.name}</span>
              {activeFile && !activeFile.isDirectory && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="truncate">{activeFile.name.replace(/\.scholarpen\.json$/, "")}</span>
                </>
              )}
            </span>
          )}
        </div>
        <div className="workbench-toolbar flex items-center gap-1">
          <ExtensionSlot name="toolbar" />
          <ToolbarButton label="Settings" icon={Settings} onClick={() => setCurrentView("settings")} />
          <span className="mx-1 h-4 w-px bg-sidebar-border" aria-hidden="true" />
          <Button label="Review & Revision" variant="secondary" size="sm" isDisabled={!activeProject}
            onClick={() => { setReviewWorkspaceOpen(true); setAiSidebarOpen(false); }} />
          <ToolbarButton
            label={aiSidebarOpen ? "Hide AI sidebar" : "Show AI sidebar"}
            icon={aiSidebarOpen ? PanelRightClose : PanelRightOpen}
            isActive={aiSidebarOpen}
            aria-expanded={aiSidebarOpen}
            aria-controls="ai-sidebar"
            onClick={() => setAiSidebarOpen(open => !open)}
          />
        </div>
      </header>

      {/* 3-pane layout */}
      <div className="flex flex-1 overflow-hidden">

        {/* Left: Files panel */}
        {/* Keep the explorer mounted to preserve folder, selection, and scroll state. */}
        <div id="files-panel" hidden={!leftSidebarOpen} style={{ width: leftSidebarWidth }} className="flex-shrink-0 h-full">
          <LeftSidebar
            projects={projects}
            activeProject={activeProject}
            onProjectChange={handleProjectChange}
            onCreateProject={handleCreateProject}
            onRenameProject={handleRenameProject}
            onTrashProject={handleTrashProject}
            fileTree={fileTree}
            activeFile={activeFile}
            onFileSelect={handleFileSelect}
            onOpenSettings={() => setCurrentView("settings")}
            onRefreshTree={refreshFileTree}
            onExportDocuments={openExportDialog}
            onFindReplaceDocuments={handleOpenProjectFindReplace}
            onImportFile={handleImportFromFile}
            onRenameFile={handleRenameFile}
            onDeleteFile={handleDeleteFile}
          />
        </div>
        {/* Resize handle */}
        <div
          hidden={!leftSidebarOpen}
          className="workbench-splitter" role="separator" aria-orientation="vertical"
          onMouseDown={handleLeftResizeMouseDown}
        />

        {/* Center: Editor, with Settings overlay kept in the same workspace */}
        <div data-revision-comparison={isRevisionDocument || undefined} className="relative flex flex-1 overflow-hidden">
          {isRevisionDocument && activeFile && revisionContext.data && <style>{revisionContext.data.changes.map(change => {
            const id = change.target.split("#")[1]?.split(":")[0];
            return id ? `[data-revision-document="${CSS.escape(activeFile.path)}"] .bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block { border-left: 2px solid hsl(var(--primary)); background: hsl(var(--primary) / 0.04); }` : "";
          }).join("\n")}</style>}
          {reviewWorkspaceOpen && activeProject && <ReviewWorkspace key={activeProject.path} project={activeProject} files={fileTree} activeDocument={activeDocumentFilename} saveResponses={saveReviewResponses} onExported={refreshFileTree} prepare={async () => { await editorGroupRef.current?.prepareReview(); }} onClose={() => setReviewWorkspaceOpen(false)}
            onOpenProposal={(filename, key) => { requestProposalFocus(filename, key); handleFileSelect({ name: filename.split("/").at(-1)!, path: `${activeProject.path.replace(/\/$/, "")}/documents/${filename}`, kind: "document", isDirectory: false, lastModified: Date.now() }); }}
            onOpenLetter={(filename) => { handleFileSelect({ name: filename.split("/").at(-1)!, path: `${activeProject.path.replace(/\/$/, "")}/documents/${filename}`, kind: "document", isDirectory: false, lastModified: Date.now() }); }} />}
          {/* Editor */}
          <EditorPaneGroup
            originalPane={isRevisionDocument ? <OriginalManuscriptPane state={revisionContext} /> : undefined}
            responsePane={<RevisionResponseEditor state={revisionContext} projectPath={activeEditingProject?.path} drafts={responseDrafts} />}
            revisionView={revisionView}
            onRevisionViewChange={setRevisionView}
            filesOpen={leftSidebarOpen}
            onToggleFiles={() => setLeftSidebarOpen(open => !open)}
            ref={editorGroupRef}
            project={activeProject}
            ollamaStatus={ollamaStatus}
            reloadTrigger={editorReloadTrigger}
            bibReloadTrigger={bibReloadTrigger}
            onActiveFileChange={(file, docFilename) => {
              setActiveFile(file);
              setActiveDocumentFilename(docFilename);
            }}
            onActiveEditorChange={handleEditorReady}
            onSaveStatusChange={setSaveStatus}
            onBibtexSaved={() => setBibReloadTrigger(n => n + 1)}
            onDeepenAnalysis={(request, applyRevision) => {
              setPendingDeepenRequest((current) => {
                if (current) deepenRevisionAppliersRef.current.delete(current.id);
                return request;
              });
              deepenRevisionAppliersRef.current.set(request.id, applyRevision);
              setPendingFindCitationRequest(null);
              setPendingCitationCheckRequest(null);
              setRightPanelTab("assistant");
              setAiSidebarOpen(true);
            }}
            onReviewChanges={() => {
              setRightPanelTab("activity");
              setAiSidebarOpen(true);
            }}
            onFindCitation={(request) => {
              setPendingDeepenRequest((current) => {
                if (current) deepenRevisionAppliersRef.current.delete(current.id);
                return null;
              });
              setPendingCitationCheckRequest(null);
              setPendingFindCitationRequest(request);
              setRightPanelTab("assistant");
              setAiSidebarOpen(true);
            }}
            onCheckCitations={(request, applyRevision) => {
              setPendingDeepenRequest((current) => {
                if (current) deepenRevisionAppliersRef.current.delete(current.id);
                return null;
              });
              setPendingFindCitationRequest(null);
              citationCheckAppliersRef.current.set(request.id, applyRevision);
              setPendingCitationCheckRequest(request);
              setRightPanelTab("assistant");
              setAiSidebarOpen(true);
            }}
          />

          {currentView === "settings" && (
            <div className="absolute inset-0 z-20 flex bg-background">
              <SettingsPage
                ollamaStatus={ollamaStatus}
                onClose={() => setCurrentView("editor")}
                onSettingsSaved={(saved) => {
                  refreshProjects();
                  setTypeAheadSettings(saved);
                  setAppSettings({
                    sidebarAgentProvider: saved.sidebarAgentProvider ?? "ollama",
                    sidebarAgentModel: saved.sidebarAgentModel ?? saved.ollamaDefaultModel ?? "qwen3.5:397b",
                    ollamaBaseUrl: saved.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL,
                    webSearchEnabled: saved.webSearchEnabled,
                  });
                }}
              />
            </div>
          )}
        </div>

        {/* Right: AI Sidebar */}
        {aiSidebarOpen && (
          <>
            <div
              className="workbench-splitter" role="separator" aria-orientation="vertical"
              onMouseDown={handleAIResizeMouseDown}
            />
            <div id="ai-sidebar" className="flex h-full flex-shrink-0 flex-col bg-sidebar" style={{ width: rightPanelTab === "revision" ? revisionSidebarWidth : aiSidebarWidth }}>
              <ActivityPanelHeader revisionAvailable={Boolean(isRevisionDocument)} tab={rightPanelTab} onTab={setRightPanelTab} onClose={() => setAiSidebarOpen(false)} />
              {rightPanelTab === "revision" && <RevisionContextPanel state={revisionContext} filename={revisionFilename} editor={activeEditor} onShowManuscript={() => setRevisionView("manuscript")} />}
              <div className="flex min-h-0 flex-1 flex-col" style={{ display: rightPanelTab === "activity" ? "flex" : "none" }}>
                <ActivityPanel
                  editor={activeEditor}
                  projectPath={activeEditingProject?.path}
                  onExported={refreshFileTree}
                  documentName={activeFile?.kind === "document" ? activeFile.name : null}
                />
              </div>
              <div className="flex min-h-0 flex-1 flex-col" style={{ display: rightPanelTab === "history" ? "flex" : "none" }}>
                <HistoryPanel
                  editor={activeEditor}
                  documentName={activeFile?.kind === "document" ? activeFile.name : null}
                  active={rightPanelTab === "history"}
                />
              </div>
              <div className="flex min-h-0 flex-1 flex-col" style={{ display: rightPanelTab === "project" ? "flex" : "none" }}>
                {rightPanelTab === "project" && (
                  <ProjectPanel projectPath={activeEditingProject?.path} onOpenDocument={(filename) => {
                    if (!activeEditingProject) return;
                    handleFileSelect({ name: filename.split("/").at(-1) ?? filename,
                      path: `${activeEditingProject.path.replace(/\/$/, "")}/documents/${filename}`,
                      kind: "document", isDirectory: false, lastModified: Date.now() });
                  }} />
                )}
              </div>
              <div className="flex min-h-0 flex-1 flex-col" style={{ display: rightPanelTab === "citations" ? "flex" : "none" }}>
                {rightPanelTab === "citations" && (
                  <CitationAuditPanel projectPath={activeEditingProject?.path} editor={activeEditor} onOpenProjectSource={handleOpenProjectSource}
                    document={activeFile?.kind === "document" && activeEditingProject ? documentRelativeFilename(activeEditingProject.path, activeFile.path) : null} />
                )}
              </div>
              <div className="flex min-h-0 flex-1 [&>*]:!border-l-0" style={{ display: rightPanelTab === "assistant" ? "flex" : "none" }}>
              <Suspense fallback={<div style={{ width: aiSidebarWidth }} className="h-full border-l border-border flex items-center justify-center text-sm text-muted-foreground">Loading AI...</div>}>
                <AISidebar
                  responsePreferences={aiResponsePreferences}
                  onSearchEnabledChange={setSearchEnabled}
                  onThinkingLevelChange={setThinkingLevel}
                  project={activeEditingProject}
                  ollamaStatus={ollamaStatus}
                  appSettings={appSettings}
                  editor={editorRef.current}
                  activeDocumentName={activeFile?.kind === "document" ? activeFile.name : null}
                  getActiveDocumentContext={() => editorGroupRef.current?.getActiveDocumentContext()}
                  onApplyDocumentEdit={handleAssistantDocumentEdit}
                  findParagraph={(id) => editorGroupRef.current?.findParagraph(id) ?? null}
                  onRevealParagraph={(target) => {
                    setReviewWorkspaceOpen(false);
                    setCurrentView("editor");
                    editorGroupRef.current?.revealParagraph(target.path, target.blockId);
                  }}
                  onClose={() => setAiSidebarOpen(false)}
                  width={aiSidebarWidth}
                  deepenRequest={pendingDeepenRequest}
                  onDeepenRequestConsumed={(requestId) => {
                    setPendingDeepenRequest((current) =>
                      current?.id === requestId ? null : current,
                    );
                  }}
                  onDeepenResult={handleDeepenResult}
                  citationCheckRequest={pendingCitationCheckRequest}
                  onCitationCheckRequestConsumed={(requestId) => {
                    setPendingCitationCheckRequest((current) =>
                      current?.id === requestId ? null : current,
                    );
                  }}
                  onApplyCitationRevision={handleApplyCitationRevision}
                  findCitationRequest={pendingFindCitationRequest}
                  onFindCitationRequestConsumed={(requestId) => {
                    setPendingFindCitationRequest((current) =>
                      current?.id === requestId ? null : current,
                    );
                  }}
                  onOpenProjectSource={handleOpenProjectSource}
                />
              </Suspense>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Bottom: Status Bar */}
      <StatusBar
        ollamaStatus={ollamaStatus}
        sidebarAgentProvider={appSettings.sidebarAgentProvider}
        sidebarAgentModel={appSettings.sidebarAgentModel}
        onToggleAI={() => setAiSidebarOpen(v => !v)}
        saveStatus={saveStatus === "unsaved" || responseDrafts.status() === "unsaved" ? "unsaved" : saveStatus === "saving" || responseDrafts.status() === "saving" ? "saving" : "saved"}
      />

      {/* Export Dialog */}
      <ExportDialog
        open={exportDialogOpen}
        onOpenChange={(open) => {
          setExportDialogOpen(open);
          if (!open) setExportTargets([]);
        }}
        onExport={handleExport}
        destination={activeProject ? `${activeProject.path}/exports` : undefined}
        documentNames={exportTargets.map((target) => target.name.replace(/\.scholarpen\.json$/, ""))}
      />

      <AboutDialog
        open={aboutDialogOpen}
        onOpenChange={setAboutDialogOpen}
        version={packageJson.version}
      />
    </div>
    </ExtensionWorkspaceProvider>
  );
}
