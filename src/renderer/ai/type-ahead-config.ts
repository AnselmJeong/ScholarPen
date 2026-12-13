import type { AppSettings } from "@shared/rpc-types";
import { DEFAULT_TYPE_AHEAD, resolveTypeAhead, type ResolvedTypeAhead } from "../../shared/type-ahead";

/**
 * The type-ahead settings the editors read at each pause. App sets them when
 * settings load and when Settings saves; editors stay mounted meanwhile.
 */
let current: ResolvedTypeAhead = { ...DEFAULT_TYPE_AHEAD, resolvedProvider: "ollama", resolvedModel: "", autoAllowed: true };

export function setTypeAheadSettings(settings: AppSettings) {
  current = resolveTypeAhead(settings);
}

export function typeAheadConfig(): ResolvedTypeAhead {
  return current;
}
