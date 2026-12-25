import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { nativeAccounts, probePath } from '../src/account-status/accounts.js';
import { probeAccount } from '../src/account-status/index.js';
import { nativeProfiles } from '../src/launch-profiles/index.js';
import { notificationFor } from '../src/notifications/index.js';
import { accountRuntimeFor, isRuntimeId, accountHomeRuntimeFor, productProviders, runtimeDrivers } from '../src/runtimes/index.js';
import type { ManagedSession } from '../src/records/types.js';

// What used to be hand-written per runtime in launch-profiles/index.ts,
// notifications/index.ts and account-status/ is now read off the drivers. These
// pin the outputs those lists had, so moving them changed nothing visible.
describe('runtime catalog', () => {
  it('lists every runtime once, providers in order', () => {
    expect(runtimeDrivers().map((driver) => driver.runtimeId)).toEqual(['claude-code', 'codex-cli', 'agy']);
    expect(productProviders()).toEqual(['claude', 'codex', 'gemini']);
    expect(['claude-code', 'codex-cli', 'agy', 'legacy-unknown'].every(isRuntimeId)).toBe(true);
    expect(isRuntimeId('gemini')).toBe(false);
    expect(isRuntimeId('gemini-cli')).toBe(false);
    expect(isRuntimeId('toString')).toBe(false);
    expect(isRuntimeId(undefined)).toBe(false);
  });

  it('offers the same native launch profiles as before', () => {
    expect(nativeProfiles().map(({ id, provider, runtimeId, label, executable, args }) => ({ id, provider, runtimeId, label, executable, args }))).toEqual([
      { id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', label: 'Claude (原生)', executable: 'claude', args: [] },
      { id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', label: 'Codex (原生)', executable: 'codex', args: [] },
      { id: 'native:agy', provider: 'gemini', runtimeId: 'agy', label: 'Gemini · Agy', executable: 'agy', args: [] },
    ]);
  });

  it('lets an account source run Claude, Codex and Agy, each under its own conversation folder', () => {
    expect(accountHomeRuntimeFor('claude')?.accountHome?.conversationSubdir).toBe('projects');
    expect(accountHomeRuntimeFor('codex')?.accountHome?.conversationSubdir).toBe('sessions');
    // An Agy account is a HOME of its own (Janus 0.3.0, `env: HOME`).
    expect(accountHomeRuntimeFor('gemini')).toMatchObject({ runtimeId: 'agy', accountHome: { conversationSubdir: '.gemini/antigravity-cli/conversations' } });
  });

  it('names the CLI in notifications by its runtime label', () => {
    const base = { id: 's1', cwd: '/w/app', alias: null, status: 'ready', turnPhase: 'idle', turnEndedBy: 'transcript' } as const;
    const body = (runtimeId: string | null, provider: string | null) => notificationFor(
      { phase: 'replying', activity: 'busy' },
      { ...base, runtimeId, provider } as unknown as ManagedSession,
    )?.message.body;
    expect(body('codex-cli', 'codex')).toBe('Codex CLI 做完了');
    expect(body('agy', 'gemini')).toBe('Gemini · Agy 做完了');
    expect(body(null, 'codex')).toBe('codex 做完了');
    expect(body(null, null)).toBe('CLI 做完了');
  });

  it("lists each provider's own default account with the same launch environment", () => {
    const PATH = probePath();
    // The test's own home (test/setup-state-dir.ts), never the user's: no CODEX_HOME from their shell.
    expect(os.homedir()).toBe(process.env.HOME);
    expect(process.env.CODEX_HOME).toBeUndefined();
    const codexHome = path.join(os.homedir(), '.codex');
    expect(nativeAccounts()).toEqual([
      { id: 'native:claude:default', provider: 'claude', name: 'default', source: 'native', home: path.join(os.homedir(), '.claude'), launch: ['claude'], env: { PATH, DISABLE_AUTOUPDATER: '1' }, unsetEnv: ['CLAUDE_CONFIG_DIR'] },
      { id: 'native:codex:default', provider: 'codex', name: 'default', source: 'native', home: codexHome, launch: ['codex'], env: { PATH, CODEX_HOME: codexHome }, unsetEnv: [] },
      { id: 'native:gemini:default', provider: 'gemini', name: 'default', source: 'native', home: path.join(os.homedir(), '.gemini'), launch: ['agy'], env: { PATH, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, unsetEnv: [] },
    ]);
  });

  it('probes usage only for providers whose runtime has a source', async () => {
    expect(accountRuntimeFor('claude')?.runtimeId).toBe('claude-code');
    expect(accountRuntimeFor('codex')?.runtimeId).toBe('codex-cli');
    expect(accountRuntimeFor('gemini')?.runtimeId).toBe('agy');
    const other = {
      id: 'native:copilot:default', provider: 'copilot', name: 'default', source: 'native' as const, home: '/h/.copilot',
      launch: [process.execPath], env: { PATH: '' }, unsetEnv: [],
    };
    await expect(probeAccount(other)).resolves.toMatchObject({ state: 'unsupported' });
  });
});
