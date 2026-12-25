import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// How long a block Claude Code has written to its transcript takes to reach
// the chat: from the append to the session update the SSE stream sends.
// The real poller (its real interval), the real Claude Code driver, a real
// file; only tmux is stood in for — nothing here may reach a real tmux server.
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

let stateDir: string;
let registry: typeof import('../../src/registry/index.js');
let polling: typeof import('../../src/polling/index.js');
let stream: typeof import('../../src/streams/session-stream.js');
let handle: { stop(): void } | null = null;

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-latency-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../../src/registry/index.js');
  polling = await import('../../src/polling/index.js');
  stream = await import('../../src/streams/session-stream.js');
});

afterEach(async () => {
  handle?.stop();
  handle = null;
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

// The measured numbers, for a person comparing before and after
// (HESTIA_LATENCY_REPORT=<file>); the test itself only holds the bound.
async function report(line: string): Promise<void> {
  const out = process.env.HESTIA_LATENCY_REPORT;
  if (out) await appendFile(out, `${line}\n`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const iso = () => new Date().toISOString();
const user = (text: string) => ({ type: 'user', timestamp: iso(), promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: text } });
const text = (body: string, stop: string) => ({ type: 'assistant', timestamp: iso(), message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: body }] } });
const toolUse = (id: string) => ({ type: 'assistant', timestamp: iso(), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
const toolResult = (id: string) => ({ type: 'user', timestamp: iso(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '(output)' }] } });

async function replyingSession(file: string): Promise<string> {
  const session = await registry.createSession('/some/project', 'proj-1');
  await registry.commitConversationLaunch(session.id, {
    provider: 'claude', runtimeId: 'claude-code', providerSessionId: 'pinned-session', providerLaunchedAt: iso(), launchProfile: null,
  });
  const launched = await registry.updateSession(session.id, { status: 'ready', turnPhase: 'replying', lastUserMessageAt: iso(), lastUserMessageText: 'go' });
  await registry.updateConversation(session.id, launched!.activeConversationId!, {
    transcript: { state: 'resolved', file, identity: 'pinned_id' }, lastUserMessageAt: iso(), lastUserMessageText: 'go',
  });
  return session.id;
}

// Resolves with how long after `since` the session's stored reply first held `needle`.
function shownAfter(sessionId: string, needle: string, since: () => number): Promise<number> {
  return new Promise((resolve) => {
    const stop = stream.observeAll((id, event) => {
      if (id !== sessionId || event.type !== 'update') return;
      const active = event.session.conversations?.find((candidate) => candidate.id === event.session.activeConversationId);
      if (active?.turns.some((turn) => turn.assistant.text.includes(needle))) {
        stop();
        resolve(performance.now() - since());
      }
    });
  });
}

describe('transcript to chat latency (real poller, real file)', () => {
  it('shows a block written mid-turn promptly, even while the CLI keeps writing', async () => {
    const file = path.join(stateDir, 'transcript.jsonl');
    await writeFile(file, `${JSON.stringify(user('go'))}\n`);
    const id = await replyingSession(file);
    handle = polling.startPolling();
    await sleep(1_000); // the poller has seen the session and its transcript

    const samples: number[] = [];
    for (let round = 0; round < 3; round++) {
      let wroteAt = 0;
      const shown = shownAfter(id, `step ${round}`, () => wroteAt);
      wroteAt = performance.now();
      await appendFile(file, `${JSON.stringify(text(`step ${round}`, 'tool_use'))}\n`);
      // The CLI keeps working: a tool call and its result every 300ms, the
      // transcript never quiet for a whole poll.
      for (let k = 0; k < 4; k++) {
        await sleep(300);
        await appendFile(file, `${JSON.stringify(k % 2 === 0 ? toolUse(`t${round}${k}`) : toolResult(`t${round}${k - 1}`))}\n`);
      }
      samples.push(await Promise.race([shown, sleep(5_000).then(() => Infinity)]));
    }
    // A block followed by nothing for a while (the model thinking, a slow tool).
    const quiet: number[] = [];
    for (let round = 0; round < 3; round++) {
      let wroteAt = 0;
      const shown = shownAfter(id, `quiet ${round}`, () => wroteAt);
      wroteAt = performance.now();
      await appendFile(file, `${JSON.stringify(text(`quiet ${round}`, 'tool_use'))}\n`);
      quiet.push(await Promise.race([shown, sleep(5_000).then(() => Infinity)]));
      await sleep(2_000);
    }
    await report(`mid-turn block, transcript busy: ${samples.map((ms) => `${Math.round(ms)}ms`).join(', ')}; then quiet: ${quiet.map((ms) => `${Math.round(ms)}ms`).join(', ')}`);
    expect(Math.max(...samples, ...quiet)).toBeLessThan(500);

    // Turn finished: still ends only once the transcript has been quiet.
    const final = shownAfter(id, 'done', () => 0);
    await appendFile(file, `${JSON.stringify(text('done', 'end_turn'))}\n${JSON.stringify({ type: 'system', timestamp: iso(), subtype: 'turn_duration' })}\n`);
    await final;
    expect((await registry.getSession(id))?.turnPhase).toBe('replying');
    await sleep(2_500);
    expect((await registry.getSession(id))?.turnPhase).toBe('idle');
  }, 30_000); // slow: a real poller on real files with real waits (a latency measure; to move out of the unit tests)
});
