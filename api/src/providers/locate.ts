import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

// Recursively lists every file under `root` whose basename matches
// `predicate`. Codex's rollout files are found this way, by name under its
// sessions folder.
export async function walkFiles(root: string, predicate: (name: string) => boolean): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && predicate(e.name))
    .map((e) => path.join(e.parentPath, e.name));
}
