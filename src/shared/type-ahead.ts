import type { AppSettings, LLMProvider } from "./rpc-types";

/**
 * Type-ahead: while the author writes, the AI proposes the next words at the
 * cursor as grey text (Tab accepts). The suggestion is built from the open
 * document around the cursor plus related passages of the project's other
 * documents, and never enters the document until the author accepts it.
 */

/** `auto`: after the author pauses at the end of a paragraph; `manual`: only on ⌘J or `+++`. */
export type TypeAheadTrigger = "auto" | "manual";

/** `sidebar`: the Assistant's provider when it is a fast API, else the first configured one. */
export type TypeAheadProvider = LLMProvider | "sidebar";

export interface TypeAheadSettings {
  enabled: boolean;
  trigger: TypeAheadTrigger;
  provider: TypeAheadProvider;
  /** Empty: the provider's default model. */
  model: string;
  /** Pause before an automatic suggestion, in milliseconds. */
  delayMs: number;
  /** Read related passages of the project's other documents. */
  useProject: boolean;
}

export const DEFAULT_TYPE_AHEAD: TypeAheadSettings = {
  enabled: true,
  trigger: "auto",
  provider: "sidebar",
  model: "",
  delayMs: 900,
  useProject: true,
};

export const TYPE_AHEAD_DELAY = { min: 300, max: 5_000 };

const PROVIDERS: TypeAheadProvider[] = ["sidebar", "ollama", "openai", "deepseek", "anthropic", "codex"];

export function normalizeTypeAhead(value: unknown): TypeAheadSettings {
  const raw = value && typeof value === "object" ? value as Partial<TypeAheadSettings> : {};
  const delay = Number(raw.delayMs);
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_TYPE_AHEAD.enabled,
    trigger: raw.trigger === "manual" ? "manual" : "auto",
    provider: PROVIDERS.includes(raw.provider as TypeAheadProvider) ? raw.provider as TypeAheadProvider : DEFAULT_TYPE_AHEAD.provider,
    model: typeof raw.model === "string" ? raw.model.trim() : "",
    delayMs: Number.isFinite(delay)
      ? Math.round(Math.min(TYPE_AHEAD_DELAY.max, Math.max(TYPE_AHEAD_DELAY.min, delay)))
      : DEFAULT_TYPE_AHEAD.delayMs,
    useProject: typeof raw.useProject === "boolean" ? raw.useProject : DEFAULT_TYPE_AHEAD.useProject,
  };
}

/**
 * Claude and Codex run as a CLI process per request, which takes seconds:
 * too slow to follow typing, so they only answer an explicit ⌘J / `+++`.
 */
export function isSlowProvider(provider: LLMProvider) {
  return provider === "anthropic" || provider === "codex";
}

function providerDefaultModel(provider: LLMProvider, settings: AppSettings) {
  switch (provider) {
    case "ollama": return settings.ollamaDefaultModel;
    case "openai": return settings.openaiDefaultModel;
    case "deepseek": return settings.deepseekDefaultModel;
    case "anthropic": return settings.anthropicDefaultModel;
    case "codex": return settings.modelProviders?.codex?.model ?? "";
  }
}

function configured(provider: LLMProvider, settings: AppSettings) {
  switch (provider) {
    case "ollama": return !!settings.ollamaApiKey?.trim();
    case "openai": return !!settings.openaiApiKey?.trim();
    case "deepseek": return !!settings.deepseekApiKey?.trim();
    default: return true;
  }
}

export interface ResolvedTypeAhead extends TypeAheadSettings {
  /** The provider and model requests go to. */
  resolvedProvider: LLMProvider;
  resolvedModel: string;
  /** Whether suggestions may appear on their own (the provider is fast enough). */
  autoAllowed: boolean;
}

/** Which model answers type-ahead requests under these settings. */
export function resolveTypeAhead(settings: AppSettings): ResolvedTypeAhead {
  const typeAhead = normalizeTypeAhead(settings.typeAhead);
  let provider: LLMProvider;
  let model = typeAhead.model;
  if (typeAhead.provider !== "sidebar") {
    provider = typeAhead.provider;
  } else {
    const sidebar = settings.sidebarAgentProvider ?? "ollama";
    const fast = !isSlowProvider(sidebar) && configured(sidebar, settings)
      ? sidebar
      : (["ollama", "openai", "deepseek"] as const).find(candidate => configured(candidate, settings));
    provider = fast ?? sidebar;
    if (!model && provider === sidebar) model = settings.sidebarAgentModel ?? "";
  }
  return {
    ...typeAhead,
    resolvedProvider: provider,
    resolvedModel: model || providerDefaultModel(provider, settings) || "",
    autoAllowed: !isSlowProvider(provider),
  };
}

export interface TypeAheadRequest {
  /** Chosen by the editor; `typeAheadCancel` takes the same id. */
  requestId: string;
  projectPath: string | null;
  /** The open document, relative to `documents/`. */
  filename: string | null;
  /** Readable text before the cursor (headings as `#`), ending at the cursor. */
  before: string;
  /** Readable text after the cursor, starting at the cursor. */
  after: string;
  /** Headings the cursor sits under, outermost first. */
  section: string[];
  /** Asked for with ⌘J or `+++` (longer answer, slow providers allowed). */
  manual: boolean;
}

export interface TypeAheadResult {
  requestId: string;
  /** The words to show after the cursor; empty when there is nothing to propose. */
  text: string;
  /** Why nothing was proposed, for a manual request's notice. */
  notice?: string;
}

const SENTENCE_END = /[.!?。．？！](?=["”’)\]]*(?:\s|$))/g;
const ABBREVIATION = /(?:\b(?:e\.g|i\.e|et al|cf|vs|Fig|Figs|Eq|Eqs|Ref|Refs|No|approx|resp|ca|Dr|Mr|Ms|St|Jr|Sr|Vol|pp|p)|\b[A-Z])\.$/;

/** Character offsets just after each sentence end in `text` (abbreviations and decimals are not ends). */
export function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const match of text.matchAll(SENTENCE_END)) {
    const index = match.index! + 1;
    if (match[0] === "." && ABBREVIATION.test(text.slice(Math.max(0, index - 8), index))) continue;
    let end = index;
    while (end < text.length && /["”’)\]]/.test(text[end])) end++;
    ends.push(end);
  }
  return ends;
}

/** The longest end of `before` (at least 4 characters from a word start, case aside) that `text` starts with. */
function overlap(before: string, text: string) {
  const max = Math.min(before.length, text.length, 240);
  const end = before.slice(-max).toLowerCase();
  const start = text.slice(0, max).toLowerCase();
  for (let size = max; size >= 4; size--) {
    if (!end.endsWith(start.slice(0, size))) continue;
    const previous = before[before.length - size - 1];
    if (previous === undefined || !/[\p{L}\p{N}]/u.test(previous)) return size;
  }
  return 0;
}

const squash = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Turns a model's answer into the words to show after the cursor: removes
 * reasoning, labels, Markdown, quotation marks and citation keys, words the
 * author already wrote, and what the text after the cursor already says; keeps
 * one paragraph and at most one (automatic) or two (manual) sentence ends.
 */
export function cleanCompletion(raw: string, before: string, after = "", manual = false): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (/<think>/i.test(text)) return "";
  text = text.replace(/```[a-z]*\n?/gi, "").replace(/<\/?(?:continuation|completion|answer|text|output)>/gi, "");
  text = text.replace(/^\s*(?:continuation|completion|answer|output|next words?|이어\s*쓰기|이어\s*쓴\s*글|다음\s*문장|제안)\s*[:：]\s*/i, "");
  // One paragraph only: the editor shows the suggestion inside the current paragraph.
  text = text.replace(/^[\r\n]+/, "").split(/\r?\n/)[0] ?? "";
  const wrapped = text.trim().match(/^(["“'‘「])([\s\S]*)(["”'’」])$/);
  if (wrapped && !wrapped[2].includes(wrapped[1]) && !wrapped[2].includes(wrapped[3])) text = text.replace(wrapped[0], wrapped[2]);
  text = text
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/\s*\[@[^\]]*\]/g, "")
    .replace(/\s*\[\^[^\]]*\]/g, "")
    .replace(/\s*\[TODO[^\]]*\]/gi, "")
    .replace(/[ \t]+$/, "");

  const cut = overlap(before, text);
  if (cut) text = text.slice(cut);
  else if (before.trim() && text.trim() && squash(text).startsWith(squash(before.slice(-80))) && squash(before.slice(-80)).length >= 12) return "";

  // Spacing at the cursor: the model's own leading space decides, except after a sentence end.
  if (/\s$/.test(before)) text = text.replace(/^\s+/, "");
  else if (/^\s/.test(text)) text = text.replace(/^\s+/, " ");
  else if (/[.!?;:,)\]"”’]$/.test(before) && /^[\p{L}\p{N}(“"‘]/u.test(text)) text = ` ${text}`;

  const limit = manual ? 480 : 240;
  const sentences = manual ? 2 : 1;
  const ends = sentenceEnds(text).filter(end => text.slice(0, end).trim().length >= (manual ? 2 : 12));
  if (ends.length >= sentences) text = text.slice(0, ends[sentences - 1]);
  if (text.length > limit) {
    const room = text.slice(0, limit);
    const space = room.lastIndexOf(" ");
    text = space > limit * 0.5 ? room.slice(0, space) : room;
  }
  text = text.replace(/\s+$/, "");

  const next = squash(after.slice(0, 400));
  if (next && squash(text).length >= 8 && next.startsWith(squash(text))) return "";
  if (!/[\p{L}\p{N}]/u.test(text)) return "";
  return text;
}

/** The first word of a suggestion (with the space before it), for ⌥→. */
export function nextWord(text: string): string {
  return text.match(/^\s*[^\s]+/)?.[0] ?? text;
}
