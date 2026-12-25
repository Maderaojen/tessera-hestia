import { describe, expect, it, vi } from 'vitest';
import { AccountSourceError, type AccountSource, type ManageStatus, type SourceAccount } from '../../../src/accounts/types.js';
import { createProviderService, validateProfile } from '../../../src/extensions/provider-management/service.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import type { ProviderProfile } from '../../../src/contract/providers.js';

const native: ProviderProfile = { id: 'native:claude', accountId: 'native:claude:default', launchProfileId: 'native:claude', provider: 'claude', name: 'default', label: 'Claude', source: 'native', command: 'claude', installed: true, ready: true, commandReady: true, login: 'code' };
const account: SourceAccount = { id: 'extra:claude:work', source: 'extra', provider: 'claude', name: 'work', label: 'Work', home: '/h', conversationRoot: '/h/projects', runtimeId: 'claude-code', launchable: true, launchProfileId: 'extra:x', command: 'claude-work', ready: true };
const profileOf = (a: SourceAccount): ProviderProfile => ({ ...native, id: a.id, accountId: a.id, launchProfileId: a.launchProfileId, source: a.source, name: a.name, label: a.label ?? a.name });
const profile = profileOf(account);
const input = { provider: 'claude', name: 'claude-work', command: 'claude-work', label: '工作' };

function setup(status: ManageStatus = { state: 'ready', version: '0.2.0', canEnable: true }) {
  const manage = { status: vi.fn(async () => status), create: vi.fn(async () => account), enable: vi.fn(async () => undefined) };
  const source: AccountSource = { id: 'extra', list: async () => ({ accounts: [account], available: true, problem: null }), command: async () => null, manage };
  const found = { accounts: [account], problems: [] as { source: string; code: string }[] };
  const accounts = vi.fn(async () => found);
  const manageable = vi.fn(() => [source]);
  const changed = vi.fn(async () => undefined);
  const service = createProviderService({ native: async () => [native], accounts, manageable, profileOf, providers: [{ id: 'claude', label: 'Claude' }], changed, sourceErrorOf: createModuleHost().accounts.sourceErrorOf });
  return { manage, service, changed, found, manageable };
}

describe('provider management domain', () => {
  it('lists native accounts and every source account, and says accounts can be added', async () => {
    expect(await setup().service.catalog()).toEqual({
      janus: { state: 'compatible', version: '0.2.0', canInstall: true },
      multiAccount: { state: 'ready', canEnable: true },
      profiles: [native, profile],
      providers: [{ id: 'claude', label: 'Claude', installed: true, canCreate: true }],
    });
  });

  it('has only the native accounts, and nothing to enable, without a source that can add accounts', async () => {
    const { service, manageable, found } = setup();
    manageable.mockReturnValue([]);
    found.accounts = [];
    expect(await service.catalog()).toEqual({
      janus: { state: 'missing', version: null, canInstall: false },
      multiAccount: { state: 'unavailable', canEnable: false },
      profiles: [native],
      providers: [{ id: 'claude', label: 'Claude', installed: true, canCreate: false }],
    });
    await expect(service.create(input)).rejects.toThrow('multi_account_unavailable');
    await expect(service.install()).rejects.toThrow('install_unavailable');
  });

  it('offers to enable a source whose program is missing, in old and new words', async () => {
    const { service } = setup({ state: 'missing', version: null, canEnable: true });
    expect(await service.catalog()).toMatchObject({ janus: { state: 'missing', canInstall: true }, multiAccount: { state: 'available', canEnable: true } });
  });

  it.each([{ ...input, path: '/tmp/anything' }, { ...input, name: '../escape' }, { ...input, command: 'x;sh' }, { ...input, label: '\n' }])('refuses invalid or arbitrary launch inputs', (value) => {
    expect(() => validateProfile(value)).toThrow('invalid_request');
  });

  it('refreshes after create; refresh failure cannot misreport a successful write', async () => {
    const { service, changed } = setup(); changed.mockRejectedValue(new Error('refresh offline'));
    expect(await service.create(input)).toEqual(profile);
  });

  it("answers a source's refusal with its fixed code", async () => {
    const { service, manage } = setup();
    manage.create.mockRejectedValueOnce(new AccountSourceError('profile_exists', 'conflict'));
    await expect(service.create(input)).rejects.toMatchObject({ code: 'profile_exists', status: 409 });
    manage.create.mockRejectedValueOnce(new Error('/private/path in stderr'));
    await expect(service.create(input)).rejects.toMatchObject({ code: 'source_failed', status: 503 });
  });

  it('serializes writes and releases its guard on failure', async () => {
    const { manage, service } = setup();
    let release!: () => void;
    manage.create.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return account; });
    const first = service.create(input);
    await vi.waitFor(() => expect(release).toBeDefined());
    await expect(service.create(input)).rejects.toThrow('operation_busy');
    release(); await first;
    await expect(service.create(input)).resolves.toEqual(profile);
  });

  it('does not install over a ready source', async () => {
    const { service, manage } = setup(); await service.install(); expect(manage.enable).not.toHaveBeenCalled();
  });

  it('preserves native accounts when the source cannot be read', async () => {
    const { service, found } = setup();
    found.accounts = [];
    found.problems = [{ source: 'extra', code: 'timeout' }];
    expect(await service.catalog()).toMatchObject({ janus: { state: 'unavailable' }, multiAccount: { state: 'unavailable' }, profiles: [native] });
  });
});
