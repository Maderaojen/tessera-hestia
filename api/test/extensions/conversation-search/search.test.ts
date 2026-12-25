import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProcessorOutcome, ProcessorRequest, ProcessorRunOptions } from '../../../src/contract/processor.js';
import { CANDIDATES_MAX, createConversationSearch, gatherCandidates } from '../../../src/extensions/conversation-search/search.js';
import type { ModuleHost, ModuleOpening, ModuleSession, ModuleTextHit } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';

// AI 查詢 (ADR 0066 §4): keywords from the question, candidates from the
// host's own search and how sessions start, the model's picks checked
// against them.

let dir: string;
let sessions: ModuleSession[];
let texts: Map<string, string[]>; // sessionId → messages, each searched as a user message of its own turn
let openings: Map<string, ModuleOpening[]>;
let answers: Array<ProcessorOutcome<unknown> | ((request: ProcessorRequest, options?: ProcessorRunOptions<unknown>) => Promise<ProcessorOutcome<unknown>>)>;
let runs: ProcessorRequest[];
let account: boolean;

const session = (id: string, at: string, extra: Partial<ModuleSession> = {}): ModuleSession => ({
  id, alias: null, autoTitle: null, projectName: 'hestia', projectId: 'p1', sessionNumber: 1, cwd: '/work/hestia', finishedTurns: 1, replying: false, lastActivityAt: at, ...extra,
});
const opening = (conversationId: string, text: string): ModuleOpening => ({ conversationId, turnIndex: 0, part: 'user', followUpIndex: null, at: null, text });

const host = (): ModuleHost['sessions'] => ({
  ...stubModuleHost().sessions,
  list: async () => sessions,
  get: async (id) => sessions.find((s) => s.id === id) ?? null,
  recentTurns: async () => [],
  recorded: async (id) => sessions.some((s) => s.id === id),
  async findText(text, { limit, perSession, sessionId }) {
    const hits: ModuleTextHit[] = [];
    for (const s of [...sessions].sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1))) {
      if (sessionId && s.id !== sessionId) continue;
      const own = (texts.get(s.id) ?? []).flatMap((message, turnIndex) => (message.toLowerCase().includes(text.toLowerCase())
        ? [{ sessionId: s.id, conversationId: 'k1', turnIndex, part: 'user' as const, followUpIndex: null, at: null, snippet: message }] : []));
      hits.push(...own.slice(0, Math.min(perSession, limit - hits.length)));
      if (hits.length >= limit) break;
    }
    return hits;
  },
  openings: async (id) => openings.get(id) ?? [],
  setAutoTitle: async () => true,
  onChanged: () => () => {},
  identify: async () => null,
  identity: async () => null,
  onTurnEnded: () => () => {},
  turnActivity: async () => null,
  send: async () => ({ status: 'not_running' as const }),
});

function makeSearch() {
  return createConversationSearch({
    sessions: host(),
    processor: async () => (account ? {
      model: 'gpt-6-luna',
      processor: {
        kind: 'cli',
        availability: async () => ({ available: true, label: 'Codex', limited: null }),
        async run<T>(request: ProcessorRequest, options?: ProcessorRunOptions<T>) {
          runs.push(request);
          const answer = answers.shift() ?? { status: 'done', output: { results: [] } };
          const outcome = typeof answer === 'function' ? await answer(request, options as ProcessorRunOptions<unknown>) : answer;
          if (outcome.status !== 'done' || !options?.parse) return outcome as ProcessorOutcome<T>;
          const parsed = options.parse(outcome.output);
          return (parsed.ok ? { status: 'done', output: parsed.value } : { status: 'failed', code: 'invalid_output' }) as ProcessorOutcome<T>;
        },
      },
    } : { unavailable: 'no_profile' as const }),
    locale: () => 'zh-TW',
    runnerRoot: path.join(dir, 'runner'),
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'conversation-search-'));
  sessions = [
    session('old', '2026-11-01T00:00:00Z', { alias: '登入頁' }),
    session('new', '2026-11-06T00:00:00Z', { autoTitle: '部署腳本' }),
    session('mid', '2026-11-03T00:00:00Z'),
  ];
  texts = new Map([
    ['old', ['the login page throws 401', 'cookie expired on login']],
    ['new', ['deploy to cloudflare worker']],
    ['mid', ['login button color']],
  ]);
  openings = new Map([
    ['old', [opening('o1', 'fix login'), opening('o2', 'login again'), opening('o3', 'login once more')]],
    ['new', [opening('n1', 'write the deploy script')]],
    ['mid', [opening('m1', 'restyle the buttons')]],
  ]);
  answers = [];
  runs = [];
  account = true;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the candidates', () => {
  it('are the matches, sessions hit by more keywords first, then how sessions start, numbered', async () => {
    const candidates = await gatherCandidates(host(), ['login', 'cookie']);
    expect(candidates.filter((c) => c.kind === 'match').map((c) => [c.sessionId, c.text])).toEqual([
      ['old', 'the login page throws 401'], ['old', 'cookie expired on login'], ['mid', 'login button color'],
    ]);
    // The matched sessions' first and latest conversations, then the other recent ones.
    expect(candidates.filter((c) => c.kind === 'opening').map((c) => [c.sessionId, c.conversationId])).toEqual([
      ['old', 'o1'], ['old', 'o3'], ['mid', 'm1'], ['new', 'n1'],
    ]);
    expect(candidates.map((c) => c.id)).toEqual(candidates.map((_, i) => `c${i + 1}`));
  });

  it('keep to one session when asked, and never grow past the cap', async () => {
    expect(new Set((await gatherCandidates(host(), ['login', 'deploy'], 'mid')).map((c) => c.sessionId))).toEqual(new Set(['mid']));
    sessions = Array.from({ length: 80 }, (_, i) => session(`s${i}`, `2026-11-0${1 + (i % 5)}T00:00:00Z`));
    texts = new Map(sessions.map((s) => [s.id, ['login', 'login again', 'login thrice']]));
    openings = new Map(sessions.map((s) => [s.id, [opening(`${s.id}-a`, 'start')]]));
    expect((await gatherCandidates(host(), ['login'])).length).toBeLessThanOrEqual(CANDIDATES_MAX);
  });
});

describe('a search', () => {
  it('asks for keywords, then picks among the candidates, keeping only real ones, one per session', async () => {
    answers = [
      { status: 'done', output: { keywords: ['cookie', 'login', 'Login', ''] } },
      { status: 'done', output: { results: [
        { id: 'c2', reason: '在處理登入的 cookie 過期' },
        { id: 'c1', reason: '同一個工作階段' },
        { id: 'c99', reason: '不存在的候選' },
        { id: 'c3', reason: '登入按鈕' },
      ] } },
    ];
    const outcome = await makeSearch().search('登入一直失敗');
    expect(outcome).toEqual({ ok: true, response: {
      keywords: ['登入一直失敗', 'cookie', 'login'],
      results: [
        { sessionId: 'old', conversationId: 'k1', turnIndex: 0, part: 'user', followUpIndex: null, at: null, snippet: 'the login page throws 401', reason: '在處理登入的 cookie 過期' },
        expect.objectContaining({ sessionId: 'mid', reason: '登入按鈕' }),
      ],
    } });
    expect(runs.map((run) => run.task.kind)).toEqual(['conversation-search-keywords', 'conversation-search-rank']);
    // The rank prompt has the session's names and the question, never a recap.
    expect(runs[1]!.prompt).toContain('登入頁');
    expect(runs[1]!.prompt).toContain('部署腳本');
    expect(await readdir(path.join(dir, 'runner')).catch(() => [])).toEqual([]);
  });

  it('says there is no account, and why a run failed', async () => {
    account = false;
    expect(await makeSearch().search('login')).toEqual({ ok: false, code: 'assist_no_account' });
    account = true;
    answers = [{ status: 'failed', code: 'run_timeout' }];
    expect(await makeSearch().search('login')).toEqual({ ok: false, code: 'assist_failed', reason: 'run_timeout' });
  });

  it('asks nothing more when there is nothing to choose from', async () => {
    sessions = [];
    answers = [{ status: 'done', output: { keywords: ['login'] } }];
    expect(await makeSearch().search('login')).toEqual({ ok: true, response: { results: [], keywords: ['login'] } });
    expect(runs).toHaveLength(1);
  });

  it('stops when the one asking goes away', async () => {
    const abort = new AbortController();
    answers = [async (_request, options) => {
      abort.abort();
      expect(options?.signal?.aborted).toBe(true);
      return { status: 'failed', code: 'run_failed' };
    }];
    expect(await makeSearch().search('login', { signal: abort.signal })).toEqual({ ok: false, code: 'cancelled' });
    expect(runs).toHaveLength(1);
  });
});
