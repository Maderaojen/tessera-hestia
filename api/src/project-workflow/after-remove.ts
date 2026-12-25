import { childEnv } from '../programs/child-env.js';
import { failureReason, runProgram } from '../programs/run-program.js';
import type { WorkflowReader } from './index.js';

// After Hestia removes one of a repo's ticket worktrees, the repo's own
// `worktree.afterRemove` (hestia.workflow.json, ADR 0098): what the repo
// keeps outside its checkouts for each one (a build cache in
// ~/Library/Caches, say) goes with it. The command comes only from the
// default branch's file (the one reader), runs in the repo's main folder —
// the removed worktree is gone — with HESTIA_REMOVED_WORKTREE naming it.
//
// Never holds up the removal: started after it, not awaited. One run per
// repo at a time; worktrees removed meanwhile (a sweep removes several)
// share one more run after it. A failure is logged with its code
// (worktree_after_remove_failed) and nothing else changes; the repo's own
// schedule is the second net (ADR 0098).
//
// The command is the repo's, not Hestia's: it never sees the API's login
// secrets (programs/child-env.ts), whatever env it is handed (Q-T1041).

/** The longest a run may take before it is stopped. */
export const AFTER_REMOVE_TIMEOUT_MS = 10 * 60_000;
/** The most of its output kept for the log. */
const OUTPUT_TAIL = 2000;

export type AfterRemoveRun = (command: string, cwd: string, env: NodeJS.ProcessEnv) => Promise<{ ok: true } | { ok: false; reason: string }>;

export type AfterRemoveLog = (line: string) => void;

export const runInShell: AfterRemoveRun = async (command, cwd, env) => {
  try {
    await runProgram('/bin/sh', ['-c', command], { cwd, env, timeoutMs: AFTER_REMOVE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: failureReason(error, OUTPUT_TAIL) };
  }
};

export type AfterRemove = {
  /** The worktree at `worktree` of the repo whose main folder is `repoRoot` was removed. Resolves once this run (or the one it joined) is over. */
  removed(repoRoot: string, worktree: string): Promise<void>;
};

export function afterRemove(deps: { workflows: WorkflowReader; run?: AfterRemoveRun; log?: AfterRemoveLog; env?: NodeJS.ProcessEnv }): AfterRemove {
  const run = deps.run ?? runInShell;
  const log = deps.log ?? ((line) => console.warn(line));
  const env = childEnv(deps.env);
  // Per repo: the last run queued (each starts once the one before it is
  // over), and the worktrees of the one not started yet.
  const tail = new Map<string, Promise<void>>();
  const pending = new Map<string, string[]>();

  async function once(repoRoot: string, worktrees: readonly string[]): Promise<void> {
    let command: string | undefined;
    try {
      command = (await deps.workflows(repoRoot)).workflow.worktree?.afterRemove;
    } catch (error) {
      log(`[worktree_after_remove_failed] ${repoRoot}: its workflow couldn't be read (${error instanceof Error ? error.message : String(error)})`);
      return;
    }
    if (!command) return;
    const result = await run(command, repoRoot, { ...env, HESTIA_REMOVED_WORKTREE: worktrees.at(-1)!, HESTIA_REMOVED_WORKTREES: worktrees.join('\n') })
      .catch((error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }));
    if (!result.ok) log(`[worktree_after_remove_failed] ${repoRoot}: \`${command}\` after removing ${worktrees.join(', ')}: ${result.reason}`);
  }

  function removed(repoRoot: string, worktree: string): Promise<void> {
    const batch = pending.get(repoRoot);
    if (batch) {
      batch.push(worktree);
      return tail.get(repoRoot)!;
    }
    const worktrees = [worktree];
    pending.set(repoRoot, worktrees);
    const done = (tail.get(repoRoot) ?? Promise.resolve()).then(() => {
      pending.delete(repoRoot);
      return once(repoRoot, worktrees);
    });
    tail.set(repoRoot, done);
    void done.then(() => { if (tail.get(repoRoot) === done) tail.delete(repoRoot); });
    return done;
  }

  return { removed };
}
