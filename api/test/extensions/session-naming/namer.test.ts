import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessorOutcome, ProcessorRequest, ProcessorRunOptions } from '../../../src/contract/processor.js';
import { createNamer, NAMING_EVERY_TURNS, NAMING_IDLE_MS, type Namer } from '../../../src/extensions/session-naming/namer.js';
import { namingStore } from '../../../src/extensions/session-naming/store.js';
import type { ModuleSession, ModuleTurn } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';

// Naming sessions (ADR 0066 §3): when one is named on its own, from what,
// and asking for names.

const T0 = Date.parse('2026-11-06T08:00:00Z');
const MIN = 60_000;

let dir: string;
let now: number;
let sessions: Map<string, ModuleSession>;
let turns: Map<string, ModuleTurn[]>;
let titles: Map<string, string | null>;
let answers: Array<ProcessorOutcome<unknown> | ((request: ProcessorRequest, options?: ProcessorRunOptions<unknown>) => Promise<ProcessorOutcome<unknown>>)>;
let runs: ProcessorRequest[];
let account: boolean;
let changed: ((id: string, session: ModuleSession | null) => void) | null;

const session = (id: string, extra: Partial<ModuleSession> = {}): ModuleSession => ({
  id, alias: null, autoTitle: null, projectName: 'hestia', projectId: 'p1', sessionNumber: 1, cwd: '/work/hestia', finishedTurns: 1, replying: false,
  lastActivityAt: new Date(T0 + MIN).toISOString(), ...extra,
});
const turn = (user: string, assistant = '好'): ModuleTurn => ({ user, assistant, at: null });

function put(next: ModuleSession): void {
  sessions.set(next.id, { ...next, autoTitle: titles.get(next.id) ?? next.autoTitle });
  changed?.(next.id, sessions.get(next.id)!);
}

async function makeNamer(): Promise<Namer> {
  const namer = createNamer({
    sessions: {
      ...stubModuleHost().sessions,
      list: async () => [...sessions.values()],
      get: async (id) => sessions.get(id) ?? null,
      recentTurns: async (id, count) => (turns.get(id) ?? []).slice(-count),
      findText: async () => [],
      openings: async () => [],
      recorded: async (id) => sessions.has(id),
      identity: async () => null,
      onTurnEnded: () => () => {},
      turnActivity: async () => null,
      send: async () => ({ status: 'not_running' as const }),
      setAutoTitle: async (id, title) => {
        titles.set(id, title);
        const current = sessions.get(id);
        if (current) sessions.set(id, { ...current, autoTitle: title });
        return !!current;
      },
      onChanged: (listener) => { changed = listener; return () => { changed = null; }; },
    },
    processor: async () => (account ? {
      model: 'gpt-6-luna',
      processor: {
        kind: 'cli',
        availability: async () => ({ available: true, label: 'Codex', limited: null }),
        async run<T>(request: ProcessorRequest, options?: ProcessorRunOptions<T>) {
          runs.push(request);
          const answer = answers.shift() ?? { status: 'done', output: { titles: ['預設名稱'] } };
          const outcome = typeof answer === 'function' ? await answer(request, options as ProcessorRunOptions<unknown>) : answer;
          if (outcome.status !== 'done' || !options?.parse) return outcome as ProcessorOutcome<T>;
          const parsed = options.parse(outcome.output);
          return (parsed.ok ? { status: 'done', output: parsed.value } : { status: 'failed', code: 'invalid_output' }) as ProcessorOutcome<T>;
        },
      },
    } : { unavailable: 'no_profile' as const }),
    locale: () => 'zh-TW',
    now: () => new Date(now),
    runnerRoot: path.join(dir, 'runner'),
  }, namingStore(path.join(dir, 'session-naming.json')));
  namer.start();
  // Its first read of the sessions.
  await vi.waitFor(async () => expect((await namingStore(path.join(dir, 'session-naming.json')).load()).enabledAt).not.toBeNull());
  return namer;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'session-naming-'));
  now = T0;
  sessions = new Map();
  turns = new Map();
  titles = new Map();
  answers = [];
  runs = [];
  account = true;
  changed = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('naming on its own', () => {
  it('a session without a name is named once its first turn is done and it has been quiet a minute', async () => {
    const namer = await makeNamer();
    turns.set('s1', [turn('幫我把登入頁改成深色')]);
    put(session('s1', { lastActivityAt: new Date(T0 + MIN).toISOString() }));
    now = T0 + MIN + NAMING_IDLE_MS - 1;
    await namer.tick();
    expect(runs).toHaveLength(0);
    now = T0 + MIN + NAMING_IDLE_MS;
    answers.push({ status: 'done', output: { titles: ['「登入頁深色主題」。'] } });
    await namer.tick();
    expect(titles.get('s1')).toBe('登入頁深色主題');
    expect(runs[0]!.prompt).toContain('幫我把登入頁改成深色');
    expect(runs[0]!.prompt).toContain('專案名稱是「hestia」');
    namer.stop();
  });

  it('named again only after five more finished turns, from the latest four', async () => {
    const namer = await makeNamer();
    turns.set('s1', [turn('第一件事')]);
    put(session('s1'));
    now = T0 + 10 * MIN;
    await namer.tick();
    expect(runs).toHaveLength(1);

    turns.set('s1', ['一', '二', '三', '四', '五', '換題目了'].map((text) => turn(text)));
    put(session('s1', { finishedTurns: NAMING_EVERY_TURNS, lastActivityAt: new Date(T0 + 11 * MIN).toISOString() }));
    now = T0 + 20 * MIN;
    await namer.tick();
    expect(runs).toHaveLength(1);

    put(session('s1', { finishedTurns: 1 + NAMING_EVERY_TURNS, lastActivityAt: new Date(T0 + 12 * MIN).toISOString() }));
    await namer.tick();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.prompt).toContain('換題目了');
    expect(runs[1]!.prompt).not.toContain('"一"');
    expect(runs[1]!.prompt).toContain('現在的名稱是「預設名稱」');
    namer.stop();
  });

  it('never while it has a name of the user\'s, or is replying, or was last active before naming was on', async () => {
    const namer = await makeNamer();
    turns.set('a', [turn('x')]);
    turns.set('b', [turn('x')]);
    turns.set('c', [turn('x')]);
    put(session('a', { alias: '我的名字' }));
    put(session('b', { replying: true }));
    put(session('c', { lastActivityAt: new Date(T0 - MIN).toISOString() }));
    now = T0 + 30 * MIN;
    await namer.tick();
    expect(runs).toHaveLength(0);
    namer.stop();
  });

  it('nothing runs without an AI-assist account, or with naming turned off', async () => {
    account = false;
    const namer = await makeNamer();
    turns.set('s1', [turn('x')]);
    put(session('s1'));
    now = T0 + 30 * MIN;
    await namer.tick();
    expect(titles.has('s1')).toBe(false);
    account = true;
    await namer.updateSettings({ auto: false });
    await namer.tick();
    expect(runs).toHaveLength(0);
    namer.stop();
  });

  it('a failed run waits ten minutes before the next try', async () => {
    const namer = await makeNamer();
    turns.set('s1', [turn('x')]);
    put(session('s1'));
    now = T0 + 10 * MIN;
    answers.push({ status: 'failed', code: 'run_timeout' });
    await namer.tick();
    now = T0 + 19 * MIN;
    await namer.tick();
    expect(runs).toHaveLength(1);
    now = T0 + 21 * MIN;
    await namer.tick();
    expect(runs).toHaveLength(2);
    expect(titles.get('s1')).toBe('預設名稱');
    namer.stop();
  });
});

describe('asking for names', () => {
  it('three names, tidied, never the project\'s own name, for a session with a name of its own too', async () => {
    const namer = await makeNamer();
    turns.set('s1', [turn('修正 iOS 鍵盤跳動')]);
    put(session('s1', { alias: '鍵盤' }));
    answers.push({ status: 'done', output: { titles: ['hestia', 'iOS 鍵盤跳動修正', 'iOS 鍵盤跳動修正', '輸入框跟著鍵盤', '鍵盤動畫掉幀', '第四個'] } });
    expect(await namer.suggest('s1')).toEqual({ ok: true, titles: ['iOS 鍵盤跳動修正', '輸入框跟著鍵盤', '鍵盤動畫掉幀'] });
    expect(runs[0]!.prompt).toContain('現在的名稱是「鍵盤」');
    namer.stop();
  });

  it('says why when it can\'t: no session, no account, a failed run', async () => {
    const namer = await makeNamer();
    expect(await namer.suggest('gone')).toEqual({ ok: false, code: 'not_found' });
    put(session('s1'));
    turns.set('s1', [turn('x')]);
    answers.push({ status: 'failed', code: 'account_limited' });
    expect(await namer.suggest('s1')).toEqual({ ok: false, code: 'assist_failed', reason: 'account_limited' });
    account = false;
    expect(await namer.suggest('s1')).toEqual({ ok: false, code: 'assist_no_account' });
    namer.stop();
  });

  it('given up on, it ends as cancelled and names nothing', async () => {
    const namer = await makeNamer();
    put(session('s1'));
    turns.set('s1', [turn('x')]);
    const abort = new AbortController();
    answers.push(async (_request, options) => {
      abort.abort();
      expect(options?.signal?.aborted).toBe(true);
      return { status: 'failed', code: 'run_failed' };
    });
    expect(await namer.suggest('s1', abort.signal)).toEqual({ ok: false, code: 'cancelled' });
    namer.stop();
  });
});
