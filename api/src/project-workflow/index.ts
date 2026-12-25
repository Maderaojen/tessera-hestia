import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { REPO_LAND_SCRIPT, resolveWorkflow, WORKFLOW_FILE, WORKFLOW_FILE_MAX_BYTES, type ResolvedWorkflow, type WorkflowRepoTools } from '../contract/workflow.js';
import { commitOf, defaultBranch } from '../git/landing.js';
import { repoInfo } from '../git/repo-reader.js';
import { commonDirOf } from '../git/main-checkout.js';
import { git, GitError } from '../git/run.js';
import { findProgram } from '../programs/command-path.js';

// The one reader of a repo's own workflow (contract/workflow.ts): `hestia.workflow.json` as the repo's default
// branch has it, never a ticket branch's — a branch changing the file
// takes effect once merged, so a ticket can't lift its own gate, and who
// may change it is who may merge into main (ADR 0085). Read with git from
// any checkout of the repo (a ticket's worktree reads the same file as the
// main folder), cached by the commit the default branch is at.
//
// What the repo has without a file, or for a file naming no way to land
// (its own scripts/land.sh, the hosts' shared `land`), is looked at in the
// checkout of the folder asked about (a ticket's worktree: its own).
//
// Never runs what the file says: those are commands for the AI, in the
// ticket's worktree. Anything unreadable is the default workflow, with
// why (ResolvedWorkflow.problems), never a failure.

const executable = (file: string) => access(file, constants.X_OK).then(() => true, () => false);

/** The folders `land` is looked for in: PATH's, and ~/.local/bin, where the hosts install it (a service's PATH may lack it). */
export function landDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (env.HOME) dirs.push(path.join(env.HOME, '.local', 'bin'));
  return [...new Set(dirs)];
}

/** What the checkout at `top` has to land with: an executable scripts/land.sh, the shared `land`. */
export async function repoTools(top: string, env: NodeJS.ProcessEnv = process.env): Promise<WorkflowRepoTools> {
  const [landScript, landCommand] = await Promise.all([
    executable(path.join(top, REPO_LAND_SCRIPT)),
    findProgram('land', landDirs(env).join(path.delimiter)) !== null,
  ]);
  return { landScript, landCommand };
}

type FileRead = { json: unknown } | { unreadable: string } | null;

/** The default branch's commit and the file at it (null: no file); null for both when the repo has no default branch. */
async function readAtDefault(top: string): Promise<{ commit: string; read: () => Promise<FileRead> } | null> {
  const branch = await defaultBranch(top);
  if (!branch) return null;
  // The local branch first (the main folder only fast-forwards it), else origin's as last fetched.
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const commit = await commitOf(top, ref);
    if (!commit) continue;
    return {
      commit,
      read: async () => {
        const listed = (await git(top, ['ls-tree', '--name-only', commit, '--', WORKFLOW_FILE])).trim();
        if (!listed) return null;
        const size = Number((await git(top, ['cat-file', '-s', `${commit}:${WORKFLOW_FILE}`])).trim());
        if (!Number.isFinite(size) || size > WORKFLOW_FILE_MAX_BYTES) return { unreadable: `${WORKFLOW_FILE}: larger than ${WORKFLOW_FILE_MAX_BYTES} bytes` };
        const content = await git(top, ['show', `${commit}:${WORKFLOW_FILE}`]);
        try {
          return { json: JSON.parse(content) as unknown };
        } catch (error) {
          return { unreadable: `${WORKFLOW_FILE}: not JSON (${error instanceof Error ? error.message : String(error)})` };
        }
      },
    };
  }
  return null;
}

export type WorkflowReader = (folder: string) => Promise<ResolvedWorkflow>;

/**
 * A reader of the workflow in effect for the repo holding `folder`, with
 * its own cache (one per repo: the default branch's commit and what the
 * file said then). Not a repo: the default with no way to land.
 */
export function workflowReader(env: NodeJS.ProcessEnv = process.env): WorkflowReader {
  const cache = new Map<string, { commit: string; file: FileRead }>();
  return async (folder) => {
    // Asked for every ticket on each delivery poll (Q-T1063): where the
    // repo is and its default branch's commit come from the kept reads
    // (git/stamps.ts), so an unchanged repo starts no git.
    let top: string;
    try {
      const info = await repoInfo(folder);
      if (!info) return resolveWorkflow(null, { landScript: false, landCommand: false });
      top = info.toplevel;
    } catch (error) {
      if (error instanceof GitError) return resolveWorkflow(null, { landScript: false, landCommand: false });
      throw error;
    }
    const [tools, common, atDefault] = await Promise.all([
      repoTools(top, env),
      commonDirOf(top).then((dir) => dir ?? top),
      readAtDefault(top).catch(() => null),
    ]);
    if (!atDefault) return resolveWorkflow(null, tools);
    let file: FileRead;
    const known = cache.get(common);
    if (known && known.commit === atDefault.commit) file = known.file;
    else {
      try {
        file = await atDefault.read();
      } catch (error) {
        return resolveWorkflow({ unreadable: `${WORKFLOW_FILE}: git could not read it (${error instanceof Error ? error.message : String(error)})` }, tools);
      }
      cache.set(common, { commit: atDefault.commit, file });
    }
    return resolveWorkflow(file, tools);
  };
}
