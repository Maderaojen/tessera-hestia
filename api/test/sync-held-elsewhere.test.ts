import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudePidRecord } from '../src/runtimes/claude-outside.js';

// The same conversation still running in the user's own tmux after it was
// continued in Hestia (2026-11-23, Zhuyin): told on the session, by where.

const ID = '4c5bcff6-ed58-4254-ba50-3145f93328a3';

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let held: typeof import('../src/sync/heldElsewhere.js');
let toDto: typeof import('../src/session-dto/index.js');

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-held-elsewhere-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  held = await import('../src/sync/heldElsewhere.js');
  toDto = await import('../src/session-dto/index.js');
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const record = (pid: number, tmuxSession: string | null, sessionId = ID): ClaudePidRecord => ({
  pid, sessionId, cwd: '/w/zhuyin', tmuxPane: tmuxSession ? '%0' : null, tmuxSession, status: 'idle', version: '2.1.330',
});
async function launched() {
  const session = await registry.createSession('/w/zhuyin', 'proj-1');
  const profile = { id: 'native:claude', provider: 'claude' as const, runtimeId: 'claude-code' as const, source: 'native' as const, home: '/h/.claude', conversationRoot: '/h/.claude/projects', args: [], delegate: { kind: 'native', executable: 'claude' } };
  return (await registry.commitConversationLaunch(session.id, { provider: 'claude', runtimeId: 'claude-code', providerSessionId: ID, providerLaunchedAt: new Date().toISOString(), launchProfile: profile as never }))!;
}
let clock = Date.now();
const look = (session: Awaited<ReturnType<typeof launched>>, records: ClaudePidRecord[]) => {
  clock += held.LOOK_EVERY_MS;
  return held.noteHeldElsewhere(session, { records: async () => records, now: clock });
};

describe('the conversation also running in another CLI', () => {
  it('is told on the session with the tmux it runs in, and cleared once that one is gone', async () => {
    const session = await launched();
    await look(session, [record(1, session.tmuxName), record(2, 'zhuyin')]);
    const marked = (await registry.getSession(session.id))!;
    expect(marked.heldElsewhere).toEqual({ tmuxSession: 'zhuyin' });
    expect(toDto.toSessionDto(marked).lastError).toContain('zhuyin');
    await look(marked, [record(1, marked.tmuxName)]);
    expect((await registry.getSession(session.id))!.heldElsewhere).toBeNull();
  });

  it('counts neither this session\'s own CLI nor another conversation', async () => {
    const session = await launched();
    expect(held.holdersElsewhere(session, ID, [record(1, session.tmuxName), record(3, 'other', '11111111-2222-4333-8444-555555555555')])).toEqual([]);
    expect(held.holdersElsewhere(session, ID.toUpperCase(), [record(4, null)])).toHaveLength(1);
  });
});
