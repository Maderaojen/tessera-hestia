import { NATIVE_SOURCE } from './ids.js';
import { nativeSource } from './native.js';
import type { AccountCommand, AccountSource, SourceAccount } from './types.js';

// Every account source this backend has: the native one first, then those
// the loaded modules provide (HestiaModule.accountSources, registered by
// main.ts before anything reads accounts). One cached reading serves the
// launch options, the usage probes and usage analytics alike.

export const ACCOUNTS_TTL_MS = 60_000;

export type AccountDiscovery = {
  accounts: SourceAccount[];
  // Per registered source: whether it works on this host.
  sources: { id: string; available: boolean }[];
  // The sources that should have answered and couldn't.
  problems: { source: string; code: string }[];
  discoveredAt: string;
};

const extensions = new Map<string, AccountSource>();
let cache: { expiresAt: number; value: AccountDiscovery } | null = null;
let discovery: Promise<AccountDiscovery> | null = null;
// Bumped on every (un)registration and forced refresh, so a reading begun
// before one is never cached after it.
let generation = 0;

/** Adds an extension's source; returns the function that takes it out again. */
export function registerAccountSource(source: AccountSource): () => void {
  if (source.id === NATIVE_SOURCE || extensions.has(source.id)) throw new Error(`account source ${source.id} is already registered`);
  extensions.set(source.id, source);
  invalidateAccounts();
  return () => {
    if (extensions.get(source.id) !== source) return;
    extensions.delete(source.id);
    invalidateAccounts();
  };
}

export function accountSources(): AccountSource[] {
  return [nativeSource, ...extensions.values()];
}

export function accountSource(id: string): AccountSource | undefined {
  return id === NATIVE_SOURCE ? nativeSource : extensions.get(id);
}

/** The sources that can add accounts (account management uses them). */
export function manageableSources(): AccountSource[] {
  return [...extensions.values()].filter((source) => source.manage);
}

/** Drops the cached reading: the next one asks every source again. */
export function invalidateAccounts(): void {
  cache = null;
  discovery = null;
  generation++;
}

async function discover(): Promise<AccountDiscovery> {
  const discoveredAt = new Date().toISOString();
  // One source failing never hides the others' accounts.
  const listings = await Promise.all(accountSources().map(async (source) => {
    try { return { source, listing: await source.list() }; } catch (error) {
      console.warn(`[accounts] source ${source.id} failed: ${(error as Error).message}`);
      return { source, listing: { accounts: [], available: false, problem: { code: 'failed' } } };
    }
  }));
  const seen = new Set<string>();
  const accounts: SourceAccount[] = [];
  for (const { source, listing } of listings) {
    for (const account of listing.accounts) {
      // A source answers for its own accounts only.
      if (account.source !== source.id || seen.has(account.id)) continue;
      seen.add(account.id);
      accounts.push(account);
    }
  }
  return {
    accounts, discoveredAt,
    sources: listings.map(({ source, listing }) => ({ id: source.id, available: listing.available })),
    problems: listings.flatMap(({ source, listing }) => (listing.problem ? [{ source: source.id, code: listing.problem.code }] : [])),
  };
}

/** Every source's accounts, cached for ACCOUNTS_TTL_MS; callers at the same time share one reading. */
export async function listSourceAccounts(forceRefresh = false): Promise<AccountDiscovery> {
  if (forceRefresh) invalidateAccounts();
  if (cache && cache.expiresAt > Date.now()) return cache.value;
  if (!discovery) {
    const started = generation;
    const pending = discover();
    discovery = pending;
    void pending.then((value) => {
      if (generation !== started) return;
      cache = { value, expiresAt: Date.now() + ACCOUNTS_TTL_MS };
      discovery = null;
    }, () => { if (generation === started) discovery = null; });
  }
  return discovery;
}

export type AccountCommandResult =
  | { ok: true; command: AccountCommand }
  // The source isn't loaded (its extension was taken out) / it can't run the account.
  | { ok: false; code: 'account_source_unavailable' | 'account_unavailable' };

/**
 * How to run the CLI as an account a recorded launch names. The source
 * decides now (its program may have moved since); `snapshot` is what the
 * launch kept, for the source to fall back on.
 */
export async function accountCommand(ref: { source: string; provider: string; name: string; snapshot?: { executable?: string } }): Promise<AccountCommandResult> {
  const source = accountSource(ref.source);
  if (!source) return { ok: false, code: 'account_source_unavailable' };
  try {
    const command = await source.command({ provider: ref.provider, name: ref.name, ...(ref.snapshot ? { snapshot: ref.snapshot } : {}) });
    return command ? { ok: true, command } : { ok: false, code: 'account_unavailable' };
  } catch {
    return { ok: false, code: 'account_unavailable' };
  }
}

/**
 * The account command a recorded launch (a LaunchProfileSnapshot) runs
 * with: none for a native one, which runs its own executable; else its
 * source's, asked now.
 */
export async function snapshotAccountCommand(profile: {
  source: string; provider: string; profileName?: string; delegate: { kind: string; executable: string };
}): Promise<{ ok: true; command: AccountCommand | null } | Extract<AccountCommandResult, { ok: false }>> {
  if (profile.source === NATIVE_SOURCE) return { ok: true, command: null };
  // The delegate names the source again; anything else was never written.
  if (!profile.profileName || profile.delegate.kind !== profile.source) return { ok: false, code: 'account_unavailable' };
  return accountCommand({ source: profile.source, provider: profile.provider, name: profile.profileName, snapshot: { executable: profile.delegate.executable } });
}

export function __resetAccountSourcesForTests(): void {
  extensions.clear();
  invalidateAccounts();
}
