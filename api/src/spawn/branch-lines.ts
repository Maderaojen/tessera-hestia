import { realpath } from 'node:fs/promises';
import type { RepoBranchLine, RepoBranchLinesResponse } from '../contract/repo.js';
import { changedCount } from '../git/worktree.js';
import { commitOf, contains, defaultBranch } from '../git/landing.js';
import { commonDirOf } from '../git/main-checkout.js';
import { git } from '../git/run.js';
import * as registry from '../registry/index.js';
import { projectOf, spawned, spawnRoots, type Spawned } from './roots.js';
import { removalRefusal } from './workspace.js';

// The history's overview of a repo's delegations and branch lines
// (docs/specs/project-files-and-git.md 「歷史分頁的支線」, contract/repo.ts
// RepoBranchLine): which of the project's spawned sessions worked on a
// branch of this repo, how far that branch has got and where it stands.
// Everything comes from their records and git; nothing writes, and a
// commit nobody's record names belongs to no line.

export const MAX_BRANCH_LINES = 50;

// Where a repo keeps what its worktrees share (git/main-checkout.ts
// commonDirOf), real: it says whether two paths are the same repo.
async function commonDir(cwd: string): Promise<string | null> {
  const found = await commonDirOf(cwd);
  return found ? realpath(found).catch(() => null) : null;
}

async function exists(target: string): Promise<boolean> {
  return realpath(target).then(() => true, () => false);
}

async function branchTip(cwd: string, branch: string): Promise<string | null> {
  return (await commitOf(cwd, `refs/heads/${branch}`)) || null;
}

// `ancestor` is in `of`'s history (or is it); false for a commit the repo
// doesn't have (a record's, from before a rewrite).
async function isAncestor(cwd: string, ancestor: string, of: string): Promise<boolean> {
  // landing.ts keeps the answer for two commit ids: it never changes.
  return contains(cwd, of, ancestor).catch(() => false);
}

async function mergeBase(cwd: string, a: string, b: string): Promise<string | null> {
  return (await git(cwd, ['merge-base', a, b], { okExitCodes: [1] })).trim() || null;
}

// Its work's size: commits since `base`, and what they changed.
async function measure(cwd: string, base: string, tip: string): Promise<Pick<RepoBranchLine, 'ahead' | 'filesChanged' | 'additions' | 'deletions'>> {
  const [count, numstat] = await Promise.all([
    git(cwd, ['rev-list', '--count', `${base}..${tip}`]),
    git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '-M', `${base}...${tip}`]),
  ]);
  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;
  // -z numstat: "added\tdeleted\tpath\0", a rename "added\tdeleted\t\0from\0to\0".
  const fields = numstat.split('\0');
  for (let index = 0; index < fields.length; index += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(fields[index]!);
    if (!match) continue;
    filesChanged += 1;
    if (match[1] !== '-') additions += Number(match[1]);
    if (match[2] !== '-') deletions += Number(match[2]);
    if (match[3] === '') index += 2;
  }
  return { ahead: Number(count.trim()) || 0, filesChanged, additions, deletions };
}

/** The project's delegations and branch lines on the repo `rootReal` is in. */
export async function readBranchLines(projectId: string, rootReal: string): Promise<RepoBranchLinesResponse> {
  const repo = await commonDir(rootReal);
  const local = new Set((await git(rootReal, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean));
  const main = await defaultBranch(rootReal, local);
  const mainTip = main ? await branchTip(rootReal, main) : null;
  const readable = new Map((await spawnRoots(projectId)).map((root) => [`${root.kind}:${root.id}`, root.path]));

  const ours: Spawned[] = [];
  for (const entry of await spawned()) {
    if ((await projectOf(entry)) !== projectId || !entry.workspace.branch) continue;
    // Its repo: its worktree's while it's there, else the one it was cut from.
    const where = entry.workspace.worktree && !entry.removed && (await exists(entry.workspace.worktree))
      ? entry.workspace.worktree
      : entry.workspace.repoRoot;
    if (!where || !(await exists(where)) || (await commonDir(where)) !== repo) continue;
    ours.push(entry);
  }

  const lines = await Promise.all(ours.map(async (entry): Promise<RepoBranchLine> => {
    const { workspace } = entry;
    const branch = workspace.branch!;
    const tip = local.has(branch) ? await branchTip(rootReal, branch) : null;
    const merged = tip && mainTip ? await isAncestor(rootReal, tip, mainTip) : null;
    // Its own work: since it met the default branch; merged, that is its
    // tip, so since it was cut instead.
    let base: string | null = null;
    if (tip) {
      const cut = workspace.baseCommit && (await isAncestor(rootReal, workspace.baseCommit, tip)) ? workspace.baseCommit : null;
      base = merged ? cut : (mainTip ? await mergeBase(rootReal, mainTip, tip) : null) ?? cut;
    }
    const size = tip && base ? await measure(rootReal, base, tip) : { ahead: null, filesChanged: null, additions: null, deletions: null };

    let worktree: RepoBranchLine['worktree'] = null;
    if (workspace.worktree && !entry.removed) {
      const there = await exists(workspace.worktree);
      worktree = {
        path: workspace.path,
        exists: there,
        root: readable.get(`${entry.kind}:${entry.id}`) ?? null,
        changedCount: there ? await changedCount(workspace.worktree).catch(() => null) : null,
        cleanupBlocked: entry.ended && there
          ? await removalRefusal(workspace, { deleteBranch: entry.kind === 'fork' }).then((refusal) => refusal?.code ?? null, () => null)
          : null,
      };
    }

    const session = entry.sessionId ? await registry.getSessionRecord(entry.sessionId) : undefined;
    return {
      kind: entry.kind,
      id: entry.id,
      title: entry.title,
      status: entry.status,
      ended: entry.ended,
      sessionId: entry.sessionId,
      originSessionId: entry.sessionIds[1] ?? null,
      provider: session?.provider ?? null,
      runtimeId: session?.runtimeId ?? null,
      branch,
      tip,
      base,
      ...size,
      merged,
      worktree,
    };
  }));

  // Still going first, then the ended with a branch, then the gone.
  const rank = (line: RepoBranchLine) => (!line.ended ? 0 : line.tip ? 1 : 2);
  const sorted = lines.map((line, index) => ({ line, index })).sort((a, b) => rank(a.line) - rank(b.line) || a.index - b.index).map(({ line }) => line);
  return { defaultBranch: main, lines: sorted.slice(0, MAX_BRANCH_LINES), truncated: sorted.length > MAX_BRANCH_LINES };
}
