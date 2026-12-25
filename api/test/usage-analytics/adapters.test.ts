import { afterEach, describe, expect, it } from 'vitest';
import { accountIdFor } from '../../src/accounts/ids.js';
import { __resetAccountSourcesForTests, registerAccountSource } from '../../src/accounts/registry.js';
import { discoverUsageSources } from '../../src/usage-analytics/adapters.js';
import { codexCliRuntime } from '../../src/runtimes/codex-cli.js';

afterEach(() => __resetAccountSourcesForTests());

describe('discoverUsageSources', () => {
  it("reads each source's accounts where their CLI keeps conversations", async () => {
    registerAccountSource({
      id: 'extra',
      list: async () => ({
        accounts: [
          { id: accountIdFor('extra', 'claude', 'work'), source: 'extra', provider: 'claude', name: 'work', home: '/h/work', conversationRoot: '/h/work/projects', runtimeId: 'claude-code', launchable: true, launchProfileId: 'x' },
          { id: accountIdFor('extra', 'codex', 'off'), source: 'extra', provider: 'codex', name: 'off', home: '/h/off', conversationRoot: null, runtimeId: null, launchable: false, launchProfileId: null },
        ],
        available: true, problem: null,
      }),
      command: async () => null,
    });
    const { sources, warnings } = await discoverUsageSources();
    expect(sources).toContainEqual({ id: 'extra:claude:work', accountId: 'extra:claude:work', label: 'claude · work', provider: 'claude', root: '/h/work/projects' });
    // Not said: where its runtime keeps them under an account's home.
    expect(sources).toContainEqual(expect.objectContaining({ id: 'extra:codex:off', root: '/h/off/sessions' }));
    expect(sources).toContainEqual(expect.objectContaining({ id: 'extra:codex:off:archive', root: '/h/off/archived_sessions' }));
    expect(sources).toContainEqual(expect.objectContaining({ id: 'native:codex:default', root: codexCliRuntime.nativeLocations().conversationRoot }));
    expect(warnings).not.toContain('account_discovery_incomplete');
  });

  it('says the accounts may be incomplete when a source could not answer', async () => {
    registerAccountSource({ id: 'extra', list: async () => ({ accounts: [], available: true, problem: { code: 'timeout' } }), command: async () => null });
    expect((await discoverUsageSources()).warnings).toContain('account_discovery_incomplete');
  });
});
