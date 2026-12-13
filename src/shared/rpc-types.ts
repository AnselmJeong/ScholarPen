import type { TypeAheadSettings } from "./type-ahead";
import type { PunctuationPolicy } from "./writing-preferences";
// Shared RPC type definitions between Main process and Webview

import type { BibtexParseIssue } from "./bibtex-utils";
import type { ProtectedSelection } from "./ai-text-protection";

export interface AgentImage {
  name: string;
  dataUrl: string;
}

export interface ActiveDocumentContext {
  path: string;
  content: string;
  truncated: boolean;
}

export interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: AgentImage[];
}

export interface OllamaChatRequest {
  model: string;
  messages: OllamaMessage[];
  stream?: boolean;
  context?: string;
  /** Disable qwen3 chain-of-thought — without this, content comes back empty. */
  think?: boolean;
}

export interface OllamaChatChunk {
  content: string;
  done: boolean;
}

export interface OllamaProxyResponse {
  status: number;
  statusText: string;
  contentType: string;
}

export interface CitationMetadata {
  /** Empty for a book found by ISBN that has no DOI. */
  doi: string;
  /** ISBN-13 of a book looked up by ISBN. */
  isbn?: string;
  citekey: string;
  title: string;
  authors: string[];
  year: number;
  journal?: string;
  volume?: string;
  pages?: string;
  bibtex: string;
}

export interface ProjectFile {
  name: string;
  path: string;
  type: "manuscript" | "reference" | "figure" | "export";
}

export interface ProjectInfo {
  name: string;
  path: string;
  files: ProjectFile[];
  lastModified: number;
}

export type QuartoRenderFormat = string;

export interface QuartoExtensionFormat {
  name: string;
  baseFormat: string;
  title: string;
  manifestPath: string;
}

export interface QuartoExtensionDiscovery {
  formats: QuartoExtensionFormat[];
  warnings: string[];
}

export type QuartoRenderResult =
  | {
      status: "success";
      format: QuartoRenderFormat;
      outputDirectory: string;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | {
      status: "error";
      format: QuartoRenderFormat;
      message: string;
      exitCode: number | null;
      stdout: string;
      stderr: string;
      durationMs: number;
    };

export interface BibliographyDeduplicationResult {
  bibtex: string;
  removedEntries: number;
  remappedCitations: number;
  updatedDocuments: number;
  citekeyRemap: Record<string, string>;
  backupPath: string | null;
}

export interface BibliographyMergeResult {
  bibtex: string;
  addedEntries: number;
  skippedDuplicates: Array<{
    citekey: string;
    duplicateOfCitekey: string;
  }>;
  backupPath: string | null;
}

export type BibliographyValidationStatus =
  | "valid"
  | "changes"
  | "unverified"
  | "unsupported"
  | "error";

export type BibliographyFieldValidationStatus =
  | "match"
  | "missing"
  | "mismatch"
  | "unavailable";

export interface BibliographyFieldValidation {
  field: "title" | "author" | "year" | "journal" | "volume" | "number" | "pages" | "doi";
  status: BibliographyFieldValidationStatus;
  current?: string;
  canonical?: string;
}

export interface JournalAbbreviationValidation {
  value: string;
  source: "nlm-iso" | "nlm-title" | "crossref-publisher";
  verified: boolean;
}

/** An editorial notice Crossref links to the cited work (Retraction Watch data included). */
export interface BibliographyIntegrityNotice {
  kind: "retracted" | "expression_of_concern";
  source: "crossref";
  /** DOI of the retraction or expression-of-concern notice, when Crossref gives one. */
  noticeDoi?: string;
  /** ISO date (YYYY-MM-DD or shorter) of the notice, when known. */
  date?: string;
}

/** A sentence that attributes a claim to unnamed research without citing it. */
export interface VagueAttribution {
  /** Document path relative to documents/. */
  filename: string;
  phrase: string;
  excerpt: string;
}

export interface BibliographyEntryValidation {
  citekey: string;
  entryType: string;
  status: BibliographyValidationStatus;
  matchMethod?: "doi" | "bibliographic";
  doi?: string;
  confidence?: number;
  fields: BibliographyFieldValidation[];
  journalAbbreviation?: JournalAbbreviationValidation;
  suggestedFields?: Record<string, string>;
  integrityNotices?: BibliographyIntegrityNotice[];
  /** The DOI resolves to a retraction/correction notice rather than the article itself. */
  isEditorialNotice?: boolean;
  message?: string;
}

export interface BibliographyValidationProgress {
  stage: "scan" | "crossref" | "abbreviations" | "save";
  processed: number;
  total: number;
  message: string;
}

export interface BibliographyMaintenanceResult {
  bibtex: string;
  removedUnused: number;
  scannedDocuments: number;
  usedEntries: number;
  missingCitekeys: string[];
  backupPath: string | null;
  validations: BibliographyEntryValidation[];
  vagueAttributions?: VagueAttribution[];
}

export interface BibliographyRepairProposal {
  repairedBibtex: string;
  method: "deterministic" | "llm";
  issuesBefore: BibtexParseIssue[];
  provider?: LLMProvider;
  model?: string;
}

export interface OllamaStatus {
  connected: boolean;
  models: string[];
  activeModel: string | null;
}

export type LLMProvider = "ollama" | "anthropic" | "deepseek" | "openai" | "codex";

export interface ModelProviderSettings {
  provider: LLMProvider;
  model: string;
  baseUrl?: string;
  apiKeyRef?: string;
  enabled: boolean;
}

export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
  images?: AgentImage[];
}

export interface AgentThread {
  id: string;
  projectPath: string;
  title: string;
  provider: LLMProvider;
  model: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  metadata?: Record<string, unknown>;
}

export interface AgentThreadMessage {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  status: "complete" | "error" | "aborted";
  metadata?: Record<string, unknown>;
}

export interface AgentThreadWithMessages {
  thread: AgentThread;
  messages: AgentThreadMessage[];
}

export interface AgentSkill {
  id: string;
  name: string;
  kind: "skill" | "command";
  source: "scholarpen" | "project";
  sourcePath: string;
  description?: string;
}

export interface AgentMentionableFile {
  name: string;
  path: string;
  displayPath: string;
  kind: FileNodeKind;
}

export type AgentThinkingLevel = "none" | "low" | "medium" | "high";

export interface AgentStreamParams {
  message: string;
  /** Full prose snapshot for explicit local detection, separate from bounded LLM context. */
  detectionInput?: { text: string; scope: "selection" | "document" };
  images?: AgentImage[];
  activeDocument?: ActiveDocumentContext;
  projectPath: string | null;
  history: AgentMessage[];
  provider: LLMProvider;
  model: string;
  selectedSkillIds: string[];
  selectedFilePaths: string[];
  lang: "ko" | "en";
  projectSourcesEnabled?: boolean;
  searchEnabled?: boolean;
  thinkingLevel?: AgentThinkingLevel;
  analysisMode?: "deepen" | "validate" | "find-citation" | "check-citations";
  deepenContext?: {
    punctuation?: PunctuationPolicy;
    selectedText: string;
    protectedText: string;
    beforeSelection: string;
    afterSelection: string;
  };
  /** Check Citations: the selection with its citations as [@key] and its protected form for the revision. */
  citationCheckContext?: {
    requestId: string;
    selectedText: string;
    protection: ProtectedSelection;
    beforeSelection: string;
    afterSelection: string;
  };
  citationContext?: {
    selectedText: string;
    beforeSelection?: string;
    afterSelection?: string;
    /** User-edited claims for an explicit retry; skips claim generation. */
    claims?: string[];
  };
}

export type FileNodeKind =
  | "document"
  | "reference"
  | "figure"
  | "pdf"
  | "note"
  | "export"
  | "folder"
  | "unknown";

export interface FileNode {
  name: string;
  path: string;
  kind: FileNodeKind;
  isDirectory: boolean;
  children?: FileNode[];
  lastModified: number;
  size?: number;
  /** Optional one-based page to reveal when opening a PDF reference. */
  initialPage?: number;
  /** Passages to highlight in a PDF on that page (citation-check evidence). */
  highlights?: string[];
}

/** Background text index of the PDFs under resources/, used to check citations. */
export interface CitationSourcesStatus {
  pdfCount: number;
  indexedCount: number;
  noTextCount: number;
  failedCount: number;
  /** PDFs whose text could not be indexed (scans, damaged files). */
  unreadable: Array<{ relpath: string; reason: string }>;
  indexing: boolean;
  progress: { done: number; total: number } | null;
  lastError?: string;
  /** Present when the bibliography was compared with the PDFs. */
  coverage?: {
    citedCount: number;
    linkedCount: number;
    missing: Array<{ citekey: string; title: string; doi: string | null }>;
  };
}

export interface ProjectSourcesStatus {
  digestCount: number;
  chunkCount: number;
  linkedPdfCount: number;
  indexedAt: number | null;
  indexing: boolean;
  lastError?: string;
}

export interface AppSettings {
  projectsRootDir: string;
  sidebarAgentProvider: LLMProvider;
  sidebarAgentModel: string;
  modelProviders: Record<LLMProvider, ModelProviderSettings>;
  ollamaBaseUrl: string;
  ollamaApiKey: string;
  ollamaDefaultModel: string;
  tinyfishApiKey: string;
  webSearchEnabled: boolean;
  anthropicDefaultModel: string;
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekDefaultModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiDefaultModel: string;
  openAlexApiKey: string;
  ncbiApiKey: string;
  paperclipApiKey: string;
  /** Grey next-words suggestions while writing (see shared/type-ahead.ts); absent in settings saved before it. */
  typeAhead?: TypeAheadSettings;
  /** Words the AI writes appear one by one with its caret walking along (off: they appear at once); absent means on. */
  aiWritingMotion?: boolean;
  /** @deprecated Migrated to sidebarAgentProvider. */
  aiBackend?: "ollama" | "claude";
  /** @deprecated Migrated to anthropicDefaultModel/sidebarAgentModel. */
  claudeModel?: string;
  // Theme
  theme: "light" | "dark" | "system";
}

export type AppSettingsUpdate = Partial<AppSettings>;
