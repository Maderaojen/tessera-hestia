import { normalizeGitRemote } from '../contract/gitRemote.js';
import type { RepoIdentity } from '../contract/repoIdentity.js';
import { readRemotes } from './repo-reader.js';
import { git } from './run.js';

// Which repository a folder's checkout is, the same on every host
// (contract/repoIdentity.ts): its first commit and its normalized remote.
// Null when either can't be told for sure — no repo or commit, a shallow
// clone (its "first" commit is only where the clone was cut), no remote or
// one that is a local path, several remotes and none called origin — so
// two projects are never taken for one on half an answer.

export async function repoIdentity(folder: string): Promise<RepoIdentity | null> {
  try {
    const remotes = await readRemotes(folder);
    const named = remotes?.find((one) => one.name === 'origin') ?? (remotes?.length === 1 ? remotes[0] : undefined);
    const remote = named ? normalizeGitRemote(named.url) : null;
    if (!remote) return null;
    if ((await git(folder, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') return null;
    // Along the first parents: one root, whatever other histories were merged in.
    const roots = (await git(folder, ['rev-list', '--first-parent', '--max-parents=0', 'HEAD'])).split('\n').filter(Boolean);
    return roots.length === 1 ? { rootCommit: roots[0]!, remote } : null;
  } catch (error) {
    console.warn(`[git] repo_identity_unreadable: ${folder}`, error instanceof Error ? error.message : error);
    return null;
  }
}
