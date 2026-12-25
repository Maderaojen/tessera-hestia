import { randomUUID } from 'node:crypto';
import type { JsonFileStore } from '@maderaojen/json-file-store';
import { SHELL_RUN_LIMITS, type ShellRun } from '../../contract/shellRuns.js';
import { createShellRunner, type RunEnvironment } from './runner.js';
import { withRun, type ShellRunsFile } from './store.js';

// The runs as the module keeps them: started by the runner, written to the
// file in the order they change (one write at a time, each on the file the
// last one left), and told to whoever listens (the live stream).

export type ShellRunsDeps = {
  store: JsonFileStore<ShellRunsFile>;
  now?: () => Date;
  timeoutMs?: number;
  killGraceMs?: number;
  streamBytes?: number;
  progressMs?: number;
};

type Listener = (sessionId: string, run: ShellRun) => void;

export function createShellRuns(deps: ShellRunsDeps) {
  const now = deps.now ?? (() => new Date());
  const listeners = new Set<Listener>();
  // The runs going now, by id: a restart's clean-up leaves them be.
  const live = new Set<string>();
  let writes: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writes.then(work, work);
    writes = next.catch(() => undefined);
    return next;
  };

  function changed(sessionId: string, run: ShellRun): void {
    const begins = run.state === 'running' && !live.has(run.id);
    if (run.state === 'running') live.add(run.id);
    else live.delete(run.id);
    for (const listener of listeners) listener(sessionId, run);
    // The output while it runs is only told; the file gets its start and its end.
    if (run.state === 'running' && !begins) return;
    void serially(async () => {
      const file = await deps.store.load();
      await deps.store.save({ version: 1, sessions: { ...file.sessions, [sessionId]: withRun(file.sessions[sessionId] ?? [], run) } });
    }).catch((err: unknown) => console.error('[shell-commands] could not save a run', err));
  }

  const runner = createShellRunner({
    now,
    newId: randomUUID,
    timeoutMs: deps.timeoutMs ?? SHELL_RUN_LIMITS.timeoutMs,
    killGraceMs: deps.killGraceMs ?? SHELL_RUN_LIMITS.killGraceMs,
    streamBytes: deps.streamBytes ?? SHELL_RUN_LIMITS.streamBytes,
    progressMs: deps.progressMs,
    onChange: changed,
  });

  return {
    /** Starts a `!` command (without its `!`) for a session's conversation; the run as it begins, or as it failed. */
    start(sessionId: string, conversationId: string, command: string, environment: () => Promise<RunEnvironment>): Promise<ShellRun> {
      return runner.start(sessionId, conversationId, command, environment);
    },
    /** A session's runs, oldest first. */
    list(sessionId: string): Promise<ShellRun[]> {
      return serially(async () => (await deps.store.load()).sessions[sessionId] ?? []);
    },
    /** At start-up: runs a restart cut off are failed as interrupted, and those of sessions gone for good dropped. */
    recover(sessionExists: (id: string) => Promise<boolean>): Promise<void> {
      return serially(async () => {
        const file = await deps.store.load();
        const at = now().toISOString();
        let changed = false;
        const sessions: Record<string, ShellRun[]> = {};
        for (const [id, runs] of Object.entries(file.sessions)) {
          if (!(await sessionExists(id))) {
            changed = true;
            continue;
          }
          sessions[id] = runs.map((run) => {
            if (run.state !== 'running' || live.has(run.id)) return run;
            changed = true;
            return { ...run, state: 'failed', endedAt: at, error: 'interrupted' };
          });
        }
        if (changed) await deps.store.save({ version: 1, sessions });
      });
    },
    /** Calls `listener` with every run as it changes, until the returned function is called. */
    onChanged(listener: Listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Every write asked for so far, done (tests). */
    settled: (): Promise<unknown> => serially(async () => undefined),
  };
}

export type ShellRuns = ReturnType<typeof createShellRuns>;
