import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { homedir } from "node:os";

export interface TrashOptions {
  /** The Trash folder on the home volume. */
  trashDir?: string;
  /** The command that moves a path to the Trash elsewhere; null skips it. */
  command?: string | null;
  /**
   * Where the path goes when neither works: by default the project's
   * `.scholarpen/trash/`; null makes it an error instead (a whole project
   * cannot be moved into itself).
   */
  fallbackDir?: string | null;
}

/**
 * Moves a file or folder to the macOS Trash. On the home volume (which includes
 * Google Drive and other cloud folders, where `/usr/bin/trash` can wait forever
 * on the file provider) it is renamed into `~/.Trash`; elsewhere `/usr/bin/trash`
 * gets 30 s. Failing both, it goes to the project's `.scholarpen/trash/`.
 */
export async function moveToTrash(path: string, project: string, options: TrashOptions = {}): Promise<void> {
  const { trashDir = join(homedir(), ".Trash"), command = "/usr/bin/trash" } = options;
  const fallbackDir = options.fallbackDir === undefined ? join(project, ".scholarpen", "trash") : options.fallbackDir;
  const name = `${basename(path)}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try { await rename(path, join(trashDir, name)); return; }
  catch (error) { if (!["EXDEV", "ENOENT", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
  if (command && existsSync(command)) {
    const child = Bun.spawn([command, path], { stdout: "ignore", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), 30_000);
    const code = await child.exited.finally(() => clearTimeout(timer));
    if (code === 0 && !existsSync(path)) return;
  }
  if (fallbackDir === null) throw new Error(`Could not move ${basename(path)} to the Trash.`);
  await mkdir(fallbackDir, { recursive: true });
  await rename(path, join(fallbackDir, name));
}
