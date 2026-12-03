import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { basename, join } from "path";
import { fileSystem, projectFolderName } from "./manager";
import { moveToTrash } from "./trash";

let parent: string;
let trashDir: string;
const realTrash = fileSystem.trash;

beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), "scholarpen-manage-"));
  trashDir = join(parent, ".test-trash");
  await mkdir(trashDir);
  // Never touch the real Trash.
  fileSystem.trash = (path, project, options) => moveToTrash(path, project, { ...options, trashDir, command: null });
});
afterEach(async () => { await rm(parent, { recursive: true, force: true }); });
afterAll(() => { fileSystem.trash = realTrash; });

const exists = (path: string) => stat(path).then(() => true, () => false);

async function openProject(name: string) {
  const path = join(parent, name);
  await mkdir(join(path, "documents"), { recursive: true });
  await writeFile(join(path, "documents", `${name}.scholarpen.json`), "[]");
  return fileSystem.openProjectByPath(path);
}

describe("project folder names", () => {
  test("keep the name as typed, Korean and spaces included", () => {
    expect(projectFolderName("  수면 연구 2027 ")).toBe("수면 연구 2027");
  });
  test("refuse names Finder or the project list cannot hold", () => {
    for (const name of ["", "   ", "a/b", "a:b", ".hidden", "skills"]) expect(() => projectFolderName(name)).toThrow();
  });
});

describe("renaming a project", () => {
  test("moves the folder with everything in it and opens it under the new name", async () => {
    const project = await openProject("paper");
    await mkdir(join(project.path, ".scholarpen"), { recursive: true });
    await writeFile(join(project.path, ".scholarpen", "hindsight.json"), "{}");

    const renamed = await fileSystem.renameProject(project.path, "sleep paper");

    expect(renamed.name).toBe("sleep paper");
    expect(renamed.path).toBe(join(parent, "sleep paper"));
    expect(await exists(project.path)).toBe(false);
    expect(await readFile(join(renamed.path, "documents", "paper.scholarpen.json"), "utf-8")).toBe("[]");
    expect(await exists(join(renamed.path, ".scholarpen", "hindsight.json"))).toBe(true);
    expect(await fileSystem.resolveProjectPath(renamed.path)).toBe(renamed.path);
    await expect(fileSystem.resolveProjectPath(project.path)).rejects.toThrow();
  });

  test("refuses a name another folder already has", async () => {
    const project = await openProject("paper");
    await mkdir(join(parent, "taken"));
    await expect(fileSystem.renameProject(project.path, "taken")).rejects.toThrow("already exists");
    expect(await exists(project.path)).toBe(true);
  });

  test("changes only the case of a name", async () => {
    const project = await openProject("paper");
    const renamed = await fileSystem.renameProject(project.path, "Paper");
    expect(basename(renamed.path)).toBe("Paper");
    expect(await readdir(parent)).toContain("Paper");
  });

  test("refuses a folder inside a project and a folder that was never opened", async () => {
    const project = await openProject("paper");
    await expect(fileSystem.renameProject(join(project.path, "documents"), "x")).rejects.toThrow("not a ScholarPen project");
    await mkdir(join(parent, "stranger"));
    await expect(fileSystem.renameProject(join(parent, "stranger"), "x")).rejects.toThrow("not a ScholarPen project");
  });
});

describe("moving a project to the Trash", () => {
  test("moves the whole folder and forgets it", async () => {
    const project = await openProject("paper");
    await fileSystem.trashProject(project.path);
    expect(await exists(project.path)).toBe(false);
    const trashed = await readdir(trashDir);
    expect(trashed).toHaveLength(1);
    expect(trashed[0].startsWith("paper-")).toBe(true);
    expect(await exists(join(trashDir, trashed[0], "documents", "paper.scholarpen.json"))).toBe(true);
    await expect(fileSystem.resolveProjectPath(project.path)).rejects.toThrow();
  });
});

describe("folders in the explorer", () => {
  test("a renamed folder of documents takes their collab state and history along", async () => {
    const project = await openProject("paper");
    const folder = join(project.path, "documents", "chapters");
    await mkdir(folder);
    await writeFile(join(folder, "intro.scholarpen.json"), "[]");
    const state = join(project.path, ".scholarpen");
    await mkdir(join(state, "collab", "chapters"), { recursive: true });
    await writeFile(join(state, "collab", "chapters", "intro.scholarpen.json.ydoc"), "y");
    await mkdir(join(state, "history", "chapters", "intro.scholarpen.json"), { recursive: true });

    const renamed = await fileSystem.renameFile(folder, "parts.v2");

    expect(renamed).toBe(join(project.path, "documents", "parts.v2"));
    expect(await exists(join(renamed, "intro.scholarpen.json"))).toBe(true);
    expect(await readFile(join(state, "collab", "parts.v2", "intro.scholarpen.json.ydoc"), "utf-8")).toBe("y");
    expect(await exists(join(state, "history", "parts.v2", "intro.scholarpen.json"))).toBe(true);
    expect(await exists(join(state, "collab", "chapters"))).toBe(false);
  });

  test("a deleted folder goes to the Trash and its documents' state is removed", async () => {
    const project = await openProject("paper");
    const folder = join(project.path, "documents", "old");
    await mkdir(folder);
    await writeFile(join(folder, "draft.scholarpen.json"), "[]");
    await mkdir(join(project.path, ".scholarpen", "collab", "old"), { recursive: true });

    await fileSystem.deleteFile(folder);

    expect(await exists(folder)).toBe(false);
    expect((await readdir(trashDir)).some(name => name.startsWith("old-"))).toBe(true);
    expect(await exists(join(project.path, ".scholarpen", "collab", "old"))).toBe(false);
  });

  test("a rename never replaces another file", async () => {
    const project = await openProject("paper");
    const documents = join(project.path, "documents");
    await writeFile(join(documents, "other.scholarpen.json"), "[1]");
    await expect(fileSystem.renameFile(join(documents, "paper.scholarpen.json"), "other")).rejects.toThrow("already exists");
    expect(await readFile(join(documents, "other.scholarpen.json"), "utf-8")).toBe("[1]");
    expect(await exists(join(documents, "paper.scholarpen.json"))).toBe(true);
  });
});
