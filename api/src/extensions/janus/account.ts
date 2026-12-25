import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ModuleHost, SourceAccount } from '../../module-host/types.js';
import { hestiaProvider } from './protocol.js';

// One Janus account as the core sees it, from whichever reading had it.

/** What of the module host Janus uses (ADR 0070): the account ids, the runtimes, its paths and running programs. */
export type JanusHost = Pick<ModuleHost, 'accounts' | 'runtimes' | 'paths' | 'programs' | 'platform'>;

export const JANUS_PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/;

export type JanusRow = {
  provider: string; name: string; home: string; state: string;
  label?: string; conversation_root?: string; command?: string; commandReady?: boolean; installed?: boolean;
};

export type FolderChecks = {
  canonicalize: (value: string) => Promise<string>;
  isReadableDirectory: (value: string) => Promise<boolean>;
};

export const fsChecks: FolderChecks = {
  canonicalize: async (value) => realpath(value),
  isReadableDirectory: async (value) => {
    try {
      if (!(await stat(value)).isDirectory()) return false;
      await access(value, 4);
      return true;
    } catch {
      return false;
    }
  },
};

/** Whether a row's name is one `janus run` takes as a name (never an option). */
export function validName(name: string): boolean {
  return JANUS_PROFILE_NAME.test(name) && name.trim() === name && name.length <= 200;
}

/**
 * The account, launchable only when it is ready, a runtime here runs its
 * provider in an account home, and its home and conversation folder are
 * readable directories where that runtime expects them. `rejected`: a
 * ready, supported account whose folders didn't check out.
 */
export async function janusAccount(janusRow: JanusRow, executable: string, checks: FolderChecks, host: JanusHost): Promise<{ account: SourceAccount; rejected: boolean }> {
  const row = { ...janusRow, provider: hestiaProvider(janusRow.provider) };
  const label = typeof row.label === 'string' && row.label.trim() && row.label.length <= 80 ? row.label : undefined;
  const account: SourceAccount = {
    id: host.accounts.accountId('janus', row.provider, row.name), source: 'janus', provider: row.provider, name: row.name, ...(label ? { label } : {}),
    home: row.home, conversationRoot: row.conversation_root ?? null, runtimeId: null, launchable: false, launchProfileId: null, executable,
    ...(row.command ? { command: row.command } : {}), ...(row.commandReady !== undefined ? { commandReady: row.commandReady } : {}),
    ready: row.state === 'ready', ...(row.installed !== undefined ? { installed: row.installed } : {}),
  };
  const runtime = host.runtimes.accountHome(row.provider);
  if (row.state !== 'ready' || !runtime || row.conversation_root === undefined) return { account, rejected: false };
  try {
    if (!path.isAbsolute(row.home) || !path.isAbsolute(row.conversation_root)) return { account, rejected: true };
    const home = await checks.canonicalize(row.home);
    const root = await checks.canonicalize(row.conversation_root);
    if (!(await checks.isReadableDirectory(home)) || !(await checks.isReadableDirectory(root))) return { account, rejected: true };
    const expected = await checks.canonicalize(path.join(home, runtime.conversationSubdir));
    if (root !== expected || path.relative(home, root).startsWith('..')) return { account, rejected: true };
    return {
      account: { ...account, home, conversationRoot: root, runtimeId: runtime.runtimeId, launchable: true, launchProfileId: host.accounts.launchProfileId('janus', row.provider, row.name) },
      rejected: false,
    };
  } catch {
    return { account, rejected: true };
  }
}
