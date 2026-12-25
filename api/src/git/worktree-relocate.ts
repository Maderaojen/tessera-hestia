import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { git, GitError } from './run.js';
import { listWorktrees } from './worktree.js';

// git's own paths after a folder moved (ADR
// 0102): a repo's main checkout and each linked worktree point at each
// other by absolute path (<main>/.git/worktrees/<name>/gitdir one way, the
// worktree's .git file the other). Moving either breaks the link until
// `git worktree repair` writes them again — run from the main checkout,
// naming its worktrees where they are now, or from inside a moved linked
// worktree.
//
// Looked for at the moved folder and the folders right inside it (a folder
// of worktrees, a folder of repos); deeper checkouts aren't searched.
// Counted: the linked worktrees whose links are written again.

type Checkout = { dir: string; linked: boolean };

async function checkoutAt(dir: string): Promise<Checkout | null> {
  const info = await lstat(path.join(dir, '.git')).catch(() => null);
  if (!info) return null;
  return info.isDirectory() ? { dir, linked: false } : info.isFile() ? { dir, linked: true } : null;
}

/** The checkouts at `folder` and right inside it. */
async function checkoutsIn(folder: string): Promise<Checkout[]> {
  const found: Checkout[] = [];
  const own = await checkoutAt(folder);
  if (own) found.push(own);
  const children = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    if (!child.isDirectory() || child.name === '.git' || child.name === 'node_modules') continue;
    const inside = await checkoutAt(path.join(folder, child.name));
    if (inside) found.push(inside);
  }
  return found;
}

const exists = (target: string) => lstat(target).then(() => true, () => false);

/**
 * Repairs the links of every checkout the move touched; `write` false only
 * counts. `move.from`/`move.to`: where the folder was and is to be — it is
 * looked at where it is now (from before a move, to after one or for a
 * relink).
 */
export async function relocateWorktrees(map: (p: string) => string | null, write: boolean, move: { from: string; to: string }): Promise<number> {
  const folder = write || !(await exists(move.from)) ? move.to : move.from;
  const touched = new Set<string>();
  const failures: unknown[] = [];
  for (const checkout of await checkoutsIn(folder)) {
    try {
      if (checkout.linked) {
        // Its main checkout's record of it names where it was.
        const at = write ? checkout.dir : (map(checkout.dir) ?? checkout.dir);
        touched.add(at);
        if (write) await git(checkout.dir, ['worktree', 'repair']);
        continue;
      }
      const linked = (await listWorktrees(checkout.dir)).slice(1).filter((entry) => !entry.bare);
      if (linked.length === 0) continue;
      // The worktrees as they are now: those that were inside the moved folder moved with it.
      const now = linked.map((entry) => map(entry.path) ?? entry.path);
      for (const at of now) touched.add(at);
      if (write) {
        const there = (await Promise.all(now.map(async (at) => ((await exists(at)) ? at : null)))).filter((at): at is string => at !== null);
        await git(checkout.dir, ['worktree', 'repair', ...there]);
      }
    } catch (error) {
      if (error instanceof GitError && error.kind === 'not_repo') continue;
      failures.push(error);
    }
  }
  if (failures.length > 0) throw Object.assign(new Error(`git worktree repair failed in ${failures.length} checkout(s)`), { code: 'git_failed', cause: failures[0] });
  return touched.size;
}
