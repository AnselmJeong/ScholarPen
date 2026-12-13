import { requireExtension } from "../extensions/runtime";
import { isReviewStoragePath } from "../review/workspace";
import { realpath, chmod, mkdir, readdir, readFile, writeFile, stat, lstat, unlink, rename, rm } from "fs/promises";
import { join, extname, basename, dirname, resolve, relative, isAbsolute } from "path";
import { homedir } from "os";
import { createHash, randomUUID } from "crypto";
import type {
  ProjectInfo,
  ProjectFile,
  FileNode,
  FileNodeKind,
  AppSettings,
  AppSettingsUpdate,
  BibliographyDeduplicationResult,
  BibliographyMergeResult,
} from "../../shared/rpc-types";
import { DEFAULT_OLLAMA_BASE_URL } from "../../shared/ollama-connection";
import { DEFAULT_TYPE_AHEAD, normalizeTypeAhead } from "../../shared/type-ahead";
import { deduplicateBibtex } from "../../shared/bibtex-utils";
import { seedAppInstructions } from "../agent/app-skills";
import { ProjectReferenceIndex } from "./project-references";
import { linkSelectedFigure, readLinkedFigure } from "./figure-files";
import { bundleExportImages } from "./export-image-bundle";
import { exportRevisionFile } from './revision-export';
import { projectMemory } from "../memory/hindsight";
import { moveToTrash } from "./trash";

// SCHOLARPEN_HOME points a development build at a scratch settings/projects root.
const SCHOLARPEN_BASE = process.env.SCHOLARPEN_HOME || join(homedir(), "ScholarPen");

export function documentHash(serialized: string) {
  return createHash("sha1").update(serialized).digest("hex");
}
const SETTINGS_FILE = join(SCHOLARPEN_BASE, "settings.json");
const LEGACY_PROJECTS_ROOT = join(SCHOLARPEN_BASE, "projects");
const APP_SUPPORT_DIRS = new Set(["commands", "skills"]);
export { BIBLIOGRAPHY_RELATIVE_PATH } from "../../shared/bibliography-path";
import { BIBLIOGRAPHY_RELATIVE_PATH } from "../../shared/bibliography-path";

const DEFAULT_SETTINGS: AppSettings = {
  projectsRootDir: SCHOLARPEN_BASE,
  sidebarAgentProvider: "ollama",
  sidebarAgentModel: "qwen3.5:397b",
  modelProviders: {
    codex: { provider: "codex", model: "", enabled: true },
    ollama: {
      provider: "ollama",
      model: "qwen3.5:397b",
      baseUrl: DEFAULT_OLLAMA_BASE_URL,
      enabled: true,
    },
    anthropic: {
      provider: "anthropic",
      model: "sonnet",
      enabled: true,
    },
    deepseek: {
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com",
      enabled: false,
    },
    openai: {
      provider: "openai",
      model: "gpt-5.2",
      baseUrl: "https://api.openai.com/v1",
      enabled: false,
    },
  },
  ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
  ollamaApiKey: "",
  ollamaDefaultModel: "qwen3.5:397b",
  tinyfishApiKey: "",
  webSearchEnabled: true,
  anthropicDefaultModel: "sonnet",
  deepseekApiKey: "",
  deepseekBaseUrl: "https://api.deepseek.com",
  deepseekDefaultModel: "deepseek-chat",
  openaiApiKey: "",
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiDefaultModel: "gpt-5.2",
  openAlexApiKey: "",
  ncbiApiKey: "",
  paperclipApiKey: "",
  typeAhead: DEFAULT_TYPE_AHEAD,
  aiWritingMotion: true,
  theme: "system",
};

export type PersistedAppSettings = Partial<AppSettings> & {
  /** Removed: read only so migration can discard the old credential. */
  anthropicApiKey?: string;
  /** @deprecated Migrated to webSearchEnabled. */
  ollamaWebSearchEnabled?: boolean;
};

export function normalizeSettings(parsed: PersistedAppSettings): AppSettings {
  const migrated = { ...parsed };
  delete migrated.ollamaWebSearchEnabled;
  delete migrated.anthropicApiKey;
  const legacyProvider = parsed.aiBackend === "claude" ? "anthropic" : "ollama";
  const sidebarAgentProvider = parsed.sidebarAgentProvider ?? legacyProvider;
  const legacyClaudeModel =
    parsed.claudeModel && parsed.claudeModel !== "sonnet"
      ? parsed.claudeModel
      : DEFAULT_SETTINGS.anthropicDefaultModel;

  const modelProviders = {
    ...DEFAULT_SETTINGS.modelProviders,
    ...(parsed.modelProviders ?? {}),
  };

  modelProviders.ollama = {
    ...modelProviders.ollama,
    model: parsed.ollamaDefaultModel ?? modelProviders.ollama.model,
    baseUrl: parsed.ollamaBaseUrl ?? modelProviders.ollama.baseUrl,
    enabled: true,
  };
  modelProviders.anthropic = {
    ...modelProviders.anthropic,
    model: parsed.anthropicDefaultModel ?? legacyClaudeModel,
    enabled: true,
  };
  modelProviders.deepseek = {
    ...modelProviders.deepseek,
    model: parsed.deepseekDefaultModel ?? modelProviders.deepseek.model,
    baseUrl: parsed.deepseekBaseUrl ?? modelProviders.deepseek.baseUrl,
    enabled: Boolean(parsed.deepseekApiKey) || modelProviders.deepseek.enabled,
  };
  modelProviders.openai = {
    ...modelProviders.openai,
    model: parsed.openaiDefaultModel ?? modelProviders.openai.model,
    baseUrl: parsed.openaiBaseUrl ?? modelProviders.openai.baseUrl,
    enabled: Boolean(parsed.openaiApiKey) || modelProviders.openai.enabled,
  };

  const sidebarAgentModel = parsed.sidebarAgentModel ?? modelProviders[sidebarAgentProvider].model;

  return {
    ...DEFAULT_SETTINGS,
    ...migrated,
    webSearchEnabled:
      typeof parsed.webSearchEnabled === "boolean"
        ? parsed.webSearchEnabled
        : typeof parsed.ollamaWebSearchEnabled === "boolean"
          ? parsed.ollamaWebSearchEnabled
          : DEFAULT_SETTINGS.webSearchEnabled,
    sidebarAgentProvider,
    sidebarAgentModel,
    modelProviders,
    ollamaApiKey: parsed.ollamaApiKey ?? DEFAULT_SETTINGS.ollamaApiKey,
    tinyfishApiKey:
      typeof parsed.tinyfishApiKey === "string"
        ? parsed.tinyfishApiKey
        : DEFAULT_SETTINGS.tinyfishApiKey,
    openAlexApiKey:
      typeof parsed.openAlexApiKey === "string"
        ? parsed.openAlexApiKey
        : DEFAULT_SETTINGS.openAlexApiKey,
    ncbiApiKey:
      typeof parsed.ncbiApiKey === "string"
        ? parsed.ncbiApiKey
        : DEFAULT_SETTINGS.ncbiApiKey,
    paperclipApiKey:
      typeof parsed.paperclipApiKey === "string"
        ? parsed.paperclipApiKey.trim()
        : DEFAULT_SETTINGS.paperclipApiKey,
    anthropicDefaultModel: parsed.anthropicDefaultModel ?? legacyClaudeModel,
    typeAhead: normalizeTypeAhead(parsed.typeAhead),
    aiWritingMotion: parsed.aiWritingMotion !== false,
    deepseekBaseUrl: parsed.deepseekBaseUrl ?? DEFAULT_SETTINGS.deepseekBaseUrl,
    deepseekDefaultModel: parsed.deepseekDefaultModel ?? DEFAULT_SETTINGS.deepseekDefaultModel,
    openaiBaseUrl: parsed.openaiBaseUrl ?? DEFAULT_SETTINGS.openaiBaseUrl,
    openaiDefaultModel: parsed.openaiDefaultModel ?? DEFAULT_SETTINGS.openaiDefaultModel,
  };
}

function extToKind(name: string, isDir: boolean): FileNodeKind {
  if (isDir) {
    if (name === "exports") return "export";
    if (name === "documents") return "folder";
    return "folder";
  }
  const ext = extname(name).toLowerCase();
  if (ext === ".json" && name.endsWith(".scholarpen.json")) return "document";
  if (ext === ".bib") return "reference";
  if (ext === ".pdf") return "pdf";
  if ([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"].includes(ext)) return "figure";
  if ([".md", ".qmd", ".txt"].includes(ext)) return "note";
  return "unknown";
}

function isProjectDirectoryCandidate(name: string): boolean {
  if (!name || name.startsWith(".")) return false;
  if (APP_SUPPORT_DIRS.has(name)) return false;
  return true;
}

/** The folder name a project is renamed to: any name Finder accepts that the project list still shows. */
export function projectFolderName(input: string): string {
  const name = input.normalize("NFC").trim();
  if (!name) throw new Error("Enter a project name.");
  if (/[/\\:\u0000-\u001f\u007f]/.test(name)) throw new Error("A project name cannot contain /, \\, : or control characters.");
  if (name.startsWith(".")) throw new Error("A project name cannot start with a dot.");
  if (APP_SUPPORT_DIRS.has(name)) throw new Error(`"${name}" is a ScholarPen folder name.`);
  if (Buffer.byteLength(name, "utf8") > 255) throw new Error("This project name is too long.");
  return name;
}

const QUARTO_INDEX_RELATIVE_PATH = "exports/index.qmd";

const PROJECT_SKELETON_DIRECTORIES = [
  "documents",
  "drafts",
  "reviews",
  "revisions",
  "resources/articles",
  "resources/books",
  "figures",
  "exports",
] as const;

export async function initializeProjectSkeleton(
  projectPath: string,
  projectName: string,
): Promise<void> {
  await mkdir(projectPath, { recursive: true });
  for (const relativePath of PROJECT_SKELETON_DIRECTORIES) {
    await mkdir(join(projectPath, relativePath), { recursive: true });
  }

  const emptyManuscript: unknown[] = [];
  await writeFile(
    join(projectPath, "documents", `${projectName}.scholarpen.json`),
    JSON.stringify(emptyManuscript, null, 2),
  );
  await writeFile(join(projectPath, BIBLIOGRAPHY_RELATIVE_PATH), "");
  // A Quarto book needs index.qmd as its first chapter. An exported document
  // named "index" replaces it; an existing file is never overwritten here.
  await writeFile(join(projectPath, QUARTO_INDEX_RELATIVE_PATH), "", { flag: "wx" }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
}

class FileSystemManager {
  private bibliography() {
    return import("./bibliography-adapter").then(({ createBibliographyRepository }) => createBibliographyRepository(this, {
      resolveProjectPath: path => this.assertKnownProjectPath(path),
      writeFileAtomically: (path, content) => this.writeFileAtomically(path, content),
    }));
  }
  private allowedProjectPaths = new Set<string>();
  private referenceIndex = new ProjectReferenceIndex();
  /** Moves a path to the Trash; tests replace it so they never touch the real Trash. */
  trash: typeof moveToTrash = moveToTrash;

  private markProjectPath(projectPath: string): string {
    const resolved = resolve(projectPath);
    if (isReviewStoragePath(resolved)) throw new Error("리뷰 보관본은 Review & Revision 화면에서 읽기 전용으로 여세요.");
    this.allowedProjectPaths.add(resolved);
    return resolved;
  }

  private async assertKnownProjectPath(projectPath: string): Promise<string> {
    const resolvedProject = resolve(projectPath);
    if (isReviewStoragePath(resolvedProject) || isReviewStoragePath(await realpath(resolvedProject))) throw new Error("Review storage cannot be opened as a live project.");
    if (this.allowedProjectPaths.has(resolvedProject)) return resolvedProject;

    // Revision workspaces inherit access from their already-open parent, including external projects.
    const revisionsDir = dirname(resolvedProject);
    const parentProject = dirname(revisionsDir);
    if (basename(revisionsDir) === "revisions" && this.allowedProjectPaths.has(parentProject)) {
      if (await realpath(resolvedProject) !== join(await realpath(parentProject), "revisions", basename(resolvedProject))) throw new Error("Revision workspace alias is not allowed.");
      const origin = JSON.parse(await readFile(join(resolvedProject, ".scholarpen/review-origin.json"), "utf-8"));
      if (!origin.sessionId || !origin.baselineHash) throw new Error("Invalid revision workspace.");
      this.allowedProjectPaths.add(resolvedProject); return resolvedProject;
    }
    const rootDir = resolve(await this.getProjectsRootDir());
    const rel = relative(rootDir, resolvedProject);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      this.allowedProjectPaths.add(resolvedProject);
      return resolvedProject;
    }

    throw new Error("Project path is outside the configured projects root and has not been opened.");
  }

  private async assertProjectFilePath(filePath: string): Promise<string> {
    const resolvedFile = resolve(filePath);
    if (isReviewStoragePath(resolvedFile)) throw new Error("Review storage is managed by the review session engine.");
    try { if (isReviewStoragePath(await realpath(resolvedFile))) throw new Error("Review storage alias is not allowed."); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    for (const projectPath of this.allowedProjectPaths) {
      const rel = relative(projectPath, resolvedFile);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
        return resolvedFile;
      }
    }

    const rootDir = resolve(await this.getProjectsRootDir());
    const rel = relative(rootDir, resolvedFile);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      return resolvedFile;
    }

    throw new Error("File path is outside the active ScholarPen project roots.");
  }

  private safeFilename(filename: string, expectedSuffix?: string): string {
    if (
      !filename ||
      filename.includes("\0") ||
      filename.includes("/") ||
      filename.includes("\\") ||
      filename.includes("..") ||
      basename(filename) !== filename
    ) {
      throw new Error("Invalid filename.");
    }
    if (expectedSuffix && !filename.endsWith(expectedSuffix)) {
      throw new Error(`Filename must end with ${expectedSuffix}.`);
    }
    return filename;
  }

  private async documentFilePath(projectPath: string, filename: string): Promise<string> {
    const parts = filename.split("/");
    for (const part of parts) this.safeFilename(part);
    this.safeFilename(parts.at(-1)!, ".scholarpen.json");
    const docsDir = join(projectPath, "documents");
    const canonicalDocs = join(await realpath(projectPath), "documents");
    if (await realpath(docsDir) !== canonicalDocs) throw new Error("Invalid documents directory.");
    const filePath = join(docsDir, filename);
    const parent = await realpath(dirname(filePath));
    const inside = (path: string) => path === canonicalDocs || path.startsWith(canonicalDocs + "/");
    if (!inside(parent)) throw new Error("Document path is outside the documents folder.");
    try {
      if (!inside(await realpath(filePath))) throw new Error("Document path is outside the documents folder.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return filePath;
  }

  private async writeFileAtomically(filePath: string, content: string | Uint8Array): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true });
    const temporaryPath = join(
      dirname(filePath),
      `.${basename(filePath)}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, content, typeof content === "string" ? "utf-8" : undefined);
      await rename(temporaryPath, filePath);
    } catch (error) {
      try {
        await unlink(temporaryPath);
      } catch {}
      throw error;
    }
  }

  private async getProjectsRootDir(): Promise<string> {
    try {
      const settings = await this.getSettings();
      return settings.projectsRootDir;
    } catch {
      return DEFAULT_SETTINGS.projectsRootDir;
    }
  }

  private async hasProjectDirectories(rootDir: string): Promise<boolean> {
    try {
      const entries = await readdir(rootDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const projectPath = join(rootDir, entry.name);
        try {
          await stat(join(projectPath, "documents"));
          return true;
        } catch {}
        try {
          await stat(join(projectPath, "manuscript.scholarpen.json"));
          return true;
        } catch {}
      }
    } catch {}
    return false;
  }

  async ensureBaseDir(): Promise<void> {
    const rootDir = await this.getProjectsRootDir();
    await mkdir(rootDir, { recursive: true });
  }

  // ── Project Management ──────────────────────────────────────

  async listProjects(): Promise<ProjectInfo[]> {
    await this.ensureBaseDir();
    const rootDir = await this.getProjectsRootDir();
    const entries = await readdir(rootDir, { withFileTypes: true });
    const projects: ProjectInfo[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!isProjectDirectoryCandidate(entry.name)) continue;

      const projectPath = join(rootDir, entry.name);
      const info = await stat(projectPath);

      // Any top-level research folder in the projects root can become a project.
      await this.migrateProject(projectPath);
      this.markProjectPath(projectPath);
      projects.push({
        name: entry.name,
        path: projectPath,
        files: [],
        lastModified: info.mtimeMs,
      });
    }

    return projects.sort((a, b) => b.lastModified - a.lastModified);
  }

  async createProject(name: string): Promise<ProjectInfo> {
    const rootDir = await this.getProjectsRootDir();
    const safeName = name.replace(/[^a-zA-Z0-9-_]/g, "-").toLowerCase();
    const projectPath = this.markProjectPath(join(rootDir, safeName));

    await initializeProjectSkeleton(projectPath, safeName);

    return {
      name: safeName,
      path: projectPath,
      files: this.buildFileList(projectPath),
      lastModified: Date.now(),
    };
  }

  async openProject(name: string): Promise<ProjectInfo> {
    const rootDir = await this.getProjectsRootDir();
    const safeName = this.safeFilename(name);
    const projectPath = this.markProjectPath(join(rootDir, safeName));
    await this.migrateProject(projectPath);
    const info = await stat(projectPath);
    return {
      name: safeName,
      path: projectPath,
      files: this.buildFileList(projectPath),
      lastModified: info.mtimeMs,
    };
  }

  async openProjectByPath(projectPath: string): Promise<ProjectInfo> {
    if (isReviewStoragePath(await realpath(projectPath))) throw new Error("Review storage cannot be opened as a live project.");
    projectPath = this.markProjectPath(projectPath);
    await this.migrateProject(projectPath);
    const info = await stat(projectPath);
    const name = basename(projectPath);
    return {
      name,
      path: projectPath,
      files: this.buildFileList(projectPath),
      lastModified: info.mtimeMs,
    };
  }

  /**
   * A project folder the author may rename or move to the Trash: one listed
   * in the projects root, or one they opened from elsewhere. Never the root
   * itself, a folder inside a project, a revision copy, or a folder that
   * holds the projects root.
   */
  private async assertManageableProject(projectPath: string): Promise<string> {
    const resolved = resolve(projectPath);
    const rootDir = resolve(await this.getProjectsRootDir());
    const rel = relative(rootDir, resolved);
    const insideRoot = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
    // Inside the projects root only the listed top-level folders are projects; elsewhere only folders the author opened.
    const known = insideRoot
      ? dirname(resolved) === rootDir && isProjectDirectoryCandidate(basename(resolved))
      : this.allowedProjectPaths.has(resolved);
    if (!known) throw new Error("This folder is not a ScholarPen project.");
    if (resolved === rootDir || rootDir.startsWith(`${resolved}/`) || resolved === resolve(homedir()) || dirname(resolved) === resolved) {
      throw new Error("This folder holds your projects and cannot be renamed or deleted here.");
    }
    if (basename(dirname(resolved)) === "revisions" || isReviewStoragePath(resolved)) throw new Error("A revision copy is managed from Review & Revision.");
    const info = await stat(resolved).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw new Error("This project folder no longer exists.");
      throw error;
    });
    if (!info.isDirectory()) throw new Error("This project folder no longer exists.");
    return resolved;
  }

  /** Forgets access granted to a project folder and everything under it. */
  private forgetProjectPath(projectPath: string) {
    for (const path of this.allowedProjectPaths) {
      if (path === projectPath || path.startsWith(`${projectPath}/`)) this.allowedProjectPaths.delete(path);
    }
  }

  /** Renames a project folder in place. Everything the project keeps (documents, history, memory identity) lives inside it and moves along. */
  async renameProject(projectPath: string, newName: string): Promise<ProjectInfo> {
    const from = await this.assertManageableProject(projectPath);
    const name = projectFolderName(newName);
    const to = join(dirname(from), name);
    if (to !== from) {
      const existing = await realpath(to).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      // On a case-insensitive volume "paper" → "Paper" finds the project itself.
      if (existing !== null && existing !== await realpath(from)) throw new Error(`A folder named "${name}" already exists next to this project.`);
      await rename(from, to);
      this.forgetProjectPath(from);
    }
    const project = this.markProjectPath(to);
    const info = await stat(project);
    return { name, path: project, files: this.buildFileList(project), lastModified: info.mtimeMs };
  }

  /** Moves a project folder to the macOS Trash, from where the author can put it back. */
  async trashProject(projectPath: string): Promise<void> {
    const path = await this.assertManageableProject(projectPath);
    await this.trash(path, path, { fallbackDir: null });
    this.forgetProjectPath(path);
  }

  // ── Document CRUD ───────────────────────────────────────────
  /** The canonical path of a project the user opened or that lives under the projects root. */
  async resolveProjectPath(projectPath: string): Promise<string> {
    return this.assertKnownProjectPath(projectPath);
  }

  async getProjectMemoryStatus(projectPath: string) {
    return projectMemory.status(await this.assertKnownProjectPath(projectPath));
  }

  async retainProjectMemory(projectPath: string, content: string, source: string) {
    return projectMemory.retain(await this.assertKnownProjectPath(projectPath), content, source);
  }

  async recallProjectMemory(projectPath: string, query: string, signal?: AbortSignal) {
    return projectMemory.recall(await this.assertKnownProjectPath(projectPath), query, signal);
  }

  async getProjectMemoryOperation(projectPath: string, operationId: string) {
    return projectMemory.operation(await this.assertKnownProjectPath(projectPath), operationId);
  }


  /** Writes the JSON snapshot and returns the hash of the bytes written. */
  async saveDocument(projectPath: string, filename: string, content: unknown): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    const docsDir = join(projectPath, "documents");
    await mkdir(docsDir, { recursive: true });
    const filePath = await this.documentFilePath(projectPath, filename);
    const serialized = JSON.stringify(content, null, 2);
    await writeFile(filePath, serialized);
    return documentHash(serialized);
  }

  async documentJsonHash(projectPath: string, filename: string): Promise<string | null> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    try {
      return documentHash(await readFile(await this.documentFilePath(projectPath, filename), "utf-8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Location of a document's shared Y.Doc state (comments, AI edits, history). */
  async collabStatePath(projectPath: string, filename: string): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    await this.documentFilePath(projectPath, filename);
    return join(projectPath, ".scholarpen", "collab", `${filename}.ydoc`);
  }

  /** Folder holding a document's version history (checkpoints of its Y.Doc). */
  async historyDir(projectPath: string, filename: string): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    await this.documentFilePath(projectPath, filename);
    return join(projectPath, ".scholarpen", "history", filename);
  }

  /**
   * Moves (or deletes, when newPath is null) the Y.Doc state and version
   * history that belong to a document file, or to every document in a folder
   * under documents/.
   */
  private async moveCollabState(oldPath: string, newPath: string | null, isDirectory = false) {
    const marker = "/documents/";
    const at = oldPath.lastIndexOf(marker);
    if (at < 0 || (!isDirectory && !oldPath.endsWith(".scholarpen.json"))) return;
    const projectPath = oldPath.slice(0, at);
    const oldRel = oldPath.slice(at + marker.length);
    const newRel = newPath && newPath.startsWith(projectPath + marker) ? newPath.slice(at + marker.length) : null;
    const state = join(projectPath, ".scholarpen");
    // A document keeps its Y.Doc in collab/<doc>.ydoc (+ .meta.json); a folder of documents, a folder of them.
    const moves: Array<[string, string | null]> = isDirectory
      ? [[join(state, "collab", oldRel), newRel && join(state, "collab", newRel)]]
      : ["", ".meta.json"].map((suffix): [string, string | null] => [
        join(state, "collab", `${oldRel}.ydoc${suffix}`),
        newRel && join(state, "collab", `${newRel}.ydoc${suffix}`),
      ]);
    // The version history follows its document; a deleted document takes its history with it.
    moves.push([join(state, "history", oldRel), newRel && join(state, "history", newRel)]);
    for (const [from, to] of moves) {
      try {
        if (to) {
          await mkdir(dirname(to), { recursive: true });
          await rename(from, to);
        } else {
          await rm(from, { recursive: true, force: true });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[collab] state move failed", error);
      }
    }
  }

  async saveDocuments(
    projectPath: string,
    documents: Array<{ filename: string; content: unknown }>,
  ): Promise<void> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    if (documents.length === 0) return;

    const docsDir = join(projectPath, "documents");
    await mkdir(docsDir, { recursive: true });
    const prepared = await Promise.all(documents.map(async ({ filename, content }) => {
      return {
        filename,
        filePath: await this.documentFilePath(projectPath, filename),
        serialized: JSON.stringify(content, null, 2),
      };
    }));
    if (new Set(prepared.map((item) => item.filename)).size !== prepared.length) {
      throw new Error("Batch document save contains duplicate filenames.");
    }

    const originals = new Map<string, string>();
    for (const item of prepared) {
      originals.set(item.filePath, await readFile(item.filePath, "utf-8"));
    }

    const backupStamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupDir = join(projectPath, ".scholarpen", "backups", `documents-${backupStamp}`);
    await mkdir(backupDir, { recursive: true });
    for (const item of prepared) {
      await mkdir(dirname(join(backupDir, item.filename)), { recursive: true });
      await writeFile(
        join(backupDir, item.filename),
        originals.get(item.filePath)!,
        "utf-8",
      );
    }

    try {
      for (const item of prepared) {
        await writeFile(item.filePath, item.serialized, "utf-8");
      }
    } catch (error) {
      await Promise.allSettled(
        [...originals.entries()].map(([filePath, original]) =>
          writeFile(filePath, original, "utf-8")
        ),
      );
      throw error;
    }
  }

  async loadDocument(projectPath: string, filename: string): Promise<unknown> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    const filePath = await this.documentFilePath(projectPath, filename);
    const raw = await readFile(filePath, "utf-8");
    return JSON.parse(raw);
  }

  async listProjectReferences(projectPath: string) {
    projectPath = await this.assertKnownProjectPath(projectPath);
    return this.referenceIndex.read(projectPath, (filename) => this.loadDocument(projectPath, filename));
  }

  async createDocument(projectPath: string, filename: string, content?: unknown): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    const docsDir = join(projectPath, "documents");
    await mkdir(docsDir, { recursive: true });
    const safeFilename = filename.endsWith(".scholarpen.json")
      ? this.safeFilename(filename, ".scholarpen.json")
      : this.safeFilename(`${filename}.scholarpen.json`, ".scholarpen.json");
    const base = safeFilename.slice(0, -".scholarpen.json".length);
    const serialized = JSON.stringify(content ?? [], null, 2);
    for (let suffix = 0; ; suffix++) {
      const candidate = suffix === 0 ? safeFilename : `${base}-${suffix + 1}.scholarpen.json`;
      try {
        // Exclusive creation also protects concurrent imports with the same basename.
        await writeFile(join(docsDir, candidate), serialized, { flag: "wx" });
        return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }

  // ── Legacy (backward compat) ────────────────────────────────

  async saveManuscript(projectPath: string, content: unknown): Promise<void> {
    await this.migrateProject(projectPath);
    await this.saveDocument(projectPath, "manuscript.scholarpen.json", content);
  }

  async loadManuscript(projectPath: string): Promise<unknown> {
    await this.migrateProject(projectPath);
    return this.loadDocument(projectPath, "manuscript.scholarpen.json");
  }

  // ── BibTeX ──────────────────────────────────────────────────

  /** @deprecated Migration forwarding; all callers share the plugin repository. */
  async saveBibtex(projectPath: string, bibtex: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).saveBibtex(projectPath, bibtex); }
  async saveBibtexRaw(projectPath: string, bibtex: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).saveBibtexRaw(projectPath, bibtex); }
  async saveBibtexValidated(projectPath: string, bibtex: string, expectedCurrentBibtex: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).saveBibtexValidated(projectPath, bibtex, expectedCurrentBibtex); }
  async loadBibtex(projectPath: string) { return (await this.bibliography()).loadBibtex(projectPath); }
  async mergeBibtex(projectPath: string, importedBibtex: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).mergeBibtex(projectPath, importedBibtex); }
  async scanBibliographyUsage(projectPath: string) { return (await this.bibliography()).scanBibliographyUsage(projectPath); }
  async saveBibliographyMaintenance(projectPath: string, bibtex: string, backupPrefix: string, expectedOriginal?: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).saveBibliographyMaintenance(projectPath, bibtex, backupPrefix, expectedOriginal); }
  async deduplicateBibliography(projectPath: string, bibtex: string) { requireExtension("scholarpen.bibliography"); return (await this.bibliography()).deduplicateBibliography(projectPath, bibtex); }

  // ── Export ──────────────────────────────────────────────────

  private async exportProjectPath(projectPath: string): Promise<string> {
    if (basename(dirname(projectPath)) !== 'revisions') return projectPath;
    const origin = JSON.parse(await readFile(join(projectPath, '.scholarpen/review-origin.json'), 'utf8'));
    if (origin.sessionId !== basename(projectPath) || !origin.baselineHash) throw new Error('Invalid revision workspace.');
    return this.assertKnownProjectPath(dirname(dirname(projectPath)));
  }

  async getQuartoProjectDirectory(projectPath: string): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    return join(await this.exportProjectPath(projectPath), "exports");
  }

  async exportFile(projectPath: string, filename: string, content: string): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    filename = this.safeFilename(filename);
    const destinationProject = await this.exportProjectPath(projectPath);
    if (destinationProject !== projectPath && /\.(?:md|qmd|markdown)$/i.test(filename)) {
      return exportRevisionFile(destinationProject, projectPath, filename, content);
    }
    const exportDir = join(destinationProject, "exports");
    await mkdir(exportDir, { recursive: true });
    const filePath = join(exportDir, filename);
    if (/\.(?:md|qmd|markdown)$/i.test(filename)) {
      const [prepared] = await bundleExportImages(projectPath, [{ path: filePath, content }]);
      content = prepared.content;
    }
    await this.writeFileAtomically(filePath, content);
    return filePath;
  }

  /** Copies a binary resource, such as a Word template, beside the exports. */
  async exportBinaryFile(projectPath: string, filename: string, base64: string): Promise<string> {
    projectPath = await this.assertKnownProjectPath(projectPath);
    projectPath = await this.exportProjectPath(projectPath);
    filename = this.safeFilename(filename);
    const filePath = join(projectPath, "exports", filename);
    await this.writeFileAtomically(filePath, Buffer.from(base64, "base64"));
    return filePath;
  }

  // ── File Management ────────────────────────────────────────

  async readTextFile(filePath: string): Promise<string> {
    filePath = await this.assertProjectFilePath(filePath);
    return readFile(filePath, "utf-8");
  }

  async readBinaryFile(filePath: string): Promise<string> {
    filePath = await this.assertProjectFilePath(filePath);
    const buf = await readFile(filePath);
    return buf.toString("base64");
  }

  async selectFigure(projectPath: string) {
    projectPath = await this.assertKnownProjectPath(projectPath);
    const { Utils } = await import("electrobun/bun");
    const selected = await Utils.openFileDialog({
      startingFolder: projectPath,
      allowedFileTypes: "png,jpg,jpeg,gif,svg,webp,avif,bmp",
      canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false,
    });
    // Electrobun 1.16 returns [""] on cancellation and splits paths on commas.
    // Joining recovers a single selected filename containing commas.
    const path = selected.join(",");
    return path ? linkSelectedFigure(projectPath, path) : null;
  }

  async readFigure(projectPath: string, sourcePath: string): Promise<string> {
    return readLinkedFigure(await this.assertKnownProjectPath(projectPath), sourcePath);
  }

  async renameFile(filePath: string, newName: string): Promise<string> {
    filePath = await this.assertProjectFilePath(filePath);
    const dir = dirname(filePath);
    const oldBasename = basename(filePath);

    const isDirectory = (await lstat(filePath)).isDirectory();

    // Preserve the extension if the new name doesn't already include it; a folder keeps the name as typed.
    let finalName = newName.trim();
    const keepSuffix = isDirectory ? "" : oldBasename.endsWith(".scholarpen.json") ? ".scholarpen.json" : extname(oldBasename);
    if (keepSuffix && !finalName.endsWith(keepSuffix)) finalName = `${finalName}${keepSuffix}`;

    finalName = this.safeFilename(finalName);
    const newPath = await this.assertProjectFilePath(join(dir, finalName));
    if (newPath === filePath) return newPath;
    const existing = await realpath(newPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    // rename() would silently replace a file (or an empty folder) of that name; a case-only rename finds the item itself.
    if (existing !== null && existing !== await realpath(filePath)) throw new Error(`"${finalName}" already exists in this folder.`);
    await rename(filePath, newPath);
    await this.moveCollabState(filePath, newPath, isDirectory);
    return newPath;
  }

  /** Deletes a file. A folder goes to the Trash with everything in it, so it can be put back. */
  async deleteFile(filePath: string): Promise<void> {
    filePath = await this.assertProjectFilePath(filePath);
    const info = await lstat(filePath);
    if (info.isDirectory()) {
      await this.trash(filePath, filePath, { fallbackDir: null });
      await this.moveCollabState(filePath, null, true);
      return;
    }
    await unlink(filePath);
    await this.moveCollabState(filePath, null);
  }

  // ── File Tree ───────────────────────────────────────────────

  async listProjectFiles(
    projectPath: string,
    depth = 0,
    maxDepth = 7,
  ): Promise<FileNode[]> {
    if (depth === 0) projectPath = await this.assertKnownProjectPath(projectPath);
    if (depth > maxDepth) return [];
    const entries = await readdir(projectPath, { withFileTypes: true });

    // Files/folders generated by Electrobun or other internal tools
    const IGNORE = new Set(["node_modules", "snapshots", "project.json", "reviews"]);

    const nodes = await Promise.all(entries.map(async (entry): Promise<FileNode | null> => {
      if (entry.name.startsWith(".") || IGNORE.has(entry.name)) return null;
      const fullPath = join(projectPath, entry.name);
      const isDir = entry.isDirectory();
      const kind = extToKind(entry.name, isDir);

      let fileInfo = { mtimeMs: 0, size: 0 };
      try {
        const s = await stat(fullPath);
        fileInfo = { mtimeMs: s.mtimeMs, size: s.size };
      } catch {}

      const node: FileNode = {
        name: entry.name,
        path: fullPath,
        kind,
        isDirectory: isDir,
        lastModified: fileInfo.mtimeMs,
        size: isDir ? undefined : fileInfo.size,
      };

      if (isDir) {
        node.children = await this.listProjectFiles(fullPath, depth + 1, maxDepth);
      }

      return node;
    }));

    // Directories first, then files, both alphabetical
    return nodes.filter((node): node is FileNode => node !== null).sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  async openFolderDialog(): Promise<string | null> {
    const proc = Bun.spawn([
      "osascript",
      "-e",
      'POSIX path of (choose folder with prompt "Choose a projects folder:")',
    ]);
    const exitCode = await proc.exited;
    if (exitCode !== 0) return null;
    const raw = (await new Response(proc.stdout).text()).trim().replace(/\/$/, "");
    return raw.length > 0 ? raw : null;
  }

  // ── Settings ────────────────────────────────────────────────

  async getSettings(): Promise<AppSettings> {
    await mkdir(SCHOLARPEN_BASE, { recursive: true });
    await seedAppInstructions();
    try {
      const raw = await readFile(SETTINGS_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      const settings = normalizeSettings(parsed);
      if (
        settings.projectsRootDir === LEGACY_PROJECTS_ROOT &&
        !(await this.hasProjectDirectories(LEGACY_PROJECTS_ROOT))
      ) {
        return { ...settings, projectsRootDir: SCHOLARPEN_BASE };
      }
      return settings;
    } catch {
      return normalizeSettings({});
    }
  }

  async saveSettings(update: AppSettingsUpdate): Promise<void> {
    const current = await this.getSettings();
    const merged = normalizeSettings({ ...current, ...update });
    await writeFile(SETTINGS_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
    await chmod(SETTINGS_FILE, 0o600);
    if (update.projectsRootDir) {
      await mkdir(update.projectsRootDir, { recursive: true });
    }
  }

  // ── Migration ───────────────────────────────────────────────

  /** Initialize loose research folders and migrate legacy project files. */
  private async migrateProject(projectPath: string): Promise<void> {
    const oldPath = join(projectPath, "manuscript.scholarpen.json");
    const docsDir = join(projectPath, "documents");
    const newPath = join(docsDir, "manuscript.scholarpen.json");

    await mkdir(docsDir, { recursive: true });

    try {
      await stat(oldPath);
      // Legacy file exists at root — migrate it
      const content = await readFile(oldPath, "utf-8");
      await writeFile(newPath, content);
      await unlink(oldPath);
      console.log(`[Migration] Moved ${oldPath} → ${newPath}`);
    } catch {
      // No legacy file — already migrated or never existed
    }

    await this.migrateBibliography(projectPath);
  }

  private async migrateBibliography(projectPath: string): Promise<void> {
    const legacyPath = join(projectPath, "references.bib");
    const referencesPath = join(projectPath, BIBLIOGRAPHY_RELATIVE_PATH);
    await mkdir(dirname(referencesPath), { recursive: true });

    const readIfPresent = async (filePath: string): Promise<string | null> => {
      try {
        return await readFile(filePath, "utf-8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    };

    const [legacyBibtex, currentBibtex] = await Promise.all([
      readIfPresent(legacyPath),
      readIfPresent(referencesPath),
    ]);

    if (legacyBibtex === null) {
      if (currentBibtex === null) await writeFile(referencesPath, "");
      return;
    }

    if (currentBibtex === null) {
      await rename(legacyPath, referencesPath);
      console.log(`[Migration] Moved ${legacyPath} → ${referencesPath}`);
      return;
    }

    if (legacyBibtex !== currentBibtex) {
      const backupStamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = join(
        projectPath,
        ".scholarpen",
        "backups",
        `references-root-${backupStamp}.bib`,
      );
      await mkdir(dirname(backupPath), { recursive: true });
      await writeFile(backupPath, legacyBibtex, "utf-8");

      const merged = deduplicateBibtex(
        [currentBibtex.trim(), legacyBibtex.trim()].filter(Boolean).join("\n\n"),
      );
      await writeFile(referencesPath, merged, "utf-8");
    }

    await unlink(legacyPath);
    console.log(`[Migration] Consolidated ${legacyPath} into ${referencesPath}`);
  }

  private buildFileList(projectPath: string): ProjectFile[] {
    return [
      { name: "documents", path: join(projectPath, "documents"), type: "manuscript" as const },
      {
        name: "references.bib",
        path: join(projectPath, BIBLIOGRAPHY_RELATIVE_PATH),
        type: "reference" as const,
      },
    ];
  }
}

export const fileSystem = new FileSystemManager();
