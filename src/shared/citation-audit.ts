import {
  citationFindingFingerprint, citationFindingKey, isCitationCheckFinding,
  type CitationCheckFinding, type CitationSourceBasis, type CitationSourceCoverage,
} from "./citation-check";
import type { ProjectJobStatus } from "./manuscript-map";

/**
 * A whole-document citation audit: every citation of one manuscript checked
 * against the work it cites, kept in `.scholarpen/citation-audit/` so the
 * Citations tab can show it by work and by claim, and so a work whose PDF is
 * added later is checked again on its own.
 */

/** A work the document cites, and what the check could read of it. */
export interface CitedWork {
  citekey: string;
  inBibliography: boolean;
  title: string | null;
  authors: string | null;
  year: string | null;
  doi: string | null;
  /** What its claims were judged from; "none" also when nothing needed looking up. */
  basis: CitationSourceBasis;
  pdfRelpath: string | null;
  /** The indexed PDF the check saw (path, size, mtime); a different one means a new or replaced PDF. */
  pdfSignature?: string;
  coverage?: CitationSourceCoverage;
  retracted: boolean;
  /** False when no sentence attributes a checkable claim to it, so its source was not read. */
  lookedUp: boolean;
  /** Why it was read as it was (no PDF, unreadable PDF, no abstract). */
  note?: string;
}

export interface CitationAuditReport {
  version: 1;
  /** Relative to `documents/`. */
  document: string;
  createdAt: number;
  updatedAt: number;
  findings: CitationCheckFinding[];
  works: CitedWork[];
  notices: string[];
  /** Finding key → the fingerprint the author marked as reviewed. */
  reviewed: Record<string, string>;
  /** The works most recently checked again on their own. */
  recheck?: { citekeys: string[]; at: number; reason: "pdf-added" | "manual" };
}

export interface CitationAuditView {
  report: CitationAuditReport | null;
  job: ProjectJobStatus;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown) => typeof value === "string" ? value : null;

function normalizeWork(value: unknown): CitedWork | null {
  if (!record(value) || typeof value.citekey !== "string" || !["fulltext", "abstract", "none"].includes(String(value.basis))) return null;
  return {
    citekey: value.citekey,
    inBibliography: value.inBibliography !== false,
    title: text(value.title), authors: text(value.authors), year: text(value.year), doi: text(value.doi),
    basis: value.basis as CitationSourceBasis,
    pdfRelpath: text(value.pdfRelpath),
    ...(typeof value.pdfSignature === "string" ? { pdfSignature: value.pdfSignature } : {}),
    ...(value.coverage === "whole" || value.coverage === "passages" ? { coverage: value.coverage } : {}),
    retracted: value.retracted === true,
    lookedUp: value.lookedUp !== false,
    ...(typeof value.note === "string" ? { note: value.note } : {}),
  };
}

/** A saved report, or null when the file is not one; malformed entries are dropped. */
export function normalizeCitationAuditReport(value: unknown): CitationAuditReport | null {
  if (!record(value) || value.version !== 1 || typeof value.document !== "string") return null;
  const reviewed: Record<string, string> = {};
  if (record(value.reviewed)) {
    for (const [key, fingerprint] of Object.entries(value.reviewed)) if (typeof fingerprint === "string") reviewed[key] = fingerprint;
  }
  const recheck = record(value.recheck) && Array.isArray(value.recheck.citekeys) && typeof value.recheck.at === "number"
    ? {
      citekeys: value.recheck.citekeys.filter((key): key is string => typeof key === "string"),
      at: value.recheck.at,
      reason: value.recheck.reason === "pdf-added" ? "pdf-added" as const : "manual" as const,
    }
    : undefined;
  return {
    version: 1,
    document: value.document,
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
    findings: Array.isArray(value.findings) ? value.findings.filter(isCitationCheckFinding) : [],
    works: Array.isArray(value.works) ? value.works.map(normalizeWork).filter((work): work is CitedWork => work !== null) : [],
    notices: Array.isArray(value.notices) ? value.notices.filter((notice): notice is string => typeof notice === "string") : [],
    reviewed,
    ...(recheck ? { recheck } : {}),
  };
}

/** A mark counts only while the finding still looks as it did when the author marked it. */
export function isFindingReviewed(report: Pick<CitationAuditReport, "reviewed">, finding: CitationCheckFinding): boolean {
  return report.reviewed[citationFindingKey(finding)] === citationFindingFingerprint(finding);
}
