import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// /resume typed into Claude Code's terminal (2026-11-23, Zhuyin): the CLI
// Hestia launched as OLD resumed RESUMED before its first message. OLD
// never had a transcript and never said it ended; the hook's SessionStart
// (source 'resume') in the session's own pane is all there is.

const OLD = 'cc2a5627-1565-46b7-a4d5-68b4fc3abcec';
const RESUMED = '4c5bcff6-ed58-4254-ba50-3145f93328a3';
const PANE = '%14';

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let followTypedResume: typeof import('../src/sync/typedResume.js').followTypedResume;
let LOOK_EVERY_MS: number;

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-typed-resume-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  ({ followTypedResume, LOOK_EVERY_MS } = await import('../src/sync/typedResume.js'));
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
async function hookWrote(id: string, lines: Record<string, unknown>[]): Promise<void> {
  const dir = path.join(stateDir, 'cli-events', 'claude');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
}
async function launched() {
  const session = await registry.createSession('/some/project', 'proj-1');
  return (await registry.commitConversationLaunch(session.id, { provider: 'claude', runtimeId: 'claude-code', providerSessionId: OLD, providerLaunchedAt: at(60_000), launchProfile: null }))!;
}
type Session = Awaited<ReturnType<typeof launched>>;
const active = (session: Session) => session.conversations!.find((conversation) => conversation.id === session.activeConversationId);
let clock = Date.now();
const follow = (session: Session, pane: string | null = PANE) => {
  clock += LOOK_EVERY_MS;
  return followTypedResume(session, active(session), { paneOf: async () => pane, now: clock });
};

describe('a /resume typed into the CLI', () => {
  it('moves the session to the resumed conversation, read from its start', async () => {
    const session = await launched();
    // The resumed id's file also holds a start of an earlier run, elsewhere.
    await hookWrote(RESUMED, [
      { at: at(3_600_000), hook_event_name: 'SessionStart', source: 'startup', pane: '%0' },
      { at: at(5_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE },
    ]);
    expect(await follow(session)).toBe(true);
    const moved = (await registry.getSession(session.id))!;
    expect(moved.providerSessionId).toBe(RESUMED);
    expect(active(moved)).toMatchObject({ startReason: 'cli_resume', providerSessionId: RESUMED, transcriptTurnOffset: 0 });
    expect(moved.conversations!.find((conversation) => conversation.providerSessionId === OLD)).toMatchObject({ endReason: 'cli_resume' });
    // Done once: the next look finds nothing to do.
    expect(await follow(moved)).toBe(false);
  });

  it('reopens a conversation the session already holds instead of adding it again', async () => {
    const session = await launched();
    await hookWrote(RESUMED, [{ at: at(50_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    expect(await follow(session)).toBe(true);
    const there = (await registry.getSession(session.id))!;
    const first = there.conversations!.find((conversation) => conversation.providerSessionId === OLD)!;
    // Back to the first one, by /resume again.
    await hookWrote(OLD, [{ at: at(1_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    expect(await follow(there)).toBe(true);
    const back = (await registry.getSession(session.id))!;
    expect(back.conversations).toHaveLength(2);
    expect(back.activeConversationId).toBe(first.id);
    expect(active(back)).toMatchObject({ endedAt: null, providerSessionId: OLD });
  });

  it('leaves it alone for a resume in another pane, one before the conversation began, or a start that is not a resume', async () => {
    const session = await launched();
    await hookWrote(RESUMED, [{ at: at(5_000), hook_event_name: 'SessionStart', source: 'resume', pane: '%99' }]);
    expect(await follow(session)).toBe(false);
    await hookWrote(RESUMED, [{ at: at(120_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    expect(await follow(session)).toBe(false);
    await hookWrote(RESUMED, [{ at: at(5_000), hook_event_name: 'SessionStart', source: 'startup', pane: PANE }]);
    expect(await follow(session)).toBe(false);
    expect(await follow(session, null)).toBe(false);
    expect((await registry.getSession(session.id))!.providerSessionId).toBe(OLD);
  });

  it('takes the latest start in the pane: a resume back to the running one changes nothing', async () => {
    const session = await launched();
    await hookWrote(RESUMED, [{ at: at(20_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    await hookWrote(OLD, [{ at: at(10_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    expect(await follow(session)).toBe(false);
  });

  it('leaves the app\'s own transitions to themselves', async () => {
    const session = await launched();
    await hookWrote(RESUMED, [{ at: at(5_000), hook_event_name: 'SessionStart', source: 'resume', pane: PANE }]);
    const switching = { ...session, clearPending: { attemptId: 'a' } as unknown as Session['clearPending'] };
    expect(await follow(switching)).toBe(false);
  });
});
