import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchProfileSnapshot, ManagedSession } from '../../src/records/types.js';

// Whatever started the CLI, a message goes in only at its own input box: every way a CLI is started ×
// every CLI × what its screen shows first × when the message was sent.
// Only tmux is stood in for (its screen is a real capture); the record
// store, the drivers' reading of a screen, the gate and the send are real.

let pane = '';
vi.mock('../../src/multiplexer/index.js', () => ({
  readScreen: vi.fn(async () => pane),
  sessionPresence: vi.fn(async () => 'present'),
  submitText: vi.fn(async () => {}),
  submitPasted: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  sendEditKeys: vi.fn(async () => {}),
  typeText: vi.fn(async () => {}),
  listSessionNames: vi.fn(async () => [] as string[]),
}));
vi.mock('../../src/sync/submitCheck.js', () => ({ confirmSubmitted: vi.fn(async () => ({ kind: 'submitted', enters: 0 })) }));
vi.mock('../../src/sync/cancelledSend.js', async (original) => ({
  ...(await original<typeof import('../../src/sync/cancelledSend.js')>()),
  clearInputBoxBeforeTyping: async (session: ManagedSession) => ({ ok: true, session }),
}));
vi.mock('../../src/runtimes/unknown-screens.js', () => ({ noteUnknownScreen: vi.fn() }));

const capture = (cli: string, name: string) => readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'launch-screens', cli, name), 'utf8');
const T = '2026-12-25T00:00:00Z';
const CLIS = {
  claude: {
    runtimeId: 'claude-code', executable: 'claude',
    trust: capture('claude', 'workspace_trust+decline.2.1.358-repository.txt'),
    signIn: capture('claude', 'sign_in.2.1.332.txt'),
    inputBox: capture('claude', 'input_ready.2.1.335-after-trust.txt'),
  },
  codex: {
    runtimeId: 'codex-cli', executable: 'codex',
    trust: capture('codex', 'workspace_trust+trust.0.171.0.txt'),
    signIn: capture('codex', 'sign_in.0.163.0.txt'),
    inputBox: capture('codex', 'input_ready.0.171.0-after-trust.txt'),
  },
  gemini: {
    runtimeId: 'agy', executable: 'agy',
    trust: capture('agy', 'workspace_trust+trust.1.5.20-resume-untrusted.txt'),
    signIn: capture('agy', 'sign_in.1.5.20.txt'),
    inputBox: capture('agy', 'input_ready.1.5.20-resumed.txt'),
  },
} as const;
type Cli = keyof typeof CLIS;
const NOT_READ = 'nothing the host knows\n';

const profile = (cli: Cli) => ({
  id: `native:${cli}`, provider: cli, runtimeId: CLIS[cli].runtimeId, source: 'native', home: `/h/.${cli}`, conversationRoot: `/h/.${cli}/c`,
  delegate: { kind: 'native', executable: CLIS[cli].executable },
}) as unknown as LaunchProfileSnapshot;

let stateDir: string;
let registry: typeof import('../../src/registry/index.js');
let queued: typeof import('../../src/services/queuedSend.js');
let gate: typeof import('../../src/services/messages.js');
let dto: typeof import('../../src/session-dto/index.js');
let multiplexer: typeof import('../../src/multiplexer/index.js');

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-every-start-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../../src/registry/index.js');
  queued = await import('../../src/services/queuedSend.js');
  gate = await import('../../src/services/messages.js');
  dto = await import('../../src/session-dto/index.js');
  multiplexer = await import('../../src/multiplexer/index.js');
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

async function launched(cli: Cli): Promise<{ id: string; conversationId: string }> {
  const { id } = await registry.createSession('/p', 'proj-1');
  const claim = { provider: cli, runtimeId: CLIS[cli].runtimeId, providerSessionId: 'sid-1', providerLaunchedAt: T, launchProfile: profile(cli) };
  await registry.beginPendingLaunch(id, { ...claim, previousStatus: 'idle' });
  return { id, conversationId: (await registry.commitConversationLaunch(id, claim, T))!.activeConversationId! };
}

// A conversation that has been talked in: its transcript found, a turn done, its CLI at the box.
async function talkedIn(cli: Cli): Promise<{ id: string; conversationId: string }> {
  const { id, conversationId } = await launched(cli);
  pane = CLIS[cli].inputBox;
  await queued.queueSend(id, '之前說的話', []);
  await registry.updateConversation(id, conversationId, {
    transcript: { state: 'resolved', file: '/h/t.jsonl', identity: 'pinned_id' }, unconfirmedSends: [],
    turns: [{ index: 0, user: { text: '之前說的話', at: T }, assistant: { text: '好', at: T } }] as never,
  }, { turnPhase: 'idle' });
  vi.mocked(multiplexer.submitText).mockClear();
  vi.mocked(multiplexer.submitPasted).mockClear();
  return { id, conversationId };
}

const claimed = (conversationId: string | null) => ({
  attemptId: 'a1', conversationId, newProviderSessionId: 'sid-2', launchArgv: ['cli'], startedAt: T,
  previousStatus: 'ready' as const, phase: 'waiting_exit' as const, launchStartedAt: null,
});

// Each start: up to the CLI's launch, and then its commit (the CLI's process is up).
type Start = { id: string; up(): Promise<unknown> };
const STARTS: Record<string, (cli: Cli) => Promise<Start>> = {
  async 全新(cli) {
    const { id } = await registry.createSession('/p', 'proj-1');
    const claim = { provider: cli, runtimeId: CLIS[cli].runtimeId, providerSessionId: 'sid-1', providerLaunchedAt: T, launchProfile: profile(cli) };
    await registry.beginPendingLaunch(id, { ...claim, previousStatus: 'idle' });
    return { id, up: () => registry.commitConversationLaunch(id, claim, T) };
  },
  async 接回(cli) {
    const { id, conversationId } = await talkedIn(cli);
    await registry.endActiveConversation(id, 'cli_exit');
    expect(await registry.beginConversationSwitch(id, { ...claimed(null), targetConversationId: conversationId, exitProvider: cli })).toBeTruthy();
    await registry.beginPendingClearLaunch(id, 'a1');
    return { id, up: () => registry.commitPendingClear(id, 'a1') };
  },
  async 切換(cli) {
    const { id, conversationId } = await talkedIn(cli);
    expect(await registry.beginPendingClear(id, { ...claimed(conversationId), provider: cli, runtimeId: CLIS[cli].runtimeId })).toBeTruthy();
    await registry.beginPendingClearLaunch(id, 'a1');
    return { id, up: () => registry.commitPendingClear(id, 'a1') };
  },
  async 交接(cli) {
    const from: Cli = cli === 'claude' ? 'codex' : 'claude';
    const { id, conversationId } = await talkedIn(from);
    expect(await registry.beginPendingClear(id, { ...claimed(conversationId), provider: cli, runtimeId: CLIS[cli].runtimeId, exitProvider: from, launchProfile: profile(cli) })).toBeTruthy();
    await registry.beginPendingClearLaunch(id, 'a1');
    return { id, up: () => registry.commitPendingClear(id, 'a1') };
  },
};

const typed = () => [...vi.mocked(multiplexer.submitText).mock.calls, ...vi.mocked(multiplexer.submitPasted).mock.calls];
const keys = () => vi.mocked(multiplexer.sendKey).mock.calls;
const shown = async (id: string) => dto.sessionFor({ query: {} } as never, (await registry.getSession(id))!);

// What the send route does with one the app lets the host hold (`queue`).
async function send(id: string, text: string): Promise<string> {
  const session = (await registry.getSession(id))!;
  if (queued.holdsSend(session)) {
    await queued.queueSend(id, text, []);
    return 'held';
  }
  const passed = await gate.gateRunningConversation(session, { startupPrompt: '', interaction: '' });
  if (!passed.ok) return passed.code;
  await gate.sendUserMessage(passed.session, passed.runtime, text);
  return 'typed';
}

for (const [how, start] of Object.entries(STARTS)) {
  for (const cli of Object.keys(CLIS) as Cli[]) {
    describe(`${how}（${cli}）`, () => {
      for (const [screen, what] of [['trust', '信任畫面'], ['signIn', '登入畫面'], ['unknown', '認不出的畫面']] as const) {
        const first = () => (screen === 'unknown' ? NOT_READ : CLIS[cli][screen]);

        it(`停在${what}時才送：不打字，過了才送一次`, async () => {
          const { id, up } = await start(cli);
          await up();
          pane = first();
          expect(await send(id, '接著做')).toBe('held');
          await queued.advanceQueuedSend(id, new Date(Date.now() + 5_000));
          expect(typed()).toHaveLength(0);
          expect(keys()).toHaveLength(0);
          expect((await shown(id)).deliveryState).toMatchObject({ state: 'waiting_answer', waiting: screen === 'unknown' ? 'unknown_screen' : 'answer' });
          if (screen !== 'unknown') expect((await shown(id)).startupPrompt).toMatchObject({ kind: screen === 'trust' ? 'workspace_trust' : 'sign_in' });

          pane = CLIS[cli].inputBox;
          await queued.advanceQueuedSend(id);
          await queued.advanceQueuedSend(id);
          expect(typed()).toHaveLength(1);
          expect((await shown(id)).queuedSend).toBeNull();
        });

        it(`還在啟動時就送、起來先是${what}：同樣留著，過了才送一次`, async () => {
          const { id, up } = await start(cli);
          pane = '$ ';
          expect(await send(id, '接著做')).toBe('held');
          expect(typed()).toHaveLength(0);
          await up();
          pane = first();
          await queued.advanceQueuedSend(id);
          expect(typed()).toHaveLength(0);
          pane = CLIS[cli].inputBox;
          await queued.advanceQueuedSend(id);
          expect(typed()).toHaveLength(1);
        });
      }

      it('已經在輸入框：馬上送', async () => {
        const { id, up } = await start(cli);
        await up();
        pane = CLIS[cli].inputBox;
        await send(id, '接著做');
        expect(typed()).toHaveLength(1);
      });

      it('還在啟動時，沒帶 queue 的送出（舊 App、自動接續）被擋下，不打進終端機', async () => {
        const { id } = await start(cli);
        pane = CLIS[cli].inputBox;
        const passed = await gate.gateRunningConversation(await registry.getSession(id), { startupPrompt: '', interaction: '' });
        expect(passed).toMatchObject({ ok: false, code: 'no_active_conversation' });
      });
    });
  }
}

describe('看過輸入框之後', () => {
  it('照平常送，不再每次先認畫面', async () => {
    const { id, up } = await STARTS['接回']!('claude');
    await up();
    pane = CLIS.claude.inputBox;
    await send(id, '第一句');
    expect(typed()).toHaveLength(1);
    pane = NOT_READ;
    expect(await send(id, '第二句')).toBe('typed');
    expect(typed()).toHaveLength(2);
  });
});

describe('CLI 在收下之前就結束', () => {
  it('在信任畫面選了離開：等著的那則留著、說為什麼，接回後自己送一次', async () => {
    const { id, conversationId } = await talkedIn('claude');
    await registry.endActiveConversation(id, 'cli_exit');
    await registry.beginConversationSwitch(id, { ...claimed(null), targetConversationId: conversationId, exitProvider: 'claude' });
    await registry.beginPendingClearLaunch(id, 'a1');
    await registry.commitPendingClear(id, 'a1');
    pane = CLIS.claude.trust;
    await send(id, '接著做');
    const { untakenSends } = await import('../../src/sync/untakenSends.js');
    const now = (await registry.getSession(id))!;
    await registry.endActiveConversation(id, 'cli_exit', null, untakenSends(now, now.conversations![0]!, '結束了', T));
    await queued.advanceQueuedSend(id);
    expect(await shown(id)).toMatchObject({ queuedSend: { text: '接著做' }, deliveryState: { state: 'start_failed', reason: '結束了' } });

    await registry.beginConversationSwitch(id, { ...claimed(null), attemptId: 'a2', targetConversationId: conversationId, exitProvider: 'claude' });
    await queued.advanceQueuedSend(id);
    expect((await shown(id)).deliveryState).toMatchObject({ state: 'starting' });
    await registry.beginPendingClearLaunch(id, 'a2');
    await registry.commitPendingClear(id, 'a2');
    pane = CLIS.claude.inputBox;
    await queued.advanceQueuedSend(id);
    await queued.advanceQueuedSend(id);
    expect(typed()).toHaveLength(1);
  });

  it('tmux 自己沒了：留著說為什麼；在 App 關掉的跟著收走', async () => {
    for (const endedBy of ['lost', 'app'] as const) {
      const { id, up } = await STARTS['全新']!('claude');
      await up();
      pane = CLIS.claude.trust;
      await send(id, '接著做');
      const { tmuxName } = (await registry.getSession(id))!;
      await registry.markTmuxGone(new Set([tmuxName]), () => endedBy);
      await queued.advanceQueuedSend(id);
      expect((await registry.getSession(id))!.queuedSend?.stage ?? null, endedBy).toBe(endedBy === 'app' ? null : 'start_failed');
    }
  });
});
