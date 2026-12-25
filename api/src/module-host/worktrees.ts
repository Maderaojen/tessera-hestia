import { stat } from 'node:fs/promises';
import { branchExists, commitLeftovers, freshBase } from '../git/worktree.js';
import { fetchDefault, pushBranch } from '../git/landing.js';
import { ensureWorkspace, planWorkspace, removeWorkspace, workLanding, workspaceState } from '../spawn/workspace.js';
import type { SpawnWorkspace } from '../contract/workspace.js';
import type { ModuleHost, ModuleWorktree } from './types.js';
import { workflowReader } from '../project-workflow/index.js';
import { afterRemove } from '../project-workflow/after-remove.js';
import { sweepRemovedWorktree } from '../host-load/worktree-leftovers.js';

// A ticket's own worktree (ADR 0078 §2, docs/specs/worktree-management.md
// 「工單的工作區」), made, read and removed the way a delegation's is
// (spawn/workspace.ts): the same folder beside the repo, the same checks
// before removing. The ledger module asks for it through ModuleHost.worktrees.
// A new one starts from origin's default branch, fetched then (freshBase,
// ADR 0090): not from the folder's checkout, which in a repo beside the app
// may be days behind. One already there is taken as it is, nothing fetched.

const exists = (target: string) => stat(target).then(() => true, () => false);

// A repo whose main checkout nobody pulls (the shared libs beside the app,
// ADR 0090) never learns its pull request merged on GitHub: only a fetch of
// origin's default branch tells it (landing.ts fetchDefault, nothing else
// moves). Asked only for a worktree with committed work not yet landed, at
// most once a minute per repo, so a sweep over many stays light.
export const FETCH_EVERY_MS = 60_000;
const fetchedAt = new Map<string, number>();

async function fetchedNow(repoRoot: string): Promise<boolean> {
  const last = fetchedAt.get(repoRoot);
  if (last !== undefined && Date.now() - last < FETCH_EVERY_MS) return false;
  fetchedAt.set(repoRoot, Date.now());
  return fetchDefault(repoRoot);
}

const workspaceOf = (worktree: ModuleWorktree): SpawnWorkspace => ({ isolation: 'worktree', ...worktree });

// Once removed, the repo's own `worktree.afterRemove` runs (ADR 0098):
// started, not awaited, so the removal never waits for it.
const afterRemoved = afterRemove({ workflows: workflowReader() });

export const moduleWorktrees: NonNullable<ModuleHost['worktrees']> = {
  async open(folder, { id, branch }) {
    const planned = await planWorkspace('ticket', { id, branch, parentCwd: folder, isolation: 'worktree' });
    if (planned.isolation !== 'worktree' || !planned.worktree || !planned.repoRoot || !planned.branch) return null;
    const fresh = !(await exists(planned.worktree)) && !(await branchExists(planned.repoRoot, planned.branch));
    const base = fresh ? await freshBase(planned.repoRoot) : null;
    const workspace = base ? { ...planned, baseCommit: base.commit } : planned;
    await ensureWorkspace(workspace);
    return {
      repoRoot: planned.repoRoot, path: planned.path, worktree: planned.worktree, branch: planned.branch, baseCommit: workspace.baseCommit,
      ...(base ? { base: base.from } : {}),
    };
  },
  async state(worktree) {
    if (!(await exists(worktree.worktree))) return { exists: false, clean: true, merged: false, fresh: false };
    const workspace = workspaceOf(worktree);
    const { clean, head } = await workspaceState(workspace);
    if (head === null || head === worktree.baseCommit) return { exists: true, clean, merged: false, fresh: head !== null };
    // Merged only with work of its own; moved onto main without a commit
    // is fresh, kept while its tickets are open (spawn/workspace.ts
    // workLanding, the rule delegations and branch lines share).
    let landing = await workLanding(workspace, head);
    if (!landing.merged && clean && landing.own && await fetchedNow(worktree.repoRoot)) landing = await workLanding(workspace, head);
    return { exists: true, clean, merged: landing.merged !== null, fresh: landing.fresh };
  },
  async remove(worktree, { deleteBranch }) {
    const result = await removeWorkspace(workspaceOf(worktree), { deleteBranch });
    if (result.ok) {
      void afterRemoved.removed(worktree.repoRoot, worktree.worktree);
      // What it left outside its folder: servers, processes, DerivedData, caches (tessera-fleet ADR 0015).
      void sweepRemovedWorktree(worktree.worktree);
    }
    return result.ok ? { ok: true, branchDeleted: result.branchDeleted } : { ok: false, code: result.code };
  },
  push: (worktree) => pushBranch(worktree.repoRoot, worktree.branch),
  async commitLeft(worktree, message) {
    try {
      return { ok: true, commit: await commitLeftovers(worktree.worktree, message) };
    } catch (err) {
      return { ok: false, message: (err instanceof Error ? err.message : String(err)).split('\n').find((line) => line.trim()) ?? '' };
    }
  },
};
