import type { AccountSource, SourceAccount, SourceListing } from '../../module-host/types.js';
import { fsChecks, janusAccount, validName, type FolderChecks, type JanusHost } from './account.js';
import { findJanus, isExecutable } from './bin.js';
import { accountsFromJanusList, joinLegacy, parseJanusProfiles } from './legacy.js';
import { janusManage } from './manage.js';
import { manageList, manageRow } from './protocol.js';
import { JanusRunError, runJanus, TIMEOUT_MS, type JanusErrorCode } from './run.js';

const codeOf = (error: unknown): Exclude<JanusErrorCode, 'not_found'> => (error instanceof JanusRunError ? error.code : 'command_failed');

/** `manage list` rows as accounts; a row that isn't one is left out. */
async function manageAccounts(rows: unknown[], executable: string, checks: FolderChecks, host: JanusHost): Promise<SourceAccount[]> {
  const accounts: SourceAccount[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const raw of rows) {
    const parsed = manageRow.safeParse(raw);
    if (!parsed.success || (parsed.data.source !== undefined && parsed.data.source !== 'janus') || !validName(parsed.data.name)) { rejected++; continue; }
    const row = parsed.data;
    const { account, rejected: bad } = await janusAccount({ ...row, state: row.state ?? 'ready' }, executable, checks, host);
    if (seen.has(account.id)) { rejected++; continue; }
    seen.add(account.id);
    accounts.push(account);
    if (bad) rejected++;
  }
  if (rejected) console.warn(`[janus] rejected entries: ${rejected}`);
  return accounts;
}

/** A Janus without `manage`: its two older readings. */
async function legacyListing(executable: string, checks: FolderChecks, timeoutMs: number, host: JanusHost): Promise<SourceListing> {
  const run = host.platform.run;
  const [paths, list] = await Promise.allSettled([runJanus(run, executable, ['paths', '--json'], timeoutMs), runJanus(run, executable, ['list', '--json'], timeoutMs)]);
  if (list.status === 'rejected') console.warn(`[janus] list failed: ${codeOf(list.reason)}`);
  const listed = list.status === 'fulfilled' ? accountsFromJanusList(list.value, executable, host) : [];
  if (paths.status === 'rejected' || !Array.isArray(paths.value)) {
    const code = paths.status === 'rejected' ? codeOf(paths.reason) : 'invalid_output';
    console.warn(`[janus] discovery failed: ${code}`);
    return { accounts: listed, available: true, problem: { code } };
  }
  const checked = await parseJanusProfiles(paths.value, executable, checks, host);
  if (checked.rejected) console.warn(`[janus] rejected entries: ${checked.rejected}`);
  return { accounts: joinLegacy(checked.accounts, listed), available: true, problem: null };
}

/**
 * Janus's accounts, read once: `manage list` (protocol 1) has them all.
 * A Janus that doesn't know `manage` (it exits with an error) is read the
 * older way (legacy.ts); one that answers it with anything else is a problem.
 */
export async function listJanusAccounts(host: JanusHost, executable: string, { checks = fsChecks, timeoutMs = TIMEOUT_MS }: { checks?: FolderChecks; timeoutMs?: number } = {}): Promise<SourceListing> {
  let answer: unknown;
  try {
    answer = await runJanus(host.platform.run, executable, ['manage', 'list'], timeoutMs);
  } catch (error) {
    if (error instanceof JanusRunError && error.code === 'command_failed') return legacyListing(executable, checks, timeoutMs, host);
    const code = codeOf(error);
    console.warn(`[janus] discovery failed: ${code}`);
    return { accounts: [], available: true, problem: { code } };
  }
  const list = manageList.safeParse(answer);
  if (!list.success) {
    console.warn('[janus] discovery failed: invalid_output');
    return { accounts: [], available: true, problem: { code: 'invalid_output' } };
  }
  return { accounts: await manageAccounts(list.data.profiles, executable, checks, host), available: true, problem: null };
}

export function createJanusSource(host: JanusHost, options: { timeoutMs?: number } = {}): AccountSource {
  return {
    id: 'janus',
    async list() {
      const executable = await findJanus(host.programs, host.paths.userBin);
      // Not installed here: no accounts, and nothing wrong (A5).
      if (!executable) return { accounts: [], available: false, problem: null };
      return listJanusAccounts(host, executable, options);
    },
    manage: janusManage(host),
    // The janus found now; a recorded path only when none is (it may be
    // a version an upgrade has since removed).
    async command({ name, snapshot }) {
      if (!validName(name)) return null;
      const executable = await findJanus(host.programs, host.paths.userBin) ?? (snapshot?.executable && await isExecutable(host.programs, snapshot.executable) ? snapshot.executable : null);
      return executable ? { argv: [executable, 'run', name], env: {}, unsetEnv: [] } : null;
    },
  };
}
