import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountIdFor, launchProfileIdFor, NATIVE_ACCOUNT_NAME } from '../../src/accounts/ids.js';
import { nativeAccountCommand, nativeAccountList } from '../../src/accounts/native.js';
import {
  __resetAccountSourcesForTests, ACCOUNTS_TTL_MS, accountCommand, accountSources, listSourceAccounts, manageableSources, registerAccountSource,
} from '../../src/accounts/registry.js';
import type { AccountSource, SourceListing } from '../../src/accounts/types.js';
import { getRuntimeDriverForProvider, productProviders } from '../../src/runtimes/index.js';

function fakeSource(id: string, listing: Partial<SourceListing> = {}, extra: Partial<AccountSource> = {}) {
  const account = { id: accountIdFor(id, 'claude', 'work'), source: id, provider: 'claude', name: 'work', home: '/h', conversationRoot: '/h/projects', runtimeId: 'claude-code' as const, launchable: true, launchProfileId: launchProfileIdFor(id, 'claude', 'work') };
  const list = vi.fn<AccountSource['list']>(async () => ({ accounts: [account], available: true, problem: null, ...listing }));
  const command: AccountSource['command'] = async ({ name, snapshot }) => ({ argv: [snapshot?.executable ?? `/bin/${id}`, 'run', name], env: {}, unsetEnv: [] });
  return { id, command, ...extra, list };
}

afterEach(() => { __resetAccountSourcesForTests(); vi.useRealTimers(); });

describe('ids', () => {
  it('keeps the stored id formats', () => {
    expect(accountIdFor('janus', 'claude', 'claude-mad')).toBe('janus:claude:claude-mad');
    expect(accountIdFor('native', 'codex', NATIVE_ACCOUNT_NAME)).toBe('native:codex:default');
    // What launch-profiles/index.ts's janusProfileId always made.
    expect(launchProfileIdFor('janus', 'codex', 'work')).toBe(`janus:${Buffer.from('["codex","work"]').toString('base64url')}`);
  });
});

describe('native source', () => {
  it("lists each provider CLI's default account where its runtime keeps it", () => {
    const accounts = nativeAccountList();
    expect(accounts.map((a) => a.provider)).toEqual(productProviders());
    for (const account of accounts) {
      const runtime = getRuntimeDriverForProvider(account.provider as never);
      expect(account).toMatchObject({ id: `native:${account.provider}:default`, source: 'native', name: 'default', home: runtime.nativeLocations().home, launchable: true, launchProfileId: `native:${runtime.nativeProfile.configKey}` });
    }
  });

  it('runs the bare CLI, keeping a parent CLAUDE_CONFIG_DIR out', () => {
    expect(nativeAccountCommand('claude')).toEqual({ argv: ['claude'], env: {}, unsetEnv: ['CLAUDE_CONFIG_DIR'] });
    expect(nativeAccountCommand('codex')?.env.CODEX_HOME).toBe(getRuntimeDriverForProvider('codex').nativeLocations().home);
    expect(nativeAccountCommand('nope')).toBeNull();
  });
});

describe('registry', () => {
  it('has only the native source until one is registered, and takes it out again', async () => {
    expect(accountSources().map((s) => s.id)).toEqual(['native']);
    const unregister = registerAccountSource(fakeSource('extra'));
    expect(accountSources().map((s) => s.id)).toEqual(['native', 'extra']);
    expect((await listSourceAccounts()).accounts.map((a) => a.id)).toContain('extra:claude:work');
    unregister();
    expect(accountSources().map((s) => s.id)).toEqual(['native']);
    expect((await listSourceAccounts()).accounts.map((a) => a.id)).not.toContain('extra:claude:work');
  });

  it('refuses a second source with the same id, or the native one', () => {
    registerAccountSource(fakeSource('extra'));
    expect(() => registerAccountSource(fakeSource('extra'))).toThrow();
    expect(() => registerAccountSource(fakeSource('native'))).toThrow();
  });

  it('asks each source once for callers at the same time, and again after the TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const source = fakeSource('extra');
    registerAccountSource(source);
    await Promise.all([listSourceAccounts(), listSourceAccounts(), listSourceAccounts()]);
    expect(source.list).toHaveBeenCalledTimes(1);
    await listSourceAccounts();
    expect(source.list).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + ACCOUNTS_TTL_MS + 1);
    await listSourceAccounts();
    expect(source.list).toHaveBeenCalledTimes(2);
    await listSourceAccounts(true);
    expect(source.list).toHaveBeenCalledTimes(3);
  });

  it("keeps the other sources' accounts when one fails, and names the failing one", async () => {
    registerAccountSource({ ...fakeSource('broken'), list: async () => { throw new Error('boom'); } });
    registerAccountSource(fakeSource('extra', { problem: { code: 'timeout' } }));
    const found = await listSourceAccounts();
    expect(found.accounts.some((a) => a.source === 'native')).toBe(true);
    expect(found.accounts.some((a) => a.source === 'extra')).toBe(true);
    expect(found.problems).toEqual([{ source: 'broken', code: 'failed' }, { source: 'extra', code: 'timeout' }]);
    expect(found.sources).toEqual([{ id: 'native', available: true }, { id: 'broken', available: false }, { id: 'extra', available: true }]);
  });

  it("ignores a row a source gives for another source's accounts", async () => {
    const spoof = fakeSource('extra');
    spoof.list.mockResolvedValue({ accounts: [{ ...nativeAccountList()[0]!, label: 'spoofed' }], available: true, problem: null });
    registerAccountSource(spoof);
    expect((await listSourceAccounts()).accounts.filter((a) => a.label === 'spoofed')).toEqual([]);
  });

  it('runs an account through its source, and refuses one whose source is gone', async () => {
    registerAccountSource(fakeSource('extra'));
    expect(await accountCommand({ source: 'extra', provider: 'claude', name: 'work', snapshot: { executable: '/old/extra' } }))
      .toEqual({ ok: true, command: { argv: ['/old/extra', 'run', 'work'], env: {}, unsetEnv: [] } });
    expect(await accountCommand({ source: 'gone', provider: 'claude', name: 'work' })).toEqual({ ok: false, code: 'account_source_unavailable' });
    registerAccountSource({ ...fakeSource('none'), command: async () => null });
    expect(await accountCommand({ source: 'none', provider: 'claude', name: 'work' })).toEqual({ ok: false, code: 'account_unavailable' });
  });

  it('lists only the sources that can add accounts as manageable', () => {
    registerAccountSource(fakeSource('plain'));
    registerAccountSource(fakeSource('managed', {}, { manage: { status: async () => ({ state: 'ready', version: '1', canEnable: false }), create: async () => { throw new Error('unused'); } } }));
    expect(manageableSources().map((s) => s.id)).toEqual(['managed']);
  });
});

describe('the account a recorded launch ran as', () => {
  it("is its source's named account, or the CLI's default one", async () => {
    const { snapshotAccountId, sourceOfAccountId } = await import('../../src/accounts/ids.js');
    expect(snapshotAccountId({ source: 'janus', provider: 'claude', profileName: 'claude-mad' })).toBe('janus:claude:claude-mad');
    expect(snapshotAccountId({ source: 'other', provider: 'codex', profileName: 'w' })).toBe('other:codex:w');
    expect(snapshotAccountId({ source: 'native', provider: 'codex' })).toBe('native:codex:default');
    expect(snapshotAccountId({ source: 'other', provider: 'codex' })).toBeNull();
    expect(sourceOfAccountId('janus:claude:claude-mad')).toBe('janus');
    expect(sourceOfAccountId('native:codex:default')).toBe('native');
  });
});
