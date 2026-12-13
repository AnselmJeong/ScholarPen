import type { PunctuationPolicy, WritingPreferences } from "./writing-preferences";
import type { ExtensionInfo, ExtensionRequest } from "./extensions/contracts";
import type { AIDetectorStatus } from "./ai-detector-setup";
import type { RevisionChapterContext, RevisionResponseSave } from "./review-session/chapter-context";
import type { ReviewInput, ReviewSession, ReviewAddress, ReviewView, ResponseSyncStatus } from "./review-session/types";
import type { StagedProposals } from "./review-session/proposals";
import type { ClaudeStatus } from "./claude";
import type { ReviewCategory, ProjectReviewSettings } from "./collab/review";
import type { CodexStatus } from "./codex";
import type { ProjectMemoryStatus, ProjectMemoryHit, ProjectMemoryReceipt, ProjectMemoryOperation } from "./project-memory";
import type { AuthorLearningView } from "./author-learning";
import type { ElectrobunRPCSchema, RPCSchema } from "electrobun/bun";
import type { ReferenceDocument } from "./project-references";
import type { Glossary } from "./glossary";
import type { ManuscriptMapView } from "./manuscript-map";
import type { ConsistencyView } from "./consistency-report";
import type { CitationAuditView } from "./citation-audit";
import type { CollabOpenParams, CollabOpenResult, CollabUpdateMessage } from "./collab/protocol";
import type { AgentActivityMessage } from "./collab/agent-types";
import type { AssistantEditRequest, AssistantEditResult } from "./agent-document-edit";
import type { HistoryEntry, HistoryEntryKind, HistoryVersion } from "./collab/history";
import type { TypeAheadRequest, TypeAheadResult } from "./type-ahead";
import type {
  OllamaStatus,
  ProjectInfo,
  CitationMetadata,
  FileNode,
  AppSettings,
  AppSettingsUpdate,
  AgentSkill,
  AgentMentionableFile,
  AgentStreamParams,
  AgentThread,
  AgentThreadMessage,
  AgentThreadWithMessages,
  OllamaProxyResponse,
  BibliographyDeduplicationResult,
  BibliographyMergeResult,
  BibliographyMaintenanceResult,
  BibliographyValidationProgress,
  BibliographyRepairProposal,
  ProjectSourcesStatus,
  CitationSourcesStatus,
  QuartoRenderFormat,
  QuartoRenderResult,
  QuartoExtensionDiscovery,
} from "./rpc-types";

// Requests Bun handles (Webview → Bun)
type BunRequests = RPCSchema<{
  requests: {
    extensionsList: { params: void; response: ExtensionInfo[] };
    extensionsInvoke: { params: ExtensionRequest; response: unknown };
    extensionsSetEnabled: { params: { id: string; enabled: boolean }; response: ExtensionInfo[] };
    extensionsCancel: { params: { requestId: string }; response: void };
    reviewSaveRevisionResponse: { params: RevisionResponseSave; response: string };
    reviewRevisionContext: { params: { projectPath: string; filename: string }; response: RevisionChapterContext | null };
    reviewConfirmSnapshot: { params: { projectPath: string; filename: string; savedDocument: unknown; fingerprint: string }; response: void };
    reviewManuscript: { params: ReviewAddress & { round: number }; response: string };
    reviewList: { params: { projectPath: string }; response: ReviewSession[] };
    reviewCreate: { params: ReviewInput; response: ReviewSession };
    /** Moves a session's review record, revision copy and staged proposals to the Trash. */
    reviewDelete: { params: ReviewAddress; response: { trashed: string[] } };
    reviewStart: { params: ReviewAddress; response: ReviewSession };
    reviewGet: { params: ReviewAddress; response: ReviewView };
    /** Shows the session's text revisions in the manuscript as tracked changes (open documents now, others when opened). */
    reviewStageProposals: { params: ReviewAddress; response: StagedProposals };
    /** Rewrites responses from the author's decisions on the proposals (all ready ones with `force`). */
    reviewSyncResponses: { params: ReviewAddress & { force?: boolean }; response: ResponseSyncStatus | undefined };
    /** Saves the author's own wording for one response in the session's letter. */
    reviewEditResponse: { params: ReviewAddress & { commentId: string; response: string; expectedResponse: string }; response: void };
    /** The session's letter as a document under documents/ (made on first use); returns its filename relative to documents/. */
    reviewOpenLetter: { params: ReviewAddress; response: { filename: string; created: boolean } };
    /** Places staged proposals in an open document; called once its editor has loaded. */
    reviewPlaceProposals: { params: { projectPath: string; filename: string }; response: { placed: number; unplaced: number; waiting: number } };
    reviewStop: { params: ReviewAddress & { cancel: boolean }; response: ReviewSession };
    reviewDecideFigure: { params: ReviewAddress & { approvalId: string; decision: "approved" | "kept" | "deferred" }; response: ReviewSession };
    reviewImportFigure: { params: ReviewAddress & { approvalId: string }; response: ReviewSession | null };
    reviewFigurePreview: { params: ReviewAddress & { figureId: string; round: number }; response: string };
    reviewExportResponses: { params: ReviewAddress; response: string };
    getAIDetectorStatus: { params: void; response: AIDetectorStatus };
    installAIDetector: { params: void; response: AIDetectorStatus };
    cancelAIDetectorInstall: { params: void; response: AIDetectorStatus };
    getOllamaStatus: { params: void; response: OllamaStatus };
    confirmAction: {
      params: {
        title: string;
        message: string;
        detail?: string;
        confirmLabel?: string;
      };
      response: boolean;
    };
    listProjects: { params: void; response: ProjectInfo[] };
    openProject: { params: { name: string }; response: ProjectInfo };
    openProjectByPath: { params: { projectPath: string }; response: ProjectInfo };
    createProject: { params: { name: string }; response: ProjectInfo };
    /** Renames a project folder; every document of it must be closed first. */
    renameProject: { params: { projectPath: string; newName: string }; response: ProjectInfo };
    /** Moves a project folder to the macOS Trash; every document of it must be closed first. */
    trashProject: { params: { projectPath: string }; response: void };
    getProjectMemoryStatus: { params: { projectPath: string }; response: ProjectMemoryStatus };
    getAuthorLearning: { params: { projectPath: string }; response: AuthorLearningView };
    dismissAuthorPreference: { params: { projectPath: string; id: string }; response: AuthorLearningView };
    retainProjectMemory: { params: { projectPath: string; content: string; source: string }; response: ProjectMemoryReceipt };
    recallProjectMemory: { params: { projectPath: string; query: string }; response: ProjectMemoryHit[] };
    getProjectMemoryOperation: { params: { projectPath: string; operationId: string }; response: ProjectMemoryOperation };
    // Multi-document support
    /** `collab` marks a snapshot written by a Y.Doc-backed editor peer. */
    saveDocument: { params: { projectPath: string; filename: string; content: unknown; collab?: boolean }; response: void };
    saveDocuments: {
      params: { projectPath: string; documents: Array<{ filename: string; content: unknown }> };
      response: void;
    };
    loadDocument: { params: { projectPath: string; filename: string }; response: unknown };
    listProjectReferences: { params: { projectPath: string }; response: ReferenceDocument[] };
    createDocument: { params: { projectPath: string; filename: string; content?: unknown }; response: string };
    // Legacy (backward compat)
    saveManuscript: { params: { projectPath: string; content: unknown }; response: void };
    loadManuscript: { params: { projectPath: string }; response: unknown };
    // BibTeX
    saveBibtex: { params: { projectPath: string; bibtex: string }; response: void };
    saveBibtexRaw: { params: { projectPath: string; bibtex: string }; response: void };
    saveBibtexValidated: {
      params: { projectPath: string; bibtex: string; expectedCurrentBibtex: string };
      response: void;
    };
    loadBibtex: { params: { projectPath: string }; response: string };
    mergeBibtex: {
      params: { projectPath: string; importedBibtex: string };
      response: BibliographyMergeResult;
    };
    proposeBibliographyRepair: {
      params: { projectPath: string; bibtex: string; mode: "deterministic" | "llm" };
      response: BibliographyRepairProposal;
    };
    applyBibliographyRepair: {
      params: { projectPath: string; originalBibtex: string; repairedBibtex: string };
      response: string | null;
    };
    deduplicateBibliography: {
      params: { projectPath: string; bibtex: string };
      response: BibliographyDeduplicationResult;
    };
    validateAndCleanBibliography: {
      params: { projectPath: string; bibtex: string };
      response: BibliographyMaintenanceResult;
    };
    // Citations
    resolveDOI: { params: { doi: string }; response: CitationMetadata };
    /** A book by ISBN-10 or ISBN-13 (CrossRef, then Open Library), as an `@book` entry. */
    resolveISBN: { params: { isbn: string }; response: CitationMetadata };
    searchCitations: { params: { query: string }; response: CitationMetadata[] };
    /** Core read of the canonical references.bib; available while the Bibliography plugin is disabled. */
    readBibliography: { params: { projectPath: string }; response: string };
    getWritingPreferences: { params: void; response: WritingPreferences };
    saveWritingPreferences: { params: { expectedRevision: number; punctuation: PunctuationPolicy }; response: WritingPreferences };
    generateTextStream: {
      params: {
        model: string;
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
        think?: boolean;
        projectPath?: string;
        punctuation?: PunctuationPolicy;
      };
      response: void;
    };
    abortAiStream: { params: void; response: void };
    startOllamaOpenAIProxy: {
      params: { requestId: string; body: string; projectPath?: string };
      response: OllamaProxyResponse;
    };
    abortOllamaOpenAIProxy: { params: { requestId: string }; response: void };
    // File system
    listProjectFiles: { params: { projectPath: string }; response: FileNode[] };
    openFolderDialog: { params: void; response: string | null };
    // Export
    discoverQuartoExtensions: { params: { projectPath: string }; response: QuartoExtensionDiscovery };
    exportFile: { params: { projectPath: string; filename: string; content: string }; response: string };
    exportBinaryFile: { params: { projectPath: string; filename: string; base64: string }; response: string };
    renderQuartoBook: {
      params: { projectPath: string; format: QuartoRenderFormat };
      response: QuartoRenderResult;
    };
    // File management
    readTextFile: { params: { filePath: string }; response: string };
    readBinaryFile: { params: { filePath: string }; response: string };
    selectFigure: { params: { projectPath: string }; response: import("./figure-files").FigureSelection | null };
    readFigure: { params: { projectPath: string; sourcePath: string }; response: string };
    renameFile: { params: { filePath: string; newName: string }; response: string };
    deleteFile: { params: { filePath: string }; response: void };
    // Settings
    getSettings: { params: void; response: AppSettings };
    saveSettings: { params: { settings: AppSettingsUpdate }; response: void };
    listAgentSkills: { params: { projectPath?: string }; response: AgentSkill[] };
    listAgentMentionableFiles: { params: { projectPath: string }; response: AgentMentionableFile[] };
    getProjectSourcesStatus: { params: { projectPath: string }; response: ProjectSourcesStatus };
    rebuildProjectSourcesIndex: { params: { projectPath: string }; response: ProjectSourcesStatus };
    getCitationSourcesStatus: { params: { projectPath: string; includeCoverage?: boolean }; response: CitationSourcesStatus };
    rescanCitationSources: { params: { projectPath: string }; response: CitationSourcesStatus };
    listAgentThreads: { params: { projectPath: string }; response: AgentThread[] };
    createAgentThread: {
      params: { projectPath: string; provider: AppSettings["sidebarAgentProvider"]; model: string; title?: string; metadata?: Record<string, unknown> };
      response: AgentThread;
    };
    getAgentThread: { params: { projectPath: string; threadId: string }; response: AgentThreadWithMessages };
    deleteAgentThread: { params: { projectPath: string; threadId: string }; response: void };
    saveAgentThreadMessage: {
      params: {
        projectPath: string;
        threadId: string;
        role: "user" | "assistant";
        content: string;
        status?: AgentThreadMessage["status"];
        metadata?: Record<string, unknown>;
      };
      response: AgentThreadMessage;
    };
    agentStream: { params: AgentStreamParams; response: void };
    abortAgentStream: { params: void; response: void };
    getOllamaModels: { params: void; response: string[] };
    listProviderModels: { params: { provider: AppSettings["sidebarAgentProvider"]; settings?: AppSettingsUpdate }; response: string[] };
    getClaudeStatus: { params: void; response: ClaudeStatus };
    loginClaude: { params: void; response: void };
    cancelClaudeLogin: { params: void; response: void };
    logoutClaude: { params: void; response: void };
    getCodexStatus: { params: { reconnect?: boolean } | void; response: CodexStatus };
    loginCodex: { params: void; response: void };
    cancelCodexLogin: { params: void; response: void };
    logoutCodex: { params: void; response: void };
    openExternal: { params: { url: string }; response: void };
    // Collaborative editing (shared Y.Doc relayed through Bun)
    collabOpen: { params: CollabOpenParams; response: CollabOpenResult };
    collabPush: { params: { docKey: string; peerId: string; update: string }; response: void };
    collabAwareness: { params: { docKey: string; peerId: string; update: string }; response: void };
    collabClose: { params: { docKey: string; peerId: string }; response: void };
    collabAgentStatus: { params: { docKey: string }; response: AgentActivityMessage };
    collabUndoAI: { params: { docKey: string }; response: boolean };
    collabSetAgentPaused: { params: { paused: boolean }; response: void };
    collabSetReviewCategory: { params: { docKey: string; category: ReviewCategory; enabled: boolean }; response: ProjectReviewSettings };
    collabReviewSection: { params: { docKey: string; blockId: string }; response: void };
    collabDraftSection: { params: { docKey: string; blockId: string; brief?: string }; response: void };
    /** Next words for the editor's cursor (grey type-ahead text); a newer request cancels older ones. */
    typeAheadSuggest: { params: TypeAheadRequest; response: TypeAheadResult };
    typeAheadCancel: { params: { requestId: string }; response: void };
    /** Applies an edit the Assistant tab wrote to an open manuscript, through ScholarPen AI's edit path. */
    assistantEditDocument: { params: AssistantEditRequest; response: AssistantEditResult };
    // Version history of an open document (see bun/collab/history)
    collabHistoryList: { params: { docKey: string }; response: HistoryEntry[] };
    collabHistoryVersion: { params: { docKey: string; entryId: string }; response: HistoryVersion | null };
    collabHistoryCheckpoint: { params: { docKey: string; kind?: HistoryEntryKind; label?: string }; response: HistoryEntry | null };
    collabHistoryName: { params: { docKey: string; entryId?: string; name: string }; response: HistoryEntry | null };
    // Project-wide writing support
    getGlossary: { params: { projectPath: string }; response: Glossary };
    saveGlossary: { params: { projectPath: string; glossary: Glossary }; response: Glossary };
    getManuscriptMap: { params: { projectPath: string }; response: ManuscriptMapView };
    updateManuscriptMap: { params: { projectPath: string }; response: ManuscriptMapView };
    getConsistencyReport: { params: { projectPath: string }; response: ConsistencyView };
    runConsistencyCheck: { params: { projectPath: string }; response: ConsistencyView };
    // Whole-document citation audit (Citations tab); `document` is relative to documents/
    citationAuditView: { params: { projectPath: string; document: string }; response: CitationAuditView };
    /** All citations, or again only the given works' citations. */
    citationAuditRun: { params: { projectPath: string; document: string; citekeys?: string[] }; response: CitationAuditView };
    /** `fingerprint` null clears the mark. */
    citationAuditMarkReviewed: { params: { projectPath: string; document: string; key: string; fingerprint: string | null }; response: CitationAuditView };
  };
  messages: {
    aiChunk: { content: string };
    agentChunk: { content: string; done: boolean };
    bibliographyValidationProgress: BibliographyValidationProgress;
  };
}>;

// Requests Webview handles (Bun → Webview) — mostly events/streams
type WebviewRequests = RPCSchema<{
  requests: Record<never, { params: unknown; response: unknown }>;
  messages: {
    aiChunk: { content: string; done: boolean };
    ollamaProxyChunk: { requestId: string; content: string; done: boolean; error?: string };
    agentChunk: { content: string; done: boolean };
    projectUpdated: { projectPath: string; filePath?: string };
    menuAction: { action: string };
    importMarkdownContent: { content: string; suggestedFilename: string };
    bibliographyValidationProgress: BibliographyValidationProgress;
    collabUpdate: CollabUpdateMessage;
    collabAwareness: CollabUpdateMessage;
    collabActivity: AgentActivityMessage;
    collabHistoryChanged: { docKey: string };
  };
}>;

export interface ScholarRPC extends ElectrobunRPCSchema {
  bun: BunRequests;
  webview: WebviewRequests;
}
