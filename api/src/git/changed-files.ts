import { git, GitError } from './run.js';
import { COMMIT_SHA } from '../contract/commits.js';

// The files some commits changed, for the ledger's rules written
// (ModuleHost.git.changedFiles):
// `git diff-tree` of each (its first parent; `--root` so a first commit
// lists its files), paths from the repository's root, each once. A commit
// git doesn't know (another clone's, a typo) is left out; a folder in no
// work tree is null.

const MAX_COMMITS = 20;

export async function changedFilesOf(folder: string, commits: readonly string[]): Promise<string[] | null> {
  const files = new Set<string>();
  for (const sha of [...new Set(commits)].filter((each) => COMMIT_SHA.test(each)).slice(0, MAX_COMMITS)) {
    try {
      const out = await git(folder, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '-z', sha]);
      for (const file of out.split('\0')) if (file) files.add(file);
    } catch (error) {
      if (error instanceof GitError && error.kind === 'not_repo') return null;
    }
  }
  return [...files];
}
