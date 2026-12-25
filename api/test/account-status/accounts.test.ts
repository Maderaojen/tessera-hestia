import { afterEach, describe, expect, it } from 'vitest';
import { commandOnPath, listAccounts, nativeAccounts, probePath } from '../../src/account-status/accounts.js';
import { accountIdFor } from '../../src/accounts/ids.js';
import { __resetAccountSourcesForTests, registerAccountSource } from '../../src/accounts/registry.js';

afterEach(() => __resetAccountSourcesForTests());

describe('listAccounts', () => {
  it('runs native accounts as the bare CLI with their home, keeping a parent CLAUDE_CONFIG_DIR out', async () => {
    const { accounts, janusAvailable } = await listAccounts();
    expect(accounts).toEqual(nativeAccounts());
    expect(janusAvailable).toBe(false);
    const codex = accounts.find((a) => a.id === 'native:codex:default')!;
    expect(codex).toMatchObject({ launch: ['codex'], env: { PATH: probePath(), CODEX_HOME: codex.home }, unsetEnv: [] });
    expect(accounts.find((a) => a.id === 'native:claude:default')!.unsetEnv).toEqual(['CLAUDE_CONFIG_DIR']);
  });

  it("runs a source's account the way the source says", async () => {
    registerAccountSource({
      id: 'extra',
      list: async () => ({ accounts: [{ id: accountIdFor('extra', 'claude', 'work'), source: 'extra', provider: 'claude', name: 'work', label: 'Work', home: '/h/work', conversationRoot: null, runtimeId: null, launchable: false, launchProfileId: null }], available: true, problem: null }),
      command: async ({ name }) => ({ argv: ['/bin/extra', 'run', name], env: {}, unsetEnv: [] }),
    });
    const { accounts, janusAvailable } = await listAccounts();
    expect(janusAvailable).toBe(true);
    expect(accounts.find((a) => a.source === 'extra')).toEqual({
      id: 'extra:claude:work', provider: 'claude', name: 'work', label: 'Work', source: 'extra', home: '/h/work',
      launch: ['/bin/extra', 'run', 'work'], env: expect.objectContaining({ PATH: probePath() }), unsetEnv: [],
    });
  });
});

describe('probePath', () => {
  it('extends a bare service PATH with ~/.local/bin and the running node\'s bin dir', async () => {
    const extended = probePath('/usr/bin:/bin', '/opt/nvm/v22/bin/node').split(':');
    expect(extended).toEqual(['/usr/bin', '/bin', expect.stringMatching(/\/\.local\/bin$/), '/opt/nvm/v22/bin']);
    expect(probePath('/opt/nvm/v22/bin:/bin', '/opt/nvm/v22/bin/node').split(':').filter((d) => d === '/opt/nvm/v22/bin')).toHaveLength(1);
    expect(await commandOnPath('node', '')).toBe(false);
    expect(await commandOnPath('node', probePath('', process.execPath))).toBe(true);
  });

  // A CLI installed beside node or in ~/.local/bin isn't 沒裝 for a service whose PATH is the bare default.
  it('looks on the probe path when none is given', async () => {
    const before = process.env.PATH;
    process.env.PATH = '';
    try {
      expect(await commandOnPath('node')).toBe(true);
    } finally {
      process.env.PATH = before;
    }
  });
});
