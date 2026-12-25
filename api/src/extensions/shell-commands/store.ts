import path from 'node:path';
import { jsonFileStore, type JsonFileStore } from '@maderaojen/json-file-store';
import { SHELL_RUN_ERRORS, SHELL_RUN_LIMITS, type ShellRun } from '../../contract/shellRuns.js';

// The runs, in a file of their own (shell-commands.json under the state
// folder), by session: taking the extension out leaves nothing of it in the
// sessions' records. Each conversation keeps its latest
// SHELL_RUN_LIMITS.runsPerConversation. `version` is the file's format; a
// run this build can't read is dropped.

export type ShellRunsFile = { version: 1; sessions: Record<string, ShellRun[]> };

/** Where the file is, in the state folder the host gives. */
export const shellRunsPath = (stateDir: string): string => path.join(stateDir, 'shell-commands.json');

const str = (value: unknown): value is string => typeof value === 'string';
const strOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

function decodeRun(value: unknown): ShellRun | null {
  if (typeof value !== 'object' || value === null) return null;
  const run = value as Record<string, unknown>;
  if (!str(run.id) || !str(run.conversationId) || !str(run.command) || !str(run.startedAt) || !strOrNull(run.endedAt)) return null;
  if (run.state !== 'running' && run.state !== 'done' && run.state !== 'failed') return null;
  if (!str(run.stdout) || !str(run.stderr) || !strOrNull(run.signal)) return null;
  if (!(run.exitCode === null || typeof run.exitCode === 'number')) return null;
  const error = run.error === null ? null : (SHELL_RUN_ERRORS as readonly unknown[]).includes(run.error) ? (run.error as ShellRun['error']) : null;
  return {
    id: run.id, conversationId: run.conversationId, command: run.command, startedAt: run.startedAt, endedAt: run.endedAt,
    state: run.state, exitCode: run.exitCode, signal: run.signal, stdout: run.stdout, stderr: run.stderr,
    ...(run.truncated === true ? { truncated: true as const } : {}), error,
  };
}

function decode(value: unknown): ShellRunsFile {
  const raw = typeof value === 'object' && value !== null ? (value as { sessions?: unknown }).sessions : undefined;
  const sessions: Record<string, ShellRun[]> = {};
  if (typeof raw === 'object' && raw !== null) {
    for (const [id, runs] of Object.entries(raw)) {
      if (!Array.isArray(runs)) continue;
      const kept = runs.map(decodeRun).filter((run): run is ShellRun => run !== null);
      if (kept.length) sessions[id] = kept;
    }
  }
  return { version: 1, sessions };
}

export function shellRunsStore(file: string): JsonFileStore<ShellRunsFile> {
  return jsonFileStore({ path: file, empty: () => ({ version: 1, sessions: {} }), decode });
}

/** `runs` with `run` put in (in place of the one of its id, else last), each conversation keeping its latest `keep`. */
export function withRun(runs: readonly ShellRun[], run: ShellRun, keep: number = SHELL_RUN_LIMITS.runsPerConversation): ShellRun[] {
  const at = runs.findIndex((other) => other.id === run.id);
  const next = at >= 0 ? runs.map((other, i) => (i === at ? run : other)) : [...runs, run];
  const seen = new Map<string, number>();
  const kept: ShellRun[] = [];
  for (let i = next.length - 1; i >= 0; i--) {
    const entry = next[i]!;
    const count = (seen.get(entry.conversationId) ?? 0) + 1;
    seen.set(entry.conversationId, count);
    if (count <= keep) kept.unshift(entry);
  }
  return kept;
}
