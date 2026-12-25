import type { SourceAccount } from '../../module-host/types.js';
import { janusAccount, validName, type FolderChecks, type JanusHost, type JanusRow } from './account.js';
import { hestiaProvider } from './protocol.js';

// A Janus older than the `manage` protocol: `paths --json` has the
// accounts that can run (with their conversation folders), `list --json`
// every account with its terminal command. Read the way Hestia always has.

export type JanusDescriptor = { provider: string; name: string; state: string; label?: string; home: string; conversation_root: string };

/** `paths --json` rows as accounts: launchable only when ready, supported and their folders check out. */
export async function parseJanusProfiles(input: unknown, executable: string, checks: FolderChecks, host: JanusHost): Promise<{
  accounts: SourceAccount[]; records: JanusDescriptor[]; rejected: number;
}> {
  if (!Array.isArray(input)) return { accounts: [], records: [], rejected: 1 };
  const accounts: SourceAccount[] = [];
  const records: JanusDescriptor[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') { rejected++; continue; }
    const item = raw as Record<string, unknown>;
    const { provider, name, home, conversation_root: conversationRoot } = item;
    const rawState = item.state;
    if (typeof provider !== 'string' || typeof name !== 'string' || typeof home !== 'string' || typeof conversationRoot !== 'string'
      || (rawState !== undefined && typeof rawState !== 'string') || (item.source !== undefined && item.source !== 'janus')) {
      rejected++; continue;
    }
    // Janus `paths --json` intentionally omits source/state; its rows are
    // registered profiles. Readiness is then established by validating the
    // actual home and provider conversation root. If a future API
    // supplies state, only an explicit `ready` row may become launchable.
    const state = typeof rawState === 'string' ? rawState : 'ready';
    if (!validName(name)) { rejected++; continue; }
    const key = JSON.stringify([provider, name]);
    if (seen.has(key)) { rejected++; continue; }
    seen.add(key);
    const row: JanusRow = { provider, name, state, home, conversation_root: conversationRoot, ...(typeof item.label === 'string' ? { label: item.label } : {}) };
    const { account, rejected: bad } = await janusAccount(row, executable, checks, host);
    records.push({ provider, name, state, ...(account.label ? { label: account.label } : {}), home, conversation_root: conversationRoot });
    accounts.push(account);
    if (bad) rejected++;
  }
  return { accounts, records, rejected };
}

type ListRow = { source?: unknown; name?: unknown; label?: unknown; provider?: unknown; command?: unknown; home?: unknown; state?: unknown; conversation_root?: unknown };

/** `list --json` rows that are Janus's own accounts (its native rows are the core's). */
export function accountsFromJanusList(rows: unknown, executable: string, host: JanusHost): SourceAccount[] {
  if (!Array.isArray(rows)) return [];
  const accounts: SourceAccount[] = [];
  const seen = new Set<string>();
  for (const raw of rows as ListRow[]) {
    if (!raw || typeof raw !== 'object' || raw.source === 'native') continue;
    const { name, home } = raw;
    if (typeof name !== 'string' || typeof raw.provider !== 'string' || typeof home !== 'string') continue;
    const provider = hestiaProvider(raw.provider);
    const id = host.accounts.accountId('janus', provider, name);
    if (seen.has(id)) continue;
    seen.add(id);
    accounts.push({
      id, source: 'janus', provider, name, ...(typeof raw.label === 'string' ? { label: raw.label } : {}), home,
      conversationRoot: typeof raw.conversation_root === 'string' ? raw.conversation_root : null,
      runtimeId: null, launchable: false, launchProfileId: null, executable,
      ...(typeof raw.command === 'string' && raw.command ? { command: raw.command } : {}),
    });
  }
  return accounts;
}

/** Both readings joined: every listed account, launchable where `paths` checked it out. */
export function joinLegacy(paths: SourceAccount[], listed: SourceAccount[]): SourceAccount[] {
  const accounts = new Map(listed.map((account) => [account.id, account]));
  for (const account of paths) {
    const known = accounts.get(account.id);
    const label = account.label ?? known?.label;
    accounts.set(account.id, { ...known, ...account, ...(known?.command ? { command: known.command } : {}), ...(label ? { label } : {}) });
  }
  return [...accounts.values()];
}
