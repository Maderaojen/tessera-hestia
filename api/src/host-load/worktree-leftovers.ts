import { findSweep, sweepWorktree, type QueueCommand, type SweepResult } from './tessera-queue.js';

// What a removed worktree left outside its folder (tessera-fleet ADR 0015,
// Hestia ticket Q-T1032): its dev servers (heavy-run serve), the test runs,
// builds and servers still running in it, Xcode's DerivedData for its
// workspace, a cache made for its checkout. tessera-fleet owns the
// environments, so it decides what that is: Hestia runs `heavy-run sweep
// --worktree <folder> --apply` once the worktree is removed (`fleet sweep`
// on a host with an older tessera-fleet). A host without either: nothing
// (its own daily sweep is the second net). Never holds up the
// removal (started, not awaited by the caller); a failure is logged with its
// code (worktree_sweep_failed) and nothing else changes. The sweep gets the
// API's environment without its login secrets (programs/child-env.ts, Q-T1041).
// The command line is tessera-queue.ts's (the adapter to its programs).

export type SweepRun = (sweep: QueueCommand, worktree: string) => Promise<SweepResult>;

/** Clears what `worktree` left behind; resolves once done (or skipped). Never throws. */
export async function sweepRemovedWorktree(
  worktree: string,
  deps: { sweep?: QueueCommand | null; run?: SweepRun; log?: (line: string) => void } = {},
): Promise<'swept' | 'skipped' | 'failed'> {
  const sweep = deps.sweep === undefined ? await findSweep() : deps.sweep;
  if (!sweep) return 'skipped';
  const result = await (deps.run ?? sweepWorktree)(sweep, worktree)
    .catch((error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }));
  if (result.ok) return 'swept';
  (deps.log ?? ((line) => console.warn(line)))(`[worktree_sweep_failed] ${worktree}: ${result.reason}`);
  return 'failed';
}
