import { mkdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Returns `<project>/db`, creating it when needed but never the project folder
 * itself: a late call for a project that was renamed or moved to the Trash
 * must fail instead of bringing back an empty folder under its old name.
 */
export async function projectDbDir(projectPath: string): Promise<string> {
  const dir = join(projectPath, "db");
  await mkdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  return dir;
}
