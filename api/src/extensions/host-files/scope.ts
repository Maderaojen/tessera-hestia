import { isWithinFolded } from '@maderaojen/fs-guard';

// Where the reads stay while 允許查看專案以外的檔案 is off: what the older endpoints read, as the
// host gives them (ModuleHost files.scopeRoots). Compared by realpath,
// folded. The folders are read again at most every few seconds: a
// session's take `git worktree list`.

const ROOTS_TTL_MS = 5000;

export type ProjectScope = {
  /** Whether `real` (a realpath) is in one of the folders. */
  contains(real: string): Promise<boolean>;
};

export function createProjectScope(read: () => Promise<readonly string[]>, now: () => number = Date.now): ProjectScope {
  let cached: { at: number; roots: Promise<readonly string[]> } | null = null;
  return {
    async contains(real) {
      if (!cached || now() - cached.at >= ROOTS_TTL_MS) {
        const roots = read();
        cached = { at: now(), roots };
        roots.catch(() => { if (cached?.roots === roots) cached = null; });
      }
      return (await cached.roots).some((root) => isWithinFolded(real, root));
    },
  };
}
