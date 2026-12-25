import { describe, expect, it } from 'vitest';
import { shellEnvironment } from '../src/runtimes/launch.js';
import { getRuntimeDriver } from '../src/runtimes/index.js';
import type { LaunchProfileSnapshot } from '../src/records/types.js';

// What a `!` command Hestia runs in the CLI's place sees (sync/sendTakers.ts):
// the CLI's own environment, native or as a source's account.
const base = { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/elsewhere', KEEP: '1' };

const native = (runtimeId: 'agy' | 'claude-code' | 'codex-cli', home?: string): LaunchProfileSnapshot => ({
  id: `native:${runtimeId}`, provider: runtimeId === 'agy' ? 'gemini' : runtimeId === 'codex-cli' ? 'codex' : 'claude', runtimeId, source: 'native',
  ...(home ? { home } : {}), delegate: { kind: 'native', executable: runtimeId },
});
const sourceAccount: LaunchProfileSnapshot = {
  id: 'src:gemini:work', provider: 'gemini', runtimeId: 'agy', source: 'src', profileName: 'work',
  home: '/accounts/work', conversationRoot: '/accounts/work/.gemini/antigravity-cli/conversations', delegate: { kind: 'src', executable: 'src' },
};

describe('shellEnvironment', () => {
  it('a native account: the host\'s, with what every run of the runtime sets', () => {
    const env = shellEnvironment(getRuntimeDriver('agy'), native('agy'), null, base)!;
    expect(env).toMatchObject({ PATH: '/usr/bin', HOME: '/Users/me', KEEP: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  });

  it('a native account drops the overrides a native CLI never has, and gets its own home variable', () => {
    expect(shellEnvironment(getRuntimeDriver('claude-code'), native('claude-code'), null, base)!.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(shellEnvironment(getRuntimeDriver('codex-cli'), native('codex-cli', '/private/codex'), null, base)!.CODEX_HOME).toBe('/private/codex');
  });

  it('a source\'s account runs as its own HOME, with its command\'s env', () => {
    const env = shellEnvironment(getRuntimeDriver('agy'), sourceAccount, { argv: ['src', 'run', 'work'], env: { EXTRA: 'x' }, unsetEnv: ['KEEP'] }, base)!;
    expect(env.HOME).toBe('/accounts/work');
    expect(env.EXTRA).toBe('x');
    expect(env.KEEP).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
  });

  it('a source\'s account with no command now can\'t be run as it', () => {
    expect(shellEnvironment(getRuntimeDriver('agy'), sourceAccount, null, base)).toBeNull();
  });

  it('no profile (an old conversation): the host\'s and the runtime\'s', () => {
    expect(shellEnvironment(getRuntimeDriver('agy'), null, null, base)!.HOME).toBe('/Users/me');
  });
});
