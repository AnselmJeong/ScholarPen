import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseBibtexEntries } from "../../shared/bibtex-utils";
import { citationFindingKey, extractCitationInstances } from "../../shared/citation-check";
import {
  normalizeCitationAuditReport, type CitationAuditReport, type CitationAuditView,
} from "../../shared/citation-audit";
import type { LLMProvider } from "../../shared/rpc-types";
import { ProjectJobs } from "../collab/project-jobs";
import { documentStructure } from "../collab/project-documents";
import { runCitationCheck, type CitationCheckDeps, type CitationCheckItem, type CitationCheckOutcome } from "./checker";

/*
 * Whole-document citation audits, shown in the Citations tab. Each document's
 * last audit is kept in `.scholarpen/citation-audit/<document>.json` with the
 * author's "reviewed" marks. When the PDF of a work that was judged without one
 * is indexed, only that work's citations are checked again.
 */

const AUDIT_DIR = "citation-audit";
// view() looks for newly indexed PDFs at most this often per document.
const DETECT_INTERVAL_MS = 10_000;

export interface CitationAuditDeps {
  /** The check's dependencies and model, read from the current settings. */
  checker: () => Promise<{ deps: CitationCheckDeps; model: { provider: LLMProvider; model: string } }>;
  /** Resolves (and authorizes) a project path; defaults to the file system's check. */
  resolveProject?: (projectPath: string) => Promise<string>;
  now?: () => number;
}

export type RecheckReason = "pdf-added" | "manual";

/** A document path relative to `documents/`, refused if it could leave that folder. */
export function auditDocumentName(document: string): string {
  const normalized = document.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/");
  if (!normalized.endsWith(".scholarpen.json") || parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("문서 경로가 올바르지 않습니다.");
  }
  return normalized;
}

/** Every citation of a saved document, with the paragraph that holds it. */
export function documentCitationItems(document: string, content: unknown): CitationCheckItem[] {
  return documentStructure(document, content).paragraphs.flatMap(paragraph =>
    extractCitationInstances(paragraph.text).map(instance => ({ instance, blockId: paragraph.blockId })));
}

/**
 * The report after a run. A full run replaces everything but keeps the marks of
 * findings that still exist; a re-check of some works replaces only theirs.
 * Findings stay in document order.
 */
export function mergeAuditReport(
  previous: CitationAuditReport | null,
  outcome: CitationCheckOutcome,
  options: { document: string; now: number; items: readonly CitationCheckItem[]; citekeys: readonly string[] | null; reason: RecheckReason },
): CitationAuditReport {
  const { now } = options;
  if (!previous || !options.citekeys) {
    const keys = new Set(outcome.findings.map(citationFindingKey));
    return {
      version: 1, document: options.document, createdAt: previous?.createdAt ?? now, updatedAt: now,
      findings: outcome.findings, works: outcome.works, notices: outcome.notices,
      reviewed: Object.fromEntries(Object.entries(previous?.reviewed ?? {}).filter(([key]) => keys.has(key))),
    };
  }
  const only = new Set(options.citekeys);
  const order = new Map(options.items.map((item, position) => [
    citationFindingKey({ citekey: item.instance.citekey, sentence: item.instance.sentence, blockId: item.blockId }), position,
  ]));
  const position = (key: string) => order.get(key) ?? Number.MAX_SAFE_INTEGER;
  const findings = [...previous.findings.filter(finding => !only.has(finding.citekey)), ...outcome.findings]
    .map((finding, index) => ({ finding, index, at: position(citationFindingKey(finding)) }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map(({ finding }) => finding);
  const fresh = new Map(outcome.works.map(work => [work.citekey, work]));
  const works = previous.works.flatMap(work => !only.has(work.citekey) ? [work] : fresh.has(work.citekey) ? [fresh.get(work.citekey)!] : []);
  for (const work of outcome.works) if (!previous.works.some(other => other.citekey === work.citekey)) works.push(work);
  return {
    ...previous, updatedAt: now, findings, works, notices: outcome.notices,
    recheck: { citekeys: [...only], at: now, reason: options.reason },
  };
}

export class CitationAudits {
  private readonly jobs: ProjectJobs;
  private readonly now: () => number;
  private readonly writes = new Map<string, Promise<unknown>>();
  private readonly watched = new Map<string, () => void>();
  private readonly detectedAt = new Map<string, number>();
  /** Re-checks already started for a work's PDF, so a failing one is not retried on every poll. */
  private readonly attempted = new Set<string>();

  constructor(private readonly deps: CitationAuditDeps) {
    this.now = deps.now ?? Date.now;
    this.jobs = new ProjectJobs(this.now);
  }

  dispose() {
    this.jobs.dispose();
    for (const unsubscribe of this.watched.values()) unsubscribe();
    this.watched.clear();
  }

  private async project(projectPath: string): Promise<string> {
    if (this.deps.resolveProject) return this.deps.resolveProject(projectPath);
    const { fileSystem } = await import("../fs/manager");
    return fileSystem.resolveProjectPath(projectPath);
  }

  /** Whether a citation audit of a document in this project is running. */
  busy(projectPath: string) { return this.jobs.busy(projectPath); }

  private kind(document: string) {
    return `citation-audit:${document}`;
  }

  private file(root: string, document: string) {
    return join(root, ".scholarpen", AUDIT_DIR, `${encodeURIComponent(document)}.json`);
  }

  private async read(root: string, document: string): Promise<CitationAuditReport | null> {
    const path = this.file(root, document);
    await this.writes.get(path)?.catch(() => undefined);
    try {
      return normalizeCitationAuditReport(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Read-modify-write under the file's lock, written atomically. */
  private async update(root: string, document: string, change: (current: CitationAuditReport | null) => CitationAuditReport): Promise<CitationAuditReport> {
    const path = this.file(root, document);
    const previous = this.writes.get(path);
    const work = (async () => {
      await previous?.catch(() => undefined);
      let current: CitationAuditReport | null = null;
      try { current = normalizeCitationAuditReport(JSON.parse(await readFile(path, "utf8"))); }
      catch { /* No report yet, or an unreadable one that the next run replaces. */ }
      const next = change(current);
      await mkdir(join(root, ".scholarpen", AUDIT_DIR), { recursive: true });
      const temp = `${path}.${crypto.randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(next, null, 2) + "\n");
      await rename(temp, path);
      return next;
    })();
    this.writes.set(path, work);
    try {
      return await work;
    } finally {
      if (this.writes.get(path) === work) this.writes.delete(path);
    }
  }

  async view(projectPath: string, document: string): Promise<CitationAuditView> {
    const root = await this.project(projectPath);
    const name = auditDocumentName(document);
    this.watch(root);
    const report = await this.read(root, name);
    const key = `${root}\u0000${name}`;
    if (report && this.now() - (this.detectedAt.get(key) ?? 0) >= DETECT_INTERVAL_MS) {
      this.detectedAt.set(key, this.now());
      await this.recheckNewPdfs(root, name, report).catch(error => console.warn("[CitationAudit] PDF re-check failed:", error));
    }
    return { report: await this.read(root, name), job: this.jobs.status(root, this.kind(name)) };
  }

  /** Audits the whole document, or again only the given works' citations. */
  async run(projectPath: string, document: string, citekeys?: readonly string[]): Promise<CitationAuditView> {
    const root = await this.project(projectPath);
    const name = auditDocumentName(document);
    this.watch(root);
    this.start(root, name, citekeys?.length ? [...citekeys] : null, "manual");
    return { report: await this.read(root, name), job: this.jobs.status(root, this.kind(name)) };
  }

  /** Marks a finding reviewed as it looks now (fingerprint), or clears the mark (null). */
  async markReviewed(projectPath: string, document: string, key: string, fingerprint: string | null): Promise<CitationAuditView> {
    const root = await this.project(projectPath);
    const name = auditDocumentName(document);
    const report = await this.update(root, name, current => {
      if (!current) throw new Error("인용 점검 결과가 없습니다.");
      const reviewed = { ...current.reviewed };
      if (fingerprint === null) delete reviewed[key];
      else reviewed[key] = fingerprint;
      return { ...current, reviewed };
    });
    return { report, job: this.jobs.status(root, this.kind(name)) };
  }

  private start(root: string, document: string, citekeys: string[] | null, reason: RecheckReason) {
    this.jobs.start(root, this.kind(document), (signal, progress) => this.check(root, document, citekeys, reason, signal, progress));
  }

  private async check(
    root: string, document: string, citekeys: string[] | null, reason: RecheckReason,
    signal: AbortSignal, progress: (detail: string) => void,
  ) {
    let content: unknown;
    try { content = JSON.parse(await readFile(join(root, "documents", document), "utf8")); }
    catch { throw new Error(`문서를 읽지 못했습니다: ${document}`); }
    const items = documentCitationItems(document, content);
    const only = citekeys ? new Set(citekeys) : null;
    const selected = only ? items.filter(item => only.has(item.instance.citekey)) : items;
    let outcome: CitationCheckOutcome = { findings: [], works: [], notices: only ? [] : ["문서에서 인용을 찾지 못했습니다."] };
    if (selected.length) {
      const { deps, model } = await this.deps.checker();
      outcome = await runCitationCheck({
        projectPath: root, items: selected, model, signal,
        onProgress: line => { if (line.trim()) progress(line.trim()); },
      }, deps);
    }
    signal.throwIfAborted();
    await this.update(root, document, previous => mergeAuditReport(previous, outcome, {
      document, now: this.now(), items, citekeys: only ? [...only] : null, reason,
    }));
  }

  /** Works judged without their PDF (or before it changed) whose PDF is now indexed. */
  private async recheckNewPdfs(root: string, document: string, report: CitationAuditReport) {
    if (this.jobs.status(root, this.kind(document)).state === "running") return;
    const candidates = report.works.filter(work => work.lookedUp && work.inBibliography && work.basis !== "fulltext");
    if (!candidates.length) return;
    const { deps } = await this.deps.checker();
    const entries = parseBibtexEntries(await deps.loadBibtex(root)).entries;
    const links = await deps.index(root).linkEntries(entries, new Set(candidates.map(work => work.citekey)));
    const citekeys = candidates.flatMap(work => {
      const link = links.get(work.citekey);
      if (link?.status !== "indexed" || link.signature === work.pdfSignature) return [];
      const attempt = `${root}\u0000${document}\u0000${work.citekey}\u0000${link.signature}`;
      if (this.attempted.has(attempt)) return [];
      this.attempted.add(attempt);
      return [work.citekey];
    });
    if (citekeys.length) this.start(root, document, citekeys, "pdf-added");
  }

  /** Re-checks every audited document of a project when its PDF index changes. */
  private watch(root: string) {
    if (this.watched.has(root)) return;
    this.watched.set(root, () => undefined);
    void this.deps.checker().then(({ deps }) => {
      const unsubscribe = deps.index(root).onChange(() => { void this.sourcesChanged(root); });
      this.watched.set(root, unsubscribe);
    }).catch(() => this.watched.delete(root));
  }

  private async sourcesChanged(root: string) {
    let files: string[];
    try {
      if (!(await stat(await realpath(root))).isDirectory()) return;
      files = await readdir(join(root, ".scholarpen", AUDIT_DIR));
    } catch { return; }
    for (const file of files.filter(name => name.endsWith(".json"))) {
      let document: string;
      try { document = auditDocumentName(decodeURIComponent(file.slice(0, -".json".length))); }
      catch { continue; }
      const report = await this.read(root, document).catch(() => null);
      if (report) await this.recheckNewPdfs(root, document, report).catch(error => console.warn("[CitationAudit] PDF re-check failed:", error));
    }
  }
}
