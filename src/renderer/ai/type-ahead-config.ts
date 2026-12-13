import type { AppSettings } from "@shared/rpc-types";
import { DEFAULT_TYPE_AHEAD, resolveTypeAhead, type ResolvedTypeAhead } from "../../shared/type-ahead";

/**
 * The AI settings the editors read while they stay mounted: type-ahead (at
 * each pause) and whether the AI's writing is shown word by word. App sets
 * them when settings load and when Settings saves.
 */
let current: ResolvedTypeAhead = { ...DEFAULT_TYPE_AHEAD, resolvedProvider: "ollama", resolvedModel: "", autoAllowed: true };
let writingMotion = true;

export function setTypeAheadSettings(settings: AppSettings) {
  current = resolveTypeAhead(settings);
  writingMotion = settings.aiWritingMotion !== false;
}

/** Words the AI writes appear one by one with its caret (Settings → AI). */
export function aiWritingMotion() {
  return writingMotion;
}

export function typeAheadConfig(): ResolvedTypeAhead {
  return current;
}
