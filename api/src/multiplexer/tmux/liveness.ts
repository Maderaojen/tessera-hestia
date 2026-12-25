// Whether the CLI in a session's pane still runs (the tmux multiplexer,
// ADR 0079): tmux's name for the foreground command, and through a wrapper
// (npm's `node`) the pane's process tree; and the CLI's own pid.
import path from 'node:path';
import { oncePerPass } from '../../host-load/pass-snapshot.js';
import { hostPlatform, type ProcessEntry } from '../../host-platform/index.js';
import { SHELL_COMMANDS } from '../types.js';
import { foregroundCommand, readPane } from './panes.js';

export type PaneLiveness = 'alive' | 'dead' | 'unknown';

// The host's process table, once per poll pass (host-load/pass-snapshot.ts).
function processList(): Promise<ProcessEntry[]> {
  return oncePerPass('processes', () => hostPlatform().processes.list()) ?? hostPlatform().processes.list();
}
function descendantPids(rows: readonly ProcessEntry[], panePid: number): Set<number> {
  const descendants = new Set([panePid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (descendants.has(row.ppid) && !descendants.has(row.pid)) { descendants.add(row.pid); changed = true; }
    }
  }
  return descendants;
}

/** Return a unique CLI process owned by this pane; an ambiguous tree has no identity evidence. */
export async function getPaneRuntimePid(target: string, expected: { commands: string[]; wrappers: string[] }): Promise<number | null> {
  try {
    const { panePid } = await readPane(target);
    if (panePid === null) return null;
    const processes = await processList();
    const descendants = descendantPids(processes, panePid);
    const matches = processes.filter((row) => descendants.has(row.pid) && expected.commands.includes(row.comm));
    return matches.length === 1 ? matches[0]!.pid : null;
  } catch {
    return null;
  }
}

export function classifyPaneProcessTree(
  expected: { commands: string[]; wrappers: string[] },
  command: string | null,
  panePid: number | null,
  processes: readonly ProcessEntry[] | null,
): PaneLiveness {
  if (!command) return 'unknown';
  if (expected.commands.includes(command)) return 'alive';
  if (SHELL_COMMANDS.includes(command)) return 'dead';
  if (!expected.wrappers.includes(command) || panePid === null || processes === null) return 'unknown';
  const descendants = descendantPids(processes, panePid);
  const providerAlive = processes.some((row) => descendants.has(row.pid) && (
    expected.commands.includes(row.comm) || expected.commands.includes(path.basename(row.args.split(/\s+/, 1)[0] ?? ''))
  ));
  return providerAlive ? 'alive' : 'unknown';
}

export async function getPaneLiveness(target: string, expected: { commands: string[]; wrappers: string[] }): Promise<PaneLiveness> {
  const pane = await readPane(target).catch(() => null);
  const command = pane && await foregroundCommand(pane);
  // Only a wrapper needs the process tree; everything else is decided by
  // the command name alone, without listing every process.
  if (!pane || !command || !expected.wrappers.includes(command)) return classifyPaneProcessTree(expected, command, null, null);
  if (pane.panePid === null) return 'unknown';
  try {
    return classifyPaneProcessTree(expected, command, pane.panePid, await processList());
  } catch { return 'unknown'; }
}
