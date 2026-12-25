import { describe, expect, it } from 'vitest';
import { launchProfileIdFor } from '../../../src/accounts/ids.js';
import { accountsFromJanusList, parseJanusProfiles } from '../../../src/extensions/janus/legacy.js';
import { createModuleHost } from '../../../src/module-host/ports.js';

const host = createModuleHost();

const sameFs = { canonicalize: async (value: string) => value, isReadableDirectory: async () => true };
const launchable = (result: Awaited<ReturnType<typeof parseJanusProfiles>>) => result.accounts.filter((account) => account.launchable);

describe('Janus paths --json parsing', () => {
  it('uses an unambiguous launch id even when names contain separators', () => {
    expect(launchProfileIdFor('janus', 'codex', 'a/b')).not.toBe(launchProfileIdFor('janus', 'codex', 'a:b'));
    expect(launchProfileIdFor('janus', 'codex', 'a/b')).toMatch(/^janus:/);
  });

  it('makes supported ready profiles launchable and keeps other valid registrations as accounts', async () => {
    const result = await parseJanusProfiles([
      { source: 'janus', provider: 'codex', name: 'work.team', state: 'ready', home: '/tmp/janus/work', conversation_root: '/tmp/janus/work/sessions' },
      { source: 'janus', provider: 'gemini', name: 'later', state: 'disabled', home: '/tmp/janus/gemini', conversation_root: '/tmp/janus/gemini/sessions' },
    ], '/j', sameFs, host);
    expect(result.records).toHaveLength(2);
    expect(result.accounts.map((a) => a.id)).toEqual(['janus:codex:work.team', 'janus:gemini:later']);
    expect(launchable(result)).toEqual([expect.objectContaining({ provider: 'codex', runtimeId: 'codex-cli', launchProfileId: launchProfileIdFor('janus', 'codex', 'work.team') })]);
  });

  it('accepts Janus paths rows that omit source and state, validating readiness from the directories', async () => {
    const result = await parseJanusProfiles([
      { name: 'work', provider: 'codex', home: '/tmp/janus/work', conversation_root: '/tmp/janus/work/sessions' },
    ], '/j', sameFs, host);
    expect(launchable(result)).toHaveLength(1);
    expect(result.records[0]).toEqual({ provider: 'codex', name: 'work', state: 'ready', home: '/tmp/janus/work', conversation_root: '/tmp/janus/work/sessions' });
  });

  it('rejects roots that do not match the provider-specific expected directory', async () => {
    const result = await parseJanusProfiles([
      { source: 'janus', provider: 'codex', name: 'work', state: 'ready', home: '/tmp/janus/work', conversation_root: '/tmp/other' },
    ], '/j', sameFs, host);
    expect(launchable(result)).toEqual([]);
    expect(result.rejected).toBe(1);
  });

  it('rejects a profile home that is not a readable directory', async () => {
    const result = await parseJanusProfiles([
      { name: 'work', provider: 'codex', home: '/tmp/janus/work', conversation_root: '/tmp/janus/work/sessions' },
    ], '/j', { ...sameFs, isReadableDirectory: async (value: string) => value !== '/tmp/janus/work' }, host);
    expect(launchable(result)).toEqual([]);
    expect(result.rejected).toBe(1);
  });

  it('rejects a conversation root that is not a readable directory', async () => {
    const result = await parseJanusProfiles([
      { name: 'work', provider: 'codex', home: '/tmp/janus/work', conversation_root: '/tmp/janus/work/sessions' },
    ], '/j', { ...sameFs, isReadableDirectory: async (value: string) => value !== '/tmp/janus/work/sessions' }, host);
    expect(launchable(result)).toEqual([]);
    expect(result.rejected).toBe(1);
  });
});

// Shape of `janus list --json` on this host (2026-09).
const JANUS_LIST = [
  { source: 'janus', name: 'claude-work', provider: 'claude', command: 'claude-work', home: '/h/.claude-work', state: 'ready', conversation_root: '/h/.claude-work/projects' },
  { source: 'janus', name: 'codex-home', provider: 'codex', command: 'codex-home', home: '/h/.codex-home', state: 'ready', conversation_root: '/h/.codex-home/sessions' },
  { source: 'native', name: 'default', provider: 'codex', command: 'codex', home: '/h/.codex', state: 'external', conversation_root: '/h/.codex/sessions' },
  { source: 'janus', name: 'claude-work', provider: 'claude', home: '/dup' },
  { name: 42 },
];

describe('Janus list --json parsing', () => {
  it("keeps Janus's own accounts; its native rows are the core's", () => {
    const accounts = accountsFromJanusList(JANUS_LIST, '/j', host);
    expect(accounts.map((a) => a.id)).toEqual(['janus:claude:claude-work', 'janus:codex:codex-home']);
    expect(accounts[0]).toMatchObject({ home: '/h/.claude-work', conversationRoot: '/h/.claude-work/projects', command: 'claude-work', launchable: false });
  });

  it('ignores non-array output', () => {
    expect(accountsFromJanusList({ oops: true }, '/j', host)).toEqual([]);
  });
});
