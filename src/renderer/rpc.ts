import type { PunctuationPolicy, WritingPreferences } from "../shared/writing-preferences";
import { bundledManifests, legacyExtensionCommands } from "../shared/extensions/catalog.generated";
import type { ExtensionInfo, ExtensionRequest } from "../shared/extensions/contracts";
import type { AIDetectorStatus } from "../shared/ai-detector-setup";
import type { RevisionChapterContext, RevisionResponseSave } from "../shared/review-session/chapter-context";
import type { ReviewInput, ReviewSession, ReviewAddress, ReviewView, ResponseSyncStatus } from "../shared/review-session/types";
import type { StagedProposals } from "../shared/review-session/proposals";
import type { ClaudeStatus } from "../shared/claude";
import type { ReviewCategory, ProjectReviewSettings } from "../shared/collab/review";
import type { CodexStatus } from "../shared/codex";
import type { ProjectMemoryStatus, ProjectMemoryHit, ProjectMemoryReceipt, ProjectMemoryOperation } from "../shared/project-memory";
import type { AuthorLearningView } from "../shared/author-learning";
// RPC client for calling Main process handlers from the Renderer
// Uses Electrobun's webview RPC bridge

import { Electroview } from "electrobun/view";
import type { ScholarRPC } from "../shared/scholar-rpc";
import type { ReferenceDocument } from "../shared/project-references";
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
} from "../shared/rpc-types";
import { DEFAULT_OLLAMA_BASE_URL } from "../shared/ollama-connection";
import type { CollabOpenParams, CollabOpenResult, CollabUpdateMessage } from "../shared/collab/protocol";
import type { AgentActivityMessage } from "../shared/collab/agent-types";
import type { AssistantEditRequest, AssistantEditResult } from "../shared/agent-document-edit";
import type { HistoryEntry, HistoryEntryKind, HistoryVersion } from "../shared/collab/history";
import { cleanCompletion, DEFAULT_TYPE_AHEAD, type TypeAheadRequest, type TypeAheadResult } from "../shared/type-ahead";
import type { Glossary } from "../shared/glossary";
import type { ManuscriptMapView } from "../shared/manuscript-map";
import type { CitationAuditView } from "../shared/citation-audit";
import type { ConsistencyView } from "../shared/consistency-report";

type MenuActionHandler = (action: string) => void;
type ImportMarkdownHandler = (content: string, suggestedFilename: string) => void;
type AiChunkHandler = (content: string, done: boolean) => void;
type AgentChunkHandler = (content: string, done: boolean) => void;
type OllamaProxyChunkHandler = (payload: { requestId: string; content: string; done: boolean; error?: string }) => void;
type ProjectUpdatedHandler = (projectPath: string, filePath?: string) => void;
type BibliographyValidationProgressHandler = (progress: BibliographyValidationProgress) => void;
type CollabMessageHandler = (message: CollabUpdateMessage) => void;

const strictRpcMethods = new Set([
  "getWritingPreferences", "saveWritingPreferences", "extensionsList", "extensionsInvoke", "extensionsSetEnabled", "extensionsCancel",
  ...Object.keys(legacyExtensionCommands),
  "getAIDetectorStatus", "installAIDetector", "cancelAIDetectorInstall",
  "reviewConfirmSnapshot", "assistantEditDocument",
  "reviewExportResponses", "reviewSaveRevisionResponse", "reviewRevisionContext", "reviewDelete", "reviewManuscript", "reviewList", "reviewCreate", "reviewStart", "reviewGet", "reviewStageProposals", "reviewPlaceProposals", "reviewSyncResponses", "reviewEditResponse", "reviewOpenLetter", "reviewStop", "reviewDecideFigure", "reviewImportFigure", "reviewFigurePreview", "reviewExport",
  "getProjectMemoryStatus", "retainProjectMemory", "recallProjectMemory", "getProjectMemoryOperation",
  "getAuthorLearning", "dismissAuthorPreference",
  "getClaudeStatus", "loginClaude", "cancelClaudeLogin", "logoutClaude",
  "getCodexStatus", "loginCodex", "cancelCodexLogin", "logoutCodex", "listProviderModels",
  "selectFigure",
  "readFigure",
  "createProject",
  "renameProject",
  "trashProject",
  "openProject",
  "openProjectByPath",
  "saveDocument",
  "saveDocuments",
  "createDocument",
  "saveManuscript",
  "saveBibtex",
  "saveBibtexRaw",
  "saveBibtexValidated",
  "mergeBibtex",
  "applyBibliographyRepair",
  "deduplicateBibliography",
  "validateAndCleanBibliography",
  "exportFile",
  "exportBinaryFile",
  "renderQuartoBook",
  "renameFile",
  "deleteFile",
  "saveSettings",
  "createAgentThread",
  "deleteAgentThread",
  "saveAgentThreadMessage",
  "abortAgentStream",
  "abortAiStream",
  "startOllamaOpenAIProxy",
  "abortOllamaOpenAIProxy",
  "listProviderModels",
  "rebuildProjectSourcesIndex",
  "rescanCitationSources",
  "collabReviewSection",
  "collabSetReviewCategory",
  "collabDraftSection",
  "collabUndoAI",
  "collabHistoryVersion",
  "collabHistoryName",
  "saveGlossary",
  "updateManuscriptMap",
  "runConsistencyCheck",
  "citationAuditRun",
  "citationAuditMarkReviewed",
]);

// Create Electrobun RPC client for webview using defineRPC
// This properly initializes the transport system
const electrobun = (() => {
  if (typeof window.__electrobunRpcSocketPort !== "number") return null;
  try { return new Electroview({
  rpc: Electroview.defineRPC<ScholarRPC>({
    maxRequestTime: 600_000,
    handlers: {
      requests: {},
      messages: {
        menuAction: ({ action }) => {
          console.log("[RPC] Received menuAction:", action);
          menuActionListeners.forEach((handler) => handler(action));
        },
        importMarkdownContent: ({ content, suggestedFilename }) => {
          console.log("[RPC] Received importMarkdownContent:", suggestedFilename);
          importMarkdownListeners.forEach((handler) => handler(content, suggestedFilename));
        },
        aiChunk: ({ content, done }) => {
          aiChunkListeners.forEach((handler) => handler(content, done));
        },
        agentChunk: ({ content, done }) => {
          agentChunkListeners.forEach((handler) => handler(content, done));
        },
        ollamaProxyChunk: (payload) => {
          ollamaProxyChunkListeners.forEach((handler) => handler(payload));
        },
        projectUpdated: ({ projectPath, filePath }) => {
          projectUpdatedListeners.forEach((handler) => handler(projectPath, filePath));
        },
        bibliographyValidationProgress: (progress) => {
          bibliographyValidationProgressListeners.forEach((handler) => handler(progress));
        },
        collabUpdate: (message) => {
          collabUpdateListeners.forEach((handler) => handler(message));
        },
        collabAwareness: (message) => {
          collabAwarenessListeners.forEach((handler) => handler(message));
        },
        collabActivity: (message) => {
          collabActivityListeners.forEach((handler) => handler(message));
        },
        collabHistoryChanged: ({ docKey }) => {
          collabHistoryListeners.forEach((handler) => handler(docKey));
        },
      },
    },
  }),
});
  } catch (error) {
    console.info("[RPC] Native bridge unavailable; browser preview only.");
    return null;
  }
})();

// ── Menu action, import, stream chunk, and project update listeners ──
const menuActionListeners: MenuActionHandler[] = [];
const importMarkdownListeners: ImportMarkdownHandler[] = [];
const aiChunkListeners: AiChunkHandler[] = [];
const agentChunkListeners: AgentChunkHandler[] = [];
const ollamaProxyChunkListeners: OllamaProxyChunkHandler[] = [];
const projectUpdatedListeners: ProjectUpdatedHandler[] = [];
const bibliographyValidationProgressListeners: BibliographyValidationProgressHandler[] = [];
const collabUpdateListeners = new Set<CollabMessageHandler>();
const collabAwarenessListeners = new Set<CollabMessageHandler>();

export function onCollabUpdate(handler: CollabMessageHandler) {
  collabUpdateListeners.add(handler);
  return () => { collabUpdateListeners.delete(handler); };
}

const collabActivityListeners = new Set<(message: AgentActivityMessage) => void>();
export function onCollabActivity(handler: (message: AgentActivityMessage) => void) {
  collabActivityListeners.add(handler);
  return () => { collabActivityListeners.delete(handler); };
}

const collabHistoryListeners = new Set<(docKey: string) => void>();
/** A document's version history gained or renamed a checkpoint. */
export function onCollabHistoryChanged(handler: (docKey: string) => void) {
  collabHistoryListeners.add(handler);
  return () => { collabHistoryListeners.delete(handler); };
}

export function onCollabAwareness(handler: CollabMessageHandler) {
  collabAwarenessListeners.add(handler);
  return () => { collabAwarenessListeners.delete(handler); };
}

export function onMenuAction(handler: MenuActionHandler) {
  menuActionListeners.push(handler);
  return () => {
    const idx = menuActionListeners.indexOf(handler);
    if (idx >= 0) menuActionListeners.splice(idx, 1);
  };
}

export function onImportMarkdown(handler: ImportMarkdownHandler) {
  importMarkdownListeners.push(handler);
  return () => {
    const idx = importMarkdownListeners.indexOf(handler);
    if (idx >= 0) importMarkdownListeners.splice(idx, 1);
  };
}

export function onAiChunk(handler: AiChunkHandler): () => void {
  aiChunkListeners.push(handler);
  return () => {
    const idx = aiChunkListeners.indexOf(handler);
    if (idx >= 0) aiChunkListeners.splice(idx, 1);
  };
}

export function onAgentChunk(handler: AgentChunkHandler): () => void {
  agentChunkListeners.push(handler);
  return () => {
    const idx = agentChunkListeners.indexOf(handler);
    if (idx >= 0) agentChunkListeners.splice(idx, 1);
  };
}

export function onOllamaProxyChunk(handler: OllamaProxyChunkHandler): () => void {
  ollamaProxyChunkListeners.push(handler);
  return () => {
    const idx = ollamaProxyChunkListeners.indexOf(handler);
    if (idx >= 0) ollamaProxyChunkListeners.splice(idx, 1);
  };
}

export function onProjectUpdated(handler: ProjectUpdatedHandler): () => void {
  projectUpdatedListeners.push(handler);
  return () => {
    const idx = projectUpdatedListeners.indexOf(handler);
    if (idx >= 0) projectUpdatedListeners.splice(idx, 1);
  };
}

export function onBibliographyValidationProgress(
  handler: BibliographyValidationProgressHandler,
): () => void {
  bibliographyValidationProgressListeners.push(handler);
  return () => {
    const idx = bibliographyValidationProgressListeners.indexOf(handler);
    if (idx >= 0) bibliographyValidationProgressListeners.splice(idx, 1);
  };
}

/** The sample projects of the browser design preview; renaming or trashing one changes this list. */
const demoProjects: ProjectInfo[] = [
  { name: "demo-paper", path: "/demo-paper", files: [], lastModified: Date.now() },
  { name: "grant-proposal", path: "/grant-proposal", files: [], lastModified: Date.now() - 86_400_000 },
];

const isDemoPreview = () => typeof location !== "undefined" && new URLSearchParams(location.search).has("demo");

function browserDemoMock(method: string, params?: unknown): unknown {
  const now = Date.now();
  const args = (params ?? {}) as { projectPath?: string; newName?: string };
  const file = (name: string, path: string, kind: FileNode["kind"]): FileNode => ({ name, path, kind, isDirectory: false, lastModified: now });
  const folder = (name: string, path: string, children: FileNode[]): FileNode => ({ name, path, kind: "folder", isDirectory: true, children, lastModified: now });
  const paragraph = (text: string, id?: string) => ({ ...(id ? { id } : {}), type: "paragraph", content: [{ type: "text", text, styles: {} }] });
  const heading = (text: string, level: number) => ({ type: "heading", props: { level }, content: [{ type: "text", text, styles: {} }] });
  // A saved Assistant answer that names a paragraph by its id (shown as a link) and lists DOIs.
  const demoThread: AgentThread = { id: "demo-thread", projectPath: args.projectPath ?? "/demo-paper", title: "Background review", provider: "anthropic", model: "sonnet", createdAt: now - 60_000, updatedAt: now - 30_000, deletedAt: null };
  switch (method) {
    case "listAgentThreads":
      return [demoThread];
    case "getAgentThread":
      return {
        thread: demoThread,
        messages: [
          { id: "demo-q", threadId: demoThread.id, role: "user", content: "Background 절의 논증 순서를 검토해 줘", createdAt: now - 60_000, status: "complete" },
          { id: "demo-a", threadId: demoThread.id, role: "assistant", status: "complete", createdAt: now - 30_000, content: [
            "¶demoback이 메타분석의 한계로 닫히고, [¶demoback]의 재추정이 이어집니다. 과제 부하 논증은 ¶ffffffff에서 다시 다루는 편이 낫습니다.",
            "",
            "### 제시한 문헌의 DOI",
            "*CrossRef와 OpenAlex에서 확인했습니다.*",
            "",
            "1. Lim, Julian; Dinges, David F. (2010). A meta-analysis of the impact of short-term sleep deprivation on cognitive variables. *Psychological Bulletin*. DOI: [10.1037/a0018883](<https://doi.org/10.1037/a0018883>)",
          ].join("\n") },
        ],
      };
    case "listProjects":
      return demoProjects.map(project => ({ ...project }));
    case "openProjectByPath": {
      const project = demoProjects.find(candidate => candidate.path === args.projectPath);
      if (!project) throw new Error("This sample project no longer exists.");
      return { ...project };
    }
    case "renameProject": {
      const project = demoProjects.find(candidate => candidate.path === args.projectPath);
      const name = args.newName?.trim();
      if (!project || !name) throw new Error("Enter a project name.");
      if (demoProjects.some(candidate => candidate !== project && candidate.name === name)) throw new Error(`A folder named "${name}" already exists next to this project.`);
      Object.assign(project, { name, path: `/${name}` });
      return { ...project };
    }
    case "trashProject": {
      const index = demoProjects.findIndex(candidate => candidate.path === args.projectPath);
      if (index >= 0) demoProjects.splice(index, 1);
      return null;
    }
    case "listProjectFiles": {
      const root = args.projectPath ?? "/demo-paper";
      return [
        folder("documents", `${root}/documents`, [
          file("introduction.scholarpen.json", `${root}/documents/introduction.scholarpen.json`, "document"),
          file("methods.scholarpen.json", `${root}/documents/methods.scholarpen.json`, "document"),
        ]),
        folder("drafts", `${root}/drafts`, [file("outline.md", `${root}/drafts/outline.md`, "note")]),
        folder("resources", `${root}/resources`, [file("smith2021sleep.pdf", `${root}/resources/smith2021sleep.pdf`, "pdf")]),
        folder("exports", `${root}/exports`, [file("references.bib", `${root}/exports/references.bib`, "reference")]),
      ];
    }
    case "listAgentMentionableFiles": {
      const root = args.projectPath ?? "/demo-paper";
      const entry = (displayPath: string, kind: FileNode["kind"]) =>
        ({ name: displayPath.split("/").pop()!, path: `${root}/${displayPath}`, displayPath, kind });
      return [
        entry("documents/introduction.scholarpen.json", "document"),
        entry("documents/methods.scholarpen.json", "document"),
        entry("drafts/outline.md", "note"),
        entry("exports/references.bib", "reference"),
      ];
    }
    case "loadDocument":
    case "loadManuscript":
      return [
        heading("Introduction", 1),
        paragraph("Sleep deprivation impairs working memory, but the size of the effect varies widely between studies. We ask whether this variation reflects differences in task load rather than in the deprivation itself."),
        heading("Background", 2),
        paragraph("Earlier meta-analyses pooled tasks with very different demands. Here we separate low-load and high-load conditions and re-estimate the effect within each.", "demo-background-pooled"),
        paragraph("수면 박탈이 작업 기억에 미치는 영향은 과제 부하에 따라 달라질 수 있다."),
        heading("Aims", 2),
        paragraph("We test three predictions, each preregistered before data collection."),
      ];
    case "citationAuditView":
    case "citationAuditRun":
    case "citationAuditMarkReviewed":
      return demoCitationAudit(now);
    default:
      return undefined;
  }
}

/** A sample audit for the `?demo` design preview. */
function demoCitationAudit(now: number): CitationAuditView {
  const smith = { title: "Sleep loss and working memory under load", authors: "Smith & Jones", year: "2021", doi: "10.1000/demo.1" };
  const base = { coCited: [], issue: null, suggestion: null, retracted: false, quotes: [], blockId: "demo-intro" };
  return {
    job: { state: "done", finishedAt: now },
    report: {
      version: 1, document: "introduction.scholarpen.json", createdAt: now - 3_600_000, updatedAt: now - 60_000,
      notices: [], reviewed: {},
      recheck: { citekeys: ["smith2021sleep"], at: now - 60_000, reason: "pdf-added" },
      works: [
        { citekey: "smith2021sleep", inBibliography: true, ...smith, basis: "fulltext", pdfRelpath: "resources/smith2021sleep.pdf", coverage: "whole", retracted: false, lookedUp: true },
        { citekey: "lee2019load", inBibliography: true, title: "Task load moderates sleep effects", authors: "Lee et al.", year: "2019", doi: null, basis: "abstract", pdfRelpath: null, retracted: false, lookedUp: true },
        { citekey: "park2020review", inBibliography: true, title: "A review of sleep research", authors: "Park", year: "2020", doi: null, basis: "none", pdfRelpath: null, retracted: false, lookedUp: false },
      ],
      findings: [
        {
          ...base, citekey: "smith2021sleep", ...smith, basis: "fulltext", pdfRelpath: "resources/smith2021sleep.pdf", coverage: "whole",
          sentence: "Sleep deprivation impairs working memory in all adults.",
          rawSentence: "Sleep deprivation impairs working memory in all adults [@smith2021sleep].",
          verdict: "overclaim", issue: "overgeneralization",
          reason: "The paper reports the impairment only under high task load, in young adults.",
          suggestion: "Sleep deprivation impairs working memory under high task load in young adults.",
          points: [
            { text: "Sleep deprivation impairs working memory", checkable: true, attributed: true, verdict: "partial",
              evidence: [{ text: "Accuracy fell after one night without sleep only in the high-load condition.", page: 4, tag: "7.2" }] },
            { text: "The effect holds in all adults", checkable: true, attributed: true, verdict: "overclaim",
              evidence: [{ text: "Participants were 48 healthy students aged 19-26.", page: 2, tag: "3.1" }] },
          ],
          quotes: [
            { text: "Accuracy fell after one night without sleep only in the high-load condition.", page: 4, tag: "7.2" },
            { text: "Participants were 48 healthy students aged 19-26.", page: 2, tag: "3.1" },
          ],
        },
        {
          ...base, citekey: "lee2019load", title: "Task load moderates sleep effects", authors: "Lee et al.", year: "2019", doi: null,
          basis: "abstract", pdfRelpath: null, sentence: "The effect depends on task load.", rawSentence: "The effect depends on task load [@lee2019load].",
          verdict: "supported", reason: "The abstract states that the effect grows with task load.",
          points: [{ text: "The effect depends on task load", checkable: true, attributed: true, verdict: "supported",
            evidence: [{ text: "Effects of sleep loss increased with working-memory load.", page: null, tag: "A.3" }] }],
          quotes: [{ text: "Effects of sleep loss increased with working-memory load.", page: null, tag: "A.3" }],
        },
        {
          ...base, citekey: "park2020review", title: "A review of sleep research", authors: "Park", year: "2020", doi: null,
          basis: "none", pdfRelpath: null, sentence: "Sleep research has a long history.", rawSentence: "Sleep research has a long history [@park2020review].",
          verdict: "not-checkable", reason: "원문을 읽어 확인할 수 있고 이 문헌에 분명히 귀속되는 주장이 없어 확인하지 않았습니다.",
          points: [{ text: "Sleep research has a long history", checkable: false, attributed: true }],
        },
      ],
    },
  };
}

// Fallback mock for browser development
function mockRpc(method: string, _args: unknown[]): unknown {
  console.warn(`[RPC] Using mock for ${method}`);
  if (method === "confirmAction") {
    const params = _args[0] as {
      message?: string;
      detail?: string;
    } | undefined;
    const prompt = [params?.message, params?.detail].filter(Boolean).join("\n\n");
    return typeof window !== "undefined" ? window.confirm(prompt) : false;
  }
  const mocks: Record<string, unknown> = {
    getOllamaStatus: { connected: false, models: [], activeModel: null },
    getProjectSourcesStatus: { digestCount: 0, chunkCount: 0, linkedPdfCount: 0, indexedAt: null, indexing: false },
    rebuildProjectSourcesIndex: { digestCount: 0, chunkCount: 0, linkedPdfCount: 0, indexedAt: null, indexing: false },
    getCitationSourcesStatus: { pdfCount: 0, indexedCount: 0, noTextCount: 0, failedCount: 0, unreadable: [], indexing: false, progress: null },
    listProjects: [],
    createProject: { name: "demo", path: "/demo", files: [], lastModified: Date.now() },
    loadManuscript: [],
    loadDocument: [],
    listProjectReferences: [],
    getGlossary: { entries: [] },
    getManuscriptMap: { documents: [], job: { state: "idle" } },
    getConsistencyReport: { report: null, job: { state: "idle" } },
    citationAuditView: { report: null, job: { state: "idle" } },
    loadBibtex: "",
    readBibliography: "",
    mergeBibtex: {
      bibtex: "",
      addedEntries: 0,
      skippedDuplicates: [],
      backupPath: null,
    },
    saveBibtexRaw: null,
    saveBibtexValidated: null,
    proposeBibliographyRepair: {
      repairedBibtex: "",
      method: "deterministic",
      issuesBefore: [],
    },
    applyBibliographyRepair: null,
    deduplicateBibliography: {
      bibtex: "",
      removedEntries: 0,
      remappedCitations: 0,
      updatedDocuments: 0,
      citekeyRemap: {},
      backupPath: null,
    },
    validateAndCleanBibliography: {
      bibtex: "",
      removedUnused: 0,
      scannedDocuments: 0,
      usedEntries: 0,
      missingCitekeys: [],
      backupPath: null,
      validations: [],
    },
    resolveDOI: null,
    resolveISBN: null,
    searchCitations: [],
    listProjectFiles: [],
    openFolderDialog: null,
    createDocument: "new-doc.scholarpen.json",
    exportFile: "/demo/exports/doc.md",
    discoverQuartoExtensions: { formats: [], warnings: [] },
    renderQuartoBook: {
      status: "success",
      format: "html",
      outputDirectory: "/demo/exports/_book",
      stdout: "",
      stderr: "",
      durationMs: 0,
    },
    readTextFile: "# Hello\n\nThis is a demo file.",
    readBinaryFile: "",
    renameFile: "/demo/documents/renamed.scholarpen.json",
    deleteFile: null,
    getSettings: {
      projectsRootDir: "",
      ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
      ollamaApiKey: "",
      ollamaDefaultModel: "qwen3.5:397b",
      tinyfishApiKey: "",
      openAlexApiKey: "",
      ncbiApiKey: "",
      paperclipApiKey: "",
      webSearchEnabled: true,
      sidebarAgentProvider: "ollama",
      sidebarAgentModel: "qwen3.5:397b",
      modelProviders: {
        codex: { provider: "codex", model: "", enabled: true },
        ollama: { provider: "ollama", model: "qwen3.5:397b", baseUrl: DEFAULT_OLLAMA_BASE_URL, enabled: true },
        anthropic: { provider: "anthropic", model: "sonnet", enabled: true },
        deepseek: { provider: "deepseek", model: "deepseek-chat", baseUrl: "https://api.deepseek.com", enabled: false },
        openai: { provider: "openai", model: "gpt-5.2", baseUrl: "https://api.openai.com/v1", enabled: false },
      },
      anthropicDefaultModel: "sonnet",
      deepseekApiKey: "",
      deepseekBaseUrl: "https://api.deepseek.com",
      deepseekDefaultModel: "deepseek-chat",
      openaiApiKey: "",
      openaiBaseUrl: "https://api.openai.com/v1",
      openaiDefaultModel: "gpt-5.2",
      typeAhead: DEFAULT_TYPE_AHEAD,
      theme: "system",
    },
    getOllamaModels: [],
    listProviderModels: [],
    listAgentSkills: [],
    listAgentMentionableFiles: [],
    listAgentThreads: [],
  };
  // Browser-only design preview (`?demo`): one sample project and manuscript,
  // so the editor surfaces can be reviewed without the desktop app.
  if (isDemoPreview()) {
    const demo = browserDemoMock(method, _args[0]);
    if (demo !== undefined) return demo;
  }
  if (method === "collabOpen") {
    // Browser-only development: no Bun peer, so every editor seeds itself from JSON.
    const params = _args[0] as { projectPath: string; filename: string };
    return { docKey: `${params.projectPath}::${params.filename}`, state: "AAA=", awareness: null, bootstrap: "seed", snapshotStale: false };
  }
  return mocks[method] ?? null;
}

async function call<T>(method: string, params?: unknown): Promise<T> {
  try {
    if (!electrobun?.rpc) throw new Error("이 기능은 ScholarPen 데스크톱 앱에서 사용할 수 있습니다.");
    // Use Electrobun's request proxy: electrobun?.rpc.request.methodName(params)
    // Note: void-returning methods legitimately resolve to undefined — do NOT
    // treat undefined as an error here.
    const command = legacyExtensionCommands[method];
    const result = command
      ? await electrobun.rpc.request.extensionsInvoke({ protocolVersion: 1, requestId: crypto.randomUUID(), operation: command, args: params })
      : await (electrobun?.rpc as any)?.request?.[method](params);
    return result as T;
  } catch (err) {
    if (strictRpcMethods.has(method)) {
      // The browser design preview answers a few desktop-only calls with its sample projects.
      if (!electrobun?.rpc && isDemoPreview() && ["openProjectByPath", "renameProject", "trashProject"].includes(method)) {
        return browserDemoMock(method, params) as T;
      }
      console.error(`[RPC] Electrobun RPC failed for ${method}:`, err);
      throw err;
    }
    console.warn(`[RPC] Electrobun RPC failed for ${method}, using mock:`, err);
    return mockRpc(method, [params]) as T;
  }
}

/** Browser preview: a fixed suggestion in the `?demo` manuscript, nothing elsewhere. */
async function previewTypeAhead(request: TypeAheadRequest): Promise<TypeAheadResult> {
  if (!isDemoPreview()) return { requestId: request.requestId, text: "" };
  await new Promise(resolve => setTimeout(resolve, request.manual ? 700 : 350));
  const korean = /[\p{Script=Hangul}]/u.test(request.before.slice(-200));
  const raw = korean
    ? " 이러한 결과는 과제 부하에 따라 수면 박탈의 효과 크기가 달라질 수 있음을 시사한다."
    : " Separating the two load conditions lets us test whether the deficit grows with task demands.";
  return { requestId: request.requestId, text: cleanCompletion(raw, request.before, request.after, request.manual) };
}

const previewExtensions: ExtensionInfo[] = bundledManifests.map(manifest => ({ manifest, enabled: true, state: "inactive", running: 0 }));

export const rpc = {
  getWritingPreferences: () => call<WritingPreferences>("getWritingPreferences"),
  saveWritingPreferences: (expectedRevision: number, punctuation: PunctuationPolicy) => call<WritingPreferences>("saveWritingPreferences", { expectedRevision, punctuation }),
  extensionsList: () => electrobun ? call<ExtensionInfo[]>("extensionsList") : Promise.resolve(previewExtensions.slice()),
  extensionsInvoke: (request: ExtensionRequest) => call<unknown>("extensionsInvoke", request),
  extensionsCancel: (requestId: string) => call<void>("extensionsCancel", { requestId }),
  extensionsSetEnabled: (id: string, enabled: boolean): Promise<ExtensionInfo[]> => {
    if (electrobun) return call<ExtensionInfo[]>("extensionsSetEnabled", { id, enabled });
    const index = previewExtensions.findIndex(e => e.manifest.id === id);
    if (index < 0) return Promise.reject(new Error("Unknown extension"));
    previewExtensions[index] = { ...previewExtensions[index]!, enabled, state: enabled ? "inactive" : "disabled" };
    return Promise.resolve(previewExtensions.slice());
  },
  getProjectMemoryStatus: (projectPath: string) => call<ProjectMemoryStatus>("getProjectMemoryStatus", { projectPath }),
  getAuthorLearning: (projectPath: string) => call<AuthorLearningView>("getAuthorLearning", { projectPath }),
  dismissAuthorPreference: (projectPath: string, id: string) => call<AuthorLearningView>("dismissAuthorPreference", { projectPath, id }),
  retainProjectMemory: (projectPath: string, content: string, source: string) => call<ProjectMemoryReceipt>("retainProjectMemory", { projectPath, content, source }),
  recallProjectMemory: (projectPath: string, query: string) => call<ProjectMemoryHit[]>("recallProjectMemory", { projectPath, query }),
  getProjectMemoryOperation: (projectPath: string, operationId: string) => call<ProjectMemoryOperation>("getProjectMemoryOperation", { projectPath, operationId }),
  getAIDetectorStatus: () => call<AIDetectorStatus>("getAIDetectorStatus"),
  installAIDetector: () => call<AIDetectorStatus>("installAIDetector"),
  cancelAIDetectorInstall: () => call<AIDetectorStatus>("cancelAIDetectorInstall"),
  getOllamaStatus: () => call<OllamaStatus>("getOllamaStatus"),
  confirmAction: (options: {
    title: string;
    message: string;
    detail?: string;
    confirmLabel?: string;
  }) => call<boolean>("confirmAction", options),
  reviewSaveRevisionResponse: (params: RevisionResponseSave) => call<string>("reviewSaveRevisionResponse", params),
  reviewRevisionContext: (projectPath: string, filename: string) => call<RevisionChapterContext | null>("reviewRevisionContext", { projectPath, filename }),
  reviewConfirmSnapshot: (request: { projectPath: string; filename: string; savedDocument: unknown; fingerprint: string }) => call<void>("reviewConfirmSnapshot", request),
  reviewManuscript: (address: ReviewAddress, round: number) => call<string>("reviewManuscript", { ...address, round }),
  reviewList: (projectPath: string) => call<ReviewSession[]>("reviewList", { projectPath }),
  reviewCreate: (input: ReviewInput) => call<ReviewSession>("reviewCreate", input),
  reviewDelete: (address: ReviewAddress) => call<{ trashed: string[] }>("reviewDelete", address),
  reviewStart: (address: ReviewAddress) => call<ReviewSession>("reviewStart", address),
  reviewGet: (address: ReviewAddress) => call<ReviewView>("reviewGet", address),
  reviewStageProposals: (address: ReviewAddress) => call<StagedProposals>("reviewStageProposals", address),
  reviewSyncResponses: (address: ReviewAddress, force = false) => call<ResponseSyncStatus | undefined>("reviewSyncResponses", { ...address, force }),
  reviewEditResponse: (address: ReviewAddress, commentId: string, response: string, expectedResponse: string) =>
    call<void>("reviewEditResponse", { ...address, commentId, response, expectedResponse }),
  reviewOpenLetter: (address: ReviewAddress) => call<{ filename: string; created: boolean }>("reviewOpenLetter", address),
  reviewPlaceProposals: (projectPath: string, filename: string) => call<{ placed: number; unplaced: number; waiting: number }>("reviewPlaceProposals", { projectPath, filename }),
  reviewStop: (address: ReviewAddress, cancel = false) => call<ReviewSession>("reviewStop", { ...address, cancel }),
  reviewDecideFigure: (address: ReviewAddress, approvalId: string, decision: "approved" | "kept" | "deferred") => call<ReviewSession>("reviewDecideFigure", { ...address, approvalId, decision }),
  reviewImportFigure: (address: ReviewAddress, approvalId: string) => call<ReviewSession | null>("reviewImportFigure", { ...address, approvalId }),
  reviewFigurePreview: (address: ReviewAddress, figureId: string, round = 0) => call<string>("reviewFigurePreview", { ...address, figureId, round }),
  reviewExportResponses: (address: ReviewAddress) => call<string>('reviewExportResponses', address),
  listProjects: () => call<ProjectInfo[]>("listProjects"),
  openProject: (name: string) => call<ProjectInfo>("openProject", { name }),
  createProject: (name: string) => call<ProjectInfo>("createProject", { name }),
  renameProject: (projectPath: string, newName: string) => call<ProjectInfo>("renameProject", { projectPath, newName }),
  trashProject: (projectPath: string) => call<void>("trashProject", { projectPath }),
  // ── Document CRUD ─────────────────────────────────────
  saveDocument: (projectPath: string, filename: string, content: unknown, collab?: boolean) =>
    call<void>("saveDocument", { projectPath, filename, content, collab }),
  saveDocuments: (
    projectPath: string,
    documents: Array<{ filename: string; content: unknown }>,
  ) => call<void>("saveDocuments", { projectPath, documents }),
  loadDocument: (projectPath: string, filename: string) =>
    call<unknown>("loadDocument", { projectPath, filename }),
  listProjectReferences: (projectPath: string) =>
    call<ReferenceDocument[]>("listProjectReferences", { projectPath }),
  createDocument: (projectPath: string, filename: string, content?: unknown) =>
    call<string>("createDocument", { projectPath, filename, content }),
  // ── Legacy ────────────────────────────────────────────
  saveManuscript: (projectPath: string, content: unknown) =>
    call<void>("saveManuscript", { projectPath, content }),
  loadManuscript: (projectPath: string) =>
    call<unknown>("loadManuscript", { projectPath }),
  // ── BibTeX ────────────────────────────────────────────
  saveBibtex: (projectPath: string, bibtex: string) =>
    call<void>("saveBibtex", { projectPath, bibtex }),
  saveBibtexRaw: (projectPath: string, bibtex: string) =>
    call<void>("saveBibtexRaw", { projectPath, bibtex }),
  saveBibtexValidated: (projectPath: string, bibtex: string, expectedCurrentBibtex: string) =>
    call<void>("saveBibtexValidated", { projectPath, bibtex, expectedCurrentBibtex }),
  loadBibtex: (projectPath: string) => call<string>("loadBibtex", { projectPath }),
  /** Citation autocomplete and hover read the canonical file even when the Bibliography plugin is off. */
  readBibliography: (projectPath: string) => call<string>("readBibliography", { projectPath }),
  mergeBibtex: (projectPath: string, importedBibtex: string) =>
    call<BibliographyMergeResult>("mergeBibtex", { projectPath, importedBibtex }),
  proposeBibliographyRepair: (
    projectPath: string,
    bibtex: string,
    mode: "deterministic" | "llm",
  ) => call<BibliographyRepairProposal>("proposeBibliographyRepair", {
    projectPath,
    bibtex,
    mode,
  }),
  applyBibliographyRepair: (
    projectPath: string,
    originalBibtex: string,
    repairedBibtex: string,
  ) => call<string | null>("applyBibliographyRepair", {
    projectPath,
    originalBibtex,
    repairedBibtex,
  }),
  deduplicateBibliography: (projectPath: string, bibtex: string) =>
    call<BibliographyDeduplicationResult>("deduplicateBibliography", {
      projectPath,
      bibtex,
    }),
  validateAndCleanBibliography: (projectPath: string, bibtex: string) =>
    call<BibliographyMaintenanceResult>("validateAndCleanBibliography", {
      projectPath,
      bibtex,
    }),
  // ── Citation ──────────────────────────────────────────
  resolveDOI: (doi: string) => call<CitationMetadata>("resolveDOI", { doi }),
  resolveISBN: (isbn: string) => call<CitationMetadata>("resolveISBN", { isbn }),
  searchCitations: (query: string) =>
    call<CitationMetadata[]>("searchCitations", { query }),
  // ── File Tree ─────────────────────────────────────────
  openProjectByPath: (projectPath: string) =>
    call<ProjectInfo>("openProjectByPath", { projectPath }),
  listProjectFiles: (projectPath: string) =>
    call<FileNode[]>("listProjectFiles", { projectPath }),
  openFolderDialog: () => call<string | null>("openFolderDialog"),
  // ── Export ────────────────────────────────────────────
  exportFile: (projectPath: string, filename: string, content: string) =>
    call<string>("exportFile", { projectPath, filename, content }),
  exportBinaryFile: (projectPath: string, filename: string, base64: string) =>
    call<string>("exportBinaryFile", { projectPath, filename, base64 }),
  renderQuartoBook: (projectPath: string, format: QuartoRenderFormat) =>
    call<QuartoRenderResult>("renderQuartoBook", { projectPath, format }),
  discoverQuartoExtensions: (projectPath: string) =>
    call<QuartoExtensionDiscovery>("discoverQuartoExtensions", { projectPath }),
  // ── File Management ───────────────────────────────────
  readTextFile: (filePath: string) =>
    call<string>("readTextFile", { filePath }),
  readBinaryFile: (filePath: string) =>
    call<string>("readBinaryFile", { filePath }),
  selectFigure: (projectPath: string) =>
    call<import("../shared/figure-files").FigureSelection | null>("selectFigure", { projectPath }),
  readFigure: (projectPath: string, sourcePath: string) =>
    call<string>("readFigure", { projectPath, sourcePath }),
  renameFile: (filePath: string, newName: string) =>
    call<string>("renameFile", { filePath, newName }),
  deleteFile: (filePath: string) =>
    call<void>("deleteFile", { filePath }),
  // ── Settings ──────────────────────────────────────────
  getSettings: () => call<AppSettings>("getSettings"),
  saveSettings: (settings: AppSettingsUpdate) =>
    call<void>("saveSettings", { settings }),
  // ── Ollama model list ─────────────────────────────────
  getOllamaModels: () => call<string[]>("getOllamaModels"),
  listProviderModels: (provider: AppSettings["sidebarAgentProvider"], settings?: AppSettingsUpdate) =>
    call<string[]>("listProviderModels", { provider, settings }),
  getClaudeStatus: () => call<ClaudeStatus>("getClaudeStatus"),
  loginClaude: () => call<void>("loginClaude"),
  cancelClaudeLogin: () => call<void>("cancelClaudeLogin"),
  logoutClaude: () => call<void>("logoutClaude"),
  getCodexStatus: (reconnect = false) => call<CodexStatus>("getCodexStatus", reconnect ? { reconnect: true } : undefined),
  loginCodex: () => call<void>("loginCodex"),
  cancelCodexLogin: () => call<void>("cancelCodexLogin"),
  logoutCodex: () => call<void>("logoutCodex"),
  openExternal: (url: string) => call<void>("openExternal", { url }),
  // ── Scholar Agent streaming ───────────────────────────
  listAgentSkills: (projectPath?: string) =>
    call<AgentSkill[]>("listAgentSkills", { projectPath }),
  listAgentMentionableFiles: (projectPath: string) =>
    call<AgentMentionableFile[]>("listAgentMentionableFiles", { projectPath }),
  getProjectSourcesStatus: (projectPath: string) =>
    call<ProjectSourcesStatus>("getProjectSourcesStatus", { projectPath }),
  rebuildProjectSourcesIndex: (projectPath: string) =>
    call<ProjectSourcesStatus>("rebuildProjectSourcesIndex", { projectPath }),
  getCitationSourcesStatus: (projectPath: string, includeCoverage = false) =>
    call<CitationSourcesStatus>("getCitationSourcesStatus", { projectPath, includeCoverage }),
  rescanCitationSources: (projectPath: string) =>
    call<CitationSourcesStatus>("rescanCitationSources", { projectPath }),
  listAgentThreads: (projectPath: string) =>
    call<AgentThread[]>("listAgentThreads", { projectPath }),
  createAgentThread: (
    projectPath: string,
    provider: AppSettings["sidebarAgentProvider"],
    model: string,
    title?: string,
    metadata?: Record<string, unknown>,
  ) => call<AgentThread>("createAgentThread", { projectPath, provider, model, title, metadata }),
  getAgentThread: (projectPath: string, threadId: string) =>
    call<AgentThreadWithMessages>("getAgentThread", { projectPath, threadId }),
  deleteAgentThread: (projectPath: string, threadId: string) =>
    call<void>("deleteAgentThread", { projectPath, threadId }),
  saveAgentThreadMessage: (
    projectPath: string,
    threadId: string,
    role: AgentThreadMessage["role"],
    content: string,
    status?: AgentThreadMessage["status"],
    metadata?: Record<string, unknown>,
  ) => call<AgentThreadMessage>("saveAgentThreadMessage", { projectPath, threadId, role, content, status, metadata }),
  agentStream: (params: AgentStreamParams) => call<void>("agentStream", params),
  abortAgentStream: () => call<void>("abortAgentStream"),
  // ── Streaming AI (Ollama, proxied through bun to bypass CORS) ──
  // Listen for chunks with `onAiChunk(...)`; this call is fire-and-forget.
  generateTextStream: (
    model: string,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    think?: boolean,
    projectPath?: string,
    punctuation?: PunctuationPolicy
  ) => call<void>("generateTextStream", { model, messages, think, projectPath, punctuation }),
  abortAiStream: () => call<void>("abortAiStream"),
  startOllamaOpenAIProxy: (requestId: string, body: string, projectPath?: string) =>
    call<OllamaProxyResponse>("startOllamaOpenAIProxy", { requestId, body, projectPath }),
  abortOllamaOpenAIProxy: (requestId: string) =>
    call<void>("abortOllamaOpenAIProxy", { requestId }),
  // ── Collaborative editing ─────────────────────────────
  collabOpen: (params: CollabOpenParams) => call<CollabOpenResult>("collabOpen", params),
  collabPush: (docKey: string, peerId: string, update: string) =>
    call<void>("collabPush", { docKey, peerId, update }),
  collabAwareness: (docKey: string, peerId: string, update: string) =>
    call<void>("collabAwareness", { docKey, peerId, update }),
  collabClose: (docKey: string, peerId: string) => call<void>("collabClose", { docKey, peerId }),
  collabAgentStatus: (docKey: string) => call<AgentActivityMessage>("collabAgentStatus", { docKey }),
  collabUndoAI: (docKey: string) => call<boolean>("collabUndoAI", { docKey }),
  collabSetAgentPaused: (paused: boolean) => call<void>("collabSetAgentPaused", { paused }),
  typeAheadSuggest: (request: TypeAheadRequest) =>
    electrobun ? call<TypeAheadResult>("typeAheadSuggest", request) : previewTypeAhead(request),
  typeAheadCancel: (requestId: string) =>
    electrobun ? call<void>("typeAheadCancel", { requestId }) : Promise.resolve(),
  collabSetReviewCategory: (docKey: string, category: ReviewCategory, enabled: boolean) =>
    call<ProjectReviewSettings>("collabSetReviewCategory", { docKey, category, enabled }),
  collabReviewSection: (docKey: string, blockId: string) =>
    call<void>("collabReviewSection", { docKey, blockId }),
  collabDraftSection: (docKey: string, blockId: string, brief?: string) => call<void>("collabDraftSection", { docKey, blockId, brief }),
  assistantEditDocument: (request: AssistantEditRequest) => call<AssistantEditResult>("assistantEditDocument", request),
  collabHistoryList: (docKey: string) => call<HistoryEntry[] | null>("collabHistoryList", { docKey }),
  collabHistoryVersion: (docKey: string, entryId: string) =>
    call<HistoryVersion | null>("collabHistoryVersion", { docKey, entryId }),
  collabHistoryCheckpoint: (docKey: string, options: { kind?: HistoryEntryKind; label?: string } = {}) =>
    call<HistoryEntry | null>("collabHistoryCheckpoint", { docKey, ...options }),
  collabHistoryName: (docKey: string, name: string, entryId?: string) =>
    call<HistoryEntry | null>("collabHistoryName", { docKey, entryId, name }),
  getGlossary: (projectPath: string) => call<Glossary>("getGlossary", { projectPath }),
  saveGlossary: (projectPath: string, glossary: Glossary) => call<Glossary>("saveGlossary", { projectPath, glossary }),
  getManuscriptMap: (projectPath: string) => call<ManuscriptMapView>("getManuscriptMap", { projectPath }),
  updateManuscriptMap: (projectPath: string) => call<ManuscriptMapView>("updateManuscriptMap", { projectPath }),
  getConsistencyReport: (projectPath: string) => call<ConsistencyView>("getConsistencyReport", { projectPath }),
  runConsistencyCheck: (projectPath: string) => call<ConsistencyView>("runConsistencyCheck", { projectPath }),
  citationAuditView: (projectPath: string, document: string) =>
    call<CitationAuditView>("citationAuditView", { projectPath, document }),
  citationAuditRun: (projectPath: string, document: string, citekeys?: string[]) =>
    call<CitationAuditView>("citationAuditRun", { projectPath, document, citekeys }),
  citationAuditMarkReviewed: (projectPath: string, document: string, key: string, fingerprint: string | null) =>
    call<CitationAuditView>("citationAuditMarkReviewed", { projectPath, document, key, fingerprint }),
};
