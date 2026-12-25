import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedSession } from '../../src/records/types.js';
import type { RunningSession } from '../../src/services/messages.js';

// The real poller, the real Claude Code driver and its transcript parser,
// replaying transcripts Claude Code 2.1.312 wrote when a second message was
// sent while it was still replying (fixtures/queued-sends). Only tmux is
// stood in for: nothing here may reach a real tmux server.
vi.mock('../../src/multiplexer/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/multiplexer/index.js')>();
  const none = async () => null;
  return {
    ...actual,
    openSession: vi.fn(async () => {}),
    runCommandLine: vi.fn(async () => {}),
    submitText: vi.fn(async () => {}),
    submitPasted: vi.fn(async () => {}),
    typeText: vi.fn(async () => {}),
    sendKey: vi.fn(async () => {}),
    closeSession: vi.fn(async () => {}),
    restartSession: vi.fn(async () => {}),
    scrubSecretEnv: vi.fn(async () => {}),
    listSessionNames: vi.fn(async (alsoOwned?: ReadonlySet<string>) => [...(alsoOwned ?? [])]),
    listOwnSessions: vi.fn(async () => []),
    sessionRootPids: vi.fn(async () => new Map()),
    sessionPresence: vi.fn(async () => 'present'),
    serverRunning: vi.fn(async () => true),
    sessionExists: vi.fn(async () => true),
    readScreen: vi.fn(async () => ''),
    screenSize: vi.fn(none),
    foregroundCommand: vi.fn(none),
    workingDirectory: vi.fn(none),
    runtimePid: vi.fn(none),
    commandShellContext: vi.fn(none),
    sessionLiveness: vi.fn(async () => 'unknown'),
  };
});
vi.mock('../../src/dialogue/store.js', () => ({ upsertTurn: vi.fn(async () => {}) }));

const FIXTURES = path.join(import.meta.dirname, '../fixtures/queued-sends');

let stateDir: string;
let registry: typeof import('../../src/registry/index.js');
let polling: typeof import('../../src/polling/index.js');
let messages: typeof import('../../src/services/messages.js');

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-queued-replay-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../../src/registry/index.js');
  polling = await import('../../src/polling/index.js');
  messages = await import('../../src/services/messages.js');
});

afterEach(async () => {
  vi.useRealTimers();
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

async function fixtureLines(name: string): Promise<string[]> {
  return (await readFile(path.join(FIXTURES, name), 'utf-8')).trim().split('\n');
}

async function claudeSession(file: string): Promise<string> {
  const session = await registry.createSession('/some/project', 'proj-1');
  await registry.commitConversationLaunch(session.id, {
    provider: 'claude', runtimeId: 'claude-code', providerSessionId: 'pinned-session', providerLaunchedAt: '2026-10-28T08:40:00.000Z', launchProfile: null,
  });
  const launched = await registry.updateSession(session.id, { status: 'ready', turnPhase: 'idle' });
  await registry.updateConversation(session.id, launched!.activeConversationId!, {
    transcript: { state: 'resolved', file, identity: 'pinned_id' },
  });
  return session.id;
}

// The app's send, as the route makes it, at a given time.
async function sendAt(sessionId: string, text: string, at: string): Promise<void> {
  vi.setSystemTime(new Date(at));
  const session = await registry.getSession(sessionId) as RunningSession;
  await messages.sendUserMessage(session, undefined, text);
}

// Polls the way the server does, long enough for the transcript to count as
// quiet (STABLE_POLLS_BEFORE_FINAL), at the time the transcript was last written.
async function settle(at: string): Promise<ManagedSession> {
  vi.setSystemTime(new Date(Date.parse(at) + 100));
  for (let i = 0; i < 3; i++) await polling.tick();
  return (await registry.getSession(sessionIdUnderTest))!;
}

let sessionIdUnderTest = '';
const timeOf = (line: string) => (JSON.parse(line) as { timestamp?: string }).timestamp ?? '';
const activeOf = (session: ManagedSession) => session.conversations!.find((candidate) => candidate.id === session.activeConversationId)!;

// Replays the fixture into the bound transcript one record at a time,
// sending each app message where the user sent it (just before the CLI
// wrote it), and settling after every record. `check` sees the session
// after each record.
async function replay(name: string, sends: { text: string; beforeLine: number }[], check: (session: ManagedSession, upTo: number, line: string) => void): Promise<ManagedSession> {
  const lines = await fixtureLines(name);
  const file = path.join(stateDir, 'transcript.jsonl');
  await writeFile(file, '');
  sessionIdUnderTest = await claudeSession(file);
  let session = (await registry.getSession(sessionIdUnderTest))!;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const send of sends.filter((candidate) => candidate.beforeLine === i)) {
      await sendAt(sessionIdUnderTest, send.text, new Date(Date.parse(timeOf(line)) - 50).toISOString());
    }
    await appendFile(file, `${line}\n`);
    session = await settle(timeOf(line) || new Date().toISOString());
    check(session, i, line);
  }
  return session;
}

const lineIndex = async (name: string, match: (rec: Record<string, unknown>) => boolean) => (await fixtureLines(name)).findIndex((line) => match(JSON.parse(line) as Record<string, unknown>));
const firstUser = (rec: Record<string, unknown>) => rec.type === 'user';
const enqueue = (rec: Record<string, unknown>) => rec.type === 'queue-operation' && rec.operation === 'enqueue';

describe('a message sent while Claude Code is still replying (queued behind the reply)', () => {
  it('keeps the turn open for it while the CLI holds it, and takes it as the app\'s, not as typed in the terminal', async () => {
    const name = 'claude.queued-after-reply.2.1.312.jsonl';
    const first = 'Write a 500 word story about a lighthouse keeper. No tools.';
    const second = 'Reply with just the word THIRD';
    const lines = await fixtureLines(name);
    const secondReply = lines.length - 2; // the assistant record answering THIRD
    const final = await replay(name, [
      { text: first, beforeLine: await lineIndex(name, firstUser) },
      { text: second, beforeLine: await lineIndex(name, enqueue) },
    ], (session, upTo) => {
      // Until the reply to the queued message is written, the turn waits for it.
      if (upTo < secondReply && session.lastUserMessageText === second) expect(session.turnPhase, `after record ${upTo}`).toBe('replying');
    });
    expect(final.turnPhase).toBe('idle');
    const conversation = activeOf(final);
    expect(conversation.turns.map((turn) => turn.user.text)).toEqual([first, second]);
    // Never mistaken for a message typed in the terminal.
    expect(conversation.terminalMessageAts ?? []).toEqual([]);
  });

  it('shows both of two queued messages, the second as a follow-up, and waits for their reply', async () => {
    const name = 'claude.two-queued-after-reply.2.1.312.jsonl';
    const first = 'Write a 400 word story about a fox. No tools.';
    const alpha = 'Reply with just the word ALPHA';
    const beta = 'Reply with just the word BETA';
    const lines = await fixtureLines(name);
    const enqueues = lines.flatMap((line, i) => enqueue(JSON.parse(line) as Record<string, unknown>) ? [i] : []);
    const lastReply = lines.length - 2;
    const final = await replay(name, [
      { text: first, beforeLine: await lineIndex(name, firstUser) },
      { text: alpha, beforeLine: enqueues[0]! },
      { text: beta, beforeLine: enqueues[1]! },
    ], (session, upTo) => {
      if (upTo < enqueues[1]! || upTo >= lastReply) return;
      expect(session.turnPhase, `after record ${upTo}`).toBe('replying');
    });
    expect(final.turnPhase).toBe('idle');
    const conversation = activeOf(final);
    expect(conversation.turns.map((turn) => turn.user.text)).toEqual([first, alpha]);
    expect(conversation.turns[1]?.followUps?.map((followUp) => followUp.text)).toEqual([beta]);
    expect(conversation.terminalMessageAts ?? []).toEqual([]);
    // Both arrived: neither is left flagged as possibly undelivered.
    expect(conversation.unconfirmedSends ?? []).toEqual([]);
  });

  it('keeps a message taken in mid-turn in that turn, as a follow-up', async () => {
    const name = 'claude.absorbed-mid-turn.2.1.312.jsonl';
    const first = 'Run the bash command: sleep 15 ; and then reply with just DONE1';
    const second = 'Reply with just the word SECOND';
    const final = await replay(name, [
      { text: first, beforeLine: await lineIndex(name, firstUser) },
      { text: second, beforeLine: await lineIndex(name, enqueue) },
    ], () => {});
    expect(final.turnPhase).toBe('idle');
    const conversation = activeOf(final);
    expect(conversation.turns.map((turn) => turn.user.text)).toEqual([first]);
    expect(conversation.turns[0]?.followUps?.map((followUp) => followUp.text)).toEqual([second]);
    expect(conversation.unconfirmedSends ?? []).toEqual([]);
  });
});
